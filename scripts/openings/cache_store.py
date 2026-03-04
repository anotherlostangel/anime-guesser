import json
import time
from pathlib import Path
from typing import Any, Dict, Optional


class JsonCache:
    def __init__(self, path: Path, default_ttl_seconds: int) -> None:
        self.path = path
        self.default_ttl_seconds = max(0, int(default_ttl_seconds))
        self._data: Dict[str, Dict[str, Any]] = {}
        self._load()

    def _load(self) -> None:
        if not self.path.exists():
            self._data = {}
            return
        try:
            raw = self.path.read_text(encoding="utf-8")
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                self._data = parsed
            else:
                self._data = {}
        except Exception:
            self._data = {}

    def get(self, key: str) -> Optional[Any]:
        entry = self._data.get(key)
        if not isinstance(entry, dict):
            return None
        expires_at = entry.get("expires_at")
        if isinstance(expires_at, (int, float)) and expires_at > 0:
            if time.time() >= float(expires_at):
                self._data.pop(key, None)
                return None
        return entry.get("value")

    def set(self, key: str, value: Any, ttl_seconds: Optional[int] = None) -> None:
        ttl = self.default_ttl_seconds if ttl_seconds is None else max(0, int(ttl_seconds))
        expires_at = 0.0
        if ttl > 0:
            expires_at = time.time() + ttl
        self._data[key] = {
            "expires_at": expires_at,
            "value": value,
        }

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(self._data, ensure_ascii=False, indent=2)
        self.path.write_text(payload + "\n", encoding="utf-8")
