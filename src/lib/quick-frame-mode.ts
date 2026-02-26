export const QUICK_FRAME_DEFAULT_DURATION_MS = 350;
export const QUICK_FRAME_MIN_DURATION_MS = 100;
export const QUICK_FRAME_MAX_DURATION_MS = 2000;
export const QUICK_FRAME_HIDE_DELAY_MS = QUICK_FRAME_DEFAULT_DURATION_MS;

export function clampQuickFrameDurationMs(
  value: unknown,
  fallback = QUICK_FRAME_DEFAULT_DURATION_MS
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  return Math.max(
    QUICK_FRAME_MIN_DURATION_MS,
    Math.min(QUICK_FRAME_MAX_DURATION_MS, rounded)
  );
}

type QuickFrameActivationInput = {
  enabled: boolean;
  phase: "answering" | "reveal" | "finished";
  isPaused: boolean;
  frameShowAt: number | null;
  frameHideAt: number | null;
  frameSyncTimeoutAt: number | null;
  now: number;
};

export function shouldActivateQuickFrameWindow(
  input: QuickFrameActivationInput
): boolean {
  if (!input.enabled) return false;
  if (input.phase !== "answering") return false;
  if (input.isPaused) return false;
  if (input.frameShowAt !== null || input.frameHideAt !== null) return false;
  return input.frameSyncTimeoutAt !== null && input.now >= input.frameSyncTimeoutAt;
}

export function getQuickFrameHideDelayMs(
  enabled: boolean,
  delayMs = QUICK_FRAME_HIDE_DELAY_MS
): number | null {
  if (!enabled) return null;
  const parsed = typeof delayMs === "number" ? delayMs : Number(delayMs);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return QUICK_FRAME_HIDE_DELAY_MS;
  }
  return clampQuickFrameDurationMs(delayMs, QUICK_FRAME_HIDE_DELAY_MS);
}
