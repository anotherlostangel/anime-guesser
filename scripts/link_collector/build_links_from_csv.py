# -*- coding: utf-8 -*-
import argparse
import csv
import html as html_lib
import re
import time
from difflib import SequenceMatcher
from pathlib import Path
from typing import List, Optional, Tuple
from urllib.parse import quote, urljoin, parse_qs, urlencode, urlparse

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait
from chrome_utils import prepare_chrome_service

SHIKI_BASE_DEFAULT = "https://shiki.one"
ANIMELIB_BASE_DEFAULT = "https://animelib.org/ru"
SHIKI_ANIME_HREF_RE = re.compile(r'href="(/animes/\d+[^"/]*)"', re.I)
ANIMELIB_ANIME_HREF_RE = re.compile(r'href="(/ru/anime/\d+--[^"/]+)"', re.I)
ANIMELIB_WATCH_HREF_RE = re.compile(r'href="([^"]*/watch\?[^"]+)"', re.I)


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


def read_csv_rows(path: Path) -> List[dict]:
    rows: List[dict] = []
    with path.open("r", encoding="utf-8-sig", errors="ignore", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            rows.append(row)
    return rows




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


def extract_animelib_candidates(driver: webdriver.Chrome) -> List[Tuple[str, str]]:
    candidates: List[Tuple[str, str]] = []
    for a in driver.find_elements(By.CSS_SELECTOR, "a[href*='/ru/anime/']"):
        href = (a.get_attribute("href") or "").strip()
        if not href or "/ru/anime/" not in href:
            continue
        if "/watch" in href:
            continue
        candidates.append((href, (a.text or "").strip()))

    if not candidates:
        html = driver.page_source or ""
        for match in ANIMELIB_ANIME_HREF_RE.findall(html):
            candidates.append((match, ""))

    return candidates


def click_animelib_search_button(driver: webdriver.Chrome) -> bool:
    icons = driver.find_elements(By.CSS_SELECTOR, "svg[data-icon='magnifying-glass']")
    for icon in icons:
        for xp in ("./ancestor::button[1]", "./ancestor::a[1]", "./ancestor::div[1]"):
            try:
                btn = icon.find_element(By.XPATH, xp)
                if js_click(driver, btn):
                    return True
            except Exception:
                continue
    return False


def open_animelib_search_input(
    driver: webdriver.Chrome,
    timeout: int,
    debug_dir: Optional[Path],
    title: str,
    base_url: str,
) -> Optional[object]:
    driver.get(base_url)
    time.sleep(0.8)
    click_animelib_search_button(driver)
    time.sleep(0.5)

    selector = (
        "input[type='search'], "
        "input[placeholder*='Ð¿Ð¾Ð¸ÑÐº' i], "
        "input[aria-label*='Ð¿Ð¾Ð¸ÑÐº' i], "
        "input[name*='search' i], "
        "input[name*='query' i]"
    )
    try:
        WebDriverWait(driver, timeout).until(lambda d: d.find_elements(By.CSS_SELECTOR, selector))
    except Exception:
        pass

    inputs = driver.find_elements(By.CSS_SELECTOR, selector)
    if not inputs:
        if debug_dir:
            dump_debug(driver, debug_dir, f"animelib_no_search_input_{title}")
        return None
    return inputs[0]


def search_animelib(
    driver: webdriver.Chrome,
    title: str,
    timeout: int,
    debug_dir: Optional[Path],
    base_url: str,
) -> Optional[str]:
    search_input = open_animelib_search_input(driver, timeout, debug_dir, title, base_url)
    if not search_input:
        return None

    baseline = [href for href, _ in extract_animelib_candidates(driver)]
    baseline_set = set(baseline)

    try:
        search_input.clear()
    except Exception:
        pass
    try:
        search_input.click()
    except Exception:
        pass
    search_input.send_keys(title)

    deadline = time.time() + timeout
    while time.time() < deadline:
        candidates = extract_animelib_candidates(driver)
        for href, _ in candidates:
            if href in baseline_set:
                continue
            target = absolutize(href, base_url)
            try:
                el = driver.find_element(By.CSS_SELECTOR, f"a[href='{href}']")
                js_click(driver, el)
            except Exception:
                driver.get(target)
            try:
                WebDriverWait(driver, timeout).until(
                    lambda d: "/ru/anime/" in (d.current_url or "")
                )
            except Exception:
                pass
            return driver.current_url
        time.sleep(0.2)

    try:
        search_input.send_keys(Keys.ENTER)
    except Exception:
        pass

    try:
        WebDriverWait(driver, timeout).until(
            lambda d: d.find_elements(By.CSS_SELECTOR, "a[href*='/ru/anime/']")
        )
    except Exception:
        pass

    candidates = extract_animelib_candidates(driver)
    if candidates:
        target = absolutize(candidates[0][0], base_url)
        try:
            el = driver.find_element(By.CSS_SELECTOR, f"a[href='{candidates[0][0]}']")
            js_click(driver, el)
            WebDriverWait(driver, timeout).until(
                lambda d: "/ru/anime/" in (d.current_url or "")
            )
            return driver.current_url
        except Exception:
            return target

    if debug_dir:
        dump_debug(driver, debug_dir, f"animelib_no_results_{title}")
    return None


def extract_animelib_watch_url(html: str, base_url: str) -> Optional[str]:
    matches = ANIMELIB_WATCH_HREF_RE.findall(html)
    if not matches:
        return None
    url = html_lib.unescape(matches[0])
    return absolutize(url, base_url)


def click_animelib_start_watch(driver: webdriver.Chrome, timeout: int) -> bool:
    css_candidates = [
        "a.pz_bo[href*='/watch']",
        "a.btn[href*='/watch']",
        "a[href*='/watch'] svg[data-icon='play']",
    ]
    end = time.time() + timeout
    while time.time() < end:
        for sel in css_candidates:
            try:
                elements = driver.find_elements(By.CSS_SELECTOR, sel)
            except Exception:
                elements = []
            for el in elements:
                if sel.endswith("svg[data-icon='play']"):
                    try:
                        el = el.find_element(By.XPATH, "./ancestor::a[1]")
                    except Exception:
                        pass
                if js_click(driver, el):
                    return True
        time.sleep(0.3)
    return False


def main() -> None:
    parser = argparse.ArgumentParser(description="Build links file from CSV titles")
    parser.add_argument(
        "--csv",
        default="public/Anixart_Bookmarks_05.02.2026.csv",
        help="Path to CSV file with Russian titles",
    )
    parser.add_argument(
        "--column",
        default="",
        help="(Legacy) Single CSV column with titles. If set, fallback is disabled.",
    )
    parser.add_argument(
        "--primary-column",
        default="ÐžÑ€Ð¸Ð³Ð¸Ð½Ð°Ð»ÑŒÐ½Ð¾Ðµ Ð½Ð°Ð·Ð²Ð°Ð½Ð¸Ðµ",
        help="Primary CSV column name with titles",
    )
    parser.add_argument(
        "--fallback-column",
        default="Ð ÑƒÑÑÐºÐ¾Ðµ Ð½Ð°Ð·Ð²Ð°Ð½Ð¸Ðµ",
        help="Fallback CSV column name with titles",
    )
    parser.add_argument(
        "--output",
        default="scripts/link_collector/links",
        help="Output links file path",
    )
    parser.add_argument(
        "--shiki-base",
        default=SHIKI_BASE_DEFAULT,
        help="Shikimori base URL (e.g. https://shikimori.one)",
    )
    parser.add_argument(
        "--animelib-base",
        default=ANIMELIB_BASE_DEFAULT,
        help="Animelib base URL (e.g. https://animelib.org/ru)",
    )
    parser.add_argument(
        "--no-animelib-fallback",
        action="store_true",
        help="Disable fallback search via animelib.org",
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
    allow_animelib = not args.no_animelib_fallback

    csv_path = Path(args.csv) if args.csv else None

    rows: List[dict] = []
    if csv_path and csv_path.exists():
        rows = read_csv_rows(csv_path)
        if rows:
            print(f"[i] CSV input: {csv_path}")
    if not rows:
        raise SystemExit("[!] No rows found in input (json/csv).")
    if args.limit and args.limit > 0:
        rows = rows[: args.limit]
    if not rows:
        raise SystemExit("[!] No rows found in CSV.")

    if args.column:
        primary_col = args.column
        fallback_col = ""
        allow_animelib = False
    else:
        primary_col = args.primary_column
        fallback_col = args.fallback_column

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
            primary_title = (row.get(primary_col) or "").strip()
            fallback_title = (row.get(fallback_col) or "").strip() if fallback_col else ""
            candidates = [t for t in [primary_title, fallback_title] if t]
            if not candidates:
                print(f"[-] ÐŸÑƒÑÑ‚Ð°Ñ ÑÑ‚Ñ€Ð¾ÐºÐ° Ð² input (row {idx})")
                continue

            anime_url = None
            used_title = None
            used_source = None

            print(f"[i] ({idx}/{len(rows)}) ÐŸÐ¾Ð¸ÑÐº: {candidates[0]}")

            if not anime_url:
                for title in candidates:
                    anime_url = search_shikimori(
                        driver, title, args.timeout, debug_dir, shiki_base
                    )
                    if anime_url:
                        used_title = title
                        used_source = "shikimori"
                        break

            if not anime_url and allow_animelib:
                for title in candidates:
                    anime_url = search_animelib(
                        driver, title, args.timeout, debug_dir, animelib_base
                    )
                    if anime_url:
                        used_title = title
                        used_source = "animelib"
                        break

            if not anime_url:
                print(f"[-] ÐÐµ Ð½Ð°ÑˆÑ‘Ð» Ð°Ð½Ð¸Ð¼Ðµ Ð¿Ð¾ Ð·Ð°Ð¿Ñ€Ð¾ÑÑƒ: {candidates[0]}")
                continue

            watch_url = anime_url
            if used_source == "animelib":
                driver.get(anime_url)
                time.sleep(0.8)
                if not click_animelib_start_watch(driver, args.timeout):
                    html = driver.page_source or ""
                    fallback_watch = extract_animelib_watch_url(html, animelib_base)
                    if fallback_watch:
                        driver.get(fallback_watch)
                        time.sleep(0.6)
                        watch_url = driver.current_url
                    else:
                        print(
                            f"[-] ÐÐµ Ð½Ð°ÑˆÑ‘Ð» ÐºÐ½Ð¾Ð¿ÐºÑƒ 'ÐÐ°Ñ‡Ð°Ñ‚ÑŒ ÑÐ¼Ð¾Ñ‚Ñ€ÐµÑ‚ÑŒ': {used_title} ({anime_url})"
                        )
                        if debug_dir:
                            dump_debug(driver, debug_dir, f"no_start_button_{used_title}")
                        continue
                else:
                    time.sleep(0.8)
                    watch_url = driver.current_url
                if "/watch" not in watch_url:
                    html = driver.page_source or ""
                    fallback_watch = extract_animelib_watch_url(html, animelib_base)
                    if fallback_watch:
                        driver.get(fallback_watch)
                        time.sleep(0.6)
                        watch_url = driver.current_url

            if watch_url not in seen:
                seen.add(watch_url)
                out_file.write(watch_url + "\n")
                out_file.flush()
                written += 1
            print(f"[+] {watch_url}")
    finally:
        out_file.close()
        driver.quit()

    print(f"[i] Ð“Ð¾Ñ‚Ð¾Ð²Ð¾. Ð¡ÑÑ‹Ð»Ð¾Ðº: {written} -> {out_path}")


if __name__ == "__main__":
    main()
