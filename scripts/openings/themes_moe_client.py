import json
import math
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from cache_store import JsonCache

DEFAULT_API_BASE = "https://themes.moe/api"

MAL_WATCH_STATUS_CODES = {
    "watching": 1,
    "completed": 2,
    "on_hold": 3,
    "dropped": 4,
    "plan_to_watch": 6,
}

DEFAULT_WATCH_STATUSES = {
    MAL_WATCH_STATUS_CODES["watching"],
    MAL_WATCH_STATUS_CODES["completed"],
    MAL_WATCH_STATUS_CODES["on_hold"],
    MAL_WATCH_STATUS_CODES["dropped"],
    MAL_WATCH_STATUS_CODES["plan_to_watch"],
}

MAL_USERNAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@dataclass
class ParsedIds:
    ids: List[int]
    invalid_tokens: List[str]
    duplicate_count: int


@dataclass
class ParsedUsernames:
    usernames: List[str]
    invalid_tokens: List[str]
    duplicate_count: int


@dataclass
class ThemeCandidate:
    mal_id: int
    anime_name: str
    watch_status: Optional[int]
    theme_type: str
    theme_name: str
    links: List[str]


def _to_positive_int(value: Any) -> Optional[int]:
    try:
        parsed = int(value)
    except Exception:
        return None
    if parsed <= 0:
        return None
    return parsed


def parse_mal_ids_input(raw: str) -> ParsedIds:
    tokens = [token.strip() for token in re.split(r"[\s,;]+", raw or "") if token.strip()]
    seen: Set[int] = set()
    ids: List[int] = []
    invalid: List[str] = []
    duplicate_count = 0
    for token in tokens:
        if not token.isdigit():
            invalid.append(token)
            continue
        value = _to_positive_int(token)
        if value is None:
            invalid.append(token)
            continue
        if value in seen:
            duplicate_count += 1
            continue
        seen.add(value)
        ids.append(value)
    return ParsedIds(ids=ids, invalid_tokens=invalid, duplicate_count=duplicate_count)


def _normalize_mal_username_token(token: str) -> str:
    value = token.strip()
    if not value:
        return ""
    had_profile_prefix = bool(
        re.match(r"^https?://(?:www\.)?myanimelist\.net/profile/", value, flags=re.I)
    )
    value = re.sub(r"^https?://(?:www\.)?myanimelist\.net/profile/", "", value, flags=re.I)
    value = re.sub(r"[?#].*$", "", value)
    value = value.rstrip("/")
    if had_profile_prefix and "/" in value:
        value = value.split("/", 1)[0]
    elif "/" in value:
        return ""
    value = re.sub(r"^@+", "", value)
    return value.strip()


def parse_mal_usernames_input(raw: str) -> ParsedUsernames:
    tokens = [token.strip() for token in re.split(r"[\s,;]+", raw or "") if token.strip()]
    seen: Set[str] = set()
    usernames: List[str] = []
    invalid: List[str] = []
    duplicate_count = 0
    for raw_token in tokens:
        token = _normalize_mal_username_token(raw_token)
        if not token or not MAL_USERNAME_RE.match(token):
            invalid.append(raw_token)
            continue
        key = token.lower()
        if key in seen:
            duplicate_count += 1
            continue
        seen.add(key)
        usernames.append(token)
    return ParsedUsernames(usernames=usernames, invalid_tokens=invalid, duplicate_count=duplicate_count)


def parse_theme_types(raw: str) -> Set[str]:
    if not raw or not raw.strip():
        return {"op"}
    values = {item.strip().lower() for item in raw.split(",") if item.strip()}
    return {value for value in values if value in {"op", "ed"}} or {"op"}


