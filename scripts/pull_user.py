#!/usr/bin/env python3
"""Универсальная докачка контента по MAL username.

Один вход — MAL username (можно несколько) — и скрипт докачивает сразу:
  * опенинги   (themes.moe → public/openings/...),
  * персонажей (Shikimori → public/characters/...),
  * кадры       (опционально, флаг --frames: Selenium/kodik → public/frames/...),
пропуская аниме, которые уже есть локально в public/.

Источник списка аниме — нативный MAL-эндпоинт animelist/<user>/load.json
(полный список, без авторизации; см. scripts/pull/mal_list.py).

Скрипт — тонкий оркестратор: он не дублирует логику пайплайнов, а вызывает
существующие скрипты с вычисленными аргументами, опираясь на их встроенные
resume/skip. Запускать из корня репозитория (npm run pull -- <user> ...).

Примеры:
    python scripts/pull_user.py myname
    python scripts/pull_user.py user1 user2 --theme-types op,ed
    python scripts/pull_user.py myname --watch-statuses completed,watching --limit 50
    python scripts/pull_user.py myname --frames
    python scripts/pull_user.py myname --dry-run
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Dict, List, Optional, Set

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent

# Локальные модули пакета pull/ + вспомогательные модули openings-пайплайна.
sys.path.insert(0, str(SCRIPTS_DIR))
sys.path.insert(0, str(SCRIPTS_DIR / "openings"))
from pull import mal_list, presence  # type: ignore  # noqa: E402
from http_client import fetch_json  # type: ignore  # noqa: E402
from themes_moe_client import (  # type: ignore  # noqa: E402
    parse_mal_usernames_input,
    parse_watch_statuses,
)

SHIKIMORI_BASE = "https://shikimori.one"
SHIKIMORI_PAUSE_SEC = 0.3  # ~3 rps, под лимит Shikimori
USER_AGENT = "anime-frame-guesser/pull"


def _print(message: str) -> None:
    print(message, flush=True)


class RuTitleLookup:
    """MAL id -> русское название (для проверки наличия папки кадров).

    Сначала пробуем локальные источники (кэш персонажей, мета опенингов),
    затем — прямой запрос к Shikimori (с паузой под rate-limit и кэшем).
    """

    def __init__(self, repo_root: Path) -> None:
        self.repo_root = repo_root
        self._local: Dict[int, str] = {}
        self._fetched: Dict[int, Optional[str]] = {}
        self._load_characters_cache()
        self._load_openings_meta()

    def _load_characters_cache(self) -> None:
        path = self.repo_root / "public" / "characters" / ".cache" / "resolved_anime.json"
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return
        if not isinstance(data, dict):
            return
        for key, value in data.items():
            if not isinstance(value, dict):
                continue
            russian = str(value.get("russian") or "").strip()
            try:
                mal_id = int(value.get("shikimori_id") or int(key))
            except Exception:
                continue
            if russian and mal_id > 0:
                self._local.setdefault(mal_id, russian)

    def _load_openings_meta(self) -> None:
        meta_path = self.repo_root / "public" / "openings" / "data" / "openings.meta.json"
        try:
            from metadata_io import load_openings_meta  # type: ignore
        except Exception:
            return
        _, entries = load_openings_meta(meta_path)
        for entry in entries:
            try:
                mal_id = int(entry.get("mal_id") or 0)
            except Exception:
                continue
            title_ru = str(entry.get("title_ru") or "").strip()
            if mal_id > 0 and title_ru and not entry.get("ru_pending"):
                self._local.setdefault(mal_id, title_ru)

    def get(self, mal_id: int, fallback: str = "") -> str:
        if mal_id in self._local:
            return self._local[mal_id]
        if mal_id in self._fetched:
            return self._fetched[mal_id] or fallback
        russian = self._fetch_shikimori(mal_id)
        self._fetched[mal_id] = russian
        return russian or fallback

    def _fetch_shikimori(self, mal_id: int) -> Optional[str]:
        url = f"{SHIKIMORI_BASE}/api/animes/{mal_id}"
        headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
        data = fetch_json(url, headers, 15, 3)
        time.sleep(SHIKIMORI_PAUSE_SEC)
        if isinstance(data, dict):
            return str(data.get("russian") or "").strip() or None
        return None


def _run(cmd: List[str], cwd: Path, label: str) -> int:
    """Запускает подпроцесс с наследованием stdout/stderr. Возвращает код возврата."""
    _print(f"\n[pull] → {label}: {' '.join(cmd)}")
    try:
        proc = subprocess.run(cmd, cwd=str(cwd))
        return proc.returncode
    except FileNotFoundError as error:
        _print(f"[pull] !! не удалось запустить {label}: {error}")
        return 127
    except KeyboardInterrupt:
        raise
    except Exception as error:  # noqa: BLE001
        _print(f"[pull] !! ошибка {label}: {error}")
        return 1


def _build_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Универсальная докачка опенингов/персонажей/кадров по MAL username."
    )
    parser.add_argument("usernames", nargs="+", help="MAL username(ы) (через пробел или запятую).")
    parser.add_argument("--frames", action="store_true",
                        help="Включить стадию кадров (Selenium/Chrome + kodik + ffmpeg). Медленно.")
    parser.add_argument("--theme-types", default="op", help="Типы тем для опенингов: op|ed|op,ed.")
    parser.add_argument("--watch-statuses", default="",
                        help="Фильтр статусов: watching,completed,on_hold,dropped,plan_to_watch "
                             "(пусто = все).")
    parser.add_argument("--limit", type=int, default=0, help="Ограничить число аниме (0 = все).")
    parser.add_argument("--dry-run", action="store_true",
                        help="Только показать план, ничего не качать.")
    parser.add_argument("--force", action="store_true",
                        help="Перекачивать существующее (опенинги/кадры).")
    parser.add_argument("--no-openings", action="store_true", help="Пропустить стадию опенингов.")
    parser.add_argument("--no-characters", action="store_true", help="Пропустить стадию персонажей.")
    parser.add_argument("--no-rebuild", action="store_true",
                        help="Не пересобирать датасеты (аудио/anime.json/questions.json) в конце.")
    return parser.parse_args()


def main() -> int:
    args = _build_args()

    parsed = parse_mal_usernames_input(",".join(args.usernames))
    if parsed.invalid_tokens:
        _print(f"[pull] Игнорирую некорректные username: {parsed.invalid_tokens}")
    usernames = parsed.usernames
    if not usernames:
        _print("[pull] Не задан валидный MAL username.")
        return 2

    allowed_statuses: Optional[Set[int]] = None
    if args.watch_statuses.strip():
        allowed_statuses = parse_watch_statuses(args.watch_statuses)

    _print("[pull] === Универсальная докачка по MAL username ===")
    _print(f"[pull] Пользователи: {', '.join(usernames)}")
    _print(f"[pull] Статусы: {'все' if allowed_statuses is None else sorted(allowed_statuses)}; "
           f"типы тем: {args.theme_types}; лимит: {args.limit or '—'}; кадры: {bool(args.frames)}")

    # --- 1. Список аниме из MAL (load.json) ---
    _print("[pull] Получаю список аниме из MAL (animelist/<user>/load.json)…")
    entries = mal_list.fetch_many(usernames, allowed_statuses=allowed_statuses)
    if args.limit and args.limit > 0:
        entries = entries[: args.limit]
    if not entries:
        _print("[pull] Список пуст. Возможные причины: приватный список, опечатка в username "
               "или сетевая ошибка.")
        return 1
    _print(f"[pull] Аниме в списке: {len(entries)}")

    # --- Локальные счётчики «уже есть» (для отчёта) ---
    openings_meta = REPO_ROOT / "public" / "openings" / "data" / "openings.meta.json"
    roles_cache_dir = REPO_ROOT / "public" / "characters" / ".cache" / "roles"
    op_present = presence.load_openings_present_ids(openings_meta, REPO_ROOT)
    op_present_in_list = sum(1 for e in entries if e.mal_id in op_present)
    ch_present_in_list = sum(1 for e in entries if presence.characters_present(roles_cache_dir, e.mal_id))
    _print(f"[pull] Уже локально: опенинги ~{op_present_in_list}/{len(entries)}, "
           f"персонажи ~{ch_present_in_list}/{len(entries)}")

    # --- Кадры: вычисляем todo (нужен резолв русских названий) ---
    frames_todo: List[int] = []
    if args.frames:
        _print("[pull] Считаю недостающие кадры (резолв русских названий)…")
        frames_root = REPO_ROOT / "public" / "frames"
        frame_index = presence.load_frame_dir_index(frames_root)
        ru_lookup = RuTitleLookup(REPO_ROOT)
        for entry in entries:
            ru_title = ru_lookup.get(entry.mal_id, fallback=entry.title)
            if not presence.frames_present(frames_root, ru_title, frame_index):
                frames_todo.append(entry.mal_id)
        _print(f"[pull] Кадры: нет локально у {len(frames_todo)}/{len(entries)}")

    # --- DRY-RUN: только план ---
    if args.dry_run:
        _print("\n[pull] DRY-RUN — ничего не качаю. План:")
        if not args.no_openings:
            _print(f"  • опенинги: download_openings.py --mal-users {','.join(usernames)} "
                   f"(встроенный skip уже скачанного)")
        if not args.no_characters:
            _print(f"  • персонажи: fetch_characters.py --from-list <{len(entries)} аниме> "
                   f"(skip по кэшу ролей/картинок)")
        if args.frames:
            _print(f"  • кадры: collector.py по {len(frames_todo)} недостающим тайтлам "
                   f"(shiki.one/animes/<id>)")
        return 0

    summary: Dict[str, str] = {}
    py = sys.executable

    # --- 2. Опенинги (делегируем download_openings.py: своя логика + skip) ---
    if args.no_openings:
        summary["openings"] = "пропущено (--no-openings)"
    else:
        cmd = [py, "scripts/openings/download_openings.py",
               "--mal-users", ",".join(usernames),
               "--theme-types", args.theme_types]
        if args.watch_statuses.strip():
            cmd += ["--watch-statuses", args.watch_statuses]
        if args.limit and args.limit > 0:
            cmd += ["--limit", str(args.limit)]
        if args.force:
            cmd += ["--force"]
        rc = _run(cmd, REPO_ROOT, "опенинги: download")
        if rc == 0 and not args.no_rebuild:
            _run([py, "scripts/openings/extract_audio.py"], REPO_ROOT, "опенинги: audio")
            _run([py, "scripts/openings/build_opening_dataset.py"], REPO_ROOT, "опенинги: dataset")
        summary["openings"] = "ok" if rc == 0 else f"ошибка (код {rc})"

    # --- 3. Персонажи (полный список → fetch_characters --from-list; skip внутри) ---
    if args.no_characters:
        summary["characters"] = "пропущено (--no-characters)"
    else:
        items = [{"mal_id": e.mal_id, "title": e.title} for e in entries]
        tmp = Path(tempfile.gettempdir()) / f"afg_pull_chars_{int(time.time())}.json"
        tmp.write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
        try:
            rc = _run([py, "scripts/characters/fetch_characters.py", "--from-list", str(tmp)],
                      REPO_ROOT, "персонажи: fetch")
            if rc == 0 and not args.no_rebuild:
                _run([py, "scripts/characters/build_character_dataset.py"],
                     REPO_ROOT, "персонажи: dataset")
            summary["characters"] = "ok" if rc == 0 else f"ошибка (код {rc})"
        finally:
            tmp.unlink(missing_ok=True)

    # --- 4. Кадры (опционально; collector.py по недостающим тайтлам) ---
    if not args.frames:
        summary["frames"] = "пропущено (нет --frames)"
    elif not frames_todo:
        summary["frames"] = "нечего качать (все кадры уже есть)"
    else:
        links_path = REPO_ROOT / "scripts" / "link_collector" / "links"
        links_path.parent.mkdir(parents=True, exist_ok=True)
        links_path.write_text(
            "\n".join(f"https://shiki.one/animes/{mal_id}" for mal_id in frames_todo) + "\n",
            encoding="utf-8",
        )
        _print(f"[pull] Записал {len(frames_todo)} ссылок в {links_path}")
        cmd = [py, "scripts/link_collector/collector.py", "--headless", "--workers", "3"]
        if args.force:
            cmd += ["--force"]
        rc = _run(cmd, REPO_ROOT, "кадры: collector")
        if rc == 0 and not args.no_rebuild:
            _run(["npm", "run", "build:dataset"], REPO_ROOT, "кадры: dataset")
        summary["frames"] = "ok" if rc == 0 else f"ошибка (код {rc})"

    # --- Итог ---
    _print("\n[pull] === Итог ===")
    _print(f"[pull] Аниме в списке: {len(entries)}")
    for stage in ("openings", "characters", "frames"):
        _print(f"[pull]   {stage}: {summary.get(stage, '—')}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        _print("\n[pull] Прервано пользователем.")
        raise SystemExit(130)
