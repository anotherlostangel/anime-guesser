export type RoomInviteView = {
  code: string;
  version: number;
  expiresAt: number;
};

export function canViewRoomInvite(
  ownerUserId: string,
  viewerUserId: string | null
): boolean {
  return viewerUserId !== null && viewerUserId === ownerUserId;
}

export function redactRoomInviteForViewer(
  invite: RoomInviteView,
  ownerUserId: string,
  viewerUserId: string | null
): RoomInviteView | null {
  return canViewRoomInvite(ownerUserId, viewerUserId) ? invite : null;
}
