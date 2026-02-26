import test from "node:test";
import assert from "node:assert/strict";
import {
  canViewRoomInvite,
  redactRoomInviteForViewer,
  type RoomInviteView,
} from "./invite-access";

test("canViewRoomInvite allows only owner", () => {
  assert.equal(canViewRoomInvite("owner-1", "owner-1"), true);
  assert.equal(canViewRoomInvite("owner-1", "user-2"), false);
  assert.equal(canViewRoomInvite("owner-1", null), false);
});

test("redactRoomInviteForViewer hides invite for non-owner", () => {
  const invite: RoomInviteView = {
    code: "ABC123",
    version: 7,
    expiresAt: 1_700_000_000_000,
  };

  assert.deepEqual(
    redactRoomInviteForViewer(invite, "owner-1", "owner-1"),
    invite
  );
  assert.equal(redactRoomInviteForViewer(invite, "owner-1", "user-2"), null);
  assert.equal(redactRoomInviteForViewer(invite, "owner-1", null), null);
});
