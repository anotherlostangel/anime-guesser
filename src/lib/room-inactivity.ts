export const ROOM_INACTIVITY_TTL_MS = 60 * 60 * 1000;

export function isRoomInactive(
  lastActivityAt: number,
  now: number,
  ttlMs = ROOM_INACTIVITY_TTL_MS
): boolean {
  if (!Number.isFinite(lastActivityAt)) return false;
  if (ttlMs <= 0) return true;
  return now - lastActivityAt >= ttlMs;
}

export function collectInactiveRoomIds(
  roomLastActivityAt: ReadonlyMap<string, number>,
  now: number,
  ttlMs = ROOM_INACTIVITY_TTL_MS
): string[] {
  const inactiveRoomIds: string[] = [];
  for (const [roomId, lastActivityAt] of roomLastActivityAt.entries()) {
    if (isRoomInactive(lastActivityAt, now, ttlMs)) {
      inactiveRoomIds.push(roomId);
    }
  }
  return inactiveRoomIds;
}
