import argparse
import re
import shutil
import subprocess
import urllib.request
from pathlib import Path
from typing import List, Optional, Tuple


def run_cmd(cmd: List[str], label: str) -> str:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        stderr = (proc.stderr or "").strip()
        raise RuntimeError(f"{label} failed:\n{stderr}")
    return (proc.stdout or "").strip()


def ensure_ffmpeg() -> None:
    try:
        run_cmd(["ffmpeg", "-version"], "ffmpeg")
    except Exception as exc:
        raise RuntimeError("ffmpeg not found. Install it and add to PATH.") from exc


def _read_text(url: str, timeout: int = 15) -> str:
    headers = {"User-Agent": "Mozilla/5.0"}
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", "ignore")


def _download_to_file(url: str, path: Path, timeout: int = 30) -> None:
    headers = {"User-Agent": "Mozilla/5.0"}
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        with path.open("wb") as f:
            shutil.copyfileobj(resp, f)


def _pick_variant(m3u8_url: str, text: str) -> Tuple[str, str]:
    if "#EXT-X-STREAM-INF" not in text:
        return m3u8_url, text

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
                variants.append((height or 0, uri))

    if not variants:
        return m3u8_url, text

    variants.sort(reverse=True, key=lambda x: x[0])
    chosen_uri = None
    for height, uri in variants:
        if height == 720:
            chosen_uri = uri
            break
    if not chosen_uri:
        chosen_uri = variants[0][1]

    from urllib.parse import urljoin

    chosen_url = urljoin(m3u8_url, chosen_uri)
    return chosen_url, _read_text(chosen_url)


def parse_segments(m3u8_url: str, text: str) -> Tuple[Optional[str], List[str]]:
    from urllib.parse import urljoin

    init_seg = None
    segs: List[str] = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("#EXT-X-KEY"):
            raise RuntimeError("Encrypted HLS is not supported in this script.")
        if line.startswith("#EXT-X-MAP"):
            m = re.search(r'URI="([^"]+)"', line)
            if m:
                init_seg = urljoin(m3u8_url, m.group(1))
            continue
        if line.startswith("#"):
            continue
        segs.append(urljoin(m3u8_url, line))
    return init_seg, segs


def build_concat_list(list_path: Path, init_path: Optional[Path], segments: List[Path]) -> None:
    with list_path.open("w", encoding="utf-8") as f:
        if init_path:
            f.write(f"file '{init_path.as_posix()}'\n")
        for seg in segments:
            f.write(f"file '{seg.as_posix()}'\n")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Download and stitch MP4 from an m3u8 manifest."
    )
    parser.add_argument("m3u8_url", help="m3u8 manifest URL")
    parser.add_argument("--out", default="output.mp4", help="Output mp4 path")
    parser.add_argument(
        "--workdir",
        default="scripts/link_collector/m3u8_downloads",
        help="Working directory for segments",
    )
    parser.add_argument(
        "--start",
        type=int,
        default=1,
        help="Start segment index (1-based, inclusive)",
    )
    parser.add_argument(
        "--end",
        type=int,
        default=0,
        help="End segment index (1-based, inclusive, 0 = all)",
    )
    parser.add_argument(
        "--keep",
        action="store_true",
        help="Keep downloaded segments",
    )
    args = parser.parse_args()

    ensure_ffmpeg()

    out_path = Path(args.out).resolve()
    workdir = Path(args.workdir).resolve()
    workdir.mkdir(parents=True, exist_ok=True)

    text = _read_text(args.m3u8_url)
    playlist_url, text = _pick_variant(args.m3u8_url, text)
    init_seg, segs = parse_segments(playlist_url, text)
    if not segs:
        raise RuntimeError("No media segments found in playlist.")

    start = max(1, int(args.start))
    end = int(args.end)
    if end <= 0 or end > len(segs):
        end = len(segs)
    if start > end:
        raise RuntimeError("Invalid start/end range.")

    segs = segs[start - 1 : end]

    seg_dir = workdir / "segments"
    if seg_dir.exists():
        shutil.rmtree(seg_dir)
    seg_dir.mkdir(parents=True, exist_ok=True)

    init_path = None
    if init_seg:
        init_path = seg_dir / "init"
        _download_to_file(init_seg, init_path)

    downloaded: List[Path] = []
    for idx, url in enumerate(segs, start=1):
        ext = Path(url).suffix or ".bin"
        seg_path = seg_dir / f"seg_{idx:05d}{ext}"
        _download_to_file(url, seg_path)
        downloaded.append(seg_path)

    concat_list = seg_dir / "concat.txt"
    build_concat_list(concat_list, init_path, downloaded)

    run_cmd(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_list),
            "-c",
            "copy",
            str(out_path),
        ],
        "ffmpeg concat",
    )

    if not args.keep:
        shutil.rmtree(seg_dir)

    print(f"[+] Saved: {out_path}")


if __name__ == "__main__":
    main()