def parse_watch_statuses(raw: str) -> Set[int]:
    if not raw or not raw.strip():
        return set(DEFAULT_WATCH_STATUSES)
    aliases = {
        "watching": MAL_WATCH_STATUS_CODES["watching"],
        "completed": MAL_WATCH_STATUS_CODES["completed"],
        "on_hold": MAL_WATCH_STATUS_CODES["on_hold"],
        "onhold": MAL_WATCH_STATUS_CODES["on_hold"],
        "dropped": MAL_WATCH_STATUS_CODES["dropped"],
        "plan_to_watch": MAL_WATCH_STATUS_CODES["plan_to_watch"],
        "plantowatch": MAL_WATCH_STATUS_CODES["plan_to_watch"],
        "planned": MAL_WATCH_STATUS_CODES["plan_to_watch"],
    }
    statuses: Set[int] = set()
    for token in [item.strip().lower() for item in raw.split(",") if item.strip()]:
        if token.isdigit():
            parsed = _to_positive_int(token)
            if parsed:
                statuses.add(parsed)
            continue
        mapped = aliases.get(token)
        if mapped:
            statuses.add(mapped)
    return statuses or set(DEFAULT_WATCH_STATUSES)


def is_opening_theme(theme_type: str) -> bool:
    return (theme_type or "").strip().upper().startswith("OP")


def is_ending_theme(theme_type: str) -> bool:
    return (theme_type or "").strip().upper().startswith("ED")


def should_keep_theme(theme_type: str, allowed_theme_types: Set[str]) -> bool:
    if not allowed_theme_types:
        return is_opening_theme(theme_type)
    if "op" in allowed_theme_types and is_opening_theme(theme_type):
        return True
    if "ed" in allowed_theme_types and is_ending_theme(theme_type):
        return True
    return False


def is_themes_moe_duplicate_theme_type(theme_type: str) -> bool:
    normalized = (theme_type or "").upper()
    return ("V" in normalized) and not (" V" in normalized and " V1" in normalized)


def normalize_video_link(link: Optional[str]) -> Optional[str]:
    if not link:
        return None
    raw = str(link).strip()
    if not raw:
        return None
    if re.match(r"^https?://", raw, flags=re.I):
        return raw
    with_ext = raw if re.search(r"\.(webm|mp4|mkv)$", raw, flags=re.I) else f"{raw}.webm"
    return f"https://v.animethemes.moe/{with_ext}"


def normalize_mirrors(raw: Any) -> List[Dict[str, Any]]:
    if isinstance(raw, list):
        return [item for item in raw if isinstance(item, dict)]
    if isinstance(raw, dict):
        values = list(raw.values())
        return [item for item in values if isinstance(item, dict)]
    return []


