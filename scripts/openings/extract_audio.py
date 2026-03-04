#!/usr/bin/env python3
import argparse
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional

from metadata_io import load_openings_meta, save_json, utc_now_iso

_FFPROBE_WARNING_SHOWN = False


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


def _ensure_ffmpeg() -> None:
    proc = subprocess.run(["ffmpeg", "-version"], capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg not found in PATH.")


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
            print("[openings:audio] ffprobe not found in PATH, audio_duration_sec will be empty.")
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


def _build_audio_path(video_file: Path, out_root: Path) -> Path:
    video_parts = list(video_file.parts)
    lowered = [part.lower() for part in video_parts]
    if "videos" in lowered:
        index = lowered.index("videos")
        return Path(*video_parts[:index], "audio", *video_parts[index + 1 : -1], "clip.mp3")
    try:
        relative = video_file.relative_to(out_root)
    except Exception:
        relative = Path(video_file.name)
    return out_root / "audio" / relative.parent / "clip.mp3"


def _extract_audio(
    video_path: Path,
    output_path: Path,
    bitrate: str,
    normalize: bool,
) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    cmd: List[str] = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(video_path),
        "-vn",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-b:a",
        bitrate,
    ]
    if normalize:
        cmd.extend(["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"])
    cmd.append(str(output_path))
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        message = (proc.stderr or "").strip()
        raise RuntimeError(message or "ffmpeg audio extraction failed")


def _build_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Extract audio tracks from downloaded opening videos.")
    parser.add_argument(
        "--meta",
        default="public/openings/data/openings.meta.json",
        help="Path to openings metadata file.",
    )
    parser.add_argument(
        "--out-root",
        default="public/openings",
        help="Openings root folder.",
    )
    parser.add_argument("--bitrate", default="192k", help="Audio bitrate.")
    parser.add_argument("--force", action="store_true", help="Rebuild audio even if exists.")
    parser.add_argument(
        "--no-normalize",
        action="store_true",
        help="Disable loudness normalization filter.",
    )
    parser.add_argument(
        "--progress-file",
        default="public/openings/data/audio.progress.json",
        help="Progress checkpoint file for resumable audio extraction.",
    )
    return parser.parse_args()


