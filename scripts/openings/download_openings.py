#!/usr/bin/env python3
import argparse
import hashlib
import os
import re
import shutil
import subprocess
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from cache_store import JsonCache
from metadata_io import load_json, load_openings_meta, save_json, utc_now_iso
from ru_title_resolver import RuTitleResolver, load_title_overrides
from themes_moe_client import (
    ThemesMoeClient,
    ThemeCandidate,
    collect_theme_candidates,
    enrich_anime_with_mirrors,
    filter_anime_by_watch_status,
    merge_users_intersection,
    merge_users_ordered_union,
    merge_users_weighted,
    parse_mal_ids_input,
    parse_mal_usernames_input,
    parse_theme_types,
    parse_user_weights,
    parse_watch_statuses,
)
from visual_clean import apply_visual_clean

VIDEO_EXTENSIONS = {".webm", ".mp4", ".mkv"}
_FFPROBE_WARNING_SHOWN = False


def _slugify_ascii(value: str) -> str:
    lowered = (value or "").strip().lower()
    lowered = re.sub(r"[^a-z0-9]+", "-", lowered)
    lowered = re.sub(r"-{2,}", "-", lowered).strip("-")
    return lowered or "item"


def _sanitize_path_component(value: str) -> str:
    text = (value or "").strip()
    text = re.sub(r'[<>:"/\\|?*\x00-\x1F]', "_", text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    return text or "Unknown"


def _short_url(url: str, max_len: int = 96) -> str:
    value = (url or "").strip()
    if len(value) <= max_len:
        return value
    return value[: max_len - 3] + "..."


def _infer_extension(url: str) -> str:
    try:
        path = urllib.parse.urlparse(url).path
        ext = Path(path).suffix.lower()
    except Exception:
        ext = ""
    return ext if ext in VIDEO_EXTENSIONS else ".webm"


def _to_public_url(file_path: Path) -> str:
    resolved = file_path.resolve()
    parts = list(resolved.parts)
    lowered = [part.lower() for part in parts]
    if "public" in lowered:
        index = lowered.index("public")
        relative = Path(*parts[index + 1 :])
        return "/" + relative.as_posix()
    return "/" + resolved.name


def _to_repo_relative(path: Path, repo_root: Path) -> str:
    try:
        return str(path.resolve().relative_to(repo_root.resolve())).replace("\\", "/")
    except Exception:
        return str(path.resolve()).replace("\\", "/")


def _download_file(url: str, destination: Path, timeout_seconds: int, retry_attempts: int) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    headers = {
        "User-Agent": "anime-frame-guesser/openings-script",
    }
    last_error: Optional[Exception] = None
    for attempt in range(retry_attempts):
        temp_file = destination.with_suffix(destination.suffix + ".part")
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout_seconds) as response:
                with temp_file.open("wb") as file:
                    shutil.copyfileobj(response, file)
            if temp_file.stat().st_size <= 0:
                raise RuntimeError("Downloaded file is empty.")
            os.replace(temp_file, destination)
            return
        except Exception as error:
            last_error = error
            if temp_file.exists():
                temp_file.unlink(missing_ok=True)
    raise RuntimeError(f"Download failed: {last_error}")


