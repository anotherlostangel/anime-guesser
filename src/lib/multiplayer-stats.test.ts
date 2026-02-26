import test from "node:test";
import assert from "node:assert/strict";
import { findFirstCorrectLeaders } from "./multiplayer-stats";

test("findFirstCorrectLeaders returns empty leader list when all counts are zero", () => {
  const leaders = findFirstCorrectLeaders([
    { userId: "u1", firstCorrect: 0 },
    { userId: "u2", firstCorrect: 0 },
  ]);

  assert.equal(leaders.count, 0);
  assert.deepEqual(leaders.leaderUserIds, []);
});

test("findFirstCorrectLeaders returns single leader with max count", () => {
  const leaders = findFirstCorrectLeaders([
    { userId: "u1", firstCorrect: 2 },
    { userId: "u2", firstCorrect: 5 },
    { userId: "u3", firstCorrect: 1 },
  ]);

  assert.equal(leaders.count, 5);
  assert.deepEqual(leaders.leaderUserIds, ["u2"]);
});

test("findFirstCorrectLeaders returns all users tied by max count", () => {
  const leaders = findFirstCorrectLeaders([
    { userId: "u1", firstCorrect: 3 },
    { userId: "u2", firstCorrect: 3 },
    { userId: "u3", firstCorrect: 1 },
  ]);

  assert.equal(leaders.count, 3);
  assert.deepEqual(leaders.leaderUserIds, ["u1", "u2"]);
});
