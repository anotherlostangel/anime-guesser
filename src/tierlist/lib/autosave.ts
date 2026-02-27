import type { Candidate } from "../types";
import type { TierState } from "../types";

const AUTOSAVE_KEY = "op-tierlist-autosave";

function getAutosaveKey(sessionId?: string | null) {
  if (!sessionId) {
    return AUTOSAVE_KEY;
  }
  return `${AUTOSAVE_KEY}:${sessionId}`;
}

type AutosavePayload = {
  version: 1;
  savedAt: string;
  candidates: Candidate[];
  tierState: TierState;
};

function isTierState(value: unknown): value is TierState {
  if (!value || typeof value !== "object") {
    return false;
  }
  const state = value as { tiers?: unknown; unrankedIds?: unknown };
  return Array.isArray(state.tiers) && Array.isArray(state.unrankedIds);
}

function isAutosavePayload(value: unknown): value is AutosavePayload {
  if (!value || typeof value !== "object") {
    return false;
  }
  const payload = value as Partial<AutosavePayload>;
  if (payload.version !== 1) {
    return false;
  }
  if (!Array.isArray(payload.candidates)) {
    return false;
  }
  if (!isTierState(payload.tierState)) {
    return false;
  }
  return typeof payload.savedAt === "string";
}

export function loadAutosave(sessionId?: string | null): AutosavePayload | null {
  if (typeof window === "undefined") {
    return null;
  }
  const raw = window.localStorage.getItem(getAutosaveKey(sessionId));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isAutosavePayload(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveAutosave(payload: AutosavePayload, sessionId?: string | null) {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(getAutosaveKey(sessionId), JSON.stringify(payload));
  } catch {
    // Ignore storage failures (quota, privacy mode).
  }
}

export function clearAutosave(sessionId?: string | null) {
  if (typeof window === "undefined") {
    return;
  }
  window.localStorage.removeItem(getAutosaveKey(sessionId));
}
