import json
import os
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, Optional

RETRYABLE_HTTP_CODES = {429, 502, 503, 504}


def _sleep_before_retry(attempt: int) -> None:
    time.sleep(min(20.0, 1.5 * (2 ** max(0, attempt))))


def _build_curl_args(
    url: str,
    headers: Dict[str, str],
    timeout_seconds: int,
) -> list[str]:
    args = [
        "curl",
        "--silent",
        "--show-error",
        "--location",
        "--connect-timeout",
        str(max(2, int(timeout_seconds))),
        "--max-time",
        str(max(4, int(timeout_seconds))),
    ]
    for key, value in headers.items():
        args.extend(["--header", f"{key}: {value}"])
    args.append(url)
    return args


def _parse_http_code(raw: str) -> Optional[int]:
    text = (raw or "").strip()
    if not text.isdigit():
        return None
    value = int(text)
    return value if 100 <= value <= 599 else None


def fetch_json(
    url: str,
    headers: Dict[str, str],
    timeout_seconds: int,
    retry_attempts: int,
) -> Optional[Any]:
    last_error: Optional[str] = None
    for attempt in range(max(1, int(retry_attempts))):
        with tempfile.NamedTemporaryFile(prefix="openings-json-", delete=False) as temp:
            temp_path = Path(temp.name)
        try:
            args = _build_curl_args(url, headers, timeout_seconds)
            args.extend(["--output", str(temp_path), "--write-out", "%{http_code}"])
            proc = subprocess.run(args, capture_output=True, text=True, check=False)
            http_code = _parse_http_code(proc.stdout)
            if proc.returncode == 0 and http_code and 200 <= http_code < 300:
                try:
                    return json.loads(temp_path.read_text(encoding="utf-8"))
                except Exception as error:
                    last_error = str(error)
                    break
            last_error = proc.stderr.strip() or proc.stdout.strip() or f"curl exit {proc.returncode}"
            if http_code in RETRYABLE_HTTP_CODES and attempt < retry_attempts - 1:
                _sleep_before_retry(attempt)
                continue
            if http_code is None and attempt < retry_attempts - 1:
                _sleep_before_retry(attempt)
                continue
            return None
        finally:
            temp_path.unlink(missing_ok=True)
    return None


def download_binary(
    url: str,
    destination: Path,
    headers: Dict[str, str],
    timeout_seconds: int,
    retry_attempts: int,
) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    temp_file = destination.with_suffix(destination.suffix + ".part")
    last_error: Optional[str] = None
    for attempt in range(max(1, int(retry_attempts))):
        temp_file.unlink(missing_ok=True)
        args = _build_curl_args(url, headers, timeout_seconds)
        args.extend(["--fail", "--output", str(temp_file), "--write-out", "%{http_code}"])
        proc = subprocess.run(args, capture_output=True, text=True, check=False)
        http_code = _parse_http_code(proc.stdout)
        if proc.returncode == 0 and http_code and 200 <= http_code < 300 and temp_file.exists() and temp_file.stat().st_size > 0:
            os.replace(temp_file, destination)
            return
        last_error = proc.stderr.strip() or proc.stdout.strip() or f"curl exit {proc.returncode}"
        temp_file.unlink(missing_ok=True)
        should_retry = (
            http_code in RETRYABLE_HTTP_CODES
            or http_code is None
        )
        if should_retry and attempt < retry_attempts - 1:
            _sleep_before_retry(attempt)
    raise RuntimeError(f"Download failed: {last_error}")
