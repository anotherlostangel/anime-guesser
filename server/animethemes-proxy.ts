const ANIMETHEMES_API_BASE = "https://api.animethemes.moe";
const ANIMETHEMES_INCLUDE_PARAM = "animethemes.animethemeentries.videos";
const ANIMETHEMES_PAGE_SIZE = "5";

const BASE_URL = "https://animethemes.moe";
const SHIKI_API_URLS = [
  "https://shikimori.one/api/animes",
  "https://shikimori.me/api/animes",
];
const KITSU_API_URL = "https://kitsu.io/api/edge/anime";
const MAL_API_URL = "https://api.jikan.moe/v4/anime";
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const COVER_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const API_TIMEOUT_MS = 6000;
const IMAGE_TIMEOUT_MS = 8000;
const SHIKI_MIN_INTERVAL_MS = 350;

type FetchResult = {
  url: string;
  status: number;
  body: string;
  data?: unknown;
};

type SearchCacheEntry = {
  data: unknown;
  timestamp: number;
};

type CoverCacheEntry = {
  buffer: Buffer;
  contentType: string;
  timestamp: number;
};

type ImageResult = {
  buffer: Buffer;
  contentType: string;
};

const searchCache = new Map<string, SearchCacheEntry>();
const coverCache = new Map<string, CoverCacheEntry>();
const imageUsage = new Map<string, { count: number; titleKey: string }>();
let lastShikiCall = 0;
let shikiQueue: Promise<unknown> = Promise.resolve();

function buildSearchUrls(query: string): string[] {
  const encodedQuery = encodeURIComponent(query);
  const encodedInclude = encodeURIComponent(ANIMETHEMES_INCLUDE_PARAM);
  return [
    `${ANIMETHEMES_API_BASE}/anime?q=${encodedQuery}&include=${encodedInclude}&page[size]=${ANIMETHEMES_PAGE_SIZE}`,
    `${ANIMETHEMES_API_BASE}/anime?search=${encodedQuery}&include=${encodedInclude}&page[size]=${ANIMETHEMES_PAGE_SIZE}`,
  ];
}

function isFilterArrayError(body: string): boolean {
  const normalized = body.toLowerCase();
  return normalized.includes("filter") && normalized.includes("array");
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url: string): Promise<FetchResult> {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
    });
    const body = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      data = undefined;
    }

    if (response.ok) {
      return { url, status: response.status, body, data };
    }

    if (isRetryableStatus(response.status) && attempt < maxAttempts - 1) {
      const retryAfter = response.headers.get("retry-after");
      const delay = retryAfter ? Number(retryAfter) * 1000 : 800 * (attempt + 1);
      await sleep(Number.isFinite(delay) ? delay : 1200);
      continue;
    }

    return { url, status: response.status, body, data };
  }

  return { url, status: 502, body: "Upstream request failed" };
}

export async function resolveAnimethemesSearch(
  query: string,
  debug: boolean
): Promise<{ status: number; body: unknown }> {
  if (!query) {
    return { status: 400, body: { error: "Missing search query" } };
  }

  const cached = searchCache.get(query);
  if (cached && Date.now() - cached.timestamp < SEARCH_CACHE_TTL_MS) {
    return { status: 200, body: cached.data };
  }

  const urls = buildSearchUrls(query);
  const attempts: FetchResult[] = [];
  let lastResult: FetchResult | null = null;

  for (const targetUrl of urls) {
    const result = await fetchJson(targetUrl);
    attempts.push(result);
    lastResult = result;

    if (result.status >= 400) {
      if (isFilterArrayError(result.body)) {
        continue;
      }
      continue;
    }

    if (result.data && isFilterArrayError(JSON.stringify(result.data))) {
      continue;
    }

    if (result.data) {
      searchCache.set(query, { data: result.data, timestamp: Date.now() });
      return { status: 200, body: result.data };
    }
  }

  if (debug) {
    return {
      status: 200,
      body: {
        query,
        matched: false,
        attempts: attempts.map((item) => ({
          url: item.url,
          status: item.status,
          body: item.body.slice(0, 200),
        })),
      },
    };
  }

  if (lastResult?.data) {
    return { status: lastResult.status, body: lastResult.data };
  }

  return { status: 502, body: { error: "Upstream request failed" } };
}

