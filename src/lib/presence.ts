export const PRESENCE_HEARTBEAT_INTERVAL_MS = 10_000;
export const PRESENCE_TIMEOUT_MS = 90_000;
export const PRESENCE_SWEEP_INTERVAL_MS = 5_000;

export function isHeartbeatStale(
  lastHeartbeatAt: number,
  now: number,
  timeoutMs = PRESENCE_TIMEOUT_MS
): boolean {
  if (!Number.isFinite(lastHeartbeatAt)) return false;
  if (timeoutMs <= 0) return true;
  return now - lastHeartbeatAt >= timeoutMs;
}

export function shouldRemoveDisconnectedMember(input: {
  roomStatus: "lobby" | "playing" | "finished";
  isOwner: boolean;
  isGuest: boolean;
}): boolean {
  if (input.roomStatus !== "playing") return true;
  if (input.isOwner) return false;
  return input.isGuest;
}
