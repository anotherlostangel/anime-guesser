import { Buffer } from "node:buffer";
import type { Agent } from "node:http";
import { createRequire } from "node:module";
import { request as httpsRequest } from "node:https";

const THEMES_MOE_API_BASE = "https://themes.moe/api";
const API_TIMEOUT_MS = 7000;
const RETRY_ATTEMPTS = 3;
const DEFAULT_THEMES_MOE_PROXY = "socks5h://127.0.0.1:1080";
const THEMES_MOE_PROXY =
  process.env.THEMES_MOE_PROXY_URL?.trim() ||
  process.env.ALL_PROXY?.trim() ||
  DEFAULT_THEMES_MOE_PROXY;
const require = createRequire(import.meta.url);

let themesMoeProxyAgent: Agent | null | undefined;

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

function getThemesMoeProxyAgent(): Agent | undefined {
  if (themesMoeProxyAgent !== undefined) {
    return themesMoeProxyAgent ?? undefined;
  }

  try {
    const { SocksProxyAgent } = require("socks-proxy-agent") as {
      SocksProxyAgent: new (proxyUrl: string) => Agent;
    };
    themesMoeProxyAgent = new SocksProxyAgent(THEMES_MOE_PROXY);
  } catch {
    themesMoeProxyAgent = null;
  }

  return themesMoeProxyAgent ?? undefined;
}

function fetchViaProxy(
  url: string,
  options: RequestInit,
  timeoutMs: number,
  proxyAgent: Agent
): Promise<Response | null> {
  return new Promise((resolve) => {
    const requestHeaders: Record<string, string> = {};
    const headers = new Headers(options.headers ?? {});
    headers.forEach((value, key) => {
      requestHeaders[key] = value;
    });

    const request = httpsRequest(
      url,
      {
        method: options.method ?? "GET",
        headers: requestHeaders,
        agent: proxyAgent,
      },
      (response) => {
        const chunks: Buffer[] = [];

        response.on("data", (chunk) => {
          if (Buffer.isBuffer(chunk)) {
            chunks.push(chunk);
          } else if (typeof chunk === "string") {
            chunks.push(Buffer.from(chunk));
          }
        });

        response.on("end", () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            if (typeof value === "undefined") continue;
            if (Array.isArray(value)) {
              responseHeaders.set(key, value.join(", "));
            } else {
              responseHeaders.set(key, String(value));
            }
          }

          resolve(
            new Response(Buffer.concat(chunks), {
              status: response.statusCode ?? 502,
              headers: responseHeaders,
            })
          );
        });
      }
    );

    request.on("error", () => {
      resolve(null);
    });

    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error("timeout"));
    });

    const requestBody = options.body;
    if (
      typeof requestBody === "string" ||
      Buffer.isBuffer(requestBody) ||
      requestBody instanceof Uint8Array
    ) {
      request.write(requestBody);
    }

    request.end();
  });
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number
): Promise<Response | null> {
  const proxyAgent = getThemesMoeProxyAgent();
  if (proxyAgent) {
    return fetchViaProxy(url, options, timeoutMs, proxyAgent);
  }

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
