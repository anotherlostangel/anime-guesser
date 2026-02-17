# -*- coding: utf-8 -*-
import argparse
import json
import re
import time
from difflib import SequenceMatcher
from pathlib import Path
from typing import List, Optional, Tuple
from urllib.parse import quote, urljoin

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from chrome_utils import prepare_chrome_service

SHIKI_BASE_DEFAULT = "https://shiki.one"
ANIMELIB_BASE_DEFAULT = "https://animelib.org/ru"
SHIKI_ANIME_HREF_RE = re.compile(r'href="(/animes/\d+[^"/]*)"', re.I)


def make_driver(headless: bool) -> webdriver.Chrome:
    options = webdriver.ChromeOptions()
    options.page_load_strategy = "eager"
    if headless:
        options.add_argument("--headless=new")
    options.add_argument("--disable-gpu")
    options.add_argument("--window-size=1366,900")
    options.add_argument(
        "--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/121.0.0.0 Safari/537.36"
    )
    service = prepare_chrome_service(options)
    return webdriver.Chrome(service=service, options=options)


def dump_debug(driver: webdriver.Chrome, debug_dir: Path, label: str) -> None:
    debug_dir.mkdir(parents=True, exist_ok=True)
    safe = re.sub(r"[^\w\-]+", "_", label.strip().lower())[:80] or "search"
    html_path = debug_dir / f"{safe}.html"
    png_path = debug_dir / f"{safe}.png"
    try:
        html_path.write_text(driver.page_source or "", encoding="utf-8")
    except Exception:
        pass
    try:
        driver.save_screenshot(str(png_path))
    except Exception:
        pass


def absolutize(url: str, base_url: str) -> str:
    if url.startswith("http://") or url.startswith("https://"):
        return url
    if url.startswith("//"):
        return "https:" + url
    if url.startswith("/"):
        return urljoin(base_url, url)
    return urljoin(base_url, "/" + url.lstrip("/"))


def js_click(driver: webdriver.Chrome, el) -> bool:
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


def normalize_title(value: str) -> str:
    if not value:
        return ""
    value = value.lower()
    value = re.sub(r"[^0-9a-zÐ°-ÑÑ‘]+", "", value, flags=re.I)
    return value.strip()


def pick_best_candidate(
    query: str, candidates: List[Tuple[str, str, str]]
) -> Optional[Tuple[str, str, str]]:
    if not candidates:
        return None
    norm_query = normalize_title(query)
    if not norm_query:
        return candidates[0]

    best = candidates[0]
    best_score = -1.0
    for cand in candidates:
        _, text, title = cand
        combined = " ".join([text, title]).strip()
        norm_cand = normalize_title(combined)
        if not norm_cand:
            continue
        if norm_cand == norm_query:
            return cand
        score = SequenceMatcher(None, norm_query, norm_cand).ratio()
        if norm_query in norm_cand or norm_cand in norm_query:
            score += 0.2
        if score > best_score:
            best_score = score
            best = cand
    return best


def extract_shiki_candidates(driver: webdriver.Chrome) -> List[Tuple[str, str, str]]:
    candidates: List[Tuple[str, str, str]] = []
    for a in driver.find_elements(By.CSS_SELECTOR, "a[href*='/animes/']"):
        href = (a.get_attribute("href") or "").strip()
        if not href or "/animes/" not in href:
            continue
        text = (a.text or "").strip()
        title = (a.get_attribute("title") or "").strip()
        candidates.append((href, text, title))

    if not candidates:
        html = driver.page_source or ""
        for match in SHIKI_ANIME_HREF_RE.findall(html):
            candidates.append((match, "", ""))

    return candidates


def search_shikimori(
    driver: webdriver.Chrome,
    title: str,
    timeout: int,
    debug_dir: Optional[Path],
    base_url: str,
) -> Optional[str]:
    search_url = f"{base_url.rstrip('/')}/animes?search={quote(title)}"
    driver.get(search_url)
    time.sleep(0.6)

    try:
        WebDriverWait(driver, timeout).until(
            lambda d: d.find_elements(By.CSS_SELECTOR, "a[href*='/animes/']")
        )
    except Exception:
        pass

    candidates = extract_shiki_candidates(driver)
    if not candidates:
        if debug_dir:
            dump_debug(driver, debug_dir, f"shiki_no_results_{title}")
        return None

    best = pick_best_candidate(title, candidates) or candidates[0]
    href, _, _ = best
    target = absolutize(href, base_url)
    try:
        el = driver.find_element(By.CSS_SELECTOR, f"a[href='{href}']")
        js_click(driver, el)
        WebDriverWait(driver, timeout).until(
            lambda d: "/animes/" in (d.current_url or "")
        )
        return driver.current_url
    except Exception:
        return target


