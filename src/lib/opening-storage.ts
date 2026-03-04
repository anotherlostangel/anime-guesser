import type { SessionResult } from "./session-stats";

export type ClipStartMode = "from_start" | "random";

export type OpeningSettings = {
  sessionLength: number | null;
  selectedAnimeIds: string[];
  withVideo: boolean;
  clipStartMode: ClipStartMode;
  clipDurationSec: number;
  videoSound: boolean;
};

const STORAGE_KEYS = {
  settings: "afg.opening.settings",
  lastSummary: "afg.opening.lastSummary",
  volumePercent: "afg.opening.volumePercent",
};

const DEFAULT_OPENING_VOLUME_PERCENT = 80;

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function loadJSON<T>(key: string): T | null {
  const storage = getStorage();
  if (!storage) return null;
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function saveJSON<T>(key: string, payload: T): void {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(key, JSON.stringify(payload));
}

export function loadOpeningSettings(): OpeningSettings | null {
  return loadJSON<OpeningSettings>(STORAGE_KEYS.settings);
}

export function saveOpeningSettings(settings: OpeningSettings): void {
  saveJSON(STORAGE_KEYS.settings, settings);
}

export function loadOpeningLastSummary(): SessionResult | null {
  return loadJSON<SessionResult>(STORAGE_KEYS.lastSummary);
}

export function saveOpeningLastSummary(summary: SessionResult): void {
  saveJSON(STORAGE_KEYS.lastSummary, summary);
}

export function clearOpeningLastSummary(): void {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(STORAGE_KEYS.lastSummary);
}

function clampVolumePercent(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_OPENING_VOLUME_PERCENT;
  return Math.max(0, Math.min(100, Math.round(parsed)));
}

export function loadOpeningVolumePercent(): number {
  const raw = loadJSON<number>(STORAGE_KEYS.volumePercent);
  return clampVolumePercent(raw);
}

export function saveOpeningVolumePercent(value: number): void {
  saveJSON(STORAGE_KEYS.volumePercent, clampVolumePercent(value));
}
