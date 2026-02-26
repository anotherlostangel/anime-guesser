import test from "node:test";
import assert from "node:assert/strict";
import {
  calcRoundSecondsLeft,
  getRoundPhase,
  getRoundTimerProgress,
  isRoundTimerWarning,
} from "./round-timer";

test("round timer countdown rounds up and clamps at zero", () => {
  assert.equal(calcRoundSecondsLeft(10_000, 7_001), 3);
  assert.equal(calcRoundSecondsLeft(10_000, 10_000), 0);
  assert.equal(calcRoundSecondsLeft(10_000, 12_400), 0);
});

test("warning state is active only on last seconds above zero", () => {
  assert.equal(isRoundTimerWarning(5), true);
  assert.equal(isRoundTimerWarning(1), true);
  assert.equal(isRoundTimerWarning(0), false);
  assert.equal(isRoundTimerWarning(6), false);
});

test("round phase follows frame status and result state", () => {
  assert.equal(getRoundPhase("loading", false), "loading");
  assert.equal(getRoundPhase("ready", false), "answering");
  assert.equal(getRoundPhase("error", false), "error");
  assert.equal(getRoundPhase("error", true), "result");
  assert.equal(getRoundPhase("ready", true), "result");
});

test("timer progress is normalized and clamped", () => {
  assert.equal(getRoundTimerProgress(15, 15), 1);
  assert.equal(getRoundTimerProgress(3, 15), 0.2);
  assert.equal(getRoundTimerProgress(-2, 15), 0);
  assert.equal(getRoundTimerProgress(40, 15), 1);
  assert.equal(getRoundTimerProgress(10, 0), 0);
});