function enqueueShiki<T>(task: () => Promise<T>): Promise<T> {
  const next = shikiQueue.then(task, task);
  shikiQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function buildImageUrls(slug: string): string[] {
  const safeSlug = encodeURIComponent(slug);
  return [
    `${BASE_URL}/anime/${safeSlug}/image`,
    `${BASE_URL}/image/${safeSlug}.jpg`,
    `${BASE_URL}/image/${safeSlug}.webp`,
    `${BASE_URL}/image/${safeSlug}.png`,
  ];
}

function getFromCoverCache(key: string): CoverCacheEntry | null {
  const cached = coverCache.get(key);
  if (!cached) {
    return null;
  }
  if (Date.now() - cached.timestamp > COVER_CACHE_TTL_MS) {
    coverCache.delete(key);
    return null;
  }
  return cached;
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number
): Promise<Response | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchImage(url: string): Promise<ImageResult | null> {
  const response = await fetchWithTimeout(
    url,
    {
      headers: { Accept: "image/*", "User-Agent": "OPDownloader" },
    },
    IMAGE_TIMEOUT_MS
  );
  if (!response || !response.ok) {
    return null;
  }
  const arrayBuffer = await response.arrayBuffer();
  const contentType = response.headers.get("content-type") ?? "image/jpeg";
  return { buffer: Buffer.from(arrayBuffer), contentType };
}

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreMatch(candidateName: string, query: string): number {
  const name = normalizeTitle(candidateName);
  const q = normalizeTitle(query);
  if (!name || !q) {
    return 0;
  }
  if (name === q) {
    return 1000;
  }
  if (name.includes(q)) {
    return 800 + q.length;
  }
  if (q.includes(name)) {
    return 600 + name.length;
  }
  const nameTokens = new Set(name.split(" "));
  const queryTokens = new Set(q.split(" "));
  let overlap = 0;
  for (const token of queryTokens) {
    if (nameTokens.has(token)) {
      overlap += 1;
    }
  }
  return overlap;
}

function simplifyTitle(value: string): string {
  let result = value;
  result = result.replace(/\([^)]*\)/g, " ");
  result = result.replace(/\[[^\]]*\]/g, " ");
  result = result.replace(/\bseason\s*\d+\b/gi, " ");
  result = result.replace(/\bpart\s*\d+\b/gi, " ");
  result = result.replace(/\b(tv|season)\s*-\s*\d+\b/gi, " ");
  result = result.replace(/\b(tv|season)\s*\d+\b/gi, " ");
  result = result.replace(/\b(1st|2nd|3rd|4th|5th)\s+season\b/gi, " ");
  result = result.replace(/\bfinal\s+season\b/gi, " ");
  result = result.replace(/\bmovie\b/gi, " ");
  result = result.replace(/\bova\b/gi, " ");
  result = result.replace(/\bthe\s+final\s+season\b/gi, " ");
  result = result.replace(/\s+-\s+.*$/g, " ");
  if (!/^re:/i.test(result) && result.includes(":")) {
    result = result.split(":")[0];
  }
  result = result.replace(/\s+/g, " ").trim();
  return result;
}

function extractJikanTitles(item: any): string[] {
  const titles: string[] = [];
  if (item?.title) {
    titles.push(item.title);
  }
  if (item?.title_english) {
    titles.push(item.title_english);
  }
  if (item?.title_japanese) {
    titles.push(item.title_japanese);
  }
  if (Array.isArray(item?.titles)) {
    for (const entry of item.titles) {
      if (entry?.title) {
        titles.push(entry.title);
      }
    }
  }
  return titles;
}

