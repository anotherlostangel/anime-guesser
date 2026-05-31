"""Полный список аниме пользователя по MAL username.

Источник — нативный эндпоинт списка MAL, который использует сама страница
списка пользователя и который доступен без авторизации:

    https://myanimelist.net/animelist/<username>/load.json?status=7&offset=N

Отдаёт JSON-массив (по 300 записей на страницу, пагинация через offset),
с полями `anime_id` (= MAL id = Shikimori id), `anime_title`,
`status` (код статуса просмотра), `anime_num_episodes` и т.д.

(Jikan `/v4/users/{username}/animelist` на текущий момент возвращает 404,
поэтому используется нативный MAL-эндпоинт.)
"""
from __future__ import annotations

import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set
from urllib.parse import quote

# Переиспользуем curl-обёртку из openings-пайплайна (та же, что у остальных
# скриптов). Бара-импорт работает, т.к. кладём scripts/openings в sys.path.
_OPENINGS_DIR = Path(__file__).resolve().parent.parent / "openings"
if str(_OPENINGS_DIR) not in sys.path:
    sys.path.insert(0, str(_OPENINGS_DIR))
from http_client import fetch_json  # type: ignore  # noqa: E402

MAL_LIST_BASE = "https://myanimelist.net/animelist"
PAGE_SIZE = 300
USER_AGENT = "Mozilla/5.0 (compatible; anime-frame-guesser/pull)"

# Коды статусов просмотра MAL (совпадают с themes_moe_client.MAL_WATCH_STATUS_CODES).
WATCH_STATUS_CODES = {
    "watching": 1,
    "completed": 2,
    "on_hold": 3,
    "dropped": 4,
    "plan_to_watch": 6,
}


@dataclass
class MalEntry:
    mal_id: int
    title: str
    status: int
    episodes: int


def _headers() -> Dict[str, str]:
    return {
        "User-Agent": USER_AGENT,
        "Accept": "application/json, text/plain, */*",
        "Referer": "https://myanimelist.net/",
        "X-Requested-With": "XMLHttpRequest",
    }


def _to_int(value: object) -> int:
    try:
        return int(value)  # type: ignore[arg-type]
    except Exception:
        return 0


def fetch_user_animelist(
    username: str,
    allowed_statuses: Optional[Set[int]] = None,
    timeout_seconds: int = 15,
    retry_attempts: int = 4,
    request_pause_sec: float = 1.0,
    max_pages: int = 200,
) -> List[MalEntry]:
    """Возвращает список аниме пользователя (дедуп по mal_id, порядок MAL).

    `allowed_statuses` — множество кодов статуса; None = все статусы.
    """
    user = (username or "").strip()
    if not user:
        return []

    entries: List[MalEntry] = []
    seen: Set[int] = set()
    offset = 0
    for _ in range(max(1, max_pages)):
        url = f"{MAL_LIST_BASE}/{quote(user)}/load.json?status=7&offset={offset}"
        payload = fetch_json(url, _headers(), timeout_seconds, retry_attempts)
        if not isinstance(payload, list) or not payload:
            break

        for item in payload:
            if not isinstance(item, dict):
                continue
            mal_id = _to_int(item.get("anime_id"))
            if mal_id <= 0 or mal_id in seen:
                continue
            status = _to_int(item.get("status"))
            if allowed_statuses is not None and status not in allowed_statuses:
                continue
            seen.add(mal_id)
            entries.append(
                MalEntry(
                    mal_id=mal_id,
                    title=str(item.get("anime_title") or "").strip(),
                    status=status,
                    episodes=_to_int(item.get("anime_num_episodes")),
                )
            )

        if len(payload) < PAGE_SIZE:
            break
        offset += PAGE_SIZE
        time.sleep(max(0.0, request_pause_sec))

    return entries


def fetch_many(
    usernames: Iterable[str],
    allowed_statuses: Optional[Set[int]] = None,
    **kwargs: object,
) -> List[MalEntry]:
    """Списки нескольких пользователей, объединённые по mal_id (ordered union)."""
    merged: List[MalEntry] = []
    seen: Set[int] = set()
    for username in usernames:
        for entry in fetch_user_animelist(
            username, allowed_statuses=allowed_statuses, **kwargs  # type: ignore[arg-type]
        ):
            if entry.mal_id in seen:
                continue
            seen.add(entry.mal_id)
            merged.append(entry)
    return merged
