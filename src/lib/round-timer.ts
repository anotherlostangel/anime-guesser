export type FrameLoadStatus = "loading" | "ready" | "error";

export type RoundPhase = "loading" | "answering" | "result" | "error";

export const DEFAULT_ROUND_TIME_LIMIT_SEC = 15;
export const DEFAULT_WARNING_THRESHOLD_SEC = 5;

export function getRoundPhase(
  frameStatus: FrameLoadStatus,
  showResult: boolean
): RoundPhase {
  if (showResult) return "result";
  if (frameStatus === "error") return "error";
  if (frameStatus === "ready") return "answering";
  return "loading";
}

export function calcRoundSecondsLeft(deadlineMs: number, nowMs: number): number {
  const deltaMs = deadlineMs - nowMs;
  return Math.max(0, Math.ceil(deltaMs / 1000));
}

export function isRoundTimerWarning(
  secondsLeft: number,
  warningThresholdSec: number = DEFAULT_WARNING_THRESHOLD_SEC
): boolean {
  const threshold = Math.max(1, Math.floor(warningThresholdSec));
  return secondsLeft > 0 && secondsLeft <= threshold;
}

export function getRoundTimerProgress(
  secondsLeft: number,
  totalSeconds: number
): number {
  if (totalSeconds <= 0) return 0;
  const normalized = secondsLeft / totalSeconds;
  return Math.max(0, Math.min(1, normalized));
}
