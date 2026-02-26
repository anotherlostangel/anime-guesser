import type { SessionAnswerRecord, SessionResult } from "./session-stats";

export type SessionSettings = {
  sessionLength: number | null;
  selectedAnimeIds: string[];
  quickFrameMode: boolean;
  quickFrameDurationMs: number;
};

export type StoredSession = {
  active: boolean;
  deckSeed: number;
  deckPos: number;
  answered: number;
  correct: number;
  score: number;
  streak: number;
  maxStreak: number;
  totalAnswerMs: number;
  recentAnswers: SessionAnswerRecord[];
  sessionLength: number | null;
  selectedAnimeIds: string[];
  quickFrameMode: boolean;
  quickFrameDurationMs?: number;
  questionsCount: number;
};

const STORAGE_KEYS = {
  settings: "afg.settings",
  session: "afg.session",
  seen: "afg.seen",
  lastSummary: "afg.lastSummary",
};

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

function saveJSON<T>(key: string, value: T): void {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(key, JSON.stringify(value));
}

export function loadSettings(): SessionSettings | null {
  return loadJSON<SessionSettings>(STORAGE_KEYS.settings);
}

export function saveSettings(settings: SessionSettings): void {
  saveJSON(STORAGE_KEYS.settings, settings);
}

export function loadSession(): StoredSession | null {
  return loadJSON<StoredSession>(STORAGE_KEYS.session);
}

export function saveSession(session: StoredSession): void {
  saveJSON(STORAGE_KEYS.session, session);
}

export function clearSession(): void {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(STORAGE_KEYS.session);
}

export function loadLastSummary(): SessionResult | null {
  return loadJSON<SessionResult>(STORAGE_KEYS.lastSummary);
}

export function saveLastSummary(summary: SessionResult): void {
  saveJSON(STORAGE_KEYS.lastSummary, summary);
}

export function clearLastSummary(): void {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(STORAGE_KEYS.lastSummary);
}

export function loadSeenIds(): string[] {
  return loadJSON<string[]>(STORAGE_KEYS.seen) ?? [];
}

export function saveSeenIds(ids: string[]): void {
  const unique = Array.from(new Set(ids));
  saveJSON(STORAGE_KEYS.seen, unique);
}

export function addSeenId(id: string): void {
  if (!id) return;
  const current = loadSeenIds();
  if (current.includes(id)) return;
  current.push(id);
  saveSeenIds(current);
}

export function clearSeenIds(): void {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(STORAGE_KEYS.seen);
}
