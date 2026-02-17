# -*- coding: utf-8 -*-
from __future__ import annotations

import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import urllib.request
import zipfile
from pathlib import Path
from typing import Optional

from selenium.webdriver.chrome.service import Service as ChromeService

_ENV_VARS = ("CHROME_BIN", "GOOGLE_CHROME_BIN", "CHROME_BINARY", "CHROME_PATH")
_DRIVER_ENV_VARS = ("CHROMEDRIVER", "CHROME_DRIVER_PATH", "WEBDRIVER_CHROME_DRIVER")
_COMMON_ARGS = (
    "--no-sandbox",
    "--disable-dev-shm-usage",
)


def _is_snap_wrapper(path: Path) -> bool:
    try:
        if path.resolve() == Path("/usr/bin/snap"):
            return True
    except Exception:
        pass
    try:
        if path.is_file() and path.stat().st_size < 4096:
            with path.open("r", encoding="utf-8", errors="ignore") as handle:
                head = handle.read(512)
            if "chromium snap" in head or "chromium.chromedriver" in head:
                return True
    except Exception:
        pass
    return False


def _normalize_chrome_path(path: Path) -> Optional[str]:
    try:
        if path.resolve() == Path("/usr/bin/snap"):
            return None
    except Exception:
        pass
    # Prefer real Chrome ELF over wrapper script.
    if path.name in ("google-chrome", "google-chrome-stable"):
        real = Path("/opt/google/chrome/chrome")
        if real.is_file():
            return str(real)
    if path.as_posix() == "/opt/google/chrome/google-chrome":
        real = Path("/opt/google/chrome/chrome")
        if real.is_file():
            return str(real)
    if path.is_file():
        return str(path)
    return None


def resolve_chrome_binary() -> Optional[str]:
    for var in _ENV_VARS:
        value = os.environ.get(var)
        if not value:
            continue
        path = Path(value).expanduser()
        normalized = _normalize_chrome_path(path)
        if normalized:
            return normalized

    preferred_paths = (
        "/opt/google/chrome/chrome",
        "/opt/google/chrome/google-chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium-browser",
        "/usr/bin/chromium",
        "/snap/bin/chromium",
        "/usr/bin/google-chrome",
    )
    for path in preferred_paths:
        path_obj = Path(path)
        normalized = _normalize_chrome_path(path_obj)
        if normalized:
            return normalized

    candidates = (
        "chromium-browser",
        "chromium",
        "google-chrome",
        "google-chrome-stable",
        "chrome",
    )
    for name in candidates:
        path = shutil.which(name)
        if not path:
            continue
        path_obj = Path(path)
        normalized = _normalize_chrome_path(path_obj)
        if normalized:
            return normalized

    return None


def ensure_user_data_dir(options) -> Optional[str]:
    for arg in getattr(options, "arguments", []) or []:
        if arg.startswith("--user-data-dir"):
            return None
    profile_dir = Path(tempfile.mkdtemp(prefix="chrome-profile-")).resolve()
    options.add_argument(f"--user-data-dir={profile_dir}")
    return str(profile_dir)


def ensure_common_args(options) -> None:
    existing = set(getattr(options, "arguments", []) or [])
    for arg in _COMMON_ARGS:
        if arg not in existing:
            options.add_argument(arg)

def _read_chrome_version(chrome_bin: str) -> Optional[str]:
    try:
        output = subprocess.check_output(
            [chrome_bin, "--version"],
            stderr=subprocess.STDOUT,
            text=True,
        ).strip()
    except Exception:
        return None
    match = re.search(r"(\\d+\\.\\d+\\.\\d+\\.\\d+)", output)
    return match.group(1) if match else None


def _pick_best_version(versions: list[dict], major: str) -> Optional[dict]:
    best = None
    best_tuple = None
    for item in versions:
        version = item.get("version")
        if not version or not version.startswith(f"{major}."):
            continue
        try:
            parts = tuple(int(p) for p in version.split("."))
        except Exception:
            continue
        if best_tuple is None or parts > best_tuple:
            best_tuple = parts
            best = item
    return best


def _download_chromedriver(chrome_bin: str) -> Optional[str]:
    version = _read_chrome_version(chrome_bin)
    if not version:
        return None
    major = version.split(".")[0]
    url = "https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json"
    try:
        with urllib.request.urlopen(url, timeout=30) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None
    best = _pick_best_version(payload.get("versions", []), major)
    if not best:
        return None
    downloads = best.get("downloads", {}).get("chromedriver", [])
    driver_url = None
    for item in downloads:
        if item.get("platform") == "linux64":
            driver_url = item.get("url")
            break
    if not driver_url:
        return None

    base_root = Path.home() / ".cache" / "selenium-drivers"
    try:
        base_root.mkdir(parents=True, exist_ok=True)
    except Exception:
        base_root = Path(tempfile.gettempdir()) / "selenium-drivers"
        base_root.mkdir(parents=True, exist_ok=True)
    base_dir = base_root / best["version"]
    driver_path = base_dir / "chromedriver-linux64" / "chromedriver"
    if driver_path.is_file():
        return str(driver_path)

    base_dir.mkdir(parents=True, exist_ok=True)
    zip_path = base_dir / "chromedriver.zip"
    try:
        with urllib.request.urlopen(driver_url, timeout=60) as resp:
            zip_path.write_bytes(resp.read())
        with zipfile.ZipFile(zip_path) as zf:
            zf.extractall(base_dir)
        if driver_path.is_file():
            driver_path.chmod(driver_path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
            return str(driver_path)
    except Exception:
        return None
    return None


def resolve_chromedriver(chrome_bin: str) -> Optional[str]:
    for var in _DRIVER_ENV_VARS:
        value = os.environ.get(var)
        if not value:
            continue
        path = Path(value).expanduser()
        if path.is_file() and not _is_snap_wrapper(path):
            return str(path)

    path = shutil.which("chromedriver")
    if path:
        path_obj = Path(path)
        if path_obj.is_file() and not _is_snap_wrapper(path_obj):
            return str(path_obj)

    home_fallbacks = (
        Path.home() / "temp2" / "bin" / "chromedriver",
    )
    for path_obj in home_fallbacks:
        if path_obj.is_file() and not _is_snap_wrapper(path_obj):
            return str(path_obj)

    return _download_chromedriver(chrome_bin)


def prepare_chrome_service(options) -> ChromeService:
    chrome_bin = resolve_chrome_binary()
    if chrome_bin:
        options.binary_location = chrome_bin
        ensure_common_args(options)
        ensure_user_data_dir(options)
        driver_path = resolve_chromedriver(chrome_bin)
        if driver_path:
            return ChromeService(executable_path=driver_path)
        raise RuntimeError(
            "ChromeDriver not found. Set CHROMEDRIVER to a valid binary path or "
            "install a matching chromedriver. Auto-download failed or is blocked."
        )
    raise RuntimeError(
        "Chrome/Chromium binary not found. Install Chrome/Chromium or set CHROME_BIN "
        "to the full path (e.g. /opt/google/chrome/google-chrome)."
    )
