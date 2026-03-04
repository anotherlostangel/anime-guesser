import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from cache_store import JsonCache


def _normalize_text(value: str) -> str:
    lowered = (value or "").lower()
    return re.sub(r"[^0-9a-zа-яё]+", "", lowered, flags=re.I)


def _similarity(left: str, right: str) -> float:
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    score = SequenceMatcher(None, left, right).ratio()
    if left in right or right in left:
        score += 0.15
    return score


def load_title_overrides(path: Path) -> Dict[int, str]:
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(raw, dict):
        return {}
    mapping: Dict[int, str] = {}
    for key, value in raw.items():
        try:
            mal_id = int(str(key).strip())
        except Exception:
            continue
        if mal_id <= 0:
            continue
        title = str(value or "").strip()
        if title:
            mapping[mal_id] = title
    return mapping


class RuTitleResolver:
    def __init__(
        self,
        cache: Optional[JsonCache],
        overrides: Dict[int, str],
        shikimori_base: str = "https://shikimori.one",
        timeout_seconds: int = 12,
        retry_attempts: int = 3,
    ) -> None:
        self.cache = cache
        self.overrides = overrides
        self.shikimori_base = shikimori_base.rstrip("/")
        self.timeout_seconds = max(2, int(timeout_seconds))
        self.retry_attempts = max(1, int(retry_attempts))

    def resolve(self, mal_id: int, anime_name: str) -> Tuple[Optional[str], str]:
        if mal_id in self.overrides:
            return (self.overrides[mal_id], "override")

        cache_key = f"ru-title:{mal_id}"
        if self.cache:
            cached = self.cache.get(cache_key)
            if isinstance(cached, dict):
                title = str(cached.get("title") or "").strip() or None
                source = str(cached.get("source") or "cache")
                return (title, source)

        title = self._resolve_via_shikimori(anime_name)
        if title:
            if self.cache:
                self.cache.set(cache_key, {"title": title, "source": "shikimori"})
            return (title, "shikimori")

        if self.cache:
            self.cache.set(cache_key, {"title": None, "source": "shikimori-miss"}, ttl_seconds=3 * 3600)
        return (None, "shikimori-miss")

    def _resolve_via_shikimori(self, anime_name: str) -> Optional[str]:
        query = (anime_name or "").strip()
        if not query:
            return None
        params = urllib.parse.urlencode({"search": query, "limit": "8"})
        url = f"{self.shikimori_base}/api/animes?{params}"
        headers = {
            "Accept": "application/json",
            "User-Agent": "anime-frame-guesser/openings-script",
        }

        payload = None
        for attempt in range(self.retry_attempts):
            try:
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=self.timeout_seconds) as response:
                    payload = json.loads(response.read().decode("utf-8", "ignore"))
                    break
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

        if not isinstance(payload, list) or not payload:
            return None

        norm_query = _normalize_text(query)
        best_score = -1.0
        best_ru: Optional[str] = None
        for item in payload:
            if not isinstance(item, dict):
                continue
            russian = str(item.get("russian") or "").strip()
            if not russian:
                continue
            score = 0.0
            for key in ("name", "russian", "english", "japanese"):
                value = str(item.get(key) or "").strip()
                if not value:
                    continue
                score = max(score, _similarity(norm_query, _normalize_text(value)))
            if score > best_score:
                best_score = score
                best_ru = russian

        if best_score < 0.35:
            return None
        return best_ru
