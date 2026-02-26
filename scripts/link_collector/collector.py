# -*- coding: utf-8 -*-
import argparse
import base64
import json
import re
import time
import random
import html as html_lib
from pathlib import Path
from typing import Callable, List, Set, Optional, Tuple
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
import threading
from urllib.parse import unquote, urlparse, parse_qs, urljoin, urlencode
import shutil
import urllib.request
import tempfile
import subprocess
import sys
import signal
import os


from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC
from selenium.common.exceptions import TimeoutException, WebDriverException
from chrome_utils import prepare_chrome_service


OUTPUT_LOCK = threading.Lock()


def make_driver(headless: bool) -> webdriver.Chrome:
    options = webdriver.ChromeOptions()

    # Не ждём полной загрузки всех ресурсов (ускоряет и избегает "вечной загрузки")
    options.page_load_strategy = "eager"

    if headless:
        # Chrome 109+ recommended
        options.add_argument("--headless=new")

    # Часто помогает, чтобы autoplay не требовал жеста
    options.add_argument("--autoplay-policy=no-user-gesture-required")
    options.add_argument("--mute-audio")
    options.add_argument("--disable-gpu")
    options.add_argument("--window-size=1366,768")
    options.add_argument("--disable-extensions")
    options.add_argument("--disable-default-apps")
    options.add_argument("--disable-background-networking")
    options.add_argument("--disable-sync")
    options.add_argument("--no-first-run")
    options.add_argument("--no-default-browser-check")
    options.add_argument("--disable-features=Translate,MediaRouter")
    options.add_argument("--log-level=3")
    # Suppress ChromeDriver/Chrome noise in console.
    options.add_experimental_option("excludeSwitches", ["enable-logging"])

    profile_dir = Path(tempfile.mkdtemp(prefix="shiki-kodik-")).resolve()
    options.add_argument(f"--user-data-dir={profile_dir}")

    # Включаем performance лог (куда Chrome пишет CDP события, включая Network.*)
    options.set_capability("goog:loggingPrefs", {"performance": "ALL"})

    service = prepare_chrome_service(options)
    driver = webdriver.Chrome(service=service, options=options)
    driver._profile_dir = str(profile_dir)

    # Включаем Network в CDP (не всегда обязательно, но полезно)
    try:
        driver.execute_cdp_cmd("Network.enable", {})
    except Exception:
        pass

    return driver