def _to_finite_number(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except Exception:
        return None
    if not math.isfinite(number):
        return None
    return number


def get_theme_links(theme: Dict[str, Any]) -> List[str]:
    links: List[str] = []
    seen: Set[str] = set()

    def push(raw_link: Optional[str]) -> None:
        normalized = normalize_video_link(raw_link)
        if not normalized:
            return
        if normalized in seen:
            return
        seen.add(normalized)
        links.append(normalized)

    mirror = theme.get("mirror")
    default_url = mirror.get("mirrorURL") if isinstance(mirror, dict) else None
    push(default_url if isinstance(default_url, str) else None)

    mirrors = normalize_mirrors(theme.get("mirrors"))
    indexed: List[Tuple[float, int, Dict[str, Any]]] = []
    for idx, item in enumerate(mirrors):
        priority = _to_finite_number(item.get("priority"))
        indexed.append((priority if priority is not None else float("inf"), idx, item))
    indexed.sort(key=lambda item: (item[0], item[1]))
    for _, _, item in indexed:
        value = item.get("mirrorURL")
        push(value if isinstance(value, str) else None)
    return links


class ThemesMoeClient:
    def __init__(
        self,
        api_base: str = DEFAULT_API_BASE,
        timeout_seconds: int = 12,
        retry_attempts: int = 3,
        cache: Optional[JsonCache] = None,
    ) -> None:
        self.api_base = api_base.rstrip("/")
        self.timeout_seconds = max(2, int(timeout_seconds))
        self.retry_attempts = max(1, int(retry_attempts))
        self.cache = cache

    def _fetch_json(self, path: str, cache_key: Optional[str] = None) -> Optional[Any]:
        if cache_key and self.cache:
            cached = self.cache.get(cache_key)
            if cached is not None:
                return cached

        url = f"{self.api_base}{path}"
        headers = {
            "Accept": "application/json",
            "User-Agent": "anime-frame-guesser/openings-script",
        }
        for attempt in range(self.retry_attempts):
            try:
                request = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(request, timeout=self.timeout_seconds) as response:
                    body = response.read().decode("utf-8", "ignore")
                    parsed = json.loads(body)
                    if cache_key and self.cache:
                        self.cache.set(cache_key, parsed)
                    return parsed
            except urllib.error.HTTPError as error:
                if error.code in {429, 502, 503, 504} and attempt < self.retry_attempts - 1:
                    time.sleep(0.5 * (attempt + 1))
                    continue
                return None
            except Exception:
                if attempt < self.retry_attempts - 1:
                    time.sleep(0.4 * (attempt + 1))
                    continue
                return None
        return None

    def fetch_themes_by_mal_id(self, mal_id: int) -> List[Dict[str, Any]]:
        if mal_id <= 0:
            return []
        data = self._fetch_json(
            f"/themes/{mal_id}",
            cache_key=f"themes:{mal_id}",
        )
        return data if isinstance(data, list) else []

    def fetch_themes_by_username(self, username: str) -> List[Dict[str, Any]]:
        normalized = username.strip()
        if not normalized:
            return []
        data = self._fetch_json(
            f"/mal/{urllib.parse.quote(normalized)}",
            cache_key=f"mal:{normalized.lower()}",
        )
        return data if isinstance(data, list) else []

    def fetch_theme_mirrors(self, mal_id: int, theme_type: str) -> List[Dict[str, Any]]:
        if mal_id <= 0 or not theme_type.strip():
            return []
        cache_key = f"mirrors:{mal_id}:{theme_type.strip().upper()}"
        data = self._fetch_json(
            f"/themes/{mal_id}/{urllib.parse.quote(theme_type.strip())}/mirrors",
            cache_key=cache_key,
        )
        if isinstance(data, dict) and "mirrors" in data:
            return normalize_mirrors(data.get("mirrors"))
        return normalize_mirrors(data)


def enrich_anime_with_mirrors(
    client: ThemesMoeClient,
    anime: Dict[str, Any],
    allowed_theme_types: Set[str],
) -> Dict[str, Any]:
    themes = anime.get("themes")
    if not isinstance(themes, list) or not themes:
        return anime
    mal_id = _to_positive_int(anime.get("malID"))
    if not mal_id:
        return anime

    eligible_defaults: Dict[int, Optional[str]] = {}
    default_counts: Dict[str, int] = {}
    normalized_themes: List[Dict[str, Any]] = [item if isinstance(item, dict) else {} for item in themes]

    for idx, theme in enumerate(normalized_themes):
        theme_type = str(theme.get("themeType") or "").strip()
        if not theme_type or not should_keep_theme(theme_type, allowed_theme_types):
            continue
        mirror = theme.get("mirror")
        default_raw = mirror.get("mirrorURL") if isinstance(mirror, dict) else None
        default_link = normalize_video_link(default_raw if isinstance(default_raw, str) else None)
        eligible_defaults[idx] = default_link
        if default_link:
            default_counts[default_link] = default_counts.get(default_link, 0) + 1

    next_themes: List[Dict[str, Any]] = []
    for idx, theme in enumerate(normalized_themes):
        theme_type = str(theme.get("themeType") or "").strip()
        if not theme_type or not should_keep_theme(theme_type, allowed_theme_types):
            next_themes.append(theme)
            continue

        mirrors = normalize_mirrors(theme.get("mirrors"))
        if mirrors:
            next_themes.append(theme)
            continue

        default_link = eligible_defaults.get(idx)
        has_duplicate_default = bool(default_link and default_counts.get(default_link, 0) > 1)
        missing_default = default_link is None
        if not has_duplicate_default and not missing_default:
            next_themes.append(theme)
            continue

        fetched = client.fetch_theme_mirrors(mal_id, theme_type)
        if fetched:
            updated = dict(theme)
            updated["mirrors"] = fetched
            next_themes.append(updated)
        else:
            next_themes.append(theme)

    updated_anime = dict(anime)
    updated_anime["themes"] = next_themes
    return updated_anime


def collect_theme_candidates(
    anime: Dict[str, Any],
    allowed_theme_types: Set[str],
    hard_duplicate_filter: bool,
) -> List[ThemeCandidate]:
    mal_id = _to_positive_int(anime.get("malID"))
    if not mal_id:
        return []
    anime_name = str(anime.get("name") or f"MAL {mal_id}").strip() or f"MAL {mal_id}"
    watch_status = _to_positive_int(anime.get("watchStatus"))
    themes = anime.get("themes")
    if not isinstance(themes, list):
        return []

    candidates: List[ThemeCandidate] = []
    for theme in themes:
        if not isinstance(theme, dict):
            continue
        theme_type = str(theme.get("themeType") or "").strip()
        if not theme_type:
            continue
        if not should_keep_theme(theme_type, allowed_theme_types):
            continue
        if hard_duplicate_filter and is_themes_moe_duplicate_theme_type(theme_type):
            continue

        links = get_theme_links(theme)
        if not links:
            continue
        theme_name = str(theme.get("themeName") or "").strip()
        candidates.append(
            ThemeCandidate(
                mal_id=mal_id,
                anime_name=anime_name,
                watch_status=watch_status,
                theme_type=theme_type,
                theme_name=theme_name,
                links=links,
            )
        )
    return candidates


def merge_users_ordered_union(anime_lists: Sequence[Sequence[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    seen: Set[int] = set()
    merged: List[Dict[str, Any]] = []
    for anime_list in anime_lists:
        for anime in anime_list:
            if not isinstance(anime, dict):
                continue
            mal_id = _to_positive_int(anime.get("malID"))
            if not mal_id or mal_id in seen:
                continue
            seen.add(mal_id)
            merged.append(anime)
    return merged


def merge_users_intersection(anime_lists: Sequence[Sequence[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    if not anime_lists:
        return []
    id_sets: List[Set[int]] = []
    first_by_id: Dict[int, Dict[str, Any]] = {}
    for anime_list in anime_lists:
        local_ids: Set[int] = set()
        for anime in anime_list:
            if not isinstance(anime, dict):
                continue
            mal_id = _to_positive_int(anime.get("malID"))
            if not mal_id:
                continue
            local_ids.add(mal_id)
            first_by_id.setdefault(mal_id, anime)
        id_sets.append(local_ids)
    common_ids = set.intersection(*id_sets) if id_sets else set()
    return [first_by_id[mal_id] for mal_id in sorted(common_ids) if mal_id in first_by_id]


def merge_users_weighted(
    users: Sequence[str],
    anime_by_user: Dict[str, List[Dict[str, Any]]],
    user_weights: Dict[str, float],
) -> List[Dict[str, Any]]:
    score_by_id: Dict[int, float] = {}
    first_seen_order: Dict[int, int] = {}
    anime_ref: Dict[int, Dict[str, Any]] = {}
    order = 0
    for user in users:
        weight = float(user_weights.get(user.lower(), 1.0))
        user_anime = anime_by_user.get(user, [])
        for anime in user_anime:
            if not isinstance(anime, dict):
                continue
            mal_id = _to_positive_int(anime.get("malID"))
            if not mal_id:
                continue
            order += 1
            anime_ref.setdefault(mal_id, anime)
            first_seen_order.setdefault(mal_id, order)
            score_by_id[mal_id] = score_by_id.get(mal_id, 0.0) + weight
    ranked_ids = sorted(
        score_by_id.keys(),
        key=lambda mal_id: (-score_by_id.get(mal_id, 0.0), first_seen_order.get(mal_id, 10**9)),
    )
    return [anime_ref[mal_id] for mal_id in ranked_ids if mal_id in anime_ref]


def parse_user_weights(raw: str) -> Dict[str, float]:
    mapping: Dict[str, float] = {}
    if not raw or not raw.strip():
        return mapping
    for token in [item.strip() for item in raw.split(",") if item.strip()]:
        if ":" not in token:
            continue
        username, value = token.split(":", 1)
        key = username.strip().lower()
        if not key:
            continue
        try:
            parsed = float(value.strip())
        except Exception:
            continue
        if not math.isfinite(parsed) or parsed <= 0:
            continue
        mapping[key] = parsed
    return mapping


def filter_anime_by_watch_status(
    anime_list: Iterable[Dict[str, Any]],
    allowed_watch_statuses: Set[int],
) -> List[Dict[str, Any]]:
    result: List[Dict[str, Any]] = []
    for anime in anime_list:
        if not isinstance(anime, dict):
            continue
        status = _to_positive_int(anime.get("watchStatus"))
        if status and status in allowed_watch_statuses:
            result.append(anime)
    return result
