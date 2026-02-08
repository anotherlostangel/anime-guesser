import argparse
import json
import random
import re
import shutil
import subprocess
import urllib.request
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import List, Optional, Tuple
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse


def find_repo_root(start: Path) -> Path:
    for candidate in [start, *start.parents]:
        if (candidate / "package.json").exists() or (candidate / ".git").exists():
            return candidate
    return start


def resolve_path(repo_root: Path, value: str) -> Path:
    path = Path(value)
    return path if path.is_absolute() else repo_root / path


def load_config(repo_root: Path) -> dict:
    config_path = repo_root / "dataset.config.json"
    raw = config_path.read_text(encoding="utf-8")
    return json.loads(raw)


def run_cmd(cmd: List[str], label: str) -> str:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        stderr = (proc.stderr or "").strip()
        raise RuntimeError(f"{label} failed:\n{stderr}")
    return (proc.stdout or "").strip()


def ensure_ffmpeg() -> None:
    try:
        run_cmd(["ffmpeg", "-version"], "ffmpeg")
        run_cmd(["ffprobe", "-version"], "ffprobe")
    except Exception as exc:
        raise RuntimeError(
            "ffmpeg/ffprobe not found. Install them and ensure they are in PATH."
        ) from exc


def get_duration_seconds(video_path: Path) -> float:
    out = run_cmd(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(video_path),
        ],
        "ffprobe",
    )
    try:
        value = float(out.strip())
    except Exception as exc:
        raise RuntimeError(f"Invalid duration for {video_path}") from exc
    if value <= 0:
        raise RuntimeError(f"Invalid duration for {video_path}")
    return value


def extract_frame(
    video_path: Path,
    output_path: Path,
    timestamp: float,
    max_width: int,
    max_height: int,
    quality: int,
) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    scale_filter = (
        f"scale='min(iw,{max_width})':'min(ih,{max_height})'"
        ":force_original_aspect_ratio=decrease"
    )

    def run_with_ts(ts: float) -> None:
        run_cmd(
            [
                "ffmpeg",
                "-y",
                "-loglevel",
                "error",
                "-i",
                str(video_path),
                "-ss",
                f"{ts:.3f}",
                "-frames:v",
                "1",
                "-vf",
                scale_filter,
                "-c:v",
                "libwebp",
                "-q:v",
                str(quality),
                str(output_path),
            ],
            "ffmpeg extract",
        )

    try:
        run_with_ts(timestamp)
    except Exception:
        if timestamp <= 0.0:
            raise
        run_with_ts(0.0)


def build_segment_input(segment_path: Path, init_path: Optional[Path]) -> Tuple[Path, bool]:
    if init_path and init_path.exists():
        tmp_path = segment_path.parent / f"__tmp_{segment_path.name}"
        with tmp_path.open("wb") as out:
            with init_path.open("rb") as f:
                shutil.copyfileobj(f, out)
            with segment_path.open("rb") as f:
                shutil.copyfileobj(f, out)
        return tmp_path, True
    return segment_path, False


def sanitize_title(title: str) -> str:
    if not title:
        return "unknown"
    t = title.strip()
    # Keep only left part before slash
    if " / " in t:
        t = t.split(" / ", 1)[0].strip()
    t = re.sub(r'[\\/:*?"<>|]', "_", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t or "unknown"


def load_progress(path: Path) -> set:
    if not path.exists():
        return set()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return set(str(x) for x in data)
    except Exception:
        pass
    return set()


def save_progress(path: Path, items: set) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        data = sorted(items)
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def episode_key(result: dict, base_name: str, title: str) -> str:
    m3u8 = result.get("preferred_m3u8") or (result.get("m3u8") or [None])[0]
    return f"{title}||{base_name}||{m3u8 or ''}"


def derive_basename(url: str) -> str:
    try:
        from urllib.parse import urlparse, parse_qs

        parsed = urlparse(url)
        qs = parse_qs(parsed.query)
        ep = qs.get("episode", [None])[0]
        if ep:
            return f"episode_{ep}"
    except Exception:
        pass
    return "video"


def normalize_season_url(url: str) -> Optional[str]:
    try:
        parsed = urlparse(url)
    except Exception:
        return None
    if not parsed.scheme or not parsed.netloc:
        return None
    query_pairs = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=True)
        if k not in {"episode", "start_from"}
    ]
    normalized_query = urlencode(query_pairs, doseq=True)
    normalized = parsed._replace(query=normalized_query, fragment="")
    return urlunparse(normalized)


