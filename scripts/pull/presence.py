"""Локальные проверки «аниме уже есть в public/».

Источник истины — файлы на диске (как и в существующих скриптах):
- кадры:     каталог public/frames/<рус. название> с хотя бы одним .webp;
- опенинги:  запись в openings.meta.json со status=="downloaded" и файлом видео;
- персонажи: кэш ролей public/characters/.cache/roles/<mal_id>.json.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import Dict, Optional, Set

# load_openings_meta из openings-пайплайна (бара-импорт через sys.path).
_OPENINGS_DIR = Path(__file__).resolve().parent.parent / "openings"
if str(_OPENINGS_DIR) not in sys.path:
    sys.path.insert(0, str(_OPENINGS_DIR))
from metadata_io import load_openings_meta  # type: ignore  # noqa: E402


def sanitize_title(title: str) -> str:
    """Зеркало scripts/link_collector/collector.py:sanitize_title.

    Должно давать то же имя папки, что создаёт collector.py при нарезке кадров.
    """
    if not title:
        return "unknown"
    text = title.strip()
    if " / " in text:
        text = text.split(" / ", 1)[0].strip()
    text = re.sub(r'[\\/:*?"<>|]', "_", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text or "unknown"


def _norm(value: str) -> str:
    return re.sub(r"[^0-9a-zа-яё]+", "", (value or "").lower())


def _dir_has_webp(directory: Path) -> bool:
    if not directory.is_dir():
        return False
    for child in directory.iterdir():
        if child.is_file() and child.suffix.lower() == ".webp":
            return True
    return False


def load_frame_dir_index(frames_root: Path) -> Dict[str, str]:
    """{нормализованное имя папки -> реальное имя} по существующим папкам кадров."""
    index: Dict[str, str] = {}
    if not frames_root.is_dir():
        return index
    for child in frames_root.iterdir():
        if child.is_dir():
            index[_norm(child.name)] = child.name
    return index


def frames_present(
    frames_root: Path,
    ru_title: str,
    frame_index: Optional[Dict[str, str]] = None,
) -> bool:
    """Есть ли уже папка кадров для данного русского названия."""
    if not ru_title:
        return False
    folder = sanitize_title(ru_title)
    if _dir_has_webp(frames_root / folder):
        return True
    # Подстраховка: имя из H1 (как режет collector) может слегка отличаться от
    # Shikimori `russian` — сравниваем нормализованно с существующими папками.
    index = frame_index if frame_index is not None else load_frame_dir_index(frames_root)
    actual = index.get(_norm(ru_title)) or index.get(_norm(folder))
    if actual:
        return _dir_has_webp(frames_root / actual)
    return False


def load_openings_present_ids(meta_path: Path, repo_root: Path) -> Set[int]:
    """MAL id, у которых уже скачан хотя бы один опенинг (видео на диске)."""
    _, entries = load_openings_meta(meta_path)
    present: Set[int] = set()
    for entry in entries:
        try:
            mal_id = int(entry.get("mal_id") or 0)
        except Exception:
            continue
        if mal_id <= 0 or str(entry.get("status") or "") != "downloaded":
            continue
        rel = str(entry.get("video_rel_path") or "").strip()
        if rel and (repo_root / rel).exists():
            present.add(mal_id)
    return present


def characters_present(roles_cache_dir: Path, mal_id: int) -> bool:
    """Роли персонажей уже выкачаны (кэш по shikimori_id == mal_id)."""
    return (roles_cache_dir / f"{mal_id}.json").is_file()