function pickBestJikanItem(items: any[], query: string): any | null {
  let best: any | null = null;
  let bestScore = 0;
  for (const item of items) {
    const titles = extractJikanTitles(item);
    for (const title of titles) {
      const score = scoreMatch(title, query);
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
  }
  if (bestScore === 0) {
    return null;
  }
  return best;
}

function normalizeImageUrl(url: string): string {
  if (!url) {
    return "";
  }
  if (url.startsWith("//")) {
    return `https:${url}`;
  }
  if (url.startsWith("/")) {
    return `https://shikimori.one${url}`;
  }
  return url;
}

function isMissingImage(url: string): boolean {
  if (url.includes("/assets/globals/missing/")) {
    return true;
  }
  if (url.includes("shikimori") && /missing/i.test(url)) {
    return true;
  }
  return false;
}

function shouldSkipImageUsage(url: string, titleKey: string): boolean {
  const usage = imageUsage.get(url);
  if (!usage) {
    return false;
  }
  if (usage.titleKey === titleKey) {
    return false;
  }
  return usage.count >= 1;
}

function registerImageUsage(url: string, titleKey: string): void {
  const usage = imageUsage.get(url);
  const nextCount = usage ? usage.count + 1 : 1;
  imageUsage.set(url, { count: nextCount, titleKey: usage?.titleKey ?? titleKey });
}

function extractShikiImage(item: any): string {
  if (!item) {
    return "";
  }
  if (typeof item.image === "string") {
    const normalized = normalizeImageUrl(item.image);
    return isMissingImage(normalized) ? "" : normalized;
  }
  if (item.image?.original) {
    const normalized = normalizeImageUrl(item.image.original);
    return isMissingImage(normalized) ? "" : normalized;
  }
  if (item.image?.preview) {
    const normalized = normalizeImageUrl(item.image.preview);
    return isMissingImage(normalized) ? "" : normalized;
  }
  if (item.image?.x96) {
    const normalized = normalizeImageUrl(item.image.x96);
    return isMissingImage(normalized) ? "" : normalized;
  }
  if (item.image?.x48) {
    const normalized = normalizeImageUrl(item.image.x48);
    return isMissingImage(normalized) ? "" : normalized;
  }
  return "";
}

function extractShikiTitles(item: any): string[] {
  const titles: string[] = [];
  if (item?.name) {
    titles.push(item.name);
  }
  if (item?.russian) {
    titles.push(item.russian);
  }
  if (item?.english) {
    if (Array.isArray(item.english)) {
      titles.push(...item.english.filter(Boolean));
    } else {
      titles.push(item.english);
    }
  }
  if (item?.japanese) {
    titles.push(item.japanese);
  }
  if (Array.isArray(item?.synonyms)) {
    titles.push(...item.synonyms.filter(Boolean));
  }
  return titles;
}

function pickBestShikiItem(items: any[], query: string): any | null {
  let best: any | null = null;
  let bestScore = 0;
  for (const item of items) {
    const titles = extractShikiTitles(item);
    for (const title of titles) {
      const score = scoreMatch(title, query);
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
  }
  if (bestScore === 0) {
    return null;
  }
  return best;
}

function extractKitsuTitles(item: any): string[] {
  const titles: string[] = [];
  const attributes = item?.attributes ?? item;
  if (attributes?.canonicalTitle) {
    titles.push(attributes.canonicalTitle);
  }
  if (attributes?.titles) {
    for (const value of Object.values(attributes.titles)) {
      if (value) {
        titles.push(String(value));
      }
    }
  }
  if (Array.isArray(attributes?.abbreviatedTitles)) {
    titles.push(...attributes.abbreviatedTitles.filter(Boolean));
  }
  return titles;
}

function pickBestKitsuItem(items: any[], query: string): any | null {
  let best: any | null = null;
  let bestScore = 0;
  for (const item of items) {
    const titles = extractKitsuTitles(item);
    for (const title of titles) {
      const score = scoreMatch(title, query);
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
  }
  if (bestScore === 0) {
    return null;
  }
  return best;
}

function extractKitsuImage(item: any): string {
  const attributes = item?.attributes ?? item;
  const poster = attributes?.posterImage;
  if (!poster) {
    return "";
  }
  return poster.original || poster.large || poster.medium || poster.small || poster.tiny || "";
}

async function fetchKitsuCover(title: string): Promise<ImageResult | null> {
  const url = new URL(KITSU_API_URL);
  url.searchParams.set("filter[text]", title);
  url.searchParams.set("page[limit]", "8");

  const response = await fetchWithTimeout(
    url.toString(),
    {
      headers: {
        Accept: "application/vnd.api+json",
        "User-Agent": "OPDownloader",
      },
    },
    API_TIMEOUT_MS
  );
  if (!response || !response.ok) {
    return null;
  }
  const data = await response.json();
  const items: any[] = Array.isArray(data?.data) ? data.data : [];
  if (!items.length) {
    return null;
  }
  const best = pickBestKitsuItem(items, title);
  const orderedItems = best ? [best, ...items.filter((item) => item !== best)] : items;
  const titleKey = normalizeTitle(title);
  for (const item of orderedItems.slice(0, 4)) {
    const imageUrl = extractKitsuImage(item);
    if (!imageUrl) {
      continue;
    }
    if (shouldSkipImageUsage(imageUrl, titleKey)) {
      continue;
    }
    const result = await fetchImage(imageUrl);
    if (!result) {
      continue;
    }
    registerImageUsage(imageUrl, titleKey);
    return result;
  }
  return null;
}

function isMalMissingImage(url: string): boolean {
  if (!url) {
    return true;
  }
  if (url.includes("apple-touch-icon")) {
    return true;
  }
  if (url.includes("/images/qm_") || url.includes("questionmark")) {
    return true;
  }
  return false;
}

async function fetchShikiCover(title: string): Promise<ImageResult | null> {
  return enqueueShiki(async () => {
    const maxAttempts = 2;
    let items: any[] = [];

    for (const baseUrl of SHIKI_API_URLS) {
      const url = new URL(baseUrl);
      url.searchParams.set("search", title);
      url.searchParams.set("limit", "8");
      url.searchParams.set("order", "popularity");

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const now = Date.now();
        const wait = Math.max(0, SHIKI_MIN_INTERVAL_MS - (now - lastShikiCall));
        if (wait > 0) {
          await new Promise((resolve) => setTimeout(resolve, wait));
        }
        lastShikiCall = Date.now();
        const response = await fetchWithTimeout(
          url.toString(),
          {
            headers: {
              Accept: "application/json",
              "User-Agent": "OPDownloader",
            },
          },
          API_TIMEOUT_MS
        );
        if (!response) {
          continue;
        }
        if (response.ok) {
          const data = await response.json();
          items = Array.isArray(data) ? data : [];
          break;
        }
        if (response.status === 429 && attempt < maxAttempts - 1) {
          const retryAfter = response.headers.get("retry-after");
          const delay = retryAfter ? Number(retryAfter) * 1000 : 800 * (attempt + 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        break;
      }

      if (items.length > 0) {
        break;
      }
    }

    if (!items.length) {
      return null;
    }

    const best = pickBestShikiItem(items, title);
    const orderedItems = best ? [best, ...items.filter((item) => item !== best)] : items;
    const titleKey = normalizeTitle(title);
    for (const item of orderedItems.slice(0, 4)) {
      const imageUrl = extractShikiImage(item);
      if (!imageUrl) {
        continue;
      }
      if (shouldSkipImageUsage(imageUrl, titleKey)) {
        continue;
      }
      const result = await fetchImage(imageUrl);
      if (!result) {
        continue;
      }
      registerImageUsage(imageUrl, titleKey);
      return result;
    }

    return null;
  });
}

async function fetchMalCover(title: string): Promise<ImageResult | null> {
  const url = new URL(MAL_API_URL);
  url.searchParams.set("q", title);
  url.searchParams.set("limit", "8");
  url.searchParams.set("order_by", "popularity");
  url.searchParams.set("sort", "desc");

  const response = await fetchWithTimeout(
    url.toString(),
    {
      headers: {
        Accept: "application/json",
        "User-Agent": "OPDownloader",
      },
    },
    API_TIMEOUT_MS
  );
  if (!response || !response.ok) {
    return null;
  }
  const data = await response.json();
  const items: any[] = Array.isArray(data?.data) ? data.data : [];
  if (!items.length) {
    return null;
  }
  const best = pickBestJikanItem(items, title);
  const orderedItems = best ? [best, ...items.filter((item) => item !== best)] : items;
  const titleKey = normalizeTitle(title);
  for (const item of orderedItems.slice(0, 4)) {
    const imageUrl =
      item?.images?.jpg?.large_image_url ||
      item?.images?.jpg?.image_url ||
      item?.images?.webp?.large_image_url ||
      item?.images?.webp?.image_url ||
      "";
    if (!imageUrl || isMalMissingImage(imageUrl)) {
      continue;
    }
    if (shouldSkipImageUsage(imageUrl, titleKey)) {
      continue;
    }
    const result = await fetchImage(imageUrl);
    if (!result) {
      continue;
    }
    registerImageUsage(imageUrl, titleKey);
    return result;
  }
  return null;
}

async function tryFetchCover(
  cacheKey: string,
  fetcher: (value: string) => Promise<ImageResult | null>,
  value: string
): Promise<{ status: number; body: Buffer; contentType: string } | null> {
  const result = await fetcher(value);
  if (!result) {
    return null;
  }
  coverCache.set(cacheKey, {
    buffer: result.buffer,
    contentType: result.contentType,
    timestamp: Date.now(),
  });
  return {
    status: 200,
    body: result.buffer,
    contentType: result.contentType,
  };
}

export async function resolveAnimethemesCover(
  slug: string,
  title: string
): Promise<
  | { status: number; body: Buffer; contentType: string }
  | { status: number; body: { error: string } }
> {
  if (!slug && !title) {
    return { status: 400, body: { error: "Missing slug or title" } };
  }

  const cacheKey = `v5|${slug}|${title}`;
  const cached = getFromCoverCache(cacheKey);
  if (cached) {
    return {
      status: 200,
      body: cached.buffer,
      contentType: cached.contentType,
    };
  }

  if (slug) {
    const urls = buildImageUrls(slug);
    for (const url of urls) {
      const result = await fetchImage(url);
      if (!result) {
        continue;
      }
      coverCache.set(cacheKey, {
        buffer: result.buffer,
        contentType: result.contentType,
        timestamp: Date.now(),
      });
      return {
        status: 200,
        body: result.buffer,
        contentType: result.contentType,
      };
    }
  }

  const fallbackTitle = title || (slug ? slug.replace(/[_-]+/g, " ").trim() : "");

  if (fallbackTitle) {
    try {
      const response = await tryFetchCover(cacheKey, fetchKitsuCover, fallbackTitle);
      if (response) {
        return response;
      }
    } catch {
      // Ignore and keep fallback chain.
    }
  }

  if (fallbackTitle) {
    const simplified = simplifyTitle(fallbackTitle);
    if (simplified && simplified !== fallbackTitle) {
      try {
        const response = await tryFetchCover(cacheKey, fetchKitsuCover, simplified);
        if (response) {
          return response;
        }
      } catch {
        // Ignore and keep fallback chain.
      }
    }
  }

  if (fallbackTitle) {
    try {
      const response = await tryFetchCover(cacheKey, fetchShikiCover, fallbackTitle);
      if (response) {
        return response;
      }
    } catch {
      // Ignore and keep fallback chain.
    }
  }

  if (fallbackTitle) {
    const simplified = simplifyTitle(fallbackTitle);
    if (simplified && simplified !== fallbackTitle) {
      try {
        const response = await tryFetchCover(cacheKey, fetchShikiCover, simplified);
        if (response) {
          return response;
        }
      } catch {
        // Ignore and keep fallback chain.
      }
    }
  }

  if (fallbackTitle) {
    try {
      const response = await tryFetchCover(cacheKey, fetchMalCover, fallbackTitle);
      if (response) {
        return response;
      }
    } catch {
      // Ignore and keep fallback chain.
    }
  }

  if (fallbackTitle) {
    const simplified = simplifyTitle(fallbackTitle);
    if (simplified && simplified !== fallbackTitle) {
      try {
        const response = await tryFetchCover(cacheKey, fetchMalCover, simplified);
        if (response) {
          return response;
        }
      } catch {
        // Ignore and keep fallback chain.
      }
    }
  }

  return { status: 404, body: { error: "Image not found" } };
}
