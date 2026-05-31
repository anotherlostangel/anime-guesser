#!/usr/bin/env python3
"""Сборщик персонажей с Shikimori для режима «угадай по персонажу».

Что делает за один запуск:
    1. Читает список аниме из public/data/anime.json (тот же, что в frame-режиме).
    2. Для каждого аниме:
         a. Находит Shikimori ID (через /api/animes?search=).
         b. Получает /api/animes/{id} — берёт `aired_on` (для дедупа).
         c. Получает /api/animes/{id}/roles — список персонажей.
         d. Скачивает картинку каждого персонажа (image.original).
    3. Сохраняет meta-файл с прогрессом и финальный characters.meta.json.

Скрипт идемпотентен: имеет кеш resolved Shikimori ID и пропускает уже
скачанные картинки. Соблюдает Shikimori rate-limit (~5 rps) через
паузу между запросами.

Сборка финального датасета (дедуп, фильтры, нормализация имён) делается
отдельным скриптом `build_character_dataset.py`.

Пример:
    python scripts/characters/fetch_characters.py \\
        --titles public/data/anime.json \\
        --output public/characters
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional
from urllib.parse import quote_plus

# reuse того же HTTP-клиента, что и в openings-pipeline.
SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_DIR = SCRIPT_DIR.parent.parent
sys.path.insert(0, str(SCRIPT_DIR.parent))
from openings.http_client import download_binary, fetch_json  # type: ignore  # noqa: E402

SHIKIMORI_BASE = "https://shikimori.one"
USER_AGENT = "anime-frame-guesser/characters (lorxray)"
DEFAULT_HEADERS = {"User-Agent": USER_AGENT, "Accept": "application/json"}
REQUEST_PAUSE_SEC = 0.25  # ~4 rps, под лимит Shikimori (5 rps)
RETRY_ATTEMPTS = 5
TIMEOUT_SEC = 20


@dataclass
class AnimeTitle:
    slug: str
    title_ru: str


@dataclass
class ResolvedAnime:
    slug: str
    title_ru: str
    shikimori_id: int
    aired_on: Optional[str]  # ISO date, для сортировки


def _print(msg: str) -> None:
    print(msg, flush=True)


def load_titles(path: Path) -> List[AnimeTitle]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    titles: List[AnimeTitle] = []
    if not isinstance(raw, list):
        raise SystemExit(f"{path}: expected JSON array, got {type(raw).__name__}")
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        slug = str(entry.get("slug") or entry.get("id") or "").strip()
        title_ru = str(entry.get("titleRu") or entry.get("key") or slug).strip()
        if slug:
            titles.append(AnimeTitle(slug=slug, title_ru=title_ru))
    return titles


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def shikimori_search(name: str) -> Optional[Dict[str, Any]]:
    """Берём первый кандидат из /api/animes?search=..."""
    url = f"{SHIKIMORI_BASE}/api/animes?search={quote_plus(name)}&limit=1"
    result = fetch_json(url, DEFAULT_HEADERS, TIMEOUT_SEC, RETRY_ATTEMPTS)
    time.sleep(REQUEST_PAUSE_SEC)
    if not isinstance(result, list) or not result:
        return None
    first = result[0]
    return first if isinstance(first, dict) else None


def shikimori_anime_full(anime_id: int) -> Optional[Dict[str, Any]]:
    url = f"{SHIKIMORI_BASE}/api/animes/{anime_id}"
    data = fetch_json(url, DEFAULT_HEADERS, TIMEOUT_SEC, RETRY_ATTEMPTS)
    time.sleep(REQUEST_PAUSE_SEC)
    return data if isinstance(data, dict) else None


def shikimori_anime_roles(anime_id: int) -> List[Dict[str, Any]]:
    url = f"{SHIKIMORI_BASE}/api/animes/{anime_id}/roles"
    data = fetch_json(url, DEFAULT_HEADERS, TIMEOUT_SEC, RETRY_ATTEMPTS)
    time.sleep(REQUEST_PAUSE_SEC)
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict)]


def resolve_anime_ids(
    titles: Iterable[AnimeTitle],
    cache_path: Path,
) -> Dict[str, ResolvedAnime]:
    """Кешируется в .cache/resolved_anime.json — повторный запуск не дёргает search."""
    cache: Dict[str, Dict[str, Any]] = load_json(cache_path, {})
    resolved: Dict[str, ResolvedAnime] = {}
    total = len(list(titles))
    titles_list = list(titles)
    for idx, title in enumerate(titles_list, 1):
        cached = cache.get(title.slug)
        if cached and isinstance(cached, dict) and cached.get("shikimori_id"):
            resolved[title.slug] = ResolvedAnime(
                slug=title.slug,
                title_ru=title.title_ru,
                shikimori_id=int(cached["shikimori_id"]),
                aired_on=cached.get("aired_on"),
            )
            continue

        if cached and isinstance(cached, dict) and cached.get("not_found"):
            continue

        _print(f"[search] {idx}/{total} {title.title_ru!r}")
        candidate = shikimori_search(title.title_ru)
        if not candidate or not candidate.get("id"):
            cache[title.slug] = {"not_found": True}
            save_json(cache_path, cache)
            continue

        shikimori_id = int(candidate["id"])
        full = shikimori_anime_full(shikimori_id) or {}
        aired_on = full.get("aired_on") if isinstance(full, dict) else None
        cache[title.slug] = {
            "shikimori_id": shikimori_id,
            "name": candidate.get("name"),
            "russian": candidate.get("russian"),
            "aired_on": aired_on,
        }
        save_json(cache_path, cache)
        resolved[title.slug] = ResolvedAnime(
            slug=title.slug,
            title_ru=title.title_ru,
            shikimori_id=shikimori_id,
            aired_on=aired_on,
        )
    return resolved


def resolve_from_mal_ids(
    items: List[Dict[str, Any]],
    cache_path: Path,
) -> Dict[str, ResolvedAnime]:
    """Прямой режим: Shikimori ID == MAL ID, без shikimori_search.

    items: [{"mal_id": int, "title": str}, ...]. Ключ resolved — str(mal_id).
    `russian` и `aired_on` берём из /api/animes/{id} (кэшируется в
    resolved_anime.json), поэтому повторные запуски не дёргают сеть.
    """
    cache: Dict[str, Dict[str, Any]] = load_json(cache_path, {})
    resolved: Dict[str, ResolvedAnime] = {}
    total = len(items)
    for idx, item in enumerate(items, 1):
        if not isinstance(item, dict):
            continue
        try:
            mal_id = int(item.get("mal_id") or 0)
        except Exception:
            mal_id = 0
        if mal_id <= 0:
            continue
        fallback_title = str(item.get("title") or "").strip() or str(mal_id)
        slug = str(mal_id)

        cached = cache.get(slug)
        if cached and isinstance(cached, dict) and cached.get("shikimori_id"):
            title_ru = str(cached.get("russian") or "").strip() or fallback_title
            resolved[slug] = ResolvedAnime(
                slug=slug,
                title_ru=title_ru,
                shikimori_id=int(cached["shikimori_id"]),
                aired_on=cached.get("aired_on"),
            )
            continue

        _print(f"[full]   {idx}/{total} mal_id={mal_id} {fallback_title!r}")
        full = shikimori_anime_full(mal_id) or {}
        russian = str(full.get("russian") or "").strip() if isinstance(full, dict) else ""
        aired_on = full.get("aired_on") if isinstance(full, dict) else None
        title_ru = russian or fallback_title
        cache[slug] = {
            "shikimori_id": mal_id,
            "name": full.get("name") if isinstance(full, dict) else None,
            "russian": russian or None,
            "aired_on": aired_on,
        }
        save_json(cache_path, cache)
        resolved[slug] = ResolvedAnime(
            slug=slug,
            title_ru=title_ru,
            shikimori_id=mal_id,
            aired_on=aired_on,
        )
    return resolved


def fetch_all_roles(
    resolved: Dict[str, ResolvedAnime],
    cache_dir: Path,
) -> Dict[str, List[Dict[str, Any]]]:
    """Возвращает {slug: [character_role, ...]}."""
    roles_by_slug: Dict[str, List[Dict[str, Any]]] = {}
    cache_dir.mkdir(parents=True, exist_ok=True)
    total = len(resolved)
    for idx, (slug, info) in enumerate(resolved.items(), 1):
        cache_file = cache_dir / f"{info.shikimori_id}.json"
        if cache_file.exists():
            try:
                roles_by_slug[slug] = json.loads(cache_file.read_text(encoding="utf-8"))
                continue
            except Exception:
                pass
        _print(f"[roles]  {idx}/{total} {slug}  (shikimori_id={info.shikimori_id})")
        roles = shikimori_anime_roles(info.shikimori_id)
        cache_file.write_text(json.dumps(roles, ensure_ascii=False), encoding="utf-8")
        roles_by_slug[slug] = roles
    return roles_by_slug


def download_character_images(
    roles_by_slug: Dict[str, List[Dict[str, Any]]],
    images_dir: Path,
) -> Dict[int, str]:
    """Скачивает картинки персонажей. Возвращает {character_id: relative_path}."""
    images_dir.mkdir(parents=True, exist_ok=True)
    relative_paths: Dict[int, str] = {}
    seen: set[int] = set()

    # Собираем уникальных персонажей.
    unique: Dict[int, Dict[str, Any]] = {}
    for slug, roles in roles_by_slug.items():
        for role in roles:
            character = role.get("character") if isinstance(role, dict) else None
            if not isinstance(character, dict):
                continue
            char_id = character.get("id")
            if not isinstance(char_id, int):
                continue
            if char_id in unique:
                continue
            unique[char_id] = character

    total = len(unique)
    for idx, (char_id, character) in enumerate(unique.items(), 1):
        if char_id in seen:
            continue
        seen.add(char_id)
        image = character.get("image") if isinstance(character, dict) else None
        if not isinstance(image, dict):
            continue
        original = image.get("original") or image.get("preview") or image.get("x96")
        if not original or not isinstance(original, str):
            continue
        # Shikimori для персонажей без своей картинки отдаёт глобальный
        # placeholder (`/assets/globals/missing_*.jpg`). Пропускаем такие.
        if "/assets/globals/missing" in original or "/missing_" in original.lower():
            continue
        # Shikimori отдаёт URL вроде "/system/characters/original/12345.jpg" — нужен base URL,
        # либо абсолютный URL для CDN. Делаем абсолютным.
        if original.startswith("/"):
            url = f"{SHIKIMORI_BASE}{original}"
        else:
            url = original

        ext = Path(url.split("?")[0]).suffix.lower() or ".jpg"
        if ext not in (".jpg", ".jpeg", ".png", ".webp"):
            ext = ".jpg"
        out_path = images_dir / f"{char_id}{ext}"
        rel = out_path.relative_to(images_dir.parent).as_posix()

        if out_path.exists() and out_path.stat().st_size > 0:
            relative_paths[char_id] = rel
            continue

        try:
            _print(f"[image]  {idx}/{total} char_id={char_id} → {rel}")
            download_binary(url, out_path, DEFAULT_HEADERS, TIMEOUT_SEC, RETRY_ATTEMPTS)
            relative_paths[char_id] = rel
            time.sleep(REQUEST_PAUSE_SEC)
        except Exception as error:
            _print(f"[image]  FAIL char_id={char_id}: {error}")
    return relative_paths


def assemble_meta(
    resolved: Dict[str, ResolvedAnime],
    roles_by_slug: Dict[str, List[Dict[str, Any]]],
    image_paths: Dict[int, str],
) -> List[Dict[str, Any]]:
    """Готовит meta-список аниме с их персонажами (без дедупа — это делает build_*)."""
    meta: List[Dict[str, Any]] = []
    for slug, roles in roles_by_slug.items():
        info = resolved.get(slug)
        if not info:
            continue
        characters: List[Dict[str, Any]] = []
        for position, role in enumerate(roles):
            character = role.get("character") if isinstance(role, dict) else None
            if not isinstance(character, dict):
                continue
            char_id = character.get("id")
            if not isinstance(char_id, int):
                continue
            characters.append({
                "characterId": char_id,
                "name": character.get("name"),
                "russian": character.get("russian"),
                "image": image_paths.get(char_id),
                "position": position,
                "roles": role.get("roles") if isinstance(role.get("roles"), list) else [],
            })
        meta.append({
            "slug": slug,
            "titleRu": info.title_ru,
            "shikimoriId": info.shikimori_id,
            "airedOn": info.aired_on,
            "characters": characters,
        })
    return meta


def merge_meta_by_shikimori_id(
    existing: Any,
    new_entries: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Объединяет существующую мету с новой по shikimoriId (новые перекрывают).

    Нужно для «докачки»: режим --from-list обрабатывает только часть аниме, и без
    мёржа сохранение затёрло бы уже накопленные тайтлы. Записи без валидного
    shikimoriId сохраняются как есть (порядок: сначала старые, потом новые).
    """
    merged: List[Dict[str, Any]] = []
    index_by_id: Dict[int, int] = {}  # shikimoriId -> позиция в merged

    def shiki_id(entry: Dict[str, Any]) -> int:
        try:
            return int(entry.get("shikimoriId") or 0)
        except Exception:
            return 0

    for entry in existing if isinstance(existing, list) else []:
        if not isinstance(entry, dict):
            continue
        sid = shiki_id(entry)
        if sid > 0:
            index_by_id[sid] = len(merged)
        merged.append(entry)

    for entry in new_entries:
        sid = shiki_id(entry)
        if sid > 0 and sid in index_by_id:
            merged[index_by_id[sid]] = entry
        else:
            if sid > 0:
                index_by_id[sid] = len(merged)
            merged.append(entry)

    return merged


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch characters from Shikimori.")
    parser.add_argument("--titles", default="public/data/anime.json")
    parser.add_argument("--from-list", default="",
                        help="JSON-файл [{mal_id,title},...]: брать аниме напрямую "
                             "по MAL id (Shikimori id == MAL id, без поиска по названию).")
    parser.add_argument("--output", default="public/characters")
    parser.add_argument("--limit-anime", type=int, default=0,
                        help="Debug: process only first N titles (0 = all)")
    args = parser.parse_args()

    titles_path = (ROOT_DIR / args.titles).resolve()
    output_dir = (ROOT_DIR / args.output).resolve()
    images_dir = output_dir / "images"
    cache_dir = output_dir / ".cache"
    roles_cache_dir = cache_dir / "roles"
    data_dir = output_dir / "data"

    if args.from_list:
        list_path = Path(args.from_list)
        if not list_path.is_absolute():
            list_path = (ROOT_DIR / list_path).resolve()
        items = load_json(list_path, [])
        if not isinstance(items, list):
            raise SystemExit(f"{list_path}: expected JSON array [{{mal_id,title}}, ...]")
        if args.limit_anime > 0:
            items = items[: args.limit_anime]
        _print(f"Loaded {len(items)} MAL ids from {list_path}")
        resolved = resolve_from_mal_ids(items, cache_dir / "resolved_anime.json")
        _print(f"Resolved {len(resolved)}/{len(items)} animes (direct MAL id)")
    else:
        titles = load_titles(titles_path)
        if args.limit_anime > 0:
            titles = titles[: args.limit_anime]
        _print(f"Loaded {len(titles)} titles from {titles_path}")

        resolved = resolve_anime_ids(titles, cache_dir / "resolved_anime.json")
        _print(f"Resolved {len(resolved)}/{len(titles)} Shikimori IDs")

    roles_by_slug = fetch_all_roles(resolved, roles_cache_dir)
    _print(f"Fetched roles for {len(roles_by_slug)} animes")

    image_paths = download_character_images(roles_by_slug, images_dir)
    _print(f"Total characters with images: {len(image_paths)}")

    meta = assemble_meta(resolved, roles_by_slug, image_paths)
    meta_path = data_dir / "characters.meta.json"
    if args.from_list:
        # Докачка: не затираем накопленную мету, а мёржим по shikimoriId.
        existing = load_json(meta_path, [])
        before = len(existing) if isinstance(existing, list) else 0
        meta = merge_meta_by_shikimori_id(existing, meta)
        _print(f"Merged meta: {before} existing + {len(resolved)} processed → {len(meta)} total")
    save_json(meta_path, meta)
    _print(f"Wrote {meta_path}")


if __name__ == "__main__":
    main()
