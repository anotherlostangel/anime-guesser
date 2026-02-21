const RETRY_QUERY_KEY = "_afg_retry";

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function buildFrameRequestUrl(baseUrl: string, retryAttempt: number): string {
  if (retryAttempt <= 0) return baseUrl;
  const parsed = new URL(baseUrl, "http://afg.local");
  parsed.searchParams.set(RETRY_QUERY_KEY, String(retryAttempt));
  if (isHttpUrl(baseUrl)) {
    return parsed.toString();
  }
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export type FrameNetworkProbe = {
  status: number;
  ok: boolean;
  contentType: string | null;
  contentLength: string | null;
};

export async function probeFrameNetwork(
  url: string,
  signal: AbortSignal
): Promise<FrameNetworkProbe> {
  const response = await fetch(url, {
    method: "HEAD",
    cache: "no-store",
    signal,
  });
  return {
    status: response.status,
    ok: response.ok,
    contentType: response.headers.get("content-type"),
    contentLength: response.headers.get("content-length"),
  };
}

export function isFrameDebugEnabled(): boolean {
  if (typeof window === "undefined") return false;
  const queryFlag = new URLSearchParams(window.location.search).get("debugFrames");
  if (queryFlag === "1" || queryFlag === "true") return true;
  try {
    return window.localStorage.getItem("afg.debugFrames") === "1";
  } catch {
    return false;
  }
}

export function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { name?: string }).name === "AbortError";
}

export function frameDebugLog(
  enabled: boolean,
  event: string,
  payload: Record<string, unknown>
): void {
  if (!enabled) return;
  // eslint-disable-next-line no-console
  console.debug(`[AFG:frame] ${event}`, payload);
}
