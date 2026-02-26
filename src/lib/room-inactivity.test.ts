import test from "node:test";
import assert from "node:assert/strict";
import {
  ROOM_INACTIVITY_TTL_MS,
  collectInactiveRoomIds,
  isRoomInactive,
} from "./room-inactivity";

test("isRoomInactive becomes true exactly at ttl boundary", () => {
  const start = 1_000_000;
  assert.equal(isRoomInactive(start, start + ROOM_INACTIVITY_TTL_MS - 1), false);
  assert.equal(isRoomInactive(start, start + ROOM_INACTIVITY_TTL_MS), true);
});

test("collectInactiveRoomIds resets when room gets new activity", () => {
  const start = 2_000_000;
  const now = start + ROOM_INACTIVITY_TTL_MS + 5_000;
  const roomLastActivityAt = new Map<string, number>([
    ["room-a", start],
    ["room-b", now - 1_000],
  ]);

  assert.deepEqual(collectInactiveRoomIds(roomLastActivityAt, now), ["room-a"]);

  roomLastActivityAt.set("room-a", now - 500);
  assert.deepEqual(collectInactiveRoomIds(roomLastActivityAt, now), []);
});
