#!/usr/bin/env python3
import argparse
from pathlib import Path
from typing import Any, Dict, List, Tuple

from metadata_io import load_openings_meta, save_json, utc_now_iso


def _slugify_ascii(value: str) -> str:
    import re

    lowered = (value or "").strip().lower()
    lowered = re.sub(r"[^a-z0-9]+", "-", lowered)
    lowered = re.sub(r"-{2,}", "-", lowered).strip("-")
    return lowered or "anime"


def _anime_record(mal_id: int, title_ru: str) -> Dict[str, Any]:
    anime_id = f"mal-{mal_id}"
    key = title_ru.strip() or f"MAL {mal_id}"
    slug = _slugify_ascii(f"mal-{mal_id}")
    return {
        "id": anime_id,
        "key": key,
        "slug": slug,
        "titleRu": key,
    }


def _build_question(entry: Dict[str, Any], anime_id: str) -> Dict[str, Any]:
    audio_url = str(entry.get("audio_url") or entry.get("video_url") or "")
    video_url = str(entry.get("video_url") or "")
    payload: Dict[str, Any] = {
        "id": str(entry.get("id") or ""),
        "correctAnimeId": anime_id,
        "audio": audio_url,
        "video": video_url,
        "durationSec": entry.get("duration_sec") or entry.get("audio_duration_sec"),
        "themeType": str(entry.get("theme_type") or ""),
        "themeName": str(entry.get("theme_name") or ""),
    }
    return payload


def _build_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Build opening mode dataset from openings metadata.")
    parser.add_argument(
        "--meta",
        default="public/openings/data/openings.meta.json",
        help="Path to openings metadata.",
    )
    parser.add_argument(
        "--output-root",
        default="public/openings/data",
        help="Output folder for anime.json and questions.json",
    )
    parser.add_argument(
        "--include-ru-pending",
        action="store_true",
        help="Include entries with unresolved ru title (fallback title).",
    )
    return parser.parse_args()


def main() -> None:
    args = _build_args()
    repo_root = Path.cwd().resolve()
    meta_path = (repo_root / args.meta).resolve()
    output_root = (repo_root / args.output_root).resolve()

    _, entries = load_openings_meta(meta_path)
    print("[openings:dataset] Start dataset build")
    print(f"[openings:dataset] Source entries: {len(entries)}")

    anime_by_mal_id: Dict[int, Dict[str, Any]] = {}
    questions: List[Dict[str, Any]] = []
    skipped = 0

    for index, entry in enumerate(entries, start=1):
        entry_id = str(entry.get("id") or "")
        mal_id = int(entry.get("mal_id") or 0)
        theme_type = str(entry.get("theme_type") or "").strip().upper()
        title = str(entry.get("title_ru") or entry.get("anime_name") or "").strip() or f"MAL {mal_id}"
        status = str(entry.get("status") or "")
        if status != "downloaded":
            skipped += 1
            print(
                f"[openings:dataset][{index}/{len(entries)}] skip id={entry_id or '-'} "
                f"MAL-{mal_id} {theme_type or 'UNKNOWN'} \"{title}\" status={status or 'empty'}"
            )
            continue
        media_url = str(entry.get("audio_url") or entry.get("video_url") or "").strip()
        if not media_url:
            skipped += 1
            print(
                f"[openings:dataset][{index}/{len(entries)}] skip id={entry_id or '-'} "
                f"MAL-{mal_id} {theme_type or 'UNKNOWN'} \"{title}\" no audio/video"
            )
            continue
        if not args.include_ru_pending and bool(entry.get("ru_pending")):
            skipped += 1
            print(
                f"[openings:dataset][{index}/{len(entries)}] skip id={entry_id or '-'} "
                f"MAL-{mal_id} {theme_type or 'UNKNOWN'} \"{title}\" ru_pending"
            )
            continue

        mal_id = int(entry.get("mal_id") or 0)
        if mal_id <= 0:
            skipped += 1
            print(f"[openings:dataset][{index}/{len(entries)}] skip id={entry_id or '-'} invalid mal_id")
            continue

        title_ru = str(entry.get("title_ru") or "").strip() or str(entry.get("anime_name") or "").strip()
        if not title_ru:
            title_ru = f"MAL {mal_id}"

        if mal_id not in anime_by_mal_id:
            anime_by_mal_id[mal_id] = _anime_record(mal_id=mal_id, title_ru=title_ru)
        anime_id = anime_by_mal_id[mal_id]["id"]

        question = _build_question(entry, anime_id=anime_id)
        if not question["id"] or not question["audio"]:
            skipped += 1
            print(f"[openings:dataset][{index}/{len(entries)}] skip malformed question id={entry_id or '-'}")
            continue
        questions.append(question)
        print(
            f"[openings:dataset][{index}/{len(entries)}] add id={question['id']} "
            f"MAL-{mal_id} {theme_type or 'UNKNOWN'} \"{title}\""
        )

    anime = sorted(anime_by_mal_id.values(), key=lambda item: str(item.get("titleRu") or ""))
    questions.sort(key=lambda item: str(item.get("id") or ""))

    output_root.mkdir(parents=True, exist_ok=True)
    anime_path = output_root / "anime.json"
    questions_path = output_root / "questions.json"
    summary_path = output_root / "dataset.summary.json"

    save_json(anime_path, anime)
    save_json(questions_path, questions)
    save_json(
        summary_path,
        {
            "generated_at": utc_now_iso(),
            "anime_count": len(anime),
            "questions_count": len(questions),
            "skipped_entries": skipped,
            "source_meta": str(meta_path),
            "include_ru_pending": bool(args.include_ru_pending),
        },
    )

    print(f"[openings:dataset] Anime: {len(anime)}")
    print(f"[openings:dataset] Questions: {len(questions)}")
    print(f"[openings:dataset] Skipped entries: {skipped}")
    print(f"[openings:dataset] Output: {anime_path}")
    print(f"[openings:dataset] Output: {questions_path}")


if __name__ == "__main__":
    main()
