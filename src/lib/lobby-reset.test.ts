import test from "node:test";
import assert from "node:assert/strict";
import {
  LOBBY_RESET_OWNER_WAIT_MS,
  isLobbyResetExpired,
  pickLobbyResetTransferOwner,
} from "./lobby-reset";

test("isLobbyResetExpired becomes true on exact timeout boundary", () => {
  const requestedAt = 1_000_000;
  assert.equal(
    isLobbyResetExpired(requestedAt, requestedAt + LOBBY_RESET_OWNER_WAIT_MS - 1),
    false
  );
  assert.equal(
    isLobbyResetExpired(requestedAt, requestedAt + LOBBY_RESET_OWNER_WAIT_MS),
    true
  );
});

test("pickLobbyResetTransferOwner selects only active non-owner players", () => {
  const picked = pickLobbyResetTransferOwner(
    [
      { userId: "owner", isOwner: true, isOnline: true },
      { userId: "u1", isOwner: false, isOnline: false },
      { userId: "u2", isOwner: false, isOnline: true },
      { userId: "u3", isOwner: false, isOnline: true },
    ],
    () => 0.8
  );
  assert.equal(picked, "u3");
});

test("pickLobbyResetTransferOwner returns null when no active candidates", () => {
  const picked = pickLobbyResetTransferOwner([
    { userId: "owner", isOwner: true, isOnline: true },
    { userId: "u1", isOwner: false, isOnline: false },
  ]);
  assert.equal(picked, null);
});
