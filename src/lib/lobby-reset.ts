export const LOBBY_RESET_OWNER_WAIT_MS = 180_000;

export type LobbyResetMember = {
  userId: string;
  isOwner: boolean;
  isOnline: boolean;
};

export function isLobbyResetExpired(
  requestedAt: number,
  now: number,
  waitMs = LOBBY_RESET_OWNER_WAIT_MS
): boolean {
  if (!Number.isFinite(requestedAt)) return false;
  if (waitMs <= 0) return true;
  return now - requestedAt >= waitMs;
}

export function pickLobbyResetTransferOwner(
  members: LobbyResetMember[],
  random: () => number = Math.random
): string | null {
  const activeCandidates = members.filter((member) => !member.isOwner && member.isOnline);
  if (activeCandidates.length === 0) return null;

  const raw = random();
  const normalized = Number.isFinite(raw) ? raw : 0;
  const clamped = Math.min(0.999999, Math.max(0, normalized));
  const index = Math.floor(clamped * activeCandidates.length);
  return activeCandidates[index]?.userId ?? null;
}