def season_group_key(result: dict) -> str:
    serial_id = result.get("kodik_serial_id")
    if isinstance(serial_id, str) and serial_id.strip():
        return f"serial:{serial_id.strip()}"

    for key in ("input_url", "url"):
        value = result.get(key)
        if not isinstance(value, str) or not value or value.startswith("data:"):
            continue
        normalized = normalize_season_url(value)
        if normalized:
            return f"url:{normalized}"

    title = sanitize_title(result.get("title") or "unknown").lower()
    return f"title:{title}"


def parse_return_file(path: Path) -> List[dict]:
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8", errors="ignore")
    blocks = text.split("=== RESULT ===")
    results: List[dict] = []
    for block in blocks:
        block = block.strip()
        if not block:
            continue
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        if not lines:
            continue
        try:
            data = json.loads(lines[0])
            if isinstance(data, dict):
                results.append(data)
        except Exception:
            continue
    return results


def dedupe_latest_results(results: List[dict]) -> List[dict]:
    """Keep only the latest result per episode URL (or m3u8 if URL missing)."""
    seen: set = set()
    deduped: List[dict] = []
    for result in reversed(results):
        key = result.get("url")
        if key and str(key).startswith("data:"):
            key = None
        key = key or result.get("preferred_m3u8") or result.get("input_url")
        if not key:
            m3u8s = result.get("m3u8") or []
            key = m3u8s[0] if m3u8s else None
        if not key:
            deduped.append(result)
            continue
        if key in seen:
            continue
        seen.add(key)
        deduped.append(result)
    deduped.reverse()
    return deduped


def choose_m3u8(result: dict) -> Optional[str]:
    pref = result.get("preferred_m3u8")
    if pref:
        return pref
    m3u8_list = result.get("m3u8") or []
    return m3u8_list[0] if m3u8_list else None


def _read_text(url: str, timeout: int = 12) -> str:
    headers = {"User-Agent": "Mozilla/5.0"}
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", "ignore")


def _download_to_file(
    url: str, path: Path, timeout: int = 20, retries: int = 10, delay_sec: float = 0.3
) -> None:
    headers = {"User-Agent": "Mozilla/5.0"}
    last_exc = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                with path.open("wb") as f:
                    shutil.copyfileobj(resp, f)
            return
        except Exception as exc:
            last_exc = exc
            if attempt >= retries:
                break
            time.sleep(delay_sec)
    if last_exc:
        raise last_exc


