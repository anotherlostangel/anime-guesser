#!/usr/bin/env python3
"""Из characters.meta.json собирает финальный dataset для frontend/backend.

Логика:
    1. Скип персонажей без картинки.
    2. Имя: russian → name (fallback). Без имени — скип.
    3. Дедупликация по characterId: оставить персонажа в самом раннем
       по airedOn аниме (если дат нет — берётся первое попавшееся).
    4. Сортируем характеры внутри аниме по их Shikimori-position (как пришло).

Output:
    public/characters/data/anime.json
        [{ id, slug, titleRu }, ...]
    public/characters/data/questions.json
        Компактный JSON:
        {
          format: "compact-v1",
          anime: [...],
          questions: [[charId, animeIdx, position, name, image], ...]
        }
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set


SCRIPT_DIR = Path(__file__).resolve().parent
ROOT_DIR = SCRIPT_DIR.parent.parent


def _print(msg: str) -> None:
    print(msg, flush=True)


def load_meta(path: Path) -> List[Dict[str, Any]]:
    return json.loads(path.read_text(encoding="utf-8"))


def normalize_name(character: Dict[str, Any]) -> Optional[str]:
    russian = (character.get("russian") or "").strip()
    if russian:
        return russian
    name = (character.get("name") or "").strip()
    if name:
        return name
    return None


def aired_sort_key(anime: Dict[str, Any]) -> tuple:
    # ISO date like "1998-04-03"; пустое → в конец.
    raw = (anime.get("airedOn") or "").strip()
    return (0 if raw else 1, raw, anime.get("slug") or "")


# Простая транслитерация для строкового id (latin only safety).
_SLUG_RE = re.compile(r"[^a-z0-9-]+")


def slug_id(value: str) -> str:
    lowered = (value or "").strip().lower()
    return _SLUG_RE.sub("-", lowered).strip("-") or "x"


def find_placeholder_hashes(
    meta: List[Dict[str, Any]],
    images_root: Path,
    duplicate_threshold: int = 30,
) -> Set[str]:
    """Если у файлов одна и та же sha1 встречается >= threshold раз —
    это почти наверняка placeholder («missing image» с Shikimori).
    Возвращает множество таких хэшей.
    """
    if not images_root.exists():
        return set()
    sha_counts: Dict[str, int] = {}
    for anime in meta:
        for character in anime.get("characters") or []:
            image = character.get("image")
            if not isinstance(image, str) or not image:
                continue
            file_path = images_root.parent / image
            if not file_path.exists():
                continue
            try:
                data = file_path.read_bytes()
            except Exception:
                continue
            digest = hashlib.sha1(data).hexdigest()
            sha_counts[digest] = sha_counts.get(digest, 0) + 1
    placeholder = {h for h, n in sha_counts.items() if n >= duplicate_threshold}
    return placeholder


def file_hash(path: Path) -> Optional[str]:
    try:
        return hashlib.sha1(path.read_bytes()).hexdigest()
    except Exception:
        return None


def build_dataset(
    meta: List[Dict[str, Any]],
    images_root: Path,
    placeholder_hashes: Set[str],
) -> Dict[str, Any]:
    # Хронологический порядок аниме для дедупа.
    anime_sorted = sorted(meta, key=aired_sort_key)

    # Сначала собираем глобальную таблицу анимэ (id, slug, titleRu)
    anime_index: Dict[str, int] = {}
    anime_list: List[Dict[str, str]] = []
    for anime in anime_sorted:
        slug = anime.get("slug")
        if not isinstance(slug, str) or not slug:
            continue
        anime_index[slug] = len(anime_list)
        anime_list.append({
            "id": slug,
            "slug": slug,
            "titleRu": anime.get("titleRu") or slug,
        })

    # Дедуп: в каком аниме впервые встретился характер.
    questions: List[List[Any]] = []
    char_seen: Dict[int, str] = {}  # characterId → slug первого аниме
    stats_skipped_no_image = 0
    stats_skipped_no_name = 0
    stats_dedup = 0
    stats_placeholder = 0

    for anime in anime_sorted:
        slug = anime.get("slug")
        if not isinstance(slug, str) or slug not in anime_index:
            continue
        anime_idx = anime_index[slug]

        for character in anime.get("characters") or []:
            char_id = character.get("characterId")
            if not isinstance(char_id, int):
                continue
            image = character.get("image")
            if not isinstance(image, str) or not image:
                stats_skipped_no_image += 1
                continue
            if placeholder_hashes:
                file_path = images_root.parent / image
                if file_hash(file_path) in placeholder_hashes:
                    stats_placeholder += 1
                    continue
            name = normalize_name(character)
            if not name:
                stats_skipped_no_name += 1
                continue
            if char_id in char_seen:
                stats_dedup += 1
                continue
            char_seen[char_id] = slug

            position = character.get("position")
            if not isinstance(position, int) or position < 0:
                position = 0

            # questionId: стабильный, чтобы кэш ETag/SW работал.
            qid = f"ch_{char_id}"
            questions.append([qid, anime_idx, position, name, image])

    _print(
        f"build: animes={len(anime_list)} questions={len(questions)} "
        f"skipped_no_image={stats_skipped_no_image} skipped_no_name={stats_skipped_no_name} "
        f"dedup={stats_dedup} placeholder={stats_placeholder}"
    )

    return {
        "anime": anime_list,
        "questions": questions,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Build character dataset.")
    parser.add_argument("--input", default="public/characters/data/characters.meta.json")
    parser.add_argument("--output-dir", default="public/characters/data")
    parser.add_argument("--images-root", default="public/characters/images")
    parser.add_argument(
        "--placeholder-threshold", type=int, default=30,
        help="Файлы с одинаковым sha1, встречающиеся не реже N раз, считаются placeholder.",
    )
    args = parser.parse_args()

    in_path = (ROOT_DIR / args.input).resolve()
    out_dir = (ROOT_DIR / args.output_dir).resolve()
    images_root = (ROOT_DIR / args.images_root).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    meta = load_meta(in_path)
    _print(f"Loaded {len(meta)} animes from {in_path}")

    placeholder_hashes = find_placeholder_hashes(meta, images_root, args.placeholder_threshold)
    if placeholder_hashes:
        _print(f"Detected {len(placeholder_hashes)} placeholder hash(es), will be filtered out")

    built = build_dataset(meta, images_root, placeholder_hashes)

    (out_dir / "anime.json").write_text(
        json.dumps(built["anime"], ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    # Компактный формат для /api/characters (тот же что используем для /api/dataset).
    compact = {
        "format": "compact-v1",
        "anime": built["anime"],
        "questions": built["questions"],
    }
    (out_dir / "questions.json").write_text(
        json.dumps(compact, ensure_ascii=False),
        encoding="utf-8",
    )

    _print(f"Wrote {out_dir / 'anime.json'} and {out_dir / 'questions.json'}")


if __name__ == "__main__":
    main()
