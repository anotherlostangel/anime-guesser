import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        raw = path.read_text(encoding="utf-8")
        return json.loads(raw)
    except Exception:
        return default


def save_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    temp_path = path.with_suffix(path.suffix + ".tmp")
    temp_path.write_text(text + "\n", encoding="utf-8")
    temp_path.replace(path)


def load_openings_meta(path: Path) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    data = load_json(path, default={})
    if not isinstance(data, dict):
        return ({}, [])
    entries = data.get("entries")
    if not isinstance(entries, list):
        entries = []
    header = dict(data)
    header.pop("entries", None)
    normalized_entries = [item for item in entries if isinstance(item, dict)]
    return (header, normalized_entries)
