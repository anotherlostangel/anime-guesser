import test from "node:test";
import assert from "node:assert/strict";
import {
  PRESENCE_TIMEOUT_MS,
  isHeartbeatStale,
  shouldRemoveDisconnectedMember,
} from "./presence";

test("isHeartbeatStale becomes true exactly at timeout boundary", () => {
  const lastHeartbeatAt = 1_000_000;
  assert.equal(
    isHeartbeatStale(lastHeartbeatAt, lastHeartbeatAt + PRESENCE_TIMEOUT_MS - 1),
    false
  );
  assert.equal(
    isHeartbeatStale(lastHeartbeatAt, lastHeartbeatAt + PRESENCE_TIMEOUT_MS),
    true
  );
});

test("shouldRemoveDisconnectedMember keeps reconnect chance for registered players in active game", () => {
  assert.equal(
    shouldRemoveDisconnectedMember({
      roomStatus: "playing",
      isOwner: false,
      isGuest: false,
    }),
    false
  );
});

test("shouldRemoveDisconnectedMember removes guests or any lobby/finished disconnections", () => {
  assert.equal(
    shouldRemoveDisconnectedMember({
      roomStatus: "playing",
      isOwner: false,
      isGuest: true,
    }),
    true
  );
  assert.equal(
    shouldRemoveDisconnectedMember({
      roomStatus: "lobby",
      isOwner: false,
      isGuest: false,
    }),
    true
  );
  assert.equal(
    shouldRemoveDisconnectedMember({
      roomStatus: "finished",
      isOwner: false,
      isGuest: false,
    }),
    true
  );
});