def main() -> None:
    args = _build_args()
    repo_root = Path.cwd().resolve()
    meta_path = (repo_root / args.meta).resolve()
    out_root = (repo_root / args.out_root).resolve()
    progress_path = (repo_root / args.progress_file).resolve()

    _ensure_ffmpeg()

    header, entries = load_openings_meta(meta_path)
    updated_entries: List[Dict[str, Any]] = [dict(entry) for entry in entries]

    extracted = 0
    skipped = 0
    failed = 0
    ignored = 0
    processed_entries = 0
    normalize = not args.no_normalize
    target_entries = sum(1 for entry in updated_entries if str(entry.get("status") or "") == "downloaded")
    total_entries = len(updated_entries)

    print("[openings:audio] Start audio extraction")
    print(
        f"[openings:audio] Entries total: {total_entries}, target(downloaded): {target_entries}, "
        f"force={bool(args.force)}, normalize={normalize}, bitrate={args.bitrate}"
    )

    def build_header(last_entry_id: Optional[str] = None) -> Dict[str, Any]:
        next_header = dict(header)
        next_header["generated_at"] = utc_now_iso()
        next_header["audio_extract"] = {
            "bitrate": args.bitrate,
            "normalize": normalize,
            "target_entries": target_entries,
            "processed_entries": extracted + skipped + failed,
            "remaining_entries": max(0, target_entries - (extracted + skipped + failed)),
            "extracted": extracted,
            "skipped": skipped,
            "failed": failed,
            "ignored": ignored,
            "last_entry_id": last_entry_id,
        }
        return next_header

    def write_checkpoint(last_entry_id: Optional[str] = None) -> None:
        save_json(meta_path, {"entries": updated_entries, **build_header(last_entry_id)})
        save_json(
            progress_path,
            {
                "updated_at": utc_now_iso(),
                "total_entries": len(updated_entries),
                "processed_entries": processed_entries,
                "target_entries": target_entries,
                "processed_target_entries": extracted + skipped + failed,
                "remaining_target_entries": max(0, target_entries - (extracted + skipped + failed)),
                "extracted": extracted,
                "skipped": skipped,
                "failed": failed,
                "ignored": ignored,
                "last_entry_id": last_entry_id,
            },
        )

    for index, entry in enumerate(updated_entries):
        payload = dict(entry)
        entry_id = str(payload.get("id") or "")
        mal_id = int(payload.get("mal_id") or 0)
        theme_type = str(payload.get("theme_type") or "").strip().upper()
        anime_name = str(payload.get("title_ru") or payload.get("anime_name") or "").strip() or f"MAL {mal_id}"
        print(
            f"[openings:audio][{index + 1}/{total_entries}] "
            f"MAL-{mal_id} {theme_type or 'UNKNOWN'} \"{anime_name}\" id={entry_id or '-'}"
        )
        status = str(payload.get("status") or "")
        if status != "downloaded":
            ignored += 1
            updated_entries[index] = payload
            processed_entries += 1
            write_checkpoint(last_entry_id=entry_id or None)
            print(f"[openings:audio][{index + 1}/{total_entries}] ignored: status={status or 'empty'}")
            continue

        video_rel = str(payload.get("video_rel_path") or "").strip()
        if not video_rel:
            payload["audio_error"] = "Missing video_rel_path."
            payload["updated_at"] = utc_now_iso()
            updated_entries[index] = payload
            failed += 1
            processed_entries += 1
            write_checkpoint(last_entry_id=entry_id or None)
            print(f"[openings:audio][{index + 1}/{total_entries}] failed: missing video_rel_path")
            continue

        video_file = (repo_root / video_rel).resolve()
        if not video_file.exists():
            payload["audio_error"] = f"Video file not found: {video_rel}"
            payload["updated_at"] = utc_now_iso()
            updated_entries[index] = payload
            failed += 1
            processed_entries += 1
            write_checkpoint(last_entry_id=entry_id or None)
            print(f"[openings:audio][{index + 1}/{total_entries}] failed: video not found {video_rel}")
            continue

        audio_file = _build_audio_path(video_file, out_root)
        if audio_file.exists() and not args.force:
            payload["audio_rel_path"] = _to_repo_relative(audio_file, repo_root)
            payload["audio_url"] = _to_public_url(audio_file)
            payload["audio_duration_sec"] = _probe_duration_seconds(audio_file)
            payload["audio_error"] = None
            payload["updated_at"] = utc_now_iso()
            updated_entries[index] = payload
            skipped += 1
            processed_entries += 1
            write_checkpoint(last_entry_id=entry_id or None)
            print(
                f"[openings:audio][{index + 1}/{total_entries}] skip existing audio: "
                f"{payload['audio_rel_path']}"
            )
            continue

        try:
            _extract_audio(
                video_path=video_file,
                output_path=audio_file,
                bitrate=args.bitrate,
                normalize=normalize,
            )
            payload["audio_rel_path"] = _to_repo_relative(audio_file, repo_root)
            payload["audio_url"] = _to_public_url(audio_file)
            payload["audio_duration_sec"] = _probe_duration_seconds(audio_file)
            payload["audio_error"] = None
            payload["updated_at"] = utc_now_iso()
            updated_entries[index] = payload
            extracted += 1
            print(
                f"[openings:audio][{index + 1}/{total_entries}] extracted: "
                f"{payload['audio_rel_path']}"
            )
        except Exception as error:
            payload["audio_error"] = str(error)
            payload["updated_at"] = utc_now_iso()
            updated_entries[index] = payload
            failed += 1
            print(f"[openings:audio][{index + 1}/{total_entries}] failed: {error}")
        processed_entries += 1
        write_checkpoint(last_entry_id=entry_id or None)

    write_checkpoint(last_entry_id=None)

    print(f"[openings:audio] Extracted: {extracted}")
    print(f"[openings:audio] Skipped: {skipped}")
    print(f"[openings:audio] Failed: {failed}")
    print(f"[openings:audio] Progress: {progress_path}")
    print(f"[openings:audio] Metadata updated: {meta_path}")


if __name__ == "__main__":
    main()