def pick_evenly_spaced(count: int, total: int) -> List[int]:
    if count <= 0 or total <= 0:
        return []
    if total <= count:
        return list(range(total))
    if count == 1:
        return [total // 2]
    raw = [round(i * (total - 1) / (count - 1)) for i in range(count)]
    seen = set()
    uniq = []
    for idx in raw:
        if idx not in seen:
            seen.add(idx)
            uniq.append(idx)
    if len(uniq) < count:
        for idx in range(total):
            if idx not in seen:
                uniq.append(idx)
                seen.add(idx)
            if len(uniq) >= count:
                break
    return sorted(uniq)

def _nearest_free_index(target: int, used: set, total: int) -> Optional[int]:
    if target not in used:
        return target
    for offset in range(1, total):
        left = target - offset
        right = target + offset
        if left >= 0 and left not in used:
            return left
        if right < total and right not in used:
            return right
    return None


def pick_evenly_spaced_with_jitter(
    count: int, total: int, jitter: float = 0.25
) -> List[int]:
    if count <= 0 or total <= 0:
        return []
    if total <= count:
        return list(range(total))
    if count == 1:
        return [total // 2]

    step = (total - 1) / (count - 1)
    jitter_range = max(0.0, float(jitter)) * step
    used: set = set()
    indices: List[int] = []

    for i in range(count):
        base = i * step
        pos = base + (random.uniform(-jitter_range, jitter_range) if jitter_range else 0.0)
        if pos < 0:
            pos = 0.0
        if pos > total - 1:
            pos = total - 1
        idx = int(round(pos))
        nearest = _nearest_free_index(idx, used, total)
        if nearest is None:
            break
        used.add(nearest)
        indices.append(nearest)

    if len(indices) < count:
        for idx in range(total):
            if idx not in used:
                used.add(idx)
                indices.append(idx)
            if len(indices) >= count:
                break

    return sorted(indices)


def pick_indices(count: int, total: int, use_jitter: bool, jitter: float = 0.25) -> List[int]:
    if use_jitter:
        return pick_evenly_spaced_with_jitter(count, total, jitter=jitter)
    return pick_evenly_spaced(count, total)


def replace_quality_last_segment(url: str, target: int, from_q: int = 720) -> str:
    try:
        from urllib.parse import urlparse

        parsed = urlparse(url)
    except Exception:
        return url
    if not parsed.path:
        return url
    parts = parsed.path.split("/")
    last = parts[-1]
    new_last = re.sub(rf"(?<!\d){from_q}(?!\d)", str(target), last, count=1)
    if new_last == last and (f"{from_q}.mp4" in last):
        new_last = last.replace(f"{from_q}.mp4", f"{target}.mp4", 1)
    parts[-1] = new_last
    new_path = "/".join(parts)
    return parsed._replace(path=new_path).geturl()


def build_m3u8_candidates(result: dict) -> List[str]:
    urls: List[str] = []
    preferred = result.get("preferred_m3u8")
    if preferred:
        urls.append(preferred)
    for item in result.get("m3u8") or []:
        if item and item not in urls:
            urls.append(item)
    if urls:
        fallback = replace_quality_last_segment(urls[0], target=360, from_q=720)
        if fallback and fallback not in urls:
            urls.append(fallback)
    return urls


def download_segments(
    m3u8_url: str,
    out_dir: Path,
    base_name: str,
    count: int,
    use_jitter: bool = True,
    jitter: float = 0.25,
) -> Tuple[Optional[Path], Optional[Path], List[Path], Optional[str], int]:
    out_dir.mkdir(parents=True, exist_ok=True)

    try:
        text = _read_text(m3u8_url)
    except Exception:
        return None, None, [], "playlist_read_failed", 0

    # master playlist
    if "#EXT-X-STREAM-INF" in text:
        lines = [l.strip() for l in text.splitlines() if l.strip()]
        variants = []
        for i, line in enumerate(lines):
            if line.startswith("#EXT-X-STREAM-INF"):
                attrs = line.split(":", 1)[1] if ":" in line else ""
                res = re.search(r"RESOLUTION=(\d+)x(\d+)", attrs)
                height = int(res.group(2)) if res else None
                uri = None
                for j in range(i + 1, len(lines)):
                    if not lines[j].startswith("#"):
                        uri = lines[j]
                        break
                if uri:
                    variants.append((height, uri))
        chosen = None
        for h, uri in variants:
            if h == 720:
                chosen = uri
                break
        if not chosen and variants:
            chosen = variants[0][1]
        if chosen:
            from urllib.parse import urljoin

            m3u8_url = urljoin(m3u8_url, chosen)
            try:
                text = _read_text(m3u8_url)
            except Exception:
                return None, None, []

    from urllib.parse import urljoin

    segs: List[str] = []
    init_seg: Optional[str] = None
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("#EXT-X-MAP"):
            m = re.search(r'URI="([^"]+)"', line)
            if m:
                init_seg = urljoin(m3u8_url, m.group(1))
            continue
        if line.startswith("#"):
            continue
        segs.append(urljoin(m3u8_url, line))

    if not segs:
        return None, None, [], "no_segments", 0

    total = len(segs)
    if total >= 3:
        usable_total = total - 2
        indices = [i + 1 for i in pick_indices(count, usable_total, use_jitter, jitter)]
    else:
        indices = pick_indices(count, total, use_jitter, jitter)

    seg_dir = out_dir / f"{base_name}_segments"
    seg_dir.mkdir(parents=True, exist_ok=True)

    init_path = None
    if init_seg:
        init_path = seg_dir / "init"
        try:
            _download_to_file(init_seg, init_path)
        except Exception:
            init_path = None

    downloaded: List[Path] = []
    failed = 0
    for pos, idx in enumerate(indices, start=1):
        seg_url = segs[idx]
        ext = Path(seg_url).suffix or ".bin"
        seg_path = seg_dir / f"seg_{pos:05d}{ext}"
        try:
            _download_to_file(seg_url, seg_path)
            downloaded.append(seg_path)
        except Exception:
            failed += 1
            continue

    if not downloaded:
        return seg_dir, init_path, downloaded, "segments_download_failed", failed
    if failed > 0:
        return seg_dir, init_path, downloaded, "segments_partial_failed", failed
    return seg_dir, init_path, downloaded, None, 0


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Download segments from m3u8 list (return) and extract frames."
    )
    parser.add_argument(
        "--return-file",
        default="scripts/link_collector/return",
        help="File with collected m3u8 links",
    )
    parser.add_argument("--headless", action="store_true", help="(ignored, for npm)")
    parser.add_argument("--force", action="store_true", help="Overwrite existing frame")
    parser.add_argument(
        "--keep-video",
        action="store_true",
        help="Keep downloaded segments after frame extraction",
    )
    parser.add_argument(
        "--sample-count",
        type=int,
        default=20,
        help="Max frames per episode (first/last segment are skipped)",
    )
    parser.add_argument(
        "--segment-cap",
        type=int,
        default=300,
        help="Max total segments per season (frames are taken per episode)",
    )
    parser.add_argument(
        "--segment-jitter",
        type=float,
        default=0.25,
        help="Jitter factor for evenly spaced segment selection",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=2,
        help="Parallel workers for downloads/extraction",
    )
    parser.add_argument(
        "--log-file",
        default="scripts/link_collector/extract.log",
        help="Log file path",
    )
    parser.add_argument(
        "--progress-file",
        default="scripts/link_collector/extract.progress.json",
        help="Progress file path",
    )
    parser.add_argument(
        "--no-resume",
        action="store_true",
        help="Disable progress resume and process all episodes",
    )
    args = parser.parse_args()
    delete_after = not args.keep_video
    max_frames_per_episode = max(1, int(args.sample_count))
    season_segment_cap = max(1, int(args.segment_cap))
    args.segment_jitter = max(0.0, float(args.segment_jitter))

    repo_root = find_repo_root(Path(__file__).resolve().parent)
    config = load_config(repo_root)
    ensure_ffmpeg()

    frames_dir = resolve_path(repo_root, config.get("framesDir", "./public/frames"))
    videos_dir = resolve_path(repo_root, config.get("videosDir", "./public/videos"))

    log_path = resolve_path(repo_root, args.log_file)
    log_lock = threading.Lock()
    progress_path = resolve_path(repo_root, args.progress_file)
    progress_done = load_progress(progress_path) if not args.no_resume else set()

    def log(message: str) -> None:
        timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        line = f"[{timestamp}] {message}\n"
        with log_lock:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8") as f:
                f.write(line)

    results = parse_return_file(resolve_path(repo_root, args.return_file))
    results = dedupe_latest_results(results)
    if not results:
        print("No results found in return file.")
        return

    output_format = str(config.get("outputFormat", "webp")).lower()
    if output_format != "webp":
        print("Warning: outputFormat is not webp. Using webp anyway.")

    max_width = int(config.get("maxWidth", 1920))
    max_height = int(config.get("maxHeight", 1080))
    quality = int(config.get("quality", 80))

    season_buckets = {}
    season_labels = {}
    for result in results:
        group_key = season_group_key(result)
        if group_key not in season_buckets:
            season_buckets[group_key] = []
            season_labels[group_key] = sanitize_title(result.get("title") or "unknown")
        season_buckets[group_key].append(result)

    total_seasons = len(season_buckets)
    episodes: List[Tuple[dict, int]] = []
    print(f"[i] Seasons: {total_seasons}, cap={season_segment_cap} segments per season.")

    for season_idx, (season_key, season_results) in enumerate(
        season_buckets.items(), start=1
    ):
        season_total_episodes = len(season_results)
        if season_total_episodes <= 0:
            continue
        season_label = season_labels.get(season_key, f"season_{season_idx}")

        if season_total_episodes > season_segment_cap:
            indices = pick_evenly_spaced(season_segment_cap, season_total_episodes)
            for idx in indices:
                episodes.append((season_results[idx], 1))
            print(
                f"[i] Season {season_idx}/{total_seasons}: {season_label}. "
                f"Episodes: {season_total_episodes}, selecting {len(indices)} evenly "
                f"(1 segment each)."
            )
            continue

        computed_base = season_segment_cap // season_total_episodes
        if computed_base >= max_frames_per_episode:
            base = max_frames_per_episode
            remainder = 0
        else:
            base = max(1, computed_base)
            remainder = season_segment_cap - base * season_total_episodes
            if base + 1 > max_frames_per_episode:
                remainder = 0

        extras = (
            set(pick_evenly_spaced(remainder, season_total_episodes))
            if remainder > 0
            else set()
        )

        for idx, result in enumerate(season_results):
            count = base + 1 if idx in extras else base
            episodes.append((result, count))

        if remainder > 0:
            print(
                f"[i] Season {season_idx}/{total_seasons}: {season_label}. "
                f"Episodes: {season_total_episodes}, segments per episode: {base} "
                f"(+1 for {remainder})."
            )
        else:
            print(
                f"[i] Season {season_idx}/{total_seasons}: {season_label}. "
                f"Episodes: {season_total_episodes}, segments per episode: {base}."
            )

    seen = set()
    jobs: List[Tuple[int, dict, int]] = []
    for idx, (result, per_episode) in enumerate(episodes, start=1):
        m3u8_url = choose_m3u8(result)
        if not m3u8_url:
            log(f"SKIP no m3u8 (index={idx})")
            continue
        key = result.get("url") or m3u8_url
        if key in seen:
            continue
        seen.add(key)
        title = sanitize_title(result.get("title") or "unknown")
        base_name = derive_basename(result.get("url") or "")
        job_key = episode_key(result, base_name, title)
        if job_key in progress_done and not args.force:
            print(f"[i] Skip (resume): {title} / {base_name}")
            continue
        jobs.append((idx, result, per_episode))

    def process_job(job: Tuple[int, dict, int]) -> None:
        idx, result, per_episode = job
        candidates = build_m3u8_candidates(result)
        if not candidates:
            return
        title = sanitize_title(result.get("title") or "unknown")
        base_name = derive_basename(result.get("url") or "")

        print(
            f"\n[{idx}/{len(episodes)}] {title} / {base_name} "
            f"(segments: {per_episode})"
        )
        seg_root = videos_dir / title
        seg_dir = None
        init_path = None
        segments: List[Path] = []
        reason = None
        failed = 0
        chosen_url = None

        for attempt, url in enumerate(candidates, start=1):
            log(
                f"START {title} {base_name} segments={per_episode} "
                f"url={url} attempt={attempt}/{len(candidates)}"
            )
            seg_dir, init_path, segments, reason, failed = download_segments(
                url,
                seg_root,
                base_name,
                per_episode,
                use_jitter=True,
                jitter=args.segment_jitter,
            )
            if seg_dir and segments:
                chosen_url = url
                break
            log(
                f"FAIL {title} {base_name} url={url} "
                f"reason={reason or 'download_failed'}"
            )

        if not seg_dir or not segments:
            print("Failed to download segments.")
            return

        if reason:
            log(
                f"PARTIAL {title} {base_name} reason={reason} "
                f"failed={failed} downloaded={len(segments)}"
            )

        if chosen_url and chosen_url != candidates[0]:
            log(f"FALLBACK {title} {base_name} url={chosen_url}")

        segments = sorted(segments)
        if not segments:
            log(f"FAIL {title} {base_name} reason=no_usable_segments")
            print("No usable segments.")
            if delete_after:
                try:
                    shutil.rmtree(seg_dir)
                except Exception:
                    pass
            return

        frame_dir = frames_dir / title
        saved_count = 0
        try:
            for i, segment_path in enumerate(segments, start=1):
                frame_index = str(i).zfill(4)
                output_name = f"{base_name}__{frame_index}.webp"
                frame_path = frame_dir / output_name

                temp_input, is_tmp = build_segment_input(segment_path, init_path)
                try:
                    try:
                        duration = get_duration_seconds(temp_input)
                        if duration <= 0.2:
                            timestamp = 0.0
                        else:
                            timestamp = random.uniform(duration * 0.05, duration * 0.95)
                    except Exception:
                        timestamp = 0.0
                    extract_frame(
                        temp_input,
                        frame_path,
                        timestamp,
                        max_width,
                        max_height,
                        quality,
                    )
                except Exception as exc:
                    log(
                        f"FRAME_FAIL {title} {base_name} "
                        f"segment={segment_path.name} error={repr(exc)}"
                    )
                finally:
                    if is_tmp:
                        try:
                            temp_input.unlink()
                        except Exception:
                            pass
                saved_count += 1
                print(f"Saved frame: {frame_path}")
        finally:
            if delete_after:
                try:
                    shutil.rmtree(seg_dir)
                    parent_dir = seg_dir.parent
                    if parent_dir.exists() and parent_dir.is_dir():
                        if not any(parent_dir.iterdir()):
                            parent_dir.rmdir()
                except Exception:
                    pass

        if saved_count == 0:
            log(f"FAIL {title} {base_name} reason=no_frames_saved")
            print("No frames saved.")
        else:
            log(
                f"DONE {title} {base_name} frames={saved_count} "
                f"downloaded={len(segments)}"
            )
            job_key = episode_key(result, base_name, title)
            progress_done.add(job_key)
            save_progress(progress_path, progress_done)

    workers = max(1, int(args.workers))
    if workers == 1 or len(jobs) <= 1:
        for job in jobs:
            process_job(job)
    else:
        print(f"[i] Download/extract in {workers} threads.")
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = [executor.submit(process_job, job) for job in jobs]
            for future in as_completed(futures):
                try:
                    future.result()
                except Exception as exc:
                    log(f"WORKER_FAIL {repr(exc)}")


if __name__ == "__main__":
    main()


