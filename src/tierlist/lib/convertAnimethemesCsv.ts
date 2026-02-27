import type { Candidate } from "../types";
import { createId } from "./id";

type ConvertOptions = {
  apiBase?: string;
  mode?: "op" | "all";
  concurrency?: number;
  removeThemesMoeDuplicates?: boolean;
  allowedThemeTypes?: MalThemeType[];
};

type FilteredBreakdownEntry = {
  reason: string;
  count: number;
};

export type ThemeDecision = {
  themeType: string;
  themeName: string;
  sourceUrl: string;
  linkSource?: string;
  action: "added" | "skipped";
  reason?: string;
};

export type TitleReport = {
  title: string;
  animeTitle: string;
  source?: string;
  malId?: number;
  openings: number;
  totalOpenings: number;
  filteredOpenings: number;
  filteredBreakdown: FilteredBreakdownEntry[];
  status: "ok" | "not_found" | "no_openings" | "error" | "invalid_id";
  reason?: string;
  decisions: ThemeDecision[];
};

type ConvertResult = {
  links: string[];
  failures: string[];
  titles: string[];
  candidates: Candidate[];
  reports: TitleReport[];
};

type PendingCandidate = {
  candidate: Candidate;
  decision: ThemeDecision;
};

export type MalIdsParseResult = {
  ids: number[];
  invalidTokens: string[];
  duplicateCount: number;
};

export type ThemesMoeMalImportResult = ConvertResult & {
  requestedIds: number[];
  invalidIds: string[];
  duplicateIds: number;
};

export type MalThemeType = "op" | "ed";

export type MalUsernamesParseResult = {
  usernames: string[];
  invalidTokens: string[];
  duplicateCount: number;
};

export type ThemesMoeMalUsersImportOptions = ConvertOptions & {
  watchStatuses?: number[];
};

export type ThemesMoeMalUsersImportResult = ConvertResult & {
  requestedUsers: string[];
  invalidUsers: string[];
  duplicateUsers: number;
};

type ThemesMoeMirror = {
  mirrorURL?: string;
  priority?: number;
  notes?: string;
};

type ThemesMoeTheme = {
  themeType?: string;
  themeName?: string;
  mirror?: ThemesMoeMirror;
  mirrors?: ThemesMoeMirror[] | null;
};

type ThemesMoeAnime = {
  malID?: number;
  name?: string;
  year?: number;
  season?: string;
  themes?: ThemesMoeTheme[];
  watchStatus?: number | string | null;
};

type FetchResult = {
  status: number;
  body: string;
  data?: unknown;
};

const DEFAULT_API_BASE = "https://themes.moe/api";
const LOCAL_PROXY_BASE = "/api/themes-moe";
const API_TIMEOUT_MS = 7000;
const RETRY_ATTEMPTS = 3;
const DEFAULT_THEME_MIRROR_CONCURRENCY = 4;
const MAX_THEME_MIRROR_CONCURRENCY = 16;
const THEME_MIRROR_MIN_INTERVAL_MS = 150;

let nextThemeMirrorRequestAt = 0;

const RUS_CSV_EMPTY = "CSV is empty";
const RUS_NOT_FOUND = "not found";
const RUS_ERROR = "error";
const RUS_NO_OPENINGS = "openings not found";
const RUS_INVALID_ID = "invalid MAL ID";
const RUS_THEMES_MOE_FILTER = "themes.moe duplicate filter";
const RUS_DUPLICATE_LINK = "duplicate link";
const RUS_DUPLICATE_POST_FILTER = "duplicate link (post-filter)";
const RUS_MISSING_MIRROR = "missing mirror URL";
const RUS_STATUS_FILTER = "watch status filtered";

export const MAL_WATCH_STATUS_CODES = {
  watching: 1,
  completed: 2,
  onHold: 3,
  dropped: 4,
  planToWatch: 6,
} as const;

const DEFAULT_MAL_WATCH_STATUSES = [
  MAL_WATCH_STATUS_CODES.watching,
  MAL_WATCH_STATUS_CODES.completed,
  MAL_WATCH_STATUS_CODES.onHold,
  MAL_WATCH_STATUS_CODES.dropped,
  MAL_WATCH_STATUS_CODES.planToWatch,
];

const RUS_JAP = "\u044f\u043f\u043e\u043d";
const RUS_ORIG = "\u043e\u0440\u0438\u0433";
const RUS_ORIGINAL = "\u043e\u0440\u0438\u0433\u0438\u043d\u0430\u043b";

const JAPANESE_HEADER_KEYS = [
  "japanese",
  "jp",
  "romaji",
  "romanji",
  "romanized",
  "kanji",
  "japan",
  RUS_JAP,
  RUS_ORIG,
  "original",
  RUS_ORIGINAL,
];

const GENERIC_TITLE_KEYS = ["title", "anime", "name", "series"];

function normalizeApiBase(value: string): string {
  if (value.endsWith("/")) {
    return value.slice(0, -1);
  }
  return value;
}

function buildUrl(base: string, path: string): string {
  if (path.startsWith("/")) {
    return `${base}${path}`;
  }
  return `${base}/${path}`;
}

function isLocalThemesMoeProxyRequest(url: string): boolean {
  return url.includes("/api/themes-moe/");
}

function normalizeConcurrency(value?: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_THEME_MIRROR_CONCURRENCY;
  }
  const rounded = Math.floor(value ?? DEFAULT_THEME_MIRROR_CONCURRENCY);
  if (rounded < 1) {
    return 1;
  }
  return Math.min(rounded, MAX_THEME_MIRROR_CONCURRENCY);
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const results = new Array<R>(items.length);
  let cursor = 0;

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await mapper(items[index], index);
    }
  });

  await Promise.all(workers);
  return results;
}

