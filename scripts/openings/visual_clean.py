import shutil
import subprocess
from pathlib import Path
from typing import Literal, Tuple

VisualCleanMode = Literal["none", "sub_mask", "safe_crop", "auto"]


def ensure_ffmpeg() -> None:
    proc = subprocess.run(
        ["ffmpeg", "-version"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError("ffmpeg is not available in PATH.")


def _run_ffmpeg(input_path: Path, output_path: Path, vf: str) -> None:
    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(input_path),
        "-vf",
        vf,
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        str(output_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        error = (proc.stderr or "").strip()
        raise RuntimeError(f"ffmpeg visual clean failed: {error}")


def resolve_visual_clean_mode(mode: str) -> VisualCleanMode:
    normalized = (mode or "").strip().lower()
    if normalized in {"none", "sub_mask", "safe_crop", "auto"}:
        return normalized  # type: ignore[return-value]
    return "none"


def apply_visual_clean(
    input_path: Path,
    output_path: Path,
    mode: str,
) -> Tuple[Path, VisualCleanMode]:
    resolved = resolve_visual_clean_mode(mode)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    if resolved == "none":
        shutil.copy2(input_path, output_path)
        return (output_path, resolved)

    ensure_ffmpeg()

    if resolved == "auto":
        # Heuristic default: subtitle masking works well for most OP clips.
        resolved = "sub_mask"

    if resolved == "sub_mask":
        vf = "drawbox=x=0:y=ih*0.78:w=iw:h=ih*0.22:color=black@0.58:t=fill"
        _run_ffmpeg(input_path, output_path, vf)
        return (output_path, resolved)

    # safe_crop
    vf = "crop=iw:ih*0.78:0:ih*0.11"
    _run_ffmpeg(input_path, output_path, vf)
    return (output_path, resolved)
