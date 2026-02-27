const THEMES_MOE_API_BASE = "https://themes.moe/api";
const API_TIMEOUT_MS = 7000;
const RETRY_ATTEMPTS = 3;

type ProxyResult = {
  status: number;
  body: unknown;
};

type FetchResult = {
  status: number;
  body: string;
  data?: unknown;
};

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number
): Promise<Response | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJsonWithRetry(
  url: string,
  init?: RequestInit,
  retryAttempts = RETRY_ATTEMPTS
): Promise<FetchResult> {
  const headers = new Headers(init?.headers ?? {});
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  for (let attempt = 0; attempt < retryAttempts; attempt += 1) {
    const response = await fetchWithTimeout(
      url,
      {
        ...init,
        headers,
      },
      API_TIMEOUT_MS
    );

    if (!response) {
      if (attempt < retryAttempts - 1) {
        await sleep(250 * (attempt + 1));
        continue;
      }
      return { status: 502, body: "Upstream request failed" };
    }

    const body = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      data = undefined;
    }

    if (response.ok) {
      return { status: response.status, body, data };
    }

    if (isRetryableStatus(response.status) && attempt < retryAttempts - 1) {
      const retryAfter = response.headers.get("retry-after");
      const delay = retryAfter
        ? Number(retryAfter) * 1000
        : response.status === 429
          ? 1500 * (attempt + 1)
          : 600 * (attempt + 1);
      await sleep(Number.isFinite(delay) ? delay : 800);
      continue;
    }

    return { status: response.status, body, data };
  }

  return { status: 502, body: "Upstream request failed" };
}

function normalizeIdList(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item > 0);
}

function buildErrorBody(status: number, body: string, fallback: string): { error: string } {
  const short = body.trim().slice(0, 200);
  if (!short) {
    return { error: fallback };
  }
  return { error: `Upstream error ${status}: ${short}` };
}

export async function resolveThemesMoeAnimeSearch(query: string): Promise<ProxyResult> {
  if (!query) {
    return { status: 400, body: { error: "Missing search query" } };
  }

  const targetUrl = `${THEMES_MOE_API_BASE}/anime/search/${encodeURIComponent(query)}`;
  const result = await fetchJsonWithRetry(targetUrl);
  if (result.status >= 400) {
    return {
      status: result.status,
      body:
        result.data && typeof result.data === "object"
          ? result.data
          : buildErrorBody(result.status, result.body, "Failed to search anime"),
    };
  }

  return { status: 200, body: normalizeIdList(result.data) };
}

export async function resolveThemesMoeThemesByMalId(malId: number): Promise<ProxyResult> {
  if (!Number.isInteger(malId) || malId <= 0) {
    return { status: 400, body: { error: "Invalid MAL ID" } };
  }

  const targetUrl = `${THEMES_MOE_API_BASE}/themes/${malId}`;
  const result = await fetchJsonWithRetry(targetUrl);
  if (result.status >= 400) {
    return {
      status: result.status,
      body:
        result.data && typeof result.data === "object"
          ? result.data
          : buildErrorBody(result.status, result.body, "Failed to fetch themes"),
    };
  }

  if (!Array.isArray(result.data)) {
    return { status: 502, body: { error: "Invalid upstream response" } };
  }

  return { status: 200, body: result.data };
}

export async function resolveThemesMoeThemeMirrors(
  malId: number,
  themeType: string
): Promise<ProxyResult> {
  if (!Number.isInteger(malId) || malId <= 0) {
    return { status: 400, body: { error: "Invalid MAL ID" } };
  }

  const normalizedThemeType = themeType.trim();
  if (!normalizedThemeType || normalizedThemeType.length > 64) {
    return { status: 400, body: { error: "Invalid theme type" } };
  }

  const targetUrl = `${THEMES_MOE_API_BASE}/themes/${malId}/${encodeURIComponent(
    normalizedThemeType
  )}/mirrors`;
  const result = await fetchJsonWithRetry(targetUrl, undefined, 1);
  if (result.status >= 400) {
    return {
      status: result.status,
      body:
        result.data && typeof result.data === "object"
          ? result.data
          : buildErrorBody(result.status, result.body, "Failed to fetch theme mirrors"),
    };
  }

  if (!result.data || typeof result.data !== "object") {
    return { status: 502, body: { error: "Invalid upstream response" } };
  }

  return { status: 200, body: result.data };
}

export async function resolveThemesMoeMalByUsername(username: string): Promise<ProxyResult> {
  const normalized = username.trim();
  if (!normalized) {
    return { status: 400, body: { error: "Missing MAL username" } };
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(normalized)) {
    return { status: 400, body: { error: "Invalid MAL username" } };
  }

  const targetUrl = `${THEMES_MOE_API_BASE}/mal/${encodeURIComponent(normalized)}`;
  const result = await fetchJsonWithRetry(targetUrl);
  if (result.status >= 400) {
    return {
      status: result.status,
      body:
        result.data && typeof result.data === "object"
          ? result.data
          : buildErrorBody(result.status, result.body, "Failed to fetch MAL list"),
    };
  }

  if (!Array.isArray(result.data)) {
    return { status: 502, body: { error: "Invalid upstream response" } };
  }

  return { status: 200, body: result.data };
}