async function waitForThemeMirrorSlot(): Promise<void> {
  const now = Date.now();
  const scheduledAt = Math.max(now, nextThemeMirrorRequestAt);
  nextThemeMirrorRequestAt = scheduledAt + THEME_MIRROR_MIN_INTERVAL_MS;
  const delay = scheduledAt - now;
  if (delay > 0) {
    await sleep(delay);
  }
}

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

async function fetchJsonWithRetry(url: string, init?: RequestInit): Promise<FetchResult> {
  const headers = new Headers(init?.headers ?? {});
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const maxAttempts = isLocalThemesMoeProxyRequest(url) ? 1 : RETRY_ATTEMPTS;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const response = await fetchWithTimeout(
      url,
      {
        ...init,
        headers,
      },
      API_TIMEOUT_MS
    );

    if (!response) {
      if (attempt < maxAttempts - 1) {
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

    if (isRetryableStatus(response.status) && attempt < maxAttempts - 1) {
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

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let current = "";
  let row: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (!inQuotes && (char === "," || char === ";")) {
      row.push(current.trim());
      current = "";
      continue;
    }

    if (!inQuotes && (char === "\n" || char === "\r")) {
      if (char === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      row.push(current.trim());
      current = "";
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      continue;
    }

    current += char;
  }

  row.push(current.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function normalizeHeader(value: string): string {
  return value.replace(/^\uFEFF/, "").toLowerCase().trim();
}

function isNumeric(value: string): boolean {
  return /^\d+$/.test(value.trim());
}

function isLikelyHeaderRow(rows: string[][]): boolean {
  if (rows.length < 2) {
    return false;
  }
  const first = (rows[0][0] ?? "").trim();
  const second = (rows[1][0] ?? "").trim();
  if (!first) {
    return false;
  }
  return !isNumeric(first) && isNumeric(second);
}

function isIgnoredHeader(value: string): boolean {
  const normalized = normalizeHeader(value);
  if (normalized === "#" || normalized === "№") {
    return true;
  }
  return ["id", "index", "idx", "number", "num"].includes(normalized);
}

function isHashHeaderRow(header: string[]): boolean {
  if (header.length === 0) {
    return false;
  }
  return normalizeHeader(header[0]).startsWith("#");
}

function findTitleIndex(header: string[]): number {
  const normalized = header.map(normalizeHeader);
  for (const key of JAPANESE_HEADER_KEYS) {
    const index = normalized.findIndex((value) => value.includes(key));
    if (index !== -1) {
      return index;
    }
  }
  for (const key of GENERIC_TITLE_KEYS) {
    const index = normalized.findIndex((value) => value.includes(key));
    if (index !== -1) {
      return index;
    }
  }
  return -1;
}

function scoreColumn(value: string): { latin: number; cyrillic: number; digits: number; letters: number } {
  let latin = 0;
  let cyrillic = 0;
  let digits = 0;
  for (const char of value) {
    if (/[A-Za-z]/.test(char)) {
      latin += 1;
    } else if (/[\u0400-\u04FF]/.test(char)) {
      cyrillic += 1;
    } else if (/[0-9]/.test(char)) {
      digits += 1;
    }
  }
  return { latin, cyrillic, digits, letters: latin + cyrillic };
}

function pickTitleIndex(rows: string[][], hasHeader: boolean): number {
  const header = rows[0] ?? [];
  if (hasHeader) {
    const headerIndex = findTitleIndex(header);
    if (headerIndex !== -1) {
      return headerIndex;
    }
  }

  const dataRows = rows.slice(hasHeader ? 1 : 0).filter((row) => row.length > 0);
  if (dataRows.length === 0) {
    return 0;
  }
  const sampleRows = dataRows.slice(0, 30);
  const maxCols = Math.max(...sampleRows.map((row) => row.length));

  let bestIndex = 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestLatin = 0;

  for (let col = 0; col < maxCols; col += 1) {
    if (hasHeader && isIgnoredHeader(header[col] ?? "")) {
      continue;
    }
    let latin = 0;
    let cyrillic = 0;
    let letters = 0;
    let digits = 0;
    for (const row of sampleRows) {
      const cell = row[col] ?? "";
      const score = scoreColumn(cell);
      latin += score.latin;
      cyrillic += score.cyrillic;
      letters += score.letters;
      digits += score.digits;
    }
    if (letters === 0) {
      continue;
    }
    const score = latin - cyrillic;
    if (score > bestScore || (score === bestScore && latin > bestLatin)) {
      bestScore = score;
      bestLatin = latin;
      bestIndex = col;
    }
  }

  return bestIndex;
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

function selectBestAnime(animeList: ThemesMoeAnime[], query: string): ThemesMoeAnime | null {
  let best: ThemesMoeAnime | null = null;
  let bestScore = 0;
  for (const anime of animeList) {
    const candidateName = anime?.name ?? "";
    const score = scoreMatch(candidateName, query);
    if (score > bestScore) {
      bestScore = score;
      best = anime;
    }
  }
  if (bestScore === 0) {
    return animeList[0] ?? null;
  }
  return best;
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

function stringifyError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function normalizeIdList(data: unknown): number[] {
  if (!Array.isArray(data)) {
    return [];
  }
  return data
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);
}

function normalizeAnimeArray(data: unknown): ThemesMoeAnime[] {
  if (!Array.isArray(data)) {
    return [];
  }
  return data as ThemesMoeAnime[];
}

function normalizeWatchStatus(value: unknown): number | null {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric <= 0) {
    return null;
  }
  return numeric;
}

function normalizeWatchStatuses(value?: number[]): Set<number> {
  const statuses = value ?? DEFAULT_MAL_WATCH_STATUSES;
  const normalized = statuses
    .map((item) => normalizeWatchStatus(item))
    .filter((item): item is number => item !== null);
  return new Set<number>(normalized);
}

function normalizeAllowedThemeTypes(value?: MalThemeType[]): Set<MalThemeType> {
  const normalized = (value ?? [])
    .map((item) => item.toLowerCase())
    .filter((item): item is MalThemeType => item === "op" || item === "ed");
  return new Set<MalThemeType>(normalized);
}

function isThemesMoeDuplicateThemeType(themeType: string): boolean {
  const normalized = themeType.toUpperCase();
  return normalized.includes("V") && !(normalized.includes(" V") && normalized.includes(" V1"));
}

function isOpeningTheme(themeType: string): boolean {
  return themeType.trim().toUpperCase().startsWith("OP");
}

function isEndingTheme(themeType: string): boolean {
  return themeType.trim().toUpperCase().startsWith("ED");
}

function shouldKeepThemeByType(
  themeType: string,
  mode: "op" | "all",
  allowedThemeTypes?: Set<MalThemeType>
): boolean {
  if (allowedThemeTypes && allowedThemeTypes.size > 0) {
    const isOp = isOpeningTheme(themeType);
    const isEd = isEndingTheme(themeType);
    if (isOp && allowedThemeTypes.has("op")) {
      return true;
    }
    if (isEd && allowedThemeTypes.has("ed")) {
      return true;
    }
    return false;
  }

  if (mode === "op") {
    return isOpeningTheme(themeType);
  }
  return true;
}

function countEligibleThemes(
  anime: ThemesMoeAnime,
  options: {
    mode: "op" | "all";
    allowedThemeTypes?: Set<MalThemeType>;
  }
): number {
  const themes = Array.isArray(anime.themes) ? anime.themes : [];
  let count = 0;
  for (const theme of themes) {
    const themeType = (theme.themeType ?? "").trim();
    if (!themeType) {
      continue;
    }
    if (!shouldKeepThemeByType(themeType, options.mode, options.allowedThemeTypes)) {
      continue;
    }
    const themeLinks = getThemeLinks(theme);
    count += themeLinks.length > 0 ? themeLinks.length : 1;
  }
  return count;
}

function normalizeVideoLink(link: string | null): string | null {
  if (!link) {
    return null;
  }
  const raw = link.trim();
  if (!raw) {
    return null;
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw;
  }
  const withExt = /\.(webm|mp4|mkv)$/i.test(raw) ? raw : `${raw}.webm`;
  return `https://v.animethemes.moe/${withExt}`;
}

type ThemeLinkCandidate = {
  sourceUrl: string;
  linkSource: string;
};

function toFiniteNumber(value: unknown): number | null {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return numeric;
}

function normalizeMirrors(value: unknown): ThemesMoeMirror[] {
  if (Array.isArray(value)) {
    return value as ThemesMoeMirror[];
  }
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>)
      .filter((item): item is ThemesMoeMirror => Boolean(item) && typeof item === "object")
      .map((item) => item as ThemesMoeMirror);
  }
  return [];
}

function getThemeLinks(theme: ThemesMoeTheme): ThemeLinkCandidate[] {
  const links: ThemeLinkCandidate[] = [];

  const pushLink = (rawLink: unknown, linkSource: string): void => {
    const value = typeof rawLink === "string" ? rawLink : null;
    const sourceUrl = normalizeVideoLink(value);
    if (!sourceUrl) {
      return;
    }
    links.push({ sourceUrl, linkSource });
  };

  pushLink(theme?.mirror?.mirrorURL ?? null, "default");

  const mirrors = normalizeMirrors(theme?.mirrors);
  const sortedMirrors = mirrors
    .map((mirror, index) => ({
      mirror,
      index,
      priority: toFiniteNumber(mirror?.priority),
    }))
    .sort((a, b) => {
      const aPriority = a.priority ?? Number.POSITIVE_INFINITY;
      const bPriority = b.priority ?? Number.POSITIVE_INFINITY;
      if (aPriority !== bPriority) {
        return aPriority - bPriority;
      }
      return a.index - b.index;
    });

  for (const [index, entry] of sortedMirrors.entries()) {
    pushLink(entry.mirror?.mirrorURL ?? null, `mirror #${index + 1}`);
  }

  return links;
}

function sortFilteredBreakdown(counts: Map<string, number>): FilteredBreakdownEntry[] {
  const entries = Array.from(counts.entries()).map(([reason, count]) => ({ reason, count }));
  const order = ["themesmoe-duplicate", "duplicate-link", "missing-mirror"];
  entries.sort((a, b) => {
    const aIdx = order.indexOf(a.reason);
    const bIdx = order.indexOf(b.reason);
    if (aIdx !== -1 || bIdx !== -1) {
      const aRank = aIdx === -1 ? order.length : aIdx;
      const bRank = bIdx === -1 ? order.length : bIdx;
      return aRank - bRank;
    }
    return a.reason.localeCompare(b.reason);
  });
  return entries;
}

function getAnimeCoverUrls(
  anime: ThemesMoeAnime
): { coverUrl?: string; coverFallbackUrl?: string } {
  const title = anime.name ? String(anime.name).trim() : "";
  if (!title) {
    return {};
  }
  return {
    coverUrl: `/api/animethemes/cover?title=${encodeURIComponent(title)}`,
    coverFallbackUrl: undefined,
  };
}

function makeFailureMessage(title: string, reason: string, source?: string): string {
  if (!source) {
    return `${title} - ${reason}`;
  }
  return `${title} [${source}] - ${reason}`;
}

async function fetchAnimeIdsBySearch(base: string, query: string): Promise<number[]> {
  const result = await fetchJsonWithRetry(
    buildUrl(base, `/anime/search/${encodeURIComponent(query)}`)
  );
  if (result.status >= 400) {
    throw new Error(`API error ${result.status}: ${result.body.slice(0, 120)}`);
  }
  return normalizeIdList(result.data);
}

async function fetchThemesByMalId(base: string, malId: number): Promise<ThemesMoeAnime[]> {
  const result = await fetchJsonWithRetry(buildUrl(base, `/themes/${malId}`));
  if (result.status >= 400) {
    throw new Error(`API error ${result.status}: ${result.body.slice(0, 120)}`);
  }
  return normalizeAnimeArray(result.data);
}

async function fetchThemesByMalUsername(base: string, username: string): Promise<ThemesMoeAnime[]> {
  const result = await fetchJsonWithRetry(buildUrl(base, `/mal/${encodeURIComponent(username)}`));
  if (result.status >= 400) {
    throw new Error(`API error ${result.status}: ${result.body.slice(0, 120)}`);
  }
  return normalizeAnimeArray(result.data);
}

function normalizeThemeMirrorsResponse(data: unknown): ThemesMoeMirror[] {
  if (!data || typeof data !== "object") {
    return [];
  }
  const mirrorsData = (data as { mirrors?: unknown }).mirrors;
  if (typeof mirrorsData === "undefined") {
    return normalizeMirrors(data);
  }
  return normalizeMirrors(mirrorsData);
}

async function fetchThemeMirrors(
  base: string,
  malId: number,
  themeType: string
): Promise<ThemesMoeMirror[]> {
  await waitForThemeMirrorSlot();
  const result = await fetchJsonWithRetry(
    buildUrl(base, `/themes/${malId}/${encodeURIComponent(themeType)}/mirrors`)
  );
  if (result.status >= 400) {
    return [];
  }
  return normalizeThemeMirrorsResponse(result.data);
}

function themeMirrorCacheKey(malId: number, themeType: string): string {
  return `${malId}:${themeType.trim().toUpperCase()}`;
}

async function enrichAnimeWithThemeMirrors(
  base: string,
  anime: ThemesMoeAnime,
  cache: Map<string, ThemesMoeMirror[]>,
  options: {
    mode: "op" | "all";
    allowedThemeTypes?: Set<MalThemeType>;
    concurrency?: number;
  }
): Promise<ThemesMoeAnime> {
  const malId = Number(anime.malID);
  const themes = Array.isArray(anime.themes) ? anime.themes : [];
  if (!Number.isInteger(malId) || malId <= 0 || themes.length === 0) {
    return anime;
  }

  const mirrorsByTheme = themes.map((theme) => normalizeMirrors(theme?.mirrors));
  const eligibleThemeDefaults = new Map<number, string | null>();
  const defaultLinkCounts = new Map<string, number>();

  for (const [index, theme] of themes.entries()) {
    const themeType = (theme.themeType ?? "").trim();
    if (!themeType) {
      continue;
    }
    if (!shouldKeepThemeByType(themeType, options.mode, options.allowedThemeTypes)) {
      continue;
    }

    const defaultLink = normalizeVideoLink(theme?.mirror?.mirrorURL ?? null);
    eligibleThemeDefaults.set(index, defaultLink);
    if (!defaultLink) {
      continue;
    }
    defaultLinkCounts.set(defaultLink, (defaultLinkCounts.get(defaultLink) ?? 0) + 1);
  }

  const plans: Array<{
    index: number;
    themeType: string;
    fallbackMirrors: ThemesMoeMirror[];
  }> = [];

  for (const [index, theme] of themes.entries()) {
    const themeType = (theme.themeType ?? "").trim();
    if (!themeType) {
      continue;
    }
    if (!shouldKeepThemeByType(themeType, options.mode, options.allowedThemeTypes)) {
      continue;
    }

    const fallbackMirrors = mirrorsByTheme[index] ?? [];
    if (fallbackMirrors.length > 0) {
      continue;
    }

    const defaultLink = eligibleThemeDefaults.get(index) ?? null;
    const hasDuplicateDefaultLink =
      defaultLink !== null && (defaultLinkCounts.get(defaultLink) ?? 0) > 1;
    const missingDefaultLink = defaultLink === null;

    if (!hasDuplicateDefaultLink && !missingDefaultLink) {
      continue;
    }

    plans.push({
      index,
      themeType,
      fallbackMirrors,
    });
  }

  if (plans.length > 0) {
    const concurrency = normalizeConcurrency(options.concurrency);
    await mapWithConcurrency(plans, concurrency, async (plan): Promise<void> => {
      const cacheKey = themeMirrorCacheKey(malId, plan.themeType);
      const cached = cache.get(cacheKey);
      if (cached) {
        mirrorsByTheme[plan.index] = cached.length > 0 ? cached : plan.fallbackMirrors;
        return;
      }

      const fetchedMirrors = await fetchThemeMirrors(base, malId, plan.themeType);
      cache.set(cacheKey, fetchedMirrors);
      mirrorsByTheme[plan.index] =
        fetchedMirrors.length > 0 ? fetchedMirrors : plan.fallbackMirrors;
    });
  }

  const nextThemes = themes.map((theme, index) => {
    const mirrors = mirrorsByTheme[index] ?? [];
    if (mirrors.length === 0 && typeof theme.mirrors === "undefined") {
      return theme;
    }
    return {
      ...theme,
      mirrors,
    };
  });

  return {
    ...anime,
    themes: nextThemes,
  };
}

function processAnime(
  sourceTitle: string,
  anime: ThemesMoeAnime,
  options: {
    mode: "op" | "all";
    allowedThemeTypes?: Set<MalThemeType>;
    source?: string;
  }
): {
  report: TitleReport;
  pendingCandidates: PendingCandidate[];
} {
  const decisions: ThemeDecision[] = [];
  const reasonCounts = new Map<string, number>();
  const pendingCandidates: PendingCandidate[] = [];
  const animeTitle = anime.name ?? sourceTitle;
  const malId = Number(anime.malID);
  const themes = Array.isArray(anime.themes) ? anime.themes : [];
  const cover = getAnimeCoverUrls(anime);

  let totalOpenings = 0;
  let addedOpenings = 0;

  for (const theme of themes) {
    const themeType = (theme.themeType ?? "").trim();
    if (!themeType) {
      continue;
    }
    if (!shouldKeepThemeByType(themeType, options.mode, options.allowedThemeTypes)) {
      continue;
    }

    const themeName = (theme.themeName ?? "").trim();
    const themeLinks = getThemeLinks(theme);
    if (themeLinks.length === 0) {
      totalOpenings += 1;
      decisions.push({
        themeType,
        themeName,
        sourceUrl: "",
        linkSource: "default",
        action: "skipped",
        reason: RUS_MISSING_MIRROR,
      });
      reasonCounts.set("missing-mirror", (reasonCounts.get("missing-mirror") ?? 0) + 1);
      continue;
    }

    for (const themeLink of themeLinks) {
      totalOpenings += 1;
      const decision: ThemeDecision = {
        themeType,
        themeName,
        sourceUrl: themeLink.sourceUrl,
        linkSource: themeLink.linkSource,
        action: "added",
      };
      decisions.push(decision);
      const candidate: Candidate = {
        id: createId("c"),
        sourceUrl: themeLink.sourceUrl,
        sourceType: "animethemes",
        coverUrl: cover.coverUrl,
        coverFallbackUrl: cover.coverFallbackUrl,
      };
      pendingCandidates.push({ candidate, decision });
      addedOpenings += 1;
    }
  }

  const filteredBreakdown = sortFilteredBreakdown(reasonCounts);
  const filteredOpenings = Math.max(0, totalOpenings - addedOpenings);

  if (totalOpenings === 0 || addedOpenings === 0) {
    let reason = RUS_NO_OPENINGS;
    if (filteredBreakdown.length > 0) {
      const top = filteredBreakdown[0]?.reason;
      if (top === "duplicate-link") {
        reason = RUS_DUPLICATE_LINK;
      } else if (top === "themesmoe-duplicate") {
        reason = RUS_THEMES_MOE_FILTER;
      } else if (top === "missing-mirror") {
        reason = RUS_MISSING_MIRROR;
      }
    }
    return {
      report: {
        title: sourceTitle,
        animeTitle,
        source: options.source,
        malId: Number.isFinite(malId) ? malId : undefined,
        openings: 0,
        totalOpenings,
        filteredOpenings,
        filteredBreakdown,
        status: "no_openings",
        reason,
        decisions,
      },
      pendingCandidates,
    };
  }

  return {
    report: {
      title: sourceTitle,
      animeTitle,
      source: options.source,
      malId: Number.isFinite(malId) ? malId : undefined,
      openings: addedOpenings,
      totalOpenings,
      filteredOpenings,
      filteredBreakdown,
      status: "ok",
      decisions,
    },
    pendingCandidates,
  };
}

function finalizeProcessedReports(
  processedReports: TitleReport[],
  pendingCandidates: PendingCandidate[],
  options: { removeThemesMoeDuplicates: boolean }
): { links: string[]; candidates: Candidate[] } {
  const seenLinks = new Set<string>();

  // Global post-filter for identical links across the whole import.
  for (const entry of pendingCandidates) {
    const link = entry.candidate.sourceUrl;
    if (seenLinks.has(link)) {
      entry.decision.action = "skipped";
      entry.decision.reason = RUS_DUPLICATE_POST_FILTER;
      continue;
    }
    seenLinks.add(link);
    entry.decision.action = "added";
    entry.decision.reason = undefined;
  }

  // Optional hard duplicate filter runs after the global identical-link filter.
  if (options.removeThemesMoeDuplicates) {
    for (const entry of pendingCandidates) {
      if (entry.decision.action !== "added") {
        continue;
      }
      if (isThemesMoeDuplicateThemeType(entry.decision.themeType)) {
        entry.decision.action = "skipped";
        entry.decision.reason = RUS_THEMES_MOE_FILTER;
      }
    }
  }

  const candidates: Candidate[] = [];
  const links: string[] = [];
  for (const entry of pendingCandidates) {
    if (entry.decision.action !== "added") {
      continue;
    }
    candidates.push(entry.candidate);
    links.push(entry.candidate.sourceUrl);
  }

  for (const report of processedReports) {
    let addedOpenings = 0;
    const reasonCounts = new Map<string, number>();

    for (const decision of report.decisions) {
      if (decision.action === "added") {
        addedOpenings += 1;
        continue;
      }
      if (decision.reason === RUS_THEMES_MOE_FILTER) {
        reasonCounts.set("themesmoe-duplicate", (reasonCounts.get("themesmoe-duplicate") ?? 0) + 1);
        continue;
      }
      if (decision.reason === RUS_MISSING_MIRROR) {
        reasonCounts.set("missing-mirror", (reasonCounts.get("missing-mirror") ?? 0) + 1);
        continue;
      }
      if ((decision.reason ?? "").toLowerCase().includes("duplicate")) {
        reasonCounts.set("duplicate-link", (reasonCounts.get("duplicate-link") ?? 0) + 1);
      }
    }

    report.openings = addedOpenings;
    report.filteredOpenings = Math.max(0, report.totalOpenings - addedOpenings);
    report.filteredBreakdown = sortFilteredBreakdown(reasonCounts);

    if (report.totalOpenings === 0 || addedOpenings === 0) {
      let reason = RUS_NO_OPENINGS;
      const top = report.filteredBreakdown[0]?.reason;
      if (top === "duplicate-link") {
        reason = RUS_DUPLICATE_POST_FILTER;
      } else if (top === "themesmoe-duplicate") {
        reason = RUS_THEMES_MOE_FILTER;
      } else if (top === "missing-mirror") {
        reason = RUS_MISSING_MIRROR;
      }
      report.status = "no_openings";
      report.reason = reason;
      continue;
    }

    report.status = "ok";
    report.reason = undefined;
  }

  return { links, candidates };
}

function defaultApiBase(options?: ConvertOptions): string {
  if (options?.apiBase) {
    return normalizeApiBase(options.apiBase);
  }
  const isBrowser = typeof window !== "undefined";
  return isBrowser ? LOCAL_PROXY_BASE : DEFAULT_API_BASE;
}

function resolveTitles(rows: string[][]): string[] {
  const headerRow = rows[0] ?? [];
  const hasHeader =
    isHashHeaderRow(headerRow) ||
    isLikelyHeaderRow(rows) ||
    headerRow.some((cell) => {
      const normalized = normalizeHeader(cell);
      return (
        normalized.includes("title") ||
        normalized.includes("anime") ||
        normalized.includes("name") ||
        normalized.includes("series") ||
        normalized.includes("japanese") ||
        normalized.includes("original") ||
        normalized.includes(RUS_JAP) ||
        normalized.includes(RUS_ORIG)
      );
    });

  const titleIndex = pickTitleIndex(rows, hasHeader);
  return rows
    .slice(hasHeader ? 1 : 0)
    .map((row) => row[titleIndex] || row[0] || "")
    .map((value) => value.trim())
    .filter((value) => value.length > 0 && !value.startsWith("#"));
}

function collectFailures(reports: TitleReport[]): string[] {
  const failures: string[] = [];
  for (const report of reports) {
    if (report.status === "ok") {
      continue;
    }
    const reason =
      report.reason ||
      (report.status === "not_found"
        ? RUS_NOT_FOUND
        : report.status === "invalid_id"
          ? RUS_INVALID_ID
          : RUS_NO_OPENINGS);
    failures.push(makeFailureMessage(report.title, reason, report.source));
  }
  return failures;
}

async function resolveAnimeForTitle(
  title: string,
  base: string,
  searchCache: Map<string, number[]>,
  animeCache: Map<number, ThemesMoeAnime | null>
): Promise<ThemesMoeAnime | null> {
  const getSearchIds = async (query: string): Promise<number[]> => {
    const cached = searchCache.get(query);
    if (cached) {
      return cached;
    }
    const ids = await fetchAnimeIdsBySearch(base, query);
    searchCache.set(query, ids);
    return ids;
  };

  let ids = await getSearchIds(title);
  if (!ids.length) {
    const simplified = simplifyTitle(title);
    if (simplified && simplified !== title) {
      ids = await getSearchIds(simplified);
    }
  }
  if (!ids.length) {
    return null;
  }

  const animeCandidates: ThemesMoeAnime[] = [];
  for (const id of ids.slice(0, 5)) {
    if (animeCache.has(id)) {
      const cached = animeCache.get(id);
      if (cached) {
        animeCandidates.push(cached);
      }
      continue;
    }
    const animeList = await fetchThemesByMalId(base, id);
    const anime = animeList.find((entry) => Number(entry.malID) === id) ?? animeList[0] ?? null;
    animeCache.set(id, anime);
    if (anime) {
      animeCandidates.push(anime);
    }
  }

  if (!animeCandidates.length) {
    return null;
  }

  return selectBestAnime(animeCandidates, title) ?? animeCandidates[0];
}

export async function convertAnimethemesCsv(
  csvText: string,
  options?: ConvertOptions
): Promise<ConvertResult> {
  const rows = parseCsv(csvText);
  if (rows.length === 0) {
    return {
      links: [],
      failures: [RUS_CSV_EMPTY],
      titles: [],
      candidates: [],
      reports: [],
    };
  }

  const titles = resolveTitles(rows);
  if (titles.length === 0) {
    return {
      links: [],
      failures: [RUS_CSV_EMPTY],
      titles: [],
      candidates: [],
      reports: [],
    };
  }

  const apiBase = defaultApiBase(options);
  const mode = options?.mode ?? "op";
  const removeThemesMoeDuplicates = options?.removeThemesMoeDuplicates ?? true;
  const allowedThemeTypes = normalizeAllowedThemeTypes(options?.allowedThemeTypes);
  const reports: TitleReport[] = [];
  const processedReports: TitleReport[] = [];
  const pendingCandidates: PendingCandidate[] = [];
  const searchCache = new Map<string, number[]>();
  const animeCache = new Map<number, ThemesMoeAnime | null>();
  const themeMirrorCache = new Map<string, ThemesMoeMirror[]>();

  for (const title of titles) {
    try {
      const anime = await resolveAnimeForTitle(title, apiBase, searchCache, animeCache);
      if (!anime) {
        reports.push({
          title,
          animeTitle: title,
          openings: 0,
          totalOpenings: 0,
          filteredOpenings: 0,
          filteredBreakdown: [],
          status: "not_found",
          reason: RUS_NOT_FOUND,
          decisions: [],
        });
        continue;
      }

      const animeWithMirrors = await enrichAnimeWithThemeMirrors(
        apiBase,
        anime,
        themeMirrorCache,
        {
          mode,
          allowedThemeTypes,
          concurrency: options?.concurrency,
        }
      );
      const result = processAnime(
        title,
        animeWithMirrors,
        {
          mode,
          allowedThemeTypes,
        }
      );
      reports.push(result.report);
      processedReports.push(result.report);
      pendingCandidates.push(...result.pendingCandidates);
    } catch (error) {
      const message = stringifyError(error);
      const short = message.length > 120 ? `${message.slice(0, 120)}...` : message;
      reports.push({
        title,
        animeTitle: title,
        openings: 0,
        totalOpenings: 0,
        filteredOpenings: 0,
        filteredBreakdown: [],
        status: "error",
        reason: `${RUS_ERROR}: ${short}`,
        decisions: [],
      });
    }
  }

  const finalized = finalizeProcessedReports(processedReports, pendingCandidates, {
    removeThemesMoeDuplicates,
  });

  return {
    links: finalized.links,
    failures: collectFailures(reports),
    titles,
    candidates: finalized.candidates,
    reports,
  };
}

export function parseMalIdsInput(input: string): MalIdsParseResult {
  const tokens = input
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  const ids: number[] = [];
  const invalidTokens: string[] = [];
  const seen = new Set<number>();
  let duplicateCount = 0;

  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      invalidTokens.push(token);
      continue;
    }
    const malId = Number(token);
    if (!Number.isInteger(malId) || malId <= 0) {
      invalidTokens.push(token);
      continue;
    }
    if (seen.has(malId)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(malId);
    ids.push(malId);
  }

  return { ids, invalidTokens, duplicateCount };
}

export async function convertThemesMoeMalIds(
  malIds: number[],
  options?: ConvertOptions
): Promise<ConvertResult> {
  const apiBase = defaultApiBase(options);
  const mode = options?.mode ?? "op";
  const removeThemesMoeDuplicates = options?.removeThemesMoeDuplicates ?? true;
  const allowedThemeTypes = normalizeAllowedThemeTypes(options?.allowedThemeTypes);
  const reports: TitleReport[] = [];
  const processedReports: TitleReport[] = [];
  const pendingCandidates: PendingCandidate[] = [];
  const themeMirrorCache = new Map<string, ThemesMoeMirror[]>();

  for (const malId of malIds) {
    const title = String(malId);
    if (!Number.isInteger(malId) || malId <= 0) {
      reports.push({
        title,
        animeTitle: title,
        openings: 0,
        totalOpenings: 0,
        filteredOpenings: 0,
        filteredBreakdown: [],
        status: "invalid_id",
        reason: RUS_INVALID_ID,
        decisions: [],
      });
      continue;
    }

    try {
      const animeList = await fetchThemesByMalId(apiBase, malId);
      const anime = animeList.find((entry) => Number(entry.malID) === malId) ?? animeList[0] ?? null;
      if (!anime) {
        reports.push({
          title,
          animeTitle: title,
          malId,
          openings: 0,
          totalOpenings: 0,
          filteredOpenings: 0,
          filteredBreakdown: [],
          status: "not_found",
          reason: RUS_NOT_FOUND,
          decisions: [],
        });
        continue;
      }

      const animeWithMirrors = await enrichAnimeWithThemeMirrors(
        apiBase,
        anime,
        themeMirrorCache,
        {
          mode,
          allowedThemeTypes,
          concurrency: options?.concurrency,
        }
      );
      const result = processAnime(
        title,
        animeWithMirrors,
        {
          mode,
          allowedThemeTypes,
        }
      );
      reports.push(result.report);
      processedReports.push(result.report);
      pendingCandidates.push(...result.pendingCandidates);
    } catch (error) {
      const message = stringifyError(error);
      const short = message.length > 120 ? `${message.slice(0, 120)}...` : message;
      reports.push({
        title,
        animeTitle: title,
        malId,
        openings: 0,
        totalOpenings: 0,
        filteredOpenings: 0,
        filteredBreakdown: [],
        status: "error",
        reason: `${RUS_ERROR}: ${short}`,
        decisions: [],
      });
    }
  }

  const finalized = finalizeProcessedReports(processedReports, pendingCandidates, {
    removeThemesMoeDuplicates,
  });

  return {
    links: finalized.links,
    failures: collectFailures(reports),
    titles: malIds.map((value) => String(value)),
    candidates: finalized.candidates,
    reports,
  };
}

export async function convertThemesMoeMalIdsInput(
  input: string,
  options?: ConvertOptions
): Promise<ThemesMoeMalImportResult> {
  const parsed = parseMalIdsInput(input);
  const result = await convertThemesMoeMalIds(parsed.ids, options);
  return {
    ...result,
    requestedIds: parsed.ids,
    invalidIds: parsed.invalidTokens,
    duplicateIds: parsed.duplicateCount,
  };
}

const MAL_USERNAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

function normalizeMalUsernameToken(token: string): string {
  let value = token.trim();
  if (!value) {
    return "";
  }
  const hadProfilePrefix = /^https?:\/\/(?:www\.)?myanimelist\.net\/profile\//i.test(value);
  value = value.replace(/^https?:\/\/(?:www\.)?myanimelist\.net\/profile\//i, "");
  value = value.replace(/[?#].*$/, "");
  value = value.replace(/\/+$/, "");
  if (hadProfilePrefix && value.includes("/")) {
    value = value.split("/")[0] ?? "";
  } else if (value.includes("/")) {
    return "";
  }
  value = value.replace(/^@+/, "");
  return value.trim();
}

function watchStatusLabel(status: number | null): string {
  switch (status) {
    case MAL_WATCH_STATUS_CODES.watching:
      return "watching";
    case MAL_WATCH_STATUS_CODES.completed:
      return "completed";
    case MAL_WATCH_STATUS_CODES.onHold:
      return "on_hold";
    case MAL_WATCH_STATUS_CODES.dropped:
      return "dropped";
    case MAL_WATCH_STATUS_CODES.planToWatch:
      return "plan_to_watch";
    default:
      return "unknown";
  }
}

function formatWatchStatusFilteredReason(status: number | null): string {
  return `${RUS_STATUS_FILTER}: ${watchStatusLabel(status)}`;
}

export function parseMalUsernamesInput(input: string): MalUsernamesParseResult {
  const tokens = input
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  const usernames: string[] = [];
  const invalidTokens: string[] = [];
  const seen = new Set<string>();
  let duplicateCount = 0;

  for (const rawToken of tokens) {
    const token = normalizeMalUsernameToken(rawToken);
    if (!token || !MAL_USERNAME_RE.test(token)) {
      invalidTokens.push(rawToken);
      continue;
    }
    const key = token.toLowerCase();
    if (seen.has(key)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(key);
    usernames.push(token);
  }

  return { usernames, invalidTokens, duplicateCount };
}

export async function convertThemesMoeMalUsers(
  usernames: string[],
  options?: ThemesMoeMalUsersImportOptions
): Promise<ConvertResult> {
  const apiBase = defaultApiBase(options);
  const mode = options?.mode ?? "all";
  const removeThemesMoeDuplicates = options?.removeThemesMoeDuplicates ?? true;
  const watchStatuses = normalizeWatchStatuses(options?.watchStatuses);
  const enforceWatchStatusFilter = Array.isArray(options?.watchStatuses);
  const allowedThemeTypes = normalizeAllowedThemeTypes(options?.allowedThemeTypes);
  const reports: TitleReport[] = [];
  const processedReports: TitleReport[] = [];
  const pendingCandidates: PendingCandidate[] = [];
  const themeMirrorCache = new Map<string, ThemesMoeMirror[]>();

  for (const username of usernames) {
    const source = `@${username}`;
    try {
      const animeList = await fetchThemesByMalUsername(apiBase, username);
      if (!animeList.length) {
        reports.push({
          title: source,
          animeTitle: source,
          source,
          openings: 0,
          totalOpenings: 0,
          filteredOpenings: 0,
          filteredBreakdown: [],
          status: "not_found",
          reason: RUS_NOT_FOUND,
          decisions: [],
        });
        continue;
      }

      for (const anime of animeList) {
        const animeTitle = anime.name?.trim() || `MAL ${anime.malID ?? source}`;
        const malId = Number(anime.malID);
        const status = normalizeWatchStatus(anime.watchStatus);
        if (
          (enforceWatchStatusFilter || watchStatuses.size > 0) &&
          (!status || !watchStatuses.has(status))
        ) {
          const totalOpenings = countEligibleThemes(anime, {
            mode,
            allowedThemeTypes,
          });
          reports.push({
            title: animeTitle,
            animeTitle,
            source,
            malId: Number.isFinite(malId) ? malId : undefined,
            openings: 0,
            totalOpenings,
            filteredOpenings: totalOpenings,
            filteredBreakdown: [
              {
                reason: "watch-status",
                count: totalOpenings,
              },
            ],
            status: "no_openings",
            reason: formatWatchStatusFilteredReason(status),
            decisions: [],
          });
          continue;
        }

        const animeWithMirrors = await enrichAnimeWithThemeMirrors(
          apiBase,
          anime,
          themeMirrorCache,
          {
            mode,
            allowedThemeTypes,
            concurrency: options?.concurrency,
          }
        );
        const result = processAnime(
          animeTitle,
          animeWithMirrors,
          {
            mode,
            allowedThemeTypes,
            source,
          }
        );
        reports.push(result.report);
        processedReports.push(result.report);
        pendingCandidates.push(...result.pendingCandidates);
      }
    } catch (error) {
      const message = stringifyError(error);
      const short = message.length > 120 ? `${message.slice(0, 120)}...` : message;
      reports.push({
        title: source,
        animeTitle: source,
        source,
        openings: 0,
        totalOpenings: 0,
        filteredOpenings: 0,
        filteredBreakdown: [],
        status: "error",
        reason: `${RUS_ERROR}: ${short}`,
        decisions: [],
      });
    }
  }

  const finalized = finalizeProcessedReports(processedReports, pendingCandidates, {
    removeThemesMoeDuplicates,
  });

  return {
    links: finalized.links,
    failures: collectFailures(reports),
    titles: usernames.map((value) => `@${value}`),
    candidates: finalized.candidates,
    reports,
  };
}

export async function convertThemesMoeMalUsersInput(
  input: string,
  options?: ThemesMoeMalUsersImportOptions
): Promise<ThemesMoeMalUsersImportResult> {
  const parsed = parseMalUsernamesInput(input);
  const result = await convertThemesMoeMalUsers(parsed.usernames, options);
  return {
    ...result,
    requestedUsers: parsed.usernames,
    invalidUsers: parsed.invalidTokens,
    duplicateUsers: parsed.duplicateCount,
  };
}