def cleanup_driver(driver: webdriver.Chrome) -> None:
    profile_dir = getattr(driver, "_profile_dir", None)
    try:
        driver.quit()
    except Exception:
        pass

    if profile_dir:
        try:
            if sys.platform.startswith("win"):
                subprocess.run(
                    [
                        "taskkill",
                        "/F",
                        "/T",
                        "/FI",
                        f"CommandLine like '%{profile_dir}%'",
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False,
                )
        except Exception:
            pass
        try:
            shutil.rmtree(profile_dir, ignore_errors=True)
        except Exception:
            pass


def kill_chrome_processes() -> None:
    try:
        if sys.platform.startswith("win"):
            subprocess.run(
                ["taskkill", "/F", "/T", "/IM", "chrome.exe"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
            subprocess.run(
                ["taskkill", "/F", "/T", "/IM", "chromedriver.exe"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
    except Exception:
        pass


def safe_get(
    driver: webdriver.Chrome,
    url: str,
    label: str = "page",
    retries: int = 10,
    delay_sec: float = 1.5,
) -> bool:
    for attempt in range(1, max(1, retries) + 1):
        try:
            driver.get(url)
            return True
        except TimeoutException:
            print("[!] Таймаут загрузки страницы, продолжаю...")
        except WebDriverException as exc:
            msg = exc.msg if hasattr(exc, "msg") else str(exc)
            print(f"[!] Ошибка загрузки {label}: {msg}")
        if attempt < retries:
            print(f"[i] Повтор загрузки {label} ({attempt}/{retries})...")
            time.sleep(delay_sec)
    return False


def is_shikimori_url(url: str) -> bool:
    try:
        host = urlparse(url).netloc.lower()
    except Exception:
        return False
    return ("shikimori" in host) or ("shiki.one" in host)


def maybe_mark_episode_progress(args, result: dict) -> None:
    progress_path = getattr(args, "progress_path", None)
    progress_state = getattr(args, "progress_state", None)
    progress_lock = getattr(args, "progress_lock", None)
    if not progress_path or not progress_state:
        return
    if getattr(args, "no_resume", False):
        return
    if not is_episode_done(args, result):
        return
    key_url = result.get("url") or result.get("input_url")
    if not key_url:
        return
    try:
        key = normalize_url(key_url)
    except Exception:
        key = key_url
    lock = progress_lock or threading.Lock()
    with lock:
        progress_state.setdefault("episodes", set()).add(key)
        save_progress(progress_path, progress_state)


def load_progress(path: Path) -> dict:
    if not path.exists():
        return {"titles": set(), "episodes": set()}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        # Backward compat: list means titles only
        if isinstance(data, list):
            return {"titles": set(str(x) for x in data), "episodes": set()}
        if isinstance(data, dict):
            titles = set(str(x) for x in (data.get("titles") or []))
            episodes = set(str(x) for x in (data.get("episodes") or []))
            return {"titles": titles, "episodes": episodes}
    except Exception:
        pass
    return {"titles": set(), "episodes": set()}


def save_progress(path: Path, progress: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        data = {
            "titles": sorted(progress.get("titles") or []),
            "episodes": sorted(progress.get("episodes") or []),
        }
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def load_extract_progress(path: Path) -> set:
    if not path.exists():
        return set()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return set(str(x) for x in data)
    except Exception:
        pass
    return set()


def save_extract_progress(path: Path, items: set) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        data = sorted(items)
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


USER_SCRIPT_REQUIRE_RE = re.compile(r"^\s*//\s*@require\s+(\S+)", re.M)
USER_SCRIPT_HEADER_RE = re.compile(r"^\s*//\s*==UserScript==", re.M)
USER_SCRIPT_END_RE = re.compile(r"^\s*//\s*==/UserScript==", re.M)


def find_userscript_file(path: Path) -> Optional[Path]:
    if path.is_file():
        return path
    if path.is_dir():
        preferred_names = (
            "ShikiPlayer.user.js",
            "shikiplayer.user.js",
            "shikiPlayerTamper",
            "shikiplayertamper",
        )
        for name in preferred_names:
            candidate = path / name
            if candidate.is_file():
                return candidate
        for pattern in ("*.user.js", "*.js"):
            for candidate in sorted(path.glob(pattern)):
                if candidate.is_file():
                    return candidate
    return None


def split_userscript(text: str) -> Tuple[str, str]:
    start = USER_SCRIPT_HEADER_RE.search(text)
    end = USER_SCRIPT_END_RE.search(text)
    if not start or not end or end.start() <= start.start():
        return "", text
    header = text[start.start() : end.end()]
    body = text[end.end() :]
    return header, body


def fetch_text(url: str, timeout: int = 12) -> str:
    headers = {"User-Agent": "Mozilla/5.0"}
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", "ignore")


def load_userscript(path: Optional[Path]) -> Optional[str]:
    if not path:
        return None
    script_file = find_userscript_file(path)
    if not script_file:
        print(f"[!] Tamper script not found: {path}")
        return None
    try:
        raw = script_file.read_text(encoding="utf-8", errors="ignore")
    except Exception as exc:
        print(f"[!] Failed to read tamper script: {script_file} ({exc})")
        return None

    header, body = split_userscript(raw)
    requires = USER_SCRIPT_REQUIRE_RE.findall(header or "")
    deps: List[str] = []
    for req_url in requires:
        try:
            deps.append(fetch_text(req_url))
        except Exception as exc:
            print(f"[!] Failed to load @require {req_url}: {exc}")
    combined = "\n".join(deps + [body]).strip()
    if not combined:
        print(f"[!] Tamper script is empty: {script_file}")
        return None
    return combined


def extract_kodik_credentials(script_text: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    if not script_text:
        return None, None
    token = None
    uid = None
    m = re.search(r"kodikToken\s*=\s*['\"]([^'\"]+)['\"]", script_text)
    if m:
        token = m.group(1).strip()
    m = re.search(r"kodikUid\s*=\s*['\"]([^'\"]*)['\"]", script_text)
    if m:
        uid = m.group(1).strip()
    return token, uid


def fetch_kodik_results(shikimori_id: int, token: str, timeout: int = 8) -> List[dict]:
    if not token or not shikimori_id:
        return []
    url = (
        "https://kodikapi.com/search?"
        + urlencode({"token": token, "shikimori_id": str(shikimori_id)})
    )
    try:
        raw = fetch_text(url, timeout=timeout)
    except Exception:
        return []
    try:
        data = json.loads(raw)
    except Exception:
        return []
    results = data.get("results") if isinstance(data, dict) else None
    return results if isinstance(results, list) else []


def build_kodik_iframe_url(
    result: dict,
    uid: Optional[str] = None,
    episode: str = "1",
    start_from: str = "0",
) -> Optional[str]:
    link = (result.get("link") or "").strip()
    if not link:
        return None
    if link.startswith("//"):
        link = "https:" + link
    elif "://" not in link:
        link = "https://" + link
    try:
        parsed = urlparse(link)
    except Exception:
        return link
    qs = parse_qs(parsed.query)
    if episode:
        qs["episode"] = [str(episode)]
    if start_from:
        qs["start_from"] = [str(start_from)]
    if uid is not None:
        qs["uid"] = [str(uid)]
    return parsed._replace(query=urlencode(qs, doseq=True)).geturl()


def expand_kodik_episode_range(base_url: str, count: int) -> List[str]:
    if not base_url or not count or count <= 0:
        return []
    urls: List[str] = []
    for i in range(1, count + 1):
        urls.append(set_episode_in_url(base_url, str(i)))
    return urls


POLYFILLS_JS = """
if (!window.__AFG_TAMPER_POLYFILLS__) {
  window.__AFG_TAMPER_POLYFILLS__ = true;
  window.unsafeWindow = window;
  if (!window.GM) {
    window.GM = {};
  }
  if (!window.GM_addStyle) {
    window.GM_addStyle = function(css) {
      try {
        var style = document.createElement('style');
        style.textContent = css || '';
        document.head.appendChild(style);
      } catch (e) {}
    };
  }
  if (!window.GM_getValue) {
    window.GM_getValue = function(key, defValue) {
      try {
        var value = localStorage.getItem('gm_' + key);
        if (value === null || value === undefined) return defValue;
        return JSON.parse(value);
      } catch (e) {
        return defValue;
      }
    };
  }
  if (!window.GM_setValue) {
    window.GM_setValue = function(key, value) {
      try {
        localStorage.setItem('gm_' + key, JSON.stringify(value));
      } catch (e) {}
    };
  }
  if (!window.GM_deleteValue) {
    window.GM_deleteValue = function(key) {
      try { localStorage.removeItem('gm_' + key); } catch (e) {}
    };
  }
  if (!window.GM_listValues) {
    window.GM_listValues = function() {
      try {
        return Object.keys(localStorage || {}).filter(function(k) { return k.indexOf('gm_') === 0; })
          .map(function(k) { return k.slice(3); });
      } catch (e) {
        return [];
      }
    };
  }
  if (!window.GM_xmlhttpRequest) {
    window.GM_xmlhttpRequest = function(opts) {
      try {
        var xhr = new XMLHttpRequest();
        var method = (opts && opts.method) ? opts.method : 'GET';
        xhr.open(method, opts.url, true);
        if (opts.responseType) xhr.responseType = opts.responseType;
        if (opts.headers) {
          Object.keys(opts.headers).forEach(function(key) {
            xhr.setRequestHeader(key, opts.headers[key]);
          });
        }
        xhr.onload = function() {
          if (opts.onload) {
            opts.onload({
              responseText: xhr.responseText,
              response: xhr.response,
              status: xhr.status,
              statusText: xhr.statusText,
              readyState: xhr.readyState,
              responseHeaders: xhr.getAllResponseHeaders(),
              finalUrl: opts.url
            });
          }
        };
        xhr.onerror = function() {
          if (opts.onerror) {
            opts.onerror({
              status: xhr.status,
              statusText: xhr.statusText
            });
          }
        };
        xhr.send(opts.data || null);
      } catch (e) {}
    };
  }
  if (!window.GM.xmlHttpRequest) {
    window.GM.xmlHttpRequest = function(opts) {
      return window.GM_xmlhttpRequest(opts);
    };
  }
}
"""


def inject_userscript(driver: webdriver.Chrome, script_text: str) -> bool:
    if not script_text:
        return False
    try:
        already = driver.execute_script("return !!window.__AFG_TAMPER_INJECTED__;")
        if already:
            return True
    except Exception:
        pass
    try:
        driver.execute_script(POLYFILLS_JS)
        driver.execute_script("window.__AFG_TAMPER_INJECTED__ = true;")
        driver.execute_script(script_text)
        return True
    except Exception as exc:
        print(f"[!] Tamper script inject failed: {exc}")
        return False


def extract_kodik_urls_from_html(html: str, base_url: str) -> List[str]:
    if not html:
        return []
    html = html.replace("\\u002F", "/").replace("\\/", "/")
    urls: List[str] = []
    for match in re.findall(r'(https?:)?//[^"\'<>\s]+', html):
        if "kodik" not in match.lower():
            continue
        url = match
        if url.startswith("//"):
            url = "https:" + url
        urls.append(url)
    for attr in re.findall(r'(?:href|data-src|data-url)=["\']([^"\']+)["\']', html):
        if "kodik" not in attr.lower():
            continue
        url = attr
        if url.startswith("//"):
            url = "https:" + url
        elif url.startswith("/"):
            url = urljoin(base_url, url)
        urls.append(url)
    # unique
    seen = set()
    uniq = []
    for url in urls:
        if url in seen:
            continue
        seen.add(url)
        uniq.append(url)
    return uniq


def find_kodik_iframe_sources(driver: webdriver.Chrome, timeout: int = 12) -> List[str]:
    end = time.time() + timeout
    while time.time() < end:
        iframe_srcs = get_iframe_sources(driver)
        kodik_srcs = [s for s in iframe_srcs if "kodik" in s.lower()]
        if kodik_srcs:
            return kodik_srcs
        # fallback: scan html for kodik urls
        try:
            html = driver.page_source or ""
        except Exception:
            html = ""
        kodik_srcs = extract_kodik_urls_from_html(html, driver.current_url)
        if kodik_srcs:
            return kodik_srcs
        time.sleep(0.3)
    return []


def try_click_play(driver: webdriver.Chrome, timeout: int = 10) -> bool:
    """
    Пытается нажать кнопку Play типичными способами.
    Возвращает True если клик удалось сделать (не гарантирует, что видео реально пошло).
    """

    def js_click(el) -> bool:
        try:
            driver.execute_script("arguments[0].scrollIntoView({block:'center'});", el)
            driver.execute_script(
                """
                const el = arguments[0];
                const ev = (type) => new MouseEvent(type, {bubbles:true, cancelable:true, view:window});
                el.dispatchEvent(ev('pointerdown'));
                el.dispatchEvent(ev('mousedown'));
                el.dispatchEvent(ev('pointerup'));
                el.dispatchEvent(ev('mouseup'));
                el.dispatchEvent(ev('click'));
                return true;
                """,
                el,
            )
            return True
        except Exception:
            try:
                el.click()
                return True
            except Exception:
                return False

    # Набор распространённых селекторов (video.js, youtube-like, generic)
    css_candidates = [
        "a.play_button",
        ".play_button",
        "button[aria-label*='play' i]",
        "button[title*='play' i]",
        "button[class*='play' i]",
        ".vjs-big-play-button",
        ".ytp-large-play-button",
        ".jw-icon-playback",
        ".jw-display-icon-container",
        "[data-testid*='play' i]",
    ]

    xpath = (
        "//*[self::button or self::div or self::span or self::a]"
        "[contains(translate(@aria-label,'PLAY','play'),'play')"
        " or contains(translate(@title,'PLAY','play'),'play')"
        " or contains(translate(@class,'PLAY','play'),'play')"
        " or normalize-space()='Play' or normalize-space()='▶']"
    )

    svg_xpath_candidates = [
        "//path[contains(@class,'hover') and contains(@class,'fill')"
        " and contains(@d,'M85.5 0h-83')]"
    ]

    def try_once() -> bool:
        # CSS candidates
        for sel in css_candidates:
            try:
                for el in driver.find_elements(By.CSS_SELECTOR, sel):
                    if js_click(el):
                        return True
            except Exception:
                pass

        # XPath candidates
        try:
            for el in driver.find_elements(By.XPATH, xpath):
                if js_click(el):
                    return True
        except Exception:
            pass

        # SVG path
        for xp in svg_xpath_candidates:
            try:
                for path_el in driver.find_elements(By.XPATH, xp):
                    if js_click(path_el):
                        return True
            except Exception:
                pass

        # <video> click
        try:
            for video in driver.find_elements(By.CSS_SELECTOR, "video"):
                driver.execute_script("arguments[0].scrollIntoView({block:'center'});", video)
                ActionChains(driver).move_to_element(video).click().perform()
                return True
        except Exception:
            pass

        # Fallback: click center
        try:
            body = driver.find_element(By.TAG_NAME, "body")
            ActionChains(driver).move_to_element_with_offset(body, 600, 350).click().perform()
            return True
        except Exception:
            return False

    def try_iframes() -> bool:
        try:
            frames = driver.find_elements(By.TAG_NAME, "iframe")
        except Exception:
            frames = []
        for frame in frames:
            try:
                frame_id = (frame.get_attribute("id") or "").lower()
                if frame_id == "local-storage-iframe":
                    continue
                driver.switch_to.frame(frame)
                if try_once():
                    driver.switch_to.default_content()
                    return True
            except Exception:
                pass
            finally:
                try:
                    driver.switch_to.default_content()
                except Exception:
                    pass
        return False

    end = time.time() + timeout
    while time.time() < end:
        if try_once():
            return True
        if try_iframes():
            return True
        time.sleep(0.3)

    return False


def collect_manifests_from_network(
    driver: webdriver.Chrome, timeout: int = 20
) -> Tuple[List[str], List[str], List[str]]:
    """
    Парсит performance log и вытаскивает URL манифестов (.m3u8 / .mpd).
    Ждёт до timeout секунд, регулярно опрашивая логи.
    """
    end = time.time() + timeout
    found_m3u8: Set[str] = set()
    found_mpd: Set[str] = set()
    candidates: Set[str] = set()
    checked_bodies: Set[str] = set()
    url_m3u8 = re.compile(r"(?:https?:)?//[^\\s'\"<>]+?\\.m3u8[^\\s'\"<>]*", re.I)
    url_mpd = re.compile(r"(?:https?:)?//[^\\s'\"<>]+?\\.mpd[^\\s'\"<>]*", re.I)

    def add_candidate(url: str):
        low = url.lower()
        if any(k in low for k in ("manifest", "playlist", "m3u8", "mpd", "hls", "dash")):
            candidates.add(url)

    while time.time() < end:
        try:
            logs = driver.get_log("performance")
        except Exception:
            logs = []

        for entry in logs:
            try:
                message = json.loads(entry["message"])["message"]
                method = message.get("method", "")
                params = message.get("params", {})

                # Запросы
                if method == "Network.requestWillBeSent":
                    url = params.get("request", {}).get("url", "")
                    low = url.lower()
                    if ".m3u8" in low:
                        found_m3u8.add(url)
                    elif ".mpd" in low:
                        found_mpd.add(url)
                    else:
                        add_candidate(url)

                # Иногда полезно ловить и responseReceived
                elif method == "Network.responseReceived":
                    response = params.get("response", {})
                    url = response.get("url", "")
                    low = url.lower()
                    mime = (response.get("mimeType", "") or "").lower()
                    if ".m3u8" in low or "mpegurl" in mime:
                        found_m3u8.add(url)
                    elif ".mpd" in low or "dash+xml" in mime:
                        found_mpd.add(url)
                    else:
                        add_candidate(url)

                    # Пробуем вытащить .m3u8 из JSON/JS ответов
                    request_id = params.get("requestId")
                    if (
                        request_id
                        and request_id not in checked_bodies
                        and (
                            "json" in mime
                            or "javascript" in mime
                            or "text" in mime
                            or any(k in low for k in ("kodik", "player", "serialize", "api", "video"))
                        )
                    ):
                        checked_bodies.add(request_id)
                        try:
                            body_resp = driver.execute_cdp_cmd(
                                "Network.getResponseBody", {"requestId": request_id}
                            )
                            body = body_resp.get("body", "") or ""
                            if body_resp.get("base64Encoded"):
                                try:
                                    body = base64.b64decode(body).decode("utf-8", "ignore")
                                except Exception:
                                    pass
                            body = body.replace("\\/", "/").replace("\\u002F", "/")
                            if "%2F" in body or "%3A" in body:
                                try:
                                    body = unquote(body)
                                except Exception:
                                    pass
                            for m in url_m3u8.findall(body):
                                if m.startswith("//"):
                                    found_m3u8.add("https:" + m)
                                else:
                                    found_m3u8.add(m)
                            for m in url_mpd.findall(body):
                                if m.startswith("//"):
                                    found_mpd.add("https:" + m)
                                else:
                                    found_mpd.add(m)
                        except Exception:
                            pass

            except Exception:
                continue

        if found_m3u8:
            break

        time.sleep(0.25)

    return sorted(found_m3u8), sorted(found_mpd), sorted(candidates)[:10]


def normalize_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        raise ValueError("URL пустой.")

    if "://" not in url:
        url = "https://" + url

    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Схема URL должна быть http или https.")
    if not parsed.netloc:
        raise ValueError("В URL не найден домен.")

    return url


def get_iframe_sources(driver: webdriver.Chrome) -> List[str]:
    srcs: List[str] = []
    try:
        frames = driver.find_elements(By.TAG_NAME, "iframe")
    except Exception:
        frames = []
    for frame in frames:
        try:
            frame_id = (frame.get_attribute("id") or "").lower()
            if frame_id == "local-storage-iframe":
                continue
            src = frame.get_attribute("src") or frame.get_attribute("data-src") or ""
            src = src.strip()
            if not src:
                continue
            if src.startswith("//"):
                src = "https:" + src
            srcs.append(src)
        except Exception:
            continue
    # уникализируем, сохраняя порядок
    seen = set()
    uniq = []
    for s in srcs:
        if s not in seen:
            seen.add(s)
            uniq.append(s)
    return uniq


def extract_title(driver: webdriver.Chrome, timeout: int = 6) -> Optional[str]:
    selectors = [
        ".ac_c h1 a",
        ".ac_c h1",
        "h1[itemprop='name']",
        ".b-db_entry h1",
        ".b-title",
        ".b-anime__title",
        "h1 a",
        "h1",
    ]
    end = time.time() + timeout
    while time.time() < end:
        try:
            for sel in selectors:
                for el in driver.find_elements(By.CSS_SELECTOR, sel):
                    text = (el.text or "").strip()
                    if text:
                        return text
        except Exception:
            pass
        time.sleep(0.2)

    try:
        html = driver.page_source or ""
        m = re.search(r"<h1[^>]*>\\s*(?:<a[^>]*>)?\\s*([^<]+)", html, re.I)
        if m:
            return html_lib.unescape(m.group(1).strip())
        og = re.search(r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']', html, re.I)
        if og:
            return html_lib.unescape(og.group(1).strip())
    except Exception:
        pass

    return None


def try_resolve_moved_page(driver: webdriver.Chrome) -> Optional[str]:
    """
    Shikimori sometimes shows "Страница переехала" with a link to the new page.
    Try to find the destination URL and return it.
    """
    try:
        title = (driver.title or "").strip().lower()
    except Exception:
        title = ""
    if "переехала" not in title:
        try:
            h1 = driver.find_elements(By.CSS_SELECTOR, "h1, h2")
            for el in h1:
                txt = (el.text or "").strip().lower()
                if "переехала" in txt:
                    title = txt
                    break
        except Exception:
            pass
    if "переехала" not in title:
        return None

    try:
        for el in driver.find_elements(By.CSS_SELECTOR, "a[href]"):
            href = el.get_attribute("href") or ""
            if "/animes/" in href:
                return href
    except Exception:
        pass

    try:
        html = driver.page_source or ""
        m = re.search(r'href="([^"]+?/animes/\\d+[^"]*)"', html)
        if m:
            href = m.group(1)
            if href.startswith("//"):
                return "https:" + href
            if href.startswith("/"):
                return urljoin(driver.current_url, href)
            return href
    except Exception:
        pass

    return None


def extract_shikimori_entry_id(driver: webdriver.Chrome) -> Optional[int]:
    try:
        raw = driver.execute_script(
            "return document.querySelector('.b-db_entry .b-user_rate')?.getAttribute('data-entry');"
        )
        if raw:
            data = json.loads(raw)
            if isinstance(data, dict) and isinstance(data.get("id"), int):
                return data["id"]
    except Exception:
        pass
    try:
        html = driver.page_source or ""
    except Exception:
        html = ""
    if not html:
        return None
    m = re.search(r'data-entry="([^"]+)"', html)
    if not m:
        return None
    try:
        raw = html_lib.unescape(m.group(1))
        data = json.loads(raw)
        if isinstance(data, dict) and isinstance(data.get("id"), int):
            return data["id"]
    except Exception:
        return None
    return None


def extract_shikimori_episode_count(driver: webdriver.Chrome) -> Optional[int]:
    try:
        raw = driver.execute_script(
            "return document.querySelector('.b-db_entry .b-user_rate')?.getAttribute('data-entry');"
        )
        if raw:
            data = json.loads(raw)
            if isinstance(data, dict):
                for key in ("episodes", "episodes_aired", "episodes_total"):
                    value = data.get(key)
                    if isinstance(value, int) and value > 0:
                        return value
    except Exception:
        pass
    try:
        html = driver.page_source or ""
    except Exception:
        html = ""
    if not html:
        return None
    m = re.search(r'data-entry="([^"]+)"', html)
    if not m:
        return None
    try:
        raw = html_lib.unescape(m.group(1))
        data = json.loads(raw)
        if isinstance(data, dict):
            for key in ("episodes", "episodes_aired", "episodes_total"):
                value = data.get(key)
                if isinstance(value, int) and value > 0:
                    return value
    except Exception:
        return None
    return None


def is_bad_title(title: str) -> bool:
    t = (title or "").strip().lower()
    if not t:
        return True
    bad_markers = [
        "кажется, что-то пошло",
        "ошибка",
        "error",
        "not found",
        "404",
    ]
    return any(marker in t for marker in bad_markers)


def extract_slug_from_url(url: str) -> Optional[str]:
    try:
        parsed = urlparse(url)
        parts = [p for p in parsed.path.split("/") if p]
        if "anime" in parts:
            idx = parts.index("anime")
            if idx + 1 < len(parts):
                slug = parts[idx + 1]
                slug = re.sub(r"^\d+[-–]+", "", slug)
                return slug.strip().lower() or None
        if "animes" in parts:
            idx = parts.index("animes")
            if idx + 1 < len(parts):
                slug = parts[idx + 1]
                slug = re.sub(r"^\d+[-–]+", "", slug)
                return slug.strip().lower() or None
    except Exception:
        pass
    return None


def derive_title_from_url(url: str) -> Optional[str]:
    try:
        parsed = urlparse(url)
        parts = [p for p in parsed.path.split("/") if p]
        # Expect: /ru/anime/12--one-piece-anime/watch
        if "anime" in parts:
            idx = parts.index("anime")
            if idx + 1 < len(parts):
                slug = parts[idx + 1]
                # strip leading id like "12--"
                slug = re.sub(r"^\d+[-–]+", "", slug)
                slug = slug.replace("-", " ").strip()
                if slug:
                    return slug
        if "animes" in parts:
            idx = parts.index("animes")
            if idx + 1 < len(parts):
                slug = parts[idx + 1]
                slug = re.sub(r"^\d+[-–]+", "", slug)
                slug = slug.replace("-", " ").strip()
                if slug:
                    return slug
    except Exception:
        pass
    return None


def load_title_map(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_title_map(path: Path, mapping: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(mapping, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def resolve_input_path(path_str: str, base_dir: Path, repo_root: Optional[Path] = None) -> Path:
    path = Path(path_str)
    if path.is_absolute():
        return path
    cwd_candidate = Path.cwd() / path
    if cwd_candidate.exists():
        return cwd_candidate
    if path.exists():
        return path
    base_candidate = base_dir / path
    if base_candidate.exists():
        return base_candidate
    if repo_root:
        repo_candidate = repo_root / path
        if repo_candidate.exists():
            return repo_candidate
    return base_candidate


def resolve_output_path(path_str: str, base_dir: Path, repo_root: Optional[Path] = None) -> Path:
    path = Path(path_str)
    if path.is_absolute():
        return path
    if repo_root:
        normalized = str(path).replace("\\", "/")
        base_norm = str(base_dir).replace("\\", "/")
        if normalized.startswith("scripts/") and base_norm.endswith("/scripts/link_collector"):
            return repo_root / path
    return base_dir / path


def resolve_repo_path(repo_root: Path, value: str) -> Path:
    path = Path(value)
    return path if path.is_absolute() else repo_root / path


def load_dataset_config(repo_root: Path) -> dict:
    config_path = repo_root / "dataset.config.json"
    if not config_path.exists():
        return {}
    try:
        raw = config_path.read_text(encoding="utf-8")
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def find_repo_root(start: Path) -> Path:
    for candidate in [start, *start.parents]:
        if (candidate / "package.json").exists() or (candidate / ".git").exists():
            return candidate
    return start


def load_links(path: Path) -> List[str]:
    try:
        # utf-8-sig strips BOM so the first URL doesn't get a hidden prefix
        text = path.read_text(encoding="utf-8-sig", errors="ignore")
    except Exception:
        return []
    urls: List[str] = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        urls.append(line)
    return urls


def append_result(path: Path, result: dict) -> None:
    # Guard: only write structured results from this script
    if not isinstance(result, dict) or "timestamp" not in result:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT_LOCK:
        with path.open("a", encoding="utf-8") as f:
            f.write("=== RESULT ===\n")
            f.write(json.dumps(result, ensure_ascii=False))
            f.write("\n\n")


def parse_quality(value: str) -> Optional[int]:
    if not value:
        return None
    v = str(value).strip().lower().replace("p", "")
    if v.isdigit():
        return int(v)
    return None


def replace_quality_last_segment(url: str, target: int, from_q: int = 360) -> str:
    try:
        parsed = urlparse(url)
    except Exception:
        return url
    if not parsed.path:
        return url
    parts = parsed.path.split("/")
    last = parts[-1]
    new_last = last
    # заменяем 360 только в последнем сегменте
    new_last = re.sub(rf"(?<!\\d){from_q}(?!\\d)", str(target), new_last, count=1)
    if new_last == last and (f"{from_q}.mp4" in last):
        new_last = last.replace(f"{from_q}.mp4", f"{target}.mp4", 1)
    parts[-1] = new_last
    new_path = "/".join(parts)
    return parsed._replace(path=new_path).geturl()


def prefer_quality_m3u8(links: List[str], target: int) -> Tuple[List[str], Optional[str]]:
    if not links or not target:
        return links, None
    preferred = replace_quality_last_segment(links[0], target)
    if preferred != links[0]:
        links = [preferred] + [u for u in links if u != preferred]
    return links, preferred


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


def sanitize_title(title: str) -> str:
    if not title:
        return "unknown"
    t = title.strip()
    # Keep only left part before slash
    if " / " in t:
        t = t.split(" / ", 1)[0].strip()
    t = re.sub(r"[\\\\/:*?\"<>|]", "_", t)
    t = re.sub(r"\\s+", " ", t).strip()
    return t or "unknown"


def derive_basename(url: str) -> str:
    try:
        parsed = urlparse(url)
        qs = parse_qs(parsed.query)
        ep = (
            qs.get("episode", [None])[0]
            or qs.get("episode_id", [None])[0]
            or qs.get("ep", [None])[0]
            or qs.get("e", [None])[0]
        )
        if ep:
            return f"episode_{ep}"
    except Exception:
        pass
    return "video"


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


def download_hls(
    m3u8_url: str, out_dir: Path, base_name: str, sample_count: int = 20
) -> Tuple[bool, Optional[str], str]:
    """
    Возвращает (ok, output_path, method)
    method: segments | error
    """
    out_dir.mkdir(parents=True, exist_ok=True)

    # Скачиваем плейлист и сохраняем только N равномерно распределенных сегментов
    try:
        text = _read_text(m3u8_url)
    except Exception:
        return False, None, "error"

    # master? выбираем первую variant (или 720 если есть)
    if "#EXT-X-STREAM-INF" in text:
        lines = [l.strip() for l in text.splitlines() if l.strip()]
        variants = []
        for i, line in enumerate(lines):
            if line.startswith("#EXT-X-STREAM-INF"):
                attrs = line.split(":", 1)[1] if ":" in line else ""
                res = re.search(r"RESOLUTION=(\\d+)x(\\d+)", attrs)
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
            m3u8_url = urljoin(m3u8_url, chosen)
            try:
                text = _read_text(m3u8_url)
            except Exception:
                return False, None, "error"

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
        return False, None, "error"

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

    indices = pick_evenly_spaced(sample_count, len(segs))
    seg_dir = out_dir / f"{base_name}_segments"
    seg_dir.mkdir(parents=True, exist_ok=True)
    try:
        if init_seg:
            _download_to_file(init_seg, seg_dir / "init")
        for idx in indices:
            seg = segs[idx]
            ext = Path(urlparse(seg).path).suffix or ".bin"
            _download_to_file(seg, seg_dir / f"seg_{idx:05d}{ext}")
        (seg_dir / "playlist.m3u8").write_text(text, encoding="utf-8")
        (seg_dir / "selected_indices.txt").write_text(
            "\n".join(str(i) for i in indices), encoding="utf-8"
        )
        return True, str(seg_dir), "segments"
    except Exception:
        return False, None, "error"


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
            m3u8_url = urljoin(m3u8_url, chosen)
            try:
                text = _read_text(m3u8_url)
            except Exception:
                return None, None, [], "playlist_read_failed", 0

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
        ext = Path(urlparse(seg_url).path).suffix or ".bin"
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


def extract_job_key(result: dict, base_name: str, title: str) -> str:
    m3u8 = result.get("preferred_m3u8") or (result.get("m3u8") or [None])[0]
    return f"{title}||{base_name}||{m3u8 or ''}"


def maybe_extract_frames(
    result: dict,
    args,
    repo_root: Path,
    sample_count: Optional[int],
) -> None:
    if not getattr(args, "extract_frames", False):
        return
    if not isinstance(result, dict):
        return

    count = int(sample_count if sample_count is not None else getattr(args, "sample_count", 0))
    result["download_sample_count"] = count

    if count <= 0:
        result["frames_skipped"] = True
        return

    candidates = build_m3u8_candidates(result)
    if not candidates:
        result["frames_error"] = "no_m3u8"
        return

    title = sanitize_title(result.get("title") or "unknown")
    base_name = derive_basename(result.get("url") or candidates[0])
    job_key = extract_job_key(result, base_name, title)

    progress_state = getattr(args, "extract_progress_state", None)
    progress_lock = getattr(args, "extract_progress_lock", None)
    already_done = False
    if progress_state is not None and progress_lock:
        with progress_lock:
            already_done = job_key in progress_state
    elif progress_state is not None:
        already_done = job_key in progress_state

    if already_done and not getattr(args, "force", False):
        result["frames_skipped"] = True
        frames_dir = getattr(args, "frames_dir", repo_root / "public" / "frames")
        result["frames_dir"] = str(frames_dir / title)
        return

    seg_root = getattr(args, "videos_dir", repo_root / "public" / "videos") / title
    seg_dir = None
    init_path = None
    segments: List[Path] = []
    reason = None
    failed = 0
    chosen_url = None

    log = getattr(args, "extract_log", None)
    for attempt, url in enumerate(candidates, start=1):
        if log:
            log(
                f"START {title} {base_name} segments={count} "
                f"url={url} attempt={attempt}/{len(candidates)}"
            )
        seg_dir, init_path, segments, reason, failed = download_segments(
            url,
            seg_root,
            base_name,
            count,
            use_jitter=True,
            jitter=getattr(args, "segment_jitter", 0.25),
        )
        if seg_dir and segments:
            chosen_url = url
            break
        if log:
            log(
                f"FAIL {title} {base_name} url={url} "
                f"reason={reason or 'download_failed'}"
            )

    if not seg_dir or not segments:
        result["downloaded"] = False
        result["download_error"] = reason or "download_failed"
        result["frames_error"] = "segments_download_failed"
        return

    if reason and log:
        log(
            f"PARTIAL {title} {base_name} reason={reason} "
            f"failed={failed} downloaded={len(segments)}"
        )

    if chosen_url and chosen_url != candidates[0] and log:
        log(f"FALLBACK {title} {base_name} url={chosen_url}")

    result["downloaded"] = True
    result["download_path"] = str(seg_dir)
    result["download_method"] = "segments"
    result["downloaded_count"] = len(segments)
    result["frames_url"] = chosen_url or candidates[0]
    if reason:
        result["download_error"] = reason

    segments = sorted(segments)
    if not segments:
        result["frames_error"] = "no_usable_segments"
        if not getattr(args, "keep_video", False):
            try:
                shutil.rmtree(seg_dir)
            except Exception:
                pass
        return

    frame_dir = getattr(args, "frames_dir", repo_root / "public" / "frames") / title
    saved_count = 0
    try:
        for i, segment_path in enumerate(segments, start=1):
            frame_index = str(i).zfill(4)
            output_name = f"{base_name}__{frame_index}.webp"
            frame_path = frame_dir / output_name
            if frame_path.exists() and not getattr(args, "force", False):
                saved_count += 1
                continue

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
                    getattr(args, "max_width", 1920),
                    getattr(args, "max_height", 1080),
                    getattr(args, "frame_quality", 80),
                )
                saved_count += 1
            except Exception as exc:
                if log:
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
    finally:
        if not getattr(args, "keep_video", False):
            try:
                shutil.rmtree(seg_dir)
                parent_dir = seg_dir.parent
                if parent_dir.exists() and parent_dir.is_dir():
                    if not any(parent_dir.iterdir()):
                        parent_dir.rmdir()
            except Exception:
                pass

    result["frames_saved"] = saved_count
    result["frames_dir"] = str(frame_dir)
    if saved_count == 0:
        result["frames_error"] = "no_frames_saved"
    elif log:
        log(
            f"DONE {title} {base_name} frames={saved_count} "
            f"downloaded={len(segments)}"
        )

    if saved_count > 0:
        progress_path = getattr(args, "extract_progress_path", None)
        if progress_state is not None and progress_path and progress_lock:
            with progress_lock:
                progress_state.add(job_key)
                save_extract_progress(progress_path, progress_state)
def process_loaded_page(
    driver: webdriver.Chrome,
    args,
    base_dir: Path,
    repo_root: Path,
    raw_url: str,
    actual_url: Optional[str] = None,
    return_to_handle: Optional[str] = None,
    default_title: Optional[str] = None,
) -> dict:
    result = {
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "input_url": raw_url,
        "url": None,
        "title": None,
        "clicked": False,
        "quality_target": args.quality,
        "quality_set": False,
        "m3u8": [],
        "mpd": [],
        "preferred_m3u8": None,
        "quality_notes": [],
        "candidates": [],
        "iframe_srcs": [],
        "source": None,
        "warnings": [],
        "error": None,
        "downloaded": False,
        "download_path": None,
        "download_method": None,
        "download_error": None,
        "download_sample_count": None,
        "downloaded_count": None,
        "frames_saved": 0,
        "frames_dir": None,
        "frames_error": None,
        "frames_skipped": False,
        "frames_url": None,
    }

    try:
        url = actual_url or driver.current_url
        result["url"] = url

        if driver.current_url.startswith("data:"):
            print("[!] Chrome открыл data:;. Обычно это значит, что URL передан некорректно.")
            result["warnings"].append("data_url_opened")
            if actual_url:
                result["warnings"].append("retry_pending")
                return result

        title = extract_title(driver)
        if not title or is_bad_title(title):
            fallback_title = default_title or derive_title_from_url(url)
            if fallback_title:
                result["title"] = fallback_title
                result["warnings"].append("title_fallback")
                print(f"[i] Title (fallback): {fallback_title}")
            else:
                result["warnings"].append("title_not_found")
        else:
            result["title"] = title
            print(f"[i] Title: {title}")

        if is_shikimori_url(url):
            tamper_text = getattr(args, "tamper_text", None)
            if tamper_text:
                print("[i] Внедряю shiki tamper-скрипт для Kodik...")
                injected = inject_userscript(driver, tamper_text)
                if injected:
                    time.sleep(0.6)
                    _ = find_kodik_iframe_sources(driver, timeout=getattr(args, "kodik_timeout", 12))
            else:
                result["warnings"].append("tamper_missing")
                print("[!] Tamper-скрипт не задан или не найден — Kodik может не появиться.")

        print("[i] Пробую нажать Play...")
        try:
            driver.get_log("performance")
        except Exception:
            pass

        before_handles = list(driver.window_handles)
        clicked = try_click_play(driver, timeout=args.click_timeout)
        result["clicked"] = clicked
        if not clicked:
            print("[!] Не смог найти/нажать Play автоматом (попробовал несколько вариантов).")
            result["warnings"].append("play_not_clicked")

        time.sleep(0.7)
        after_handles = list(driver.window_handles)
        new_handles = [h for h in after_handles if h not in before_handles]
        if new_handles:
            driver.switch_to.window(new_handles[-1])
            print("[i] Переключился на новое окно/вкладку после клика.")
            try_click_play(driver, timeout=5)

        print("[i] Ищу .m3u8 в сетевых логах (сразу через iframe, если есть)...")
        found_in_iframe = False
        iframe_srcs = get_iframe_sources(driver)
        result["iframe_srcs"] = iframe_srcs
        if iframe_srcs:
            print("\n[i] Нашёл iframe (попробую открыть подходящие):")
            for s in iframe_srcs[:6]:
                print(f"    {s}")

            for src in iframe_srcs:
                if not any(k in src.lower() for k in ("kodik", "player", "video", "embed")):
                    continue
                print(f"\n[i] Открываю iframe src: {src}")
                before = list(driver.window_handles)
                try:
                    driver.execute_script("window.open(arguments[0], '_blank');", src)
                except Exception:
                    driver.get(src)
                time.sleep(0.5)
                after = list(driver.window_handles)
                new_tab = [h for h in after if h not in before]
                if new_tab:
                    driver.switch_to.window(new_tab[-1])
                try:
                    driver.get_log("performance")
                except Exception:
                    pass
                try_click_play(driver, timeout=5)
                m3u8_links, mpd_links, candidates = collect_manifests_from_network(
                    driver, timeout=max(10, args.sniff_timeout // 2)
                )
                if m3u8_links or mpd_links:
                    q = parse_quality(args.quality)
                    if m3u8_links and q:
                        m3u8_links, preferred = prefer_quality_m3u8(m3u8_links, q)
                        result["preferred_m3u8"] = preferred
                        if preferred:
                            result["quality_notes"] = ["replaced_last_segment"]
                    result["m3u8"] = m3u8_links
                    result["mpd"] = mpd_links
                    result["candidates"] = candidates
                    result["source"] = "iframe"
                    found_in_iframe = True
                    if m3u8_links:
                        print("\n[+] Найдены .m3u8 ссылки из iframe:")
                        for u in m3u8_links:
                            print(u)
                        if result["preferred_m3u8"]:
                            print(f"[i] Предпочтительный {args.quality}p: {result['preferred_m3u8']}")
                    else:
                        print("\n[~] .m3u8 не найдено, но найден DASH (.mpd) из iframe:")
                        for u in mpd_links:
                            print(u)
                    if new_tab:
                        try:
                            driver.close()
                        except Exception:
                            pass
                        try:
                            driver.switch_to.window(before[0])
                        except Exception:
                            pass
                    break

                if new_tab:
                    try:
                        driver.close()
                    except Exception:
                        pass
                    try:
                        driver.switch_to.window(before[0])
                    except Exception:
                        pass

        if not found_in_iframe:
            m3u8_links, mpd_links, candidates = collect_manifests_from_network(
                driver, timeout=args.sniff_timeout
            )

            result["m3u8"] = m3u8_links
            result["mpd"] = mpd_links
            result["candidates"] = candidates

            if m3u8_links:
                q = parse_quality(args.quality)
                if q:
                    m3u8_links, preferred = prefer_quality_m3u8(m3u8_links, q)
                    result["preferred_m3u8"] = preferred
                    if preferred and preferred != m3u8_links[-1]:
                        result["quality_notes"] = ["replaced_last_segment"]
                print("\n[+] Найдены .m3u8 ссылки из сетевых запросов:")
                for u in m3u8_links:
                    print(u)
                if result["preferred_m3u8"] and result["preferred_m3u8"] != m3u8_links[-1]:
                    print(f"[i] Предпочтительный {args.quality}p: {result['preferred_m3u8']}")
                result["source"] = "main"
            elif mpd_links:
                print("\n[~] .m3u8 не найдено, но найден DASH (.mpd):")
                for u in mpd_links:
                    print(u)
                result["source"] = "main"
            else:
                print("\n[-] .m3u8 не найдено за отведённое время.")
                print("    Возможные причины: другой формат (mpd), запросы идут из iframe/после доп. кликов, DRM/защита, нужен логин/куки.")
                if candidates:
                    print("    Подозрительные URL (проверь вручную):")
                    for u in candidates:
                        print(f"    {u}")
    except Exception as exc:
        result["error"] = repr(exc)
    finally:
        if return_to_handle:
            try:
                if driver.current_window_handle != return_to_handle:
                    try:
                        driver.close()
                    except Exception:
                        pass
                driver.switch_to.window(return_to_handle)
            except Exception:
                pass

    if result["source"] is None:
        result["source"] = "none"

    if args.download and result["m3u8"]:
        download_url = result["preferred_m3u8"] or result["m3u8"][0]
        title = sanitize_title(result.get("title") or "unknown")
        out_root = (repo_root / "public" / "videos").resolve()
        out_dir = out_root / title
        base_name = derive_basename(result.get("url") or download_url)
        result["download_sample_count"] = args.sample_count
        print(f"[i] Downloading: {download_url}")
        ok, path, method = download_hls(download_url, out_dir, base_name, args.sample_count)
        result["downloaded"] = ok
        result["download_path"] = path
        result["download_method"] = method
        if ok:
            print(f"[+] Saved: {path}")
            try:
                if path:
                    seg_dir = Path(path)
                    if seg_dir.exists() and seg_dir.is_dir():
                        result["downloaded_count"] = len(
                            [p for p in seg_dir.iterdir() if p.name.startswith("seg_")]
                        )
            except Exception:
                pass
        else:
            result["download_error"] = "download_failed"
            print("[-] Download failed.")

    return result


def process_url(
    raw_url: str,
    args,
    base_dir: Path,
    repo_root: Path,
    default_title: Optional[str] = None,
    extract_sample_count: Optional[int] = None,
) -> dict:
    try:
        url = normalize_url(raw_url)
    except ValueError as exc:
        return {
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "input_url": raw_url,
            "url": None,
            "title": None,
            "clicked": False,
            "quality_target": args.quality,
            "quality_set": False,
            "m3u8": [],
            "mpd": [],
            "preferred_m3u8": None,
            "quality_notes": [],
            "candidates": [],
            "iframe_srcs": [],
            "source": "none",
            "warnings": [],
            "error": str(exc),
            "downloaded": False,
            "download_path": None,
            "download_method": None,
            "download_error": None,
            "download_sample_count": None,
            "downloaded_count": None,
            "frames_saved": 0,
            "frames_dir": None,
            "frames_error": None,
            "frames_skipped": False,
            "frames_url": None,
        }

    # Intentionally avoid console hints here to keep output clean.

    for attempt in range(2):
        driver = make_driver(headless=args.headless)
        driver.set_page_load_timeout(args.page_load_timeout)
        result = None
        try:
            if attempt > 0:
                print("[i] Повторная попытка загрузки...")
            print(f"[i] Открываю: {url}")
            safe_get(driver, url, "page")
            main_handle = driver.current_window_handle
            result = process_loaded_page(
                driver,
                args,
                base_dir,
                repo_root,
                raw_url,
                driver.current_url,
                main_handle,
                default_title,
            )
        finally:
            cleanup_driver(driver)
        if not result:
            continue
        if "retry_pending" in (result.get("warnings") or []):
            # retry once
            continue
        maybe_extract_frames(result, args, repo_root, extract_sample_count)
        return result
    return {
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "input_url": raw_url,
        "url": None,
        "title": None,
        "clicked": False,
        "quality_target": args.quality,
        "quality_set": False,
        "m3u8": [],
        "mpd": [],
        "preferred_m3u8": None,
        "quality_notes": [],
        "candidates": [],
        "iframe_srcs": [],
        "source": "none",
        "warnings": ["retry_failed"],
        "error": "data_url_retry_failed",
        "downloaded": False,
        "download_path": None,
        "download_method": None,
        "download_error": None,
        "download_sample_count": None,
        "downloaded_count": None,
        "frames_saved": 0,
        "frames_dir": None,
        "frames_error": None,
        "frames_skipped": False,
        "frames_url": None,
    }


def collect_episode_ids(driver: webdriver.Chrome, timeout: int = 8) -> List[str]:
    ids: List[str] = []
    seen: Set[str] = set()
    try:
        WebDriverWait(driver, timeout).until(
            lambda d: d.find_elements(By.CSS_SELECTOR, "div[id^='episode_'], [data-scroll-id]")
        )
    except Exception:
        # Попробуем открыть панель эпизодов (иконка календаря), если она скрыта
        try:
            icons = driver.find_elements(By.CSS_SELECTOR, "svg[data-icon='calendar-days']")
            for icon in icons:
                try:
                    button = icon.find_element(By.XPATH, "./ancestor::button[1]")
                    button.click()
                    time.sleep(0.4)
                    break
                except Exception:
                    continue
        except Exception:
            pass

    try:
        elements = driver.find_elements(By.CSS_SELECTOR, "div[id^='episode_'], [data-scroll-id]")
    except Exception:
        elements = []

    for el in elements:
        try:
            raw_id = (el.get_attribute("id") or "").strip()
            if raw_id.startswith("episode_"):
                value = raw_id.replace("episode_", "", 1).strip()
                if value and value not in seen:
                    seen.add(value)
                    ids.append(value)
            data_id = (el.get_attribute("data-scroll-id") or "").strip()
            if data_id and data_id not in seen:
                seen.add(data_id)
                ids.append(data_id)
        except Exception:
            continue

    if not ids:
        try:
            html = driver.page_source or ""
            for value in re.findall(r'id="episode_(\d+)"', html):
                if value not in seen:
                    seen.add(value)
                    ids.append(value)
            for value in re.findall(r'data-scroll-id="(\d+)"', html):
                if value not in seen:
                    seen.add(value)
                    ids.append(value)
        except Exception:
            pass
    return ids


def collect_episode_tokens_from_html(html: str) -> List[str]:
    if not html:
        return []
    html = html.replace("\\u002F", "/").replace("\\/", "/")
    tokens: List[str] = []
    for match in re.findall(r'data-episode[^=]*=["\']([^"\']+)["\']', html, re.I):
        value = match.strip()
        if value:
            tokens.append(value)
    for match in re.findall(r'"episode"\s*:\s*"?([0-9]+)"?', html):
        tokens.append(match.strip())
    seen = set()
    uniq = []
    for token in tokens:
        if token in seen:
            continue
        seen.add(token)
        uniq.append(token)
    return uniq


def extract_episode_urls_from_html(html: str, base_url: str) -> List[str]:
    if not html:
        return []
    html = html.replace("\\u002F", "/").replace("\\/", "/")
    urls: List[str] = []
    for match in re.findall(r'(https?:)?//[^"\'<>\s]+', html):
        low = match.lower()
        if "kodik" not in low:
            continue
        if "episode" not in low and "/serial/" not in low:
            continue
        url = match
        if url.startswith("//"):
            url = "https:" + url
        urls.append(url)
    for attr in re.findall(r'(?:href|data-src|data-url)=["\']([^"\']+)["\']', html):
        low = attr.lower()
        if "kodik" not in low:
            continue
        if "episode" not in low and "/serial/" not in low:
            continue
        url = attr
        if url.startswith("//"):
            url = "https:" + url
        elif url.startswith("/"):
            url = urljoin(base_url, url)
        urls.append(url)
    seen = set()
    uniq = []
    for url in urls:
        if url in seen:
            continue
        seen.add(url)
        uniq.append(url)
    return uniq


def extract_episode_numbers_from_html(html: str) -> List[str]:
    if not html:
        return []
    html = html.replace("\\u002F", "/").replace("\\/", "/")
    numbers: List[str] = []
    # Look for episodes object keys: "episodes":{"1":...,"2":...}
    for block in re.findall(r'"episodes"\s*:\s*\{[^}]+\}', html):
        for m in re.findall(r'"(\d+)"\s*:', block):
            numbers.append(m)
    # Fallback: data-episode attributes
    for m in re.findall(r'data-episode[^=]*=["\'](\d+)["\']', html, re.I):
        numbers.append(m)
    seen = set()
    uniq = []
    for num in numbers:
        if num in seen:
            continue
        seen.add(num)
        uniq.append(num)
    return uniq


def set_episode_in_url(url: str, episode_token: str) -> str:
    try:
        parsed = urlparse(url)
    except Exception:
        return url
    qs = parse_qs(parsed.query)
    key = None
    for candidate in ("episode", "episode_id", "ep", "e"):
        if candidate in qs:
            key = candidate
            break
    if key:
        qs[key] = [episode_token]
        return parsed._replace(query=urlencode(qs, doseq=True)).geturl()

    new_path = re.sub(r"(episode/)([^/?#]+)", r"\1" + str(episode_token), parsed.path, count=1)
    if new_path != parsed.path:
        return parsed._replace(path=new_path).geturl()

    qs["episode"] = [episode_token]
    return parsed._replace(query=urlencode(qs, doseq=True)).geturl()


def extract_episode_token_from_url(url: str) -> Optional[str]:
    try:
        parsed = urlparse(url)
    except Exception:
        return None
    qs = parse_qs(parsed.query)
    for key in ("episode", "episode_id", "ep", "e"):
        value = qs.get(key, [None])[0]
        if value:
            return str(value)
    m = re.search(r"/episode/([^/?#]+)", parsed.path)
    if m:
        return m.group(1)
    return None


def sort_episode_urls(urls: List[str]) -> List[str]:
    def key(u: str):
        token = extract_episode_token_from_url(u)
        if token and str(token).isdigit():
            return (0, int(token))
        return (1, token or u)

    return sorted(urls, key=key)


def collect_kodik_episode_urls(
    driver: webdriver.Chrome, iframe_src: str, timeout: int = 8
) -> List[str]:
    iframe_src = (iframe_src or "").strip()
    if not iframe_src:
        return []
    if iframe_src.startswith("//"):
        iframe_src = "https:" + iframe_src
    if "://" not in iframe_src:
        iframe_src = "https://" + iframe_src

    main_handle = driver.current_window_handle
    before = list(driver.window_handles)
    try:
        driver.execute_script("window.open(arguments[0], '_blank');", iframe_src)
    except Exception:
        try:
            driver.get(iframe_src)
        except Exception:
            return []
    time.sleep(0.6)
    after = list(driver.window_handles)
    new_tabs = [h for h in after if h not in before]
    tab_handle = new_tabs[-1] if new_tabs else None
    if tab_handle:
        try:
            driver.switch_to.window(tab_handle)
        except Exception:
            tab_handle = None

    try:
        WebDriverWait(driver, timeout).until(lambda d: d.find_elements(By.TAG_NAME, "body"))
    except Exception:
        pass

    try:
        html = driver.page_source or ""
    except Exception:
        html = ""

    urls = extract_episode_urls_from_html(html, iframe_src)
    if not urls:
        numbers = extract_episode_numbers_from_html(html)
        if numbers:
            urls = [set_episode_in_url(iframe_src, num) for num in numbers]
    if not urls:
        # Try DOM attributes
        try:
            tokens = driver.execute_script(
                """
                const attrs = ['data-episode','data-episode-id','data-episode-num','data-episode-number','data-id'];
                const out = [];
                const nodes = document.querySelectorAll('[data-episode],[data-episode-id],[data-episode-num],[data-episode-number],[data-id]');
                nodes.forEach(el => {
                  for (const a of attrs) {
                    const v = el.getAttribute(a);
                    if (v) out.push(v);
                  }
                });
                return out;
                """
            )
        except Exception:
            tokens = []
        if not tokens:
            tokens = collect_episode_tokens_from_html(html)
        tokens = [str(t).strip() for t in tokens if str(t).strip()]
        if tokens:
            urls = [set_episode_in_url(iframe_src, token) for token in tokens]

    if not urls:
        # Try to read episode list from network logs (playlist/episodes JSON)
        end = time.time() + max(4, timeout)
        seen = set()
        while time.time() < end:
            try:
                logs = driver.get_log("performance")
            except Exception:
                logs = []
            for entry in logs:
                try:
                    message = json.loads(entry["message"])["message"]
                    method = message.get("method", "")
                    if method not in ("Network.requestWillBeSent", "Network.responseReceived"):
                        continue
                    params = message.get("params", {})
                    url = ""
                    if method == "Network.requestWillBeSent":
                        url = params.get("request", {}).get("url", "")
                    else:
                        url = params.get("response", {}).get("url", "")
                    low = url.lower()
                    if "kodik" not in low:
                        continue
                    if "episode=" in low or "/episode/" in low:
                        seen.add(url)
                except Exception:
                    continue
            if seen:
                urls = list(seen)
                break
            time.sleep(0.3)

    # cleanup tab
    if tab_handle:
        try:
            driver.close()
        except Exception:
            pass
        try:
            driver.switch_to.window(main_handle)
        except Exception:
            pass

    # unique
    seen = set()
    uniq = []
    for url in urls:
        if url in seen:
            continue
        seen.add(url)
        uniq.append(url)
    return uniq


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


def compute_episode_extract_counts(
    total_episodes: int, segment_cap: int, max_frames_per_episode: int
) -> List[int]:
    if total_episodes <= 0:
        return []
    segment_cap = max(1, int(segment_cap))
    max_frames_per_episode = max(1, int(max_frames_per_episode))

    if total_episodes > segment_cap:
        indices = pick_evenly_spaced(segment_cap, total_episodes)
        counts = [0 for _ in range(total_episodes)]
        for idx in indices:
            counts[idx] = 1
        return counts

    computed_base = segment_cap // total_episodes
    if computed_base >= max_frames_per_episode:
        base = max_frames_per_episode
        remainder = 0
    else:
        base = max(1, computed_base)
        remainder = segment_cap - base * total_episodes
        if base + 1 > max_frames_per_episode:
            remainder = 0

    extras = (
        set(pick_evenly_spaced(remainder, total_episodes)) if remainder > 0 else set()
    )
    return [base + 1 if idx in extras else base for idx in range(total_episodes)]


def build_episode_url(base_url: str, episode_id: str) -> str:
    parsed = urlparse(base_url)
    qs = parse_qs(parsed.query)
    qs["episode"] = [episode_id]
    from urllib.parse import urlencode

    query = urlencode(qs, doseq=True)
    return parsed._replace(query=query).geturl()


def process_all_episodes(
    raw_url: str,
    args,
    base_dir: Path,
    repo_root: Path,
    title_map: dict,
    episodes_done: Optional[set] = None,
    result_sink: Optional[Callable[[dict], None]] = None,
) -> List[dict]:
    try:
        url = normalize_url(raw_url)
    except ValueError as exc:
        return [
            {
                "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
                "input_url": raw_url,
                "url": None,
                "title": None,
                "clicked": False,
                "quality_target": args.quality,
                "quality_set": False,
                "m3u8": [],
                "mpd": [],
                "preferred_m3u8": None,
                "quality_notes": [],
                "candidates": [],
                "iframe_srcs": [],
                "source": "none",
                "warnings": [],
                "error": str(exc),
                "downloaded": False,
                "download_path": None,
                "download_method": None,
                "download_error": None,
                "download_sample_count": None,
                "downloaded_count": None,
                "frames_saved": 0,
                "frames_dir": None,
                "frames_error": None,
                "frames_skipped": False,
                "frames_url": None,
            }
        ]

        # Intentionally avoid console hints here to keep output clean.

    driver = make_driver(headless=args.headless)
    driver.set_page_load_timeout(args.page_load_timeout)
    results: List[dict] = []
    try:
        print(f"[i] Открываю: {url}")
        safe_get(driver, url, "page")

        moved_url = try_resolve_moved_page(driver)
        if moved_url and moved_url != driver.current_url:
            print(f"[i] Страница переехала -> {moved_url}")
            safe_get(driver, moved_url, "moved page")

        main_handle = driver.current_window_handle
        slug_key = extract_slug_from_url(url)
        mapped_title = title_map.get(slug_key) if slug_key else None
        series_title = extract_title(driver)
        if not series_title or is_bad_title(series_title):
            series_title = mapped_title or derive_title_from_url(url)
        elif slug_key:
            title_map[slug_key] = series_title
        episode_urls: Optional[List[str]] = None
        kodik_meta = None
        shiki_episode_count = extract_shikimori_episode_count(driver) if is_shikimori_url(url) else None
        if is_shikimori_url(url):
            tamper_text = getattr(args, "tamper_text", None)
            if tamper_text:
                print("[i] Внедряю shiki tamper-скрипт для Kodik...")
                inject_userscript(driver, tamper_text)
                time.sleep(0.6)
            kodik_srcs = find_kodik_iframe_sources(
                driver, timeout=getattr(args, "kodik_timeout", 12)
            )
            if kodik_srcs:
                kodik_src = kodik_srcs[0]
                episode_urls = collect_kodik_episode_urls(
                    driver, kodik_src, timeout=getattr(args, "kodik_timeout", 12)
                )
                if not episode_urls:
                    print("[i] Не нашёл список эпизодов Kodik, беру один iframe.")
                    episode_urls = [kodik_src]
            if not episode_urls:
                shiki_id = extract_shikimori_entry_id(driver)
                kodik_token = getattr(args, "kodik_token", None)
                kodik_uid = getattr(args, "kodik_uid", None)
                if shiki_id and kodik_token:
                    print("[i] Ищу Kodik через API (shikimori_id).")
                    results = fetch_kodik_results(shiki_id, kodik_token)
                    if results:
                        primary = results[0]
                        kodik_meta = {
                            "kodik_translation_id": primary.get("translation", {}).get("id"),
                            "kodik_translation_title": primary.get("translation", {}).get("title"),
                            "kodik_serial_id": primary.get("id"),
                        }
                        kodik_src = build_kodik_iframe_url(
                            primary, uid=kodik_uid, episode="1", start_from="0"
                        )
                        count = None
                        for key in ("episodes_count", "last_episode"):
                            value = primary.get(key)
                            if isinstance(value, int) and value > 0:
                                count = value
                                break
                        if kodik_src:
                            if count:
                                episode_urls = expand_kodik_episode_range(kodik_src, count)
                            if not episode_urls:
                                episode_urls = collect_kodik_episode_urls(
                                    driver,
                                    kodik_src,
                                    timeout=getattr(args, "kodik_timeout", 12),
                                )
                            if not episode_urls:
                                episode_urls = [kodik_src]

        if episode_urls is None:
            episode_ids = collect_episode_ids(driver)
            if not episode_ids:
                print("[i] Не нашёл список эпизодов на странице, обработаю только текущий URL.")
                episode_ids = []
            if episode_ids:
                total_episodes = len(episode_ids)
                if total_episodes > args.episode_cap:
                    indices = pick_evenly_spaced(args.episode_cap, total_episodes)
                    episode_ids = [episode_ids[i] for i in indices]
                    print(
                        f"[i] Нашёл эпизодов: {total_episodes}. "
                        f"Ограничение {args.episode_cap} -> беру {len(episode_ids)} равномерно."
                    )
                else:
                    print(f"[i] Нашёл эпизодов: {total_episodes}")
                episode_urls = [build_episode_url(url, ep_id) for ep_id in episode_ids]
            else:
                episode_urls = []

        if episode_urls:
            # Preserve Kodik order (DOM order) and just cap by Shikimori count.
            seen = set()
            ordered = []
            for u in episode_urls:
                if u in seen:
                    continue
                seen.add(u)
                ordered.append(u)
            episode_urls = ordered
            if episodes_done:
                filtered = []
                for u in episode_urls:
                    try:
                        key = normalize_url(u)
                    except Exception:
                        key = u
                    if key in episodes_done:
                        continue
                    filtered.append(u)
                episode_urls = filtered
            if args.shiki_cap and shiki_episode_count and shiki_episode_count > 0:
                if len(episode_urls) > shiki_episode_count:
                    episode_urls = episode_urls[:shiki_episode_count]
                print(f"[i] Эпизодов по Shikimori: {shiki_episode_count}")
            total_episodes = len(episode_urls)
            if total_episodes > args.episode_cap:
                indices = pick_evenly_spaced(args.episode_cap, total_episodes)
                episode_urls = [episode_urls[i] for i in indices]
                print(
                    f"[i] Эпизодов: {total_episodes}. "
                    f"Ограничение {args.episode_cap} -> беру {len(episode_urls)} равномерно."
                )
            else:
                print(f"[i] Эпизодов: {total_episodes}")

            extract_counts = None
            if getattr(args, "extract_frames", False):
                extract_counts = compute_episode_extract_counts(
                    total_episodes,
                    getattr(args, "segment_cap", 300),
                    getattr(args, "sample_count", 20),
                )

            default_title = series_title or mapped_title
            workers = max(1, int(getattr(args, "workers", 1)))
            if workers == 1 or len(episode_urls) == 1:
                for idx, episode_url in enumerate(episode_urls, start=1):
                    print(f"\n[i] Episode #{idx}: {episode_url}")
                    try:
                        driver.get(episode_url)
                    except TimeoutException:
                        print("[!] Таймаут загрузки страницы, продолжаю...")
                    result = process_loaded_page(
                        driver,
                        args,
                        base_dir,
                        repo_root,
                        episode_url,
                        driver.current_url,
                        main_handle,
                        default_title,
                    )
                    episode_token = extract_episode_token_from_url(episode_url)
                    if episode_token:
                        result["episode"] = episode_token
                    if kodik_meta:
                        result.update(kodik_meta)
                    per_episode = (
                        extract_counts[idx - 1] if extract_counts else getattr(args, "sample_count", 0)
                    )
                    maybe_extract_frames(result, args, repo_root, per_episode)
                    results.append(result)
                    if result_sink:
                        result_sink(result)
            else:
                print(f"[i] Запускаю обработку эпизодов в {workers} потока(ов).")
                with ThreadPoolExecutor(max_workers=workers) as executor:
                    future_map = {
                        executor.submit(
                            process_url,
                            episode_url,
                            args,
                            base_dir,
                            repo_root,
                            default_title,
                            (extract_counts[idx - 1] if extract_counts else getattr(args, "sample_count", 0)),
                        ): idx
                        for idx, episode_url in enumerate(episode_urls, start=1)
                    }
                    ordered: List[Tuple[int, dict]] = []
                    for future in as_completed(future_map):
                        idx = future_map[future]
                        try:
                            res = future.result()
                        except Exception as exc:
                            res = {
                                "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
                                "input_url": episode_urls[idx - 1],
                                "url": None,
                                "title": None,
                                "clicked": False,
                                "quality_target": args.quality,
                                "quality_set": False,
                                "m3u8": [],
                                "mpd": [],
                                "preferred_m3u8": None,
                                "quality_notes": [],
                                "candidates": [],
                                "iframe_srcs": [],
                                "source": "none",
                                "warnings": [],
                                "error": repr(exc),
                                "downloaded": False,
                                "download_path": None,
                                "download_method": None,
                                "download_error": None,
                                "download_sample_count": None,
                                "downloaded_count": None,
                                "frames_saved": 0,
                                "frames_dir": None,
                                "frames_error": None,
                                "frames_skipped": False,
                                "frames_url": None,
                            }
                        if kodik_meta and isinstance(res, dict):
                            res.update(kodik_meta)
                        if result_sink:
                            result_sink(res)
                        ordered.append((idx, res))

                    for _, res in sorted(ordered, key=lambda item: item[0]):
                        results.append(res)
        else:
            result = process_loaded_page(
                driver,
                args,
                base_dir,
                repo_root,
                raw_url,
                driver.current_url,
                main_handle,
                series_title,
            )
            episode_token = extract_episode_token_from_url(result.get("url") or "")
            if episode_token:
                result["episode"] = episode_token
            if kodik_meta:
                result.update(kodik_meta)
            maybe_extract_frames(result, args, repo_root, getattr(args, "sample_count", 0))
            results.append(result)
            if result_sink:
                result_sink(result)
    finally:
        cleanup_driver(driver)

    # Update mapping from any good title we found
    if title_map is not None:
        slug_key = extract_slug_from_url(url)
        if slug_key:
            for res in results:
                t = (res.get("title") or "").strip()
                if t and not is_bad_title(t):
                    title_map[slug_key] = t
                    break

    results = fill_missing_with_neighbors(results)
    # Check if m3u8 looks identical across episodes
    m3u8_keys = []
    for res in results:
        if not isinstance(res, dict):
            continue
        url = res.get("preferred_m3u8") or (res.get("m3u8") or [None])[0]
        if url:
            m3u8_keys.append(url)
    if len(m3u8_keys) >= 2 and len(set(m3u8_keys)) == 1:
        for res in results:
            warnings = res.get("warnings") or []
            warnings.append("m3u8_not_unique")
            res["warnings"] = warnings

    return results


def _has_m3u8(result: dict) -> bool:
    if result.get("preferred_m3u8"):
        return True
    m3u8s = result.get("m3u8") or []
    return len(m3u8s) > 0


def is_episode_done(args, result: dict) -> bool:
    if getattr(args, "extract_frames", False):
        if result.get("frames_skipped"):
            return True
        saved = result.get("frames_saved")
        return isinstance(saved, int) and saved > 0
    return _has_m3u8(result)


def fill_missing_with_neighbors(results: List[dict]) -> List[dict]:
    """
    If an episode has no m3u8, reuse neighbor episode's m3u8 (next, else previous).
    Keeps original episode URL for naming, but marks warnings.
    """
    if not results:
        return results

    for idx, result in enumerate(results):
        if _has_m3u8(result):
            continue

        neighbor = None
        # prefer next
        if idx + 1 < len(results) and _has_m3u8(results[idx + 1]):
            neighbor = results[idx + 1]
        elif idx - 1 >= 0 and _has_m3u8(results[idx - 1]):
            neighbor = results[idx - 1]

        if not neighbor:
            continue

        result["m3u8"] = list(neighbor.get("m3u8") or [])
        result["preferred_m3u8"] = neighbor.get("preferred_m3u8")
        if not result["preferred_m3u8"] and result["m3u8"]:
            result["preferred_m3u8"] = result["m3u8"][0]
        warnings = result.get("warnings") or []
        warnings.append(
            f"fallback_neighbor:{neighbor.get('url') or neighbor.get('input_url')}"
        )
        result["warnings"] = warnings

    return results


def main():
    def _on_sigint(signum, frame):
        print("[!] Ctrl+C received. Stopping...")
        kill_chrome_processes()
        os._exit(130)

    signal.signal(signal.SIGINT, _on_sigint)
    parser = argparse.ArgumentParser(description="Selenium m3u8 sniffer (Chrome performance logs)")
    parser.add_argument(
        "url",
        nargs="?",
        help="Стартовая ссылка (если не задана — читаем из файла links)",
    )
    parser.add_argument("--headless", action="store_true", help="Запуск без GUI")
    parser.add_argument(
        "--page-load-timeout",
        type=int,
        default=30,
        help="Таймаут загрузки страницы (сек)",
    )
    parser.add_argument(
        "--click-timeout",
        type=int,
        default=10,
        help="Таймаут клика по Play (сек)",
    )
    parser.add_argument(
        "--sniff-timeout",
        type=int,
        default=20,
        help="Таймаут поиска .m3u8 (сек)",
    )
    parser.add_argument(
        "--quality",
        default="720",
        help="Предпочтительное качество (например 720). 'auto' — не менять.",
    )
    parser.add_argument(
        "--links-file",
        default="links",
        help="Файл со ссылками (если url не задан)",
    )
    parser.add_argument(
        "--output-file",
        default="return",
        help="Файл для записи результатов",
    )
    parser.add_argument(
        "--append",
        action="store_true",
        help="Не очищать output-файл перед записью (по умолчанию очищается)",
    )
    parser.add_argument(
        "--episode-cap",
        type=int,
        default=300,
        help="Максимум эпизодов за один тайтл (остальные пропускаются равномерно)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=3,
        help="Количество потоков для обработки эпизодов",
    )
    parser.add_argument(
        "--log-file",
        default="claim.log",
        help="Log file path (relative to this script dir by default)",
    )
    parser.add_argument(
        "--progress-file",
        default="collect.progress.json",
        help="Progress file path (relative to this script dir by default)",
    )
    parser.add_argument(
        "--no-resume",
        action="store_true",
        help="Disable progress resume and process all links",
    )
    parser.add_argument(
        "--title-map",
        default="title_map.json",
        help="URL slug to title mapping file (relative to this script dir by default)",
    )
    parser.add_argument(
        "--tamper-script",
        default="shiki",
        help="Path to userscript file or folder (default: ./shiki)",
    )
    parser.add_argument(
        "--kodik-timeout",
        type=int,
        default=12,
        help="Timeout for Kodik iframe appearance (sec)",
    )
    parser.add_argument(
        "--shiki-cap",
        action="store_true",
        help="Cap episodes by Shikimori episode count (off by default)",
    )
    parser.add_argument(
        "--collect-only",
        action="store_true",
        help="Only collect m3u8 links (skip downloading/extracting frames)",
    )
    parser.add_argument(
        "--sample-count",
        type=int,
        default=20,
        help="Max frames per episode (segments to sample)",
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
        "--keep-video",
        action="store_true",
        help="Keep downloaded segments after frame extraction",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Overwrite existing frames and ignore extract progress",
    )
    parser.add_argument(
        "--extract-log-file",
        default="extract.log",
        help="Extract log file path (relative to this script dir by default)",
    )
    parser.add_argument(
        "--extract-progress-file",
        default="extract.progress.json",
        help="Extract progress file path (relative to this script dir by default)",
    )
    args = parser.parse_args()
    args.extract_frames = not args.collect_only
    args.sample_count = max(1, int(args.sample_count))
    args.segment_cap = max(1, int(args.segment_cap))
    args.segment_jitter = max(0.0, float(args.segment_jitter))
    args.download = False

    base_dir = Path(__file__).resolve().parent
    repo_root = find_repo_root(base_dir)
    links_path = resolve_input_path(args.links_file, base_dir, repo_root)
    output_path = resolve_output_path(args.output_file, base_dir, repo_root)
    title_map_path = resolve_output_path(args.title_map, base_dir, repo_root)
    title_map = load_title_map(title_map_path)
    log_path = resolve_output_path(args.log_file, base_dir, repo_root)
    log_lock = threading.Lock()
    progress_path = resolve_output_path(args.progress_file, base_dir, repo_root)
    progress_done = load_progress(progress_path) if not args.no_resume else {"titles": set(), "episodes": set()}
    progress_lock = threading.Lock()
    args.progress_path = progress_path
    args.progress_state = progress_done
    args.progress_lock = progress_lock

    if args.extract_frames:
        try:
            ensure_ffmpeg()
        except RuntimeError as exc:
            print(f"[!] {exc}")
            return
        config = load_dataset_config(repo_root)
        args.frames_dir = resolve_repo_path(repo_root, config.get("framesDir", "./public/frames"))
        args.videos_dir = resolve_repo_path(repo_root, config.get("videosDir", "./public/videos"))
        args.max_width = int(config.get("maxWidth", 1920))
        args.max_height = int(config.get("maxHeight", 1080))
        args.frame_quality = int(config.get("quality", 80))
        output_format = str(config.get("outputFormat", "webp")).lower()
        if output_format != "webp":
            print("[!] outputFormat is not webp. Using webp anyway.")
        extract_log_path = resolve_output_path(args.extract_log_file, base_dir, repo_root)
        extract_log_lock = threading.Lock()

        def extract_log(message: str) -> None:
            ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            line = f"[{ts}] {message}\n"
            with extract_log_lock:
                extract_log_path.parent.mkdir(parents=True, exist_ok=True)
                with extract_log_path.open("a", encoding="utf-8") as f:
                    f.write(line)

        args.extract_log = extract_log
        extract_progress_path = resolve_output_path(args.extract_progress_file, base_dir, repo_root)
        args.extract_progress_path = extract_progress_path
        args.extract_progress_state = (
            load_extract_progress(extract_progress_path) if not args.no_resume else set()
        )
        args.extract_progress_lock = threading.Lock()
    else:
        args.extract_log = None

    tamper_text = None
    if args.tamper_script:
        tamper_path = resolve_input_path(args.tamper_script, base_dir, repo_root)
        tamper_text = load_userscript(tamper_path)
    args.tamper_text = tamper_text
    kodik_token, kodik_uid = extract_kodik_credentials(tamper_text)
    args.kodik_token = kodik_token
    args.kodik_uid = kodik_uid

    def log(message: str) -> None:
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        line = f"[{ts}] {message}\n"
        with log_lock:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8") as f:
                f.write(line)

    def emit_result(res: dict) -> None:
        if not isinstance(res, dict):
            return
        append_result(output_path, res)
        if res.get("error"):
            log(f"RESULT error url={res.get('url') or res.get('input_url')} err={res.get('error')}")
        elif res.get("m3u8") or res.get("preferred_m3u8"):
            log(f"RESULT ok url={res.get('url') or res.get('input_url')}")
        else:
            log(f"RESULT no_m3u8 url={res.get('url') or res.get('input_url')}")
        # Persist episode progress incrementally after extraction (if enabled).
        maybe_mark_episode_progress(args, res)

    urls: List[str] = []
    if args.url:
        urls = [args.url]
    else:
        if not links_path.exists():
            print(f"[!] Файл links не найден: {links_path}")
            return
        urls = load_links(links_path)
        if not urls:
            print(f"[!] Файл links пустой: {links_path}")
            return

    # If we have progress, do not wipe output by default.
    if not args.append and not progress_done.get("titles") and not progress_done.get("episodes"):
        try:
            output_path.parent.mkdir(parents=True, exist_ok=True)
            output_path.write_text("", encoding="utf-8")
            print(f"[i] Очищаю output-файл: {output_path}")
            log(f"CLEAR output={output_path}")
        except Exception:
            pass

    for idx, raw_url in enumerate(urls, start=1):
        if len(urls) > 1:
            print(f"[i] ({idx}/{len(urls)}) Обрабатываю: {raw_url}")
        if raw_url in progress_done.get("titles", set()):
            print(f"[i] Пропускаю (resume): {raw_url}")
            continue
        log(f"START input={raw_url}")
        results = process_all_episodes(
            raw_url,
            args,
            base_dir,
            repo_root,
            title_map,
            progress_done.get("episodes", set()),
            result_sink=emit_result,
        )
        print(f"[i] Найдено ссылок: {len(results)} -> {output_path}")
        log(f"DONE input={raw_url} results={len(results)} output={output_path}")
        save_title_map(title_map_path, title_map)
        # Mark completed episodes after extraction (or m3u8 if extract disabled).
        episode_done = progress_done.get("episodes", set())
        for res in results:
            if not is_episode_done(args, res):
                continue
            key_url = res.get("url") or res.get("input_url")
            if not key_url:
                continue
            try:
                key = normalize_url(key_url)
            except Exception:
                key = key_url
            episode_done.add(key)
        progress_done["episodes"] = episode_done
        # Mark title done only if every result is done.
        if results and all(is_episode_done(args, res) for res in results):
            progress_done["titles"].add(raw_url)
        save_progress(progress_path, progress_done)


if __name__ == "__main__":
    main()