def _probe_duration_seconds(file_path: Path) -> Optional[float]:
    global _FFPROBE_WARNING_SHOWN
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(file_path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    except FileNotFoundError:
        if not _FFPROBE_WARNING_SHOWN:
            print("[openings] ffprobe not found in PATH, duration_sec will be empty.")
            _FFPROBE_WARNING_SHOWN = True
        return None
    if proc.returncode != 0:
        return None
    try:
        duration = float((proc.stdout or "").strip())
    except Exception:
        return None
    if duration <= 0:
        return None
    return round(duration, 3)


def _candidate_sort_key(candidate: ThemeCandidate) -> Tuple[int, str, str]:
    return (candidate.mal_id, candidate.theme_type.upper(), candidate.theme_name.lower())


def _pick_primary_links(candidates: List[ThemeCandidate]) -> List[Dict[str, Any]]:
    picked: List[Dict[str, Any]] = []
    used_links: Set[str] = set()
    for candidate in sorted(candidates, key=_candidate_sort_key):
        chosen: Optional[str] = None
        for link in candidate.links:
            if link not in used_links:
                chosen = link
                break
        if not chosen:
            continue
        used_links.add(chosen)
        fallback = [link for link in candidate.links if link != chosen]
        picked.append(
            {
                "mal_id": candidate.mal_id,
                "anime_name": candidate.anime_name,
                "watch_status": candidate.watch_status,
                "theme_type": candidate.theme_type,
                "theme_name": candidate.theme_name,
                "source_url": chosen,
                "fallback_urls": fallback,
            }
        )
    return picked


def _stable_entry_id(mal_id: int, theme_type: str, source_url: str) -> str:
    theme_slug = _slugify_ascii(theme_type)
    link_hash = hashlib.sha1(source_url.encode("utf-8")).hexdigest()[:10]
    return f"mal-{mal_id}-{theme_slug}-{link_hash}"


def _merge_users(
    merge_mode: str,
    users: List[str],
    anime_by_user: Dict[str, List[Dict[str, Any]]],
    user_weights: Dict[str, float],
) -> List[Dict[str, Any]]:
    anime_lists = [anime_by_user.get(user, []) for user in users]
    if merge_mode == "intersection":
        return merge_users_intersection(anime_lists)
    if merge_mode == "weighted":
        return merge_users_weighted(users, anime_by_user, user_weights)
    return merge_users_ordered_union(anime_lists)


def _append_explicit_ids(
    merged: List[Dict[str, Any]],
    explicit: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    seen: Set[int] = set()
    output: List[Dict[str, Any]] = []
    for anime in merged:
        mal_id = int(anime.get("malID") or 0)
        if mal_id > 0 and mal_id not in seen:
            seen.add(mal_id)
            output.append(anime)
    for anime in explicit:
        mal_id = int(anime.get("malID") or 0)
        if mal_id > 0 and mal_id not in seen:
            seen.add(mal_id)
            output.append(anime)
    return output


def _resolve_anime_folder_name(title_ru: str, anime_name: str, mal_id: int) -> str:
    preferred = (title_ru or "").strip()
    fallback = (anime_name or "").strip() or f"MAL {mal_id}"
    return _sanitize_path_component(preferred or fallback)


def _collect_anime_from_ids(client: ThemesMoeClient, mal_ids: List[int]) -> List[Dict[str, Any]]:
    result: List[Dict[str, Any]] = []
    for mal_id in mal_ids:
        anime_list = client.fetch_themes_by_mal_id(mal_id)
        if not anime_list:
            continue
        exact = None
        for anime in anime_list:
            if isinstance(anime, dict) and int(anime.get("malID") or 0) == mal_id:
                exact = anime
                break
        if exact is None:
            first = anime_list[0]
            if isinstance(first, dict):
                exact = first
        if exact:
            result.append(exact)
    return result


def _build_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Download opening videos from themes.moe by MAL users/IDs with filters."
    )
    parser.add_argument("--mal-users", default="", help="MAL usernames list.")
    parser.add_argument("--mal-ids", default="", help="MAL IDs list.")
    parser.add_argument(
        "--merge-mode",
        default="ordered_union",
        choices=["ordered_union", "intersection", "weighted"],
        help="How to merge multiple MAL users.",
    )
    parser.add_argument(
        "--user-weights",
        default="",
        help="Weights for weighted merge mode. Format: user1:2,user2:1",
    )
    parser.add_argument(
        "--watch-statuses",
        default="watching,completed,on_hold,dropped,plan_to_watch",
        help="Watch status filter for MAL users.",
    )
    parser.add_argument(
        "--theme-types",
        default="op",
        help="Comma separated types: op,ed",
    )
    parser.add_argument(
        "--hard-duplicate-filter",
        action="store_true",
        help="Remove themes.moe V2+ variants similarly to tierlist hard filter.",
    )
    parser.add_argument("--api-base", default="https://themes.moe/api")
    parser.add_argument("--timeout", type=int, default=12)
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--force", action="store_true", help="Redownload existing entries.")
    parser.add_argument(
        "--cache-file",
        default="scripts/openings/.cache/openings-cache.json",
        help="Local cache path.",
    )
    parser.add_argument("--cache-ttl-hours", type=int, default=24)
    parser.add_argument(
        "--progress-file",
        default="public/openings/data/download.progress.json",
        help="Progress checkpoint file for resumable downloads.",
    )
    parser.add_argument(
        "--out-root",
        default="public/openings",
        help="Output root folder. Should be inside public/ for in-app usage.",
    )
    parser.add_argument(
        "--title-overrides",
        default="scripts/openings/manual_overrides.json",
        help="Manual ru title overrides by MAL ID.",
    )
    parser.add_argument(
        "--shikimori-base",
        default="https://shikimori.one",
        help="Shikimori base URL for ru title resolution.",
    )
    parser.add_argument(
        "--visual-clean-mode",
        default="none",
        choices=["none", "sub_mask", "safe_crop", "auto"],
        help="Optional visual clean mode to hide subtitles/logos.",
    )
    parser.add_argument(
        "--keep-original-video",
        action="store_true",
        help="Keep downloaded original file when visual clean is enabled.",
    )
    return parser.parse_args()


def main() -> None:
    args = _build_args()
    repo_root = Path.cwd().resolve()
    cache_path = (repo_root / args.cache_file).resolve()
    cache = JsonCache(cache_path, default_ttl_seconds=max(0, args.cache_ttl_hours) * 3600)

    client = ThemesMoeClient(
        api_base=args.api_base,
        timeout_seconds=args.timeout,
        retry_attempts=args.retries,
        cache=cache,
    )

    parsed_users = parse_mal_usernames_input(args.mal_users)
    parsed_ids = parse_mal_ids_input(args.mal_ids)
    theme_types = parse_theme_types(args.theme_types)
    watch_statuses = parse_watch_statuses(args.watch_statuses)
    user_weights = parse_user_weights(args.user_weights)

    anime_by_user: Dict[str, List[Dict[str, Any]]] = {}
    for username in parsed_users.usernames:
        fetched = client.fetch_themes_by_username(username)
        anime_by_user[username] = filter_anime_by_watch_status(fetched, watch_statuses)

    merged_from_users = _merge_users(
        merge_mode=args.merge_mode,
        users=parsed_users.usernames,
        anime_by_user=anime_by_user,
        user_weights=user_weights,
    )
    explicit_from_ids = _collect_anime_from_ids(client, parsed_ids.ids)
    merged_anime = _append_explicit_ids(merged_from_users, explicit_from_ids)

    if args.limit and args.limit > 0:
        merged_anime = merged_anime[: args.limit]

    theme_candidates: List[ThemeCandidate] = []
    for anime in merged_anime:
        enriched = enrich_anime_with_mirrors(client, anime, theme_types)
        theme_candidates.extend(
            collect_theme_candidates(
                enriched,
                allowed_theme_types=theme_types,
                hard_duplicate_filter=args.hard_duplicate_filter,
            )
        )

    prepared_items = _pick_primary_links(theme_candidates)

    print("[openings] Start download pipeline")
    print(f"[openings] MAL users: {len(parsed_users.usernames)}, MAL ids: {len(parsed_ids.ids)}")
    print(
        f"[openings] Merge mode: {args.merge_mode}, theme types: {sorted(theme_types)}, "
        f"watch statuses: {sorted(watch_statuses)}"
    )
    print(f"[openings] Anime in pool: {len(merged_anime)}")
    print(f"[openings] Prepared themes: {len(prepared_items)}")

    out_root = (repo_root / args.out_root).resolve()
    videos_root = out_root / "videos"
    data_root = out_root / "data"
    meta_path = data_root / "openings.meta.json"
    progress_path = (repo_root / args.progress_file).resolve()
    unresolved_path = data_root / "unresolved_ru_titles.json"
    overrides_path = (repo_root / args.title_overrides).resolve()

    previous_progress_raw = load_json(progress_path, default={}) if not args.force else {}
    previous_progress: Dict[str, Any] = (
        previous_progress_raw if isinstance(previous_progress_raw, dict) else {}
    )

    overrides = load_title_overrides(overrides_path)
    title_resolver = RuTitleResolver(
        cache=cache,
        overrides=overrides,
        shikimori_base=args.shikimori_base,
        timeout_seconds=args.timeout,
        retry_attempts=args.retries,
    )

    prepared_entry_ids: List[str] = []
    for item in prepared_items:
        mal_id = int(item["mal_id"])
        theme_type = str(item.get("theme_type") or "").strip() or "OP"
        source_url = str(item.get("source_url") or "").strip()
        prepared_entry_ids.append(_stable_entry_id(mal_id, theme_type, source_url))
    active_entry_ids: Set[str] = set(prepared_entry_ids)

    resume_index = 0
    resume_last_entry_id = str(previous_progress.get("last_entry_id") or "").strip()
    if resume_last_entry_id:
        try:
            resume_index = prepared_entry_ids.index(resume_last_entry_id) + 1
        except ValueError:
            resume_index = 0

    previous_header, previous_entries = load_openings_meta(meta_path)
    previous_by_id = {str(item.get("id")): item for item in previous_entries if item.get("id")}

    # Keep previous metadata entries for targeted updates.
    entry_map: Dict[str, Dict[str, Any]] = {
        entry_id: dict(value)
        for entry_id, value in previous_by_id.items()
    }
    unresolved_titles_by_mal: Dict[int, Dict[str, Any]] = {}
    for value in entry_map.values():
        mal_id = int(value.get("mal_id") or 0)
        if mal_id <= 0 or not bool(value.get("ru_pending")):
            continue
        anime_name = str(value.get("anime_name") or f"MAL {mal_id}").strip() or f"MAL {mal_id}"
        fallback_title = str(value.get("title_ru") or anime_name).strip() or anime_name
        unresolved_titles_by_mal[mal_id] = {
            "mal_id": mal_id,
            "anime_name": anime_name,
            "fallback_title": fallback_title,
        }

    downloaded_count = 0
    skipped_count = 0
    failed_count = 0
    processed_count = 0
    total_count = len(prepared_items)

    if resume_index > 0 and int(previous_progress.get("total_items") or 0) == total_count:
        downloaded_count = max(0, int(previous_progress.get("downloaded") or 0))
        skipped_count = max(0, int(previous_progress.get("skipped") or 0))
        failed_count = max(0, int(previous_progress.get("failed") or 0))
        processed_count = max(0, int(previous_progress.get("processed_items") or 0))
        processed_count = min(total_count, max(processed_count, resume_index))
        print(
            f"[openings] Resume from progress: {resume_index}/{total_count} "
            f"(last_entry_id={resume_last_entry_id})"
        )
    elif resume_last_entry_id and resume_index == 0:
        print("[openings] Progress file exists, but last_entry_id not found in current selection. Full pass.")

    def mark_processed() -> None:
        nonlocal processed_count
        processed_count = min(total_count, processed_count + 1)

    def build_header() -> Dict[str, Any]:
        header = {
            "generated_at": utc_now_iso(),
            "tool": "download_openings.py",
            "api_base": args.api_base,
            "merge_mode": args.merge_mode,
            "theme_types": sorted(theme_types),
            "watch_statuses": sorted(watch_statuses),
            "hard_duplicate_filter": bool(args.hard_duplicate_filter),
            "visual_clean_mode": args.visual_clean_mode,
            "invalid_users": parsed_users.invalid_tokens,
            "invalid_ids": parsed_ids.invalid_tokens,
            "duplicate_users": parsed_users.duplicate_count,
            "duplicate_ids": parsed_ids.duplicate_count,
            "summary": {
                "anime_in_pool": len(merged_anime),
                "themes_prepared": len(prepared_items),
                "processed": processed_count,
                "remaining": max(0, total_count - processed_count),
                "downloaded": downloaded_count,
                "skipped": skipped_count,
                "failed": failed_count,
            },
        }
        if previous_header:
            header["previous_generated_at"] = previous_header.get("generated_at")
        return header

    def write_checkpoint(last_entry_id: Optional[str] = None) -> None:
        entries = sorted(
            entry_map.values(),
            key=lambda entry: (
                str(entry.get("title_ru") or ""),
                int(entry.get("mal_id") or 0),
                str(entry.get("theme_type") or ""),
                str(entry.get("id") or ""),
            ),
        )
        save_json(meta_path, {"entries": entries, **build_header()})
        unresolved_items = sorted(
            unresolved_titles_by_mal.values(),
            key=lambda value: int(value.get("mal_id") or 0),
        )
        save_json(
            unresolved_path,
            {
                "generated_at": utc_now_iso(),
                "count": len(unresolved_items),
                "items": unresolved_items,
            },
        )
        progress_items: Dict[str, Dict[str, Any]] = {}
        for entry_id in sorted(active_entry_ids):
            entry = entry_map.get(entry_id)
            if not entry:
                continue
            progress_items[entry_id] = {
                "status": str(entry.get("status") or ""),
                "updated_at": str(entry.get("updated_at") or ""),
                "video_rel_path": str(entry.get("video_rel_path") or ""),
                "error": str(entry.get("error") or ""),
            }
        save_json(
            progress_path,
            {
                "updated_at": utc_now_iso(),
                "total_items": total_count,
                "processed_items": processed_count,
                "downloaded": downloaded_count,
                "skipped": skipped_count,
                "failed": failed_count,
                "remaining_items": max(0, total_count - processed_count),
                "last_entry_id": last_entry_id,
                "items": progress_items,
            },
        )

    if resume_index >= total_count and total_count > 0:
        print("[openings] All items are already marked as processed in progress file.")

    for item_index, item in enumerate(prepared_items[resume_index:], start=resume_index + 1):
        mal_id = int(item["mal_id"])
        anime_name = str(item["anime_name"] or f"MAL {mal_id}").strip() or f"MAL {mal_id}"
        theme_type = str(item["theme_type"] or "").strip() or "OP"
        source_url = str(item.get("source_url") or "").strip()
        fallback_urls = [str(value) for value in item.get("fallback_urls", []) if str(value).strip()]
        entry_id = _stable_entry_id(mal_id, theme_type, source_url)
        existing_entry = entry_map.get(entry_id)
        print(
            f"[openings][{item_index}/{total_count}] MAL-{mal_id} {theme_type.upper()} "
            f"\"{anime_name}\" id={entry_id}"
        )

        if existing_entry and not args.force:
            existing_video_rel = str(existing_entry.get("video_rel_path") or "").strip()
            if existing_video_rel and (repo_root / existing_video_rel).exists():
                preserved_entry = dict(existing_entry)
                preserved_entry["updated_at"] = utc_now_iso()
                entry_map[entry_id] = preserved_entry
                if bool(preserved_entry.get("ru_pending")):
                    unresolved_titles_by_mal[mal_id] = {
                        "mal_id": mal_id,
                        "anime_name": anime_name,
                        "fallback_title": str(preserved_entry.get("title_ru") or anime_name),
                    }
                else:
                    unresolved_titles_by_mal.pop(mal_id, None)
                skipped_count += 1
                mark_processed()
                write_checkpoint(last_entry_id=entry_id)
                print(f"[openings][{item_index}/{total_count}] skip existing: {existing_video_rel}")
                continue

        title_ru, title_source = title_resolver.resolve(mal_id, anime_name)
        ru_pending = False
        if not title_ru:
            title_ru = anime_name
            title_source = "themes-fallback"
            ru_pending = True
            unresolved_titles_by_mal[mal_id] = {
                "mal_id": mal_id,
                "anime_name": anime_name,
                "fallback_title": title_ru,
            }
        else:
            unresolved_titles_by_mal.pop(mal_id, None)

        anime_folder = _resolve_anime_folder_name(title_ru=title_ru, anime_name=anime_name, mal_id=mal_id)
        theme_folder = _sanitize_path_component(theme_type.upper())
        entry_folder = videos_root / anime_folder / theme_folder
        all_urls = [source_url, *fallback_urls]
        print(
            f"[openings][{item_index}/{total_count}] folder: {anime_folder}/{theme_folder} "
            f"(ru source: {title_source})"
        )

        created_at = utc_now_iso()
        if existing_entry and existing_entry.get("created_at"):
            created_at = str(existing_entry.get("created_at") or created_at)

        entry_payload: Dict[str, Any] = {
            "id": entry_id,
            "mal_id": mal_id,
            "anime_name": anime_name,
            "title_ru": title_ru,
            "title_ru_source": title_source,
            "ru_pending": ru_pending,
            "watch_status": item.get("watch_status"),
            "theme_type": theme_type,
            "theme_name": str(item.get("theme_name") or "").strip(),
            "source_url": source_url,
            "fallback_urls": fallback_urls,
            "status": "pending",
            "created_at": created_at,
            "updated_at": utc_now_iso(),
        }

        if args.dry_run:
            entry_payload["status"] = "dry_run"
            entry_map[entry_id] = entry_payload
            skipped_count += 1
            mark_processed()
            write_checkpoint(last_entry_id=entry_id)
            print(f"[openings][{item_index}/{total_count}] dry-run saved")
            continue

        if not source_url:
            entry_payload["status"] = "failed"
            entry_payload["error"] = "Missing source_url."
            entry_payload["updated_at"] = utc_now_iso()
            entry_map[entry_id] = entry_payload
            failed_count += 1
            mark_processed()
            write_checkpoint(last_entry_id=entry_id)
            print(f"[openings][{item_index}/{total_count}] failed: missing source_url")
            continue

        download_error: Optional[str] = None
        downloaded_path: Optional[Path] = None
        downloaded_from_url: Optional[str] = None

        for mirror_index, url in enumerate(all_urls, start=1):
            ext = _infer_extension(url)
            original_path = entry_folder / f"source_original{ext}"
            try:
                print(
                    f"[openings][{item_index}/{total_count}] try mirror {mirror_index}/{len(all_urls)}: "
                    f"{_short_url(url)}"
                )
                _download_file(url, original_path, timeout_seconds=args.timeout, retry_attempts=args.retries)
                downloaded_path = original_path
                downloaded_from_url = url
                print(
                    f"[openings][{item_index}/{total_count}] mirror {mirror_index} success -> "
                    f"{_to_repo_relative(original_path, repo_root)}"
                )
                break
            except Exception as error:
                download_error = str(error)
                print(
                    f"[openings][{item_index}/{total_count}] mirror {mirror_index} failed: "
                    f"{download_error}"
                )
                continue

        if not downloaded_path or not downloaded_path.exists():
            entry_payload["status"] = "failed"
            entry_payload["error"] = download_error or "All mirrors failed."
            entry_payload["updated_at"] = utc_now_iso()
            entry_map[entry_id] = entry_payload
            failed_count += 1
            mark_processed()
            write_checkpoint(last_entry_id=entry_id)
            print(f"[openings][{item_index}/{total_count}] failed: all mirrors failed")
            continue

        try:
            if args.visual_clean_mode == "none":
                final_path = entry_folder / f"source{downloaded_path.suffix}"
                final_path.parent.mkdir(parents=True, exist_ok=True)
                if final_path.resolve() != downloaded_path.resolve():
                    os.replace(downloaded_path, final_path)
                applied_mode = "none"
            else:
                final_path = entry_folder / "source_cleaned.mp4"
                _, applied_mode = apply_visual_clean(
                    input_path=downloaded_path,
                    output_path=final_path,
                    mode=args.visual_clean_mode,
                )
                if not args.keep_original_video and downloaded_path.exists():
                    downloaded_path.unlink(missing_ok=True)

            duration = _probe_duration_seconds(final_path)
            entry_payload.update(
                {
                    "status": "downloaded",
                    "video_rel_path": _to_repo_relative(final_path, repo_root),
                    "video_url": _to_public_url(final_path),
                    "duration_sec": duration,
                    "downloaded_from_url": downloaded_from_url,
                    "visual_clean_mode": applied_mode,
                    "error": None,
                    "updated_at": utc_now_iso(),
                }
            )
            downloaded_count += 1
            print(
                f"[openings][{item_index}/{total_count}] downloaded: "
                f"{entry_payload.get('video_rel_path')}"
            )
        except Exception as error:
            entry_payload["status"] = "failed"
            entry_payload["error"] = str(error)
            entry_payload["updated_at"] = utc_now_iso()
            failed_count += 1
            print(f"[openings][{item_index}/{total_count}] failed during post-process: {error}")

        entry_map[entry_id] = entry_payload
        mark_processed()
        write_checkpoint(last_entry_id=entry_id)

    write_checkpoint(last_entry_id=None)
    cache.save()

    print(f"[openings] Anime in pool: {len(merged_anime)}")
    print(f"[openings] Themes prepared: {len(prepared_items)}")
    print(f"[openings] Downloaded: {downloaded_count}")
    print(f"[openings] Skipped: {skipped_count}")
    print(f"[openings] Failed: {failed_count}")
    print(f"[openings] Metadata: {meta_path}")
    print(f"[openings] Progress: {progress_path}")
    print(f"[openings] Unresolved RU titles: {unresolved_path}")


if __name__ == "__main__":
    main()