def read_json_rows(path: Path) -> List[dict]:
    raw = path.read_text(encoding="utf-8", errors="ignore")
    data = json.loads(raw)
    if isinstance(data, list):
        return [row for row in data if isinstance(row, dict)]
    if isinstance(data, dict):
        for key in ("items", "data", "list", "animes"):
            value = data.get(key)
            if isinstance(value, list):
                return [row for row in value if isinstance(row, dict)]
    return []


def main() -> None:
    parser = argparse.ArgumentParser(description="Build links file from Shikimori JSON export")
    parser.add_argument(
        "--json",
        default="public/aqoshy_animes.json",
        help="Path to JSON export from Shikimori",
    )
    parser.add_argument(
        "--output",
        default="scripts/link_collector/links",
        help="Output links file path",
    )
    parser.add_argument(
        "--shiki-base",
        default=SHIKI_BASE_DEFAULT,
        help="Shikimori base URL (e.g. https://shiki.one)",
    )
    parser.add_argument(
        "--animelib-base",
        default=ANIMELIB_BASE_DEFAULT,
        help="Animelib base URL (e.g. https://animelib.org/ru)",
    )
    parser.add_argument(
        "--enable-animelib-fallback",
        action="store_true",
        help="Enable fallback search via animelib.org",
    )
    parser.add_argument("--headless", action="store_true", help="Headless browser")
    parser.add_argument("--timeout", type=int, default=10, help="Timeout, sec")
    parser.add_argument("--limit", type=int, default=0, help="Limit titles for test run")
    parser.add_argument("--append", action="store_true", help="Append to output file")
    parser.add_argument(
        "--debug-dir",
        default="scripts/link_collector/debug",
        help="Folder to dump HTML/screenshot when search fails",
    )
    args = parser.parse_args()
    shiki_base = (args.shiki_base or SHIKI_BASE_DEFAULT).rstrip("/")
    animelib_base = (args.animelib_base or ANIMELIB_BASE_DEFAULT).rstrip("/")
    allow_animelib = args.enable_animelib_fallback

    json_path = Path(args.json)
    if not json_path.exists():
        raise SystemExit(f"[!] JSON not found: {json_path}")

    rows = read_json_rows(json_path)
    if rows and "target_type" in rows[0]:
        rows = [row for row in rows if row.get("target_type") == "Anime"]
    if args.limit and args.limit > 0:
        rows = rows[: args.limit]
    if not rows:
        raise SystemExit("[!] No rows found in JSON.")

    driver = make_driver(args.headless)
    written = 0
    seen: set[str] = set()
    debug_dir = Path(args.debug_dir) if args.debug_dir else None
    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if not args.append:
        out_path.write_text("", encoding="utf-8")
    out_file = out_path.open("a", encoding="utf-8")
    try:
        for idx, row in enumerate(rows, start=1):
            target_id = row.get("target_id")
            title_en = (row.get("target_title") or "").strip()
            title_ru = (row.get("target_title_ru") or "").strip()
            candidates = [t for t in [title_en, title_ru] if t]
            if target_id and str(target_id).isdigit():
                anime_url = f"{shiki_base}/animes/{target_id}"
                print(f"[i] ({idx}/{len(rows)}) Shikimori ID: {title_en or target_id}")
            elif candidates:
                print(f"[i] ({idx}/{len(rows)}) ÐŸÐ¾Ð¸ÑÐº: {candidates[0]}")
                anime_url = search_shikimori(
                    driver, candidates[0], args.timeout, debug_dir, shiki_base
                )
                if not anime_url and len(candidates) > 1:
                    anime_url = search_shikimori(
                        driver, candidates[1], args.timeout, debug_dir, shiki_base
                    )
            else:
                print(f"[-] ÐŸÑƒÑÑ‚Ð°Ñ ÑÑ‚Ñ€Ð¾ÐºÐ° Ð² input (row {idx})")
                continue

            if not anime_url and allow_animelib and candidates:
                # Fallback: keep a simple direct search on animelib if enabled
                search_url = f"{animelib_base.rstrip('/')}/search?search={quote(candidates[0])}"
                anime_url = search_url

            if not anime_url:
                print(f"[-] ÐÐµ Ð½Ð°ÑˆÑ‘Ð» Ð°Ð½Ð¸Ð¼Ðµ Ð¿Ð¾ Ð·Ð°Ð¿Ñ€Ð¾ÑÑƒ: {candidates[0] if candidates else target_id}")
                continue

            if anime_url not in seen:
                seen.add(anime_url)
                out_file.write(anime_url + "\n")
                out_file.flush()
                written += 1
            print(f"[+] {anime_url}")
    finally:
        out_file.close()
        driver.quit()

    print(f"[i] Ð“Ð¾Ñ‚Ð¾Ð²Ð¾. Ð¡ÑÑ‹Ð»Ð¾Ðº: {written} -> {out_path}")


if __name__ == "__main__":
    main()
