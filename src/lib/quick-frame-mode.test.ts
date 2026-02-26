import test from "node:test";
import assert from "node:assert/strict";
import {
  QUICK_FRAME_DEFAULT_DURATION_MS,
  QUICK_FRAME_MAX_DURATION_MS,
  QUICK_FRAME_MIN_DURATION_MS,
  QUICK_FRAME_HIDE_DELAY_MS,
  clampQuickFrameDurationMs,
  getQuickFrameHideDelayMs,
  shouldActivateQuickFrameWindow,
} from "./quick-frame-mode";

test("getQuickFrameHideDelayMs returns null when quick mode is disabled", () => {
  assert.equal(getQuickFrameHideDelayMs(false), null);
});

test("getQuickFrameHideDelayMs returns configured delay when enabled", () => {
  assert.equal(getQuickFrameHideDelayMs(true, 420), 420);
});

test("getQuickFrameHideDelayMs falls back to default for invalid value", () => {
  assert.equal(getQuickFrameHideDelayMs(true, 0), QUICK_FRAME_HIDE_DELAY_MS);
  assert.equal(getQuickFrameHideDelayMs(true, Number.NaN), QUICK_FRAME_HIDE_DELAY_MS);
});

test("clampQuickFrameDurationMs enforces range", () => {
  assert.equal(
    clampQuickFrameDurationMs(QUICK_FRAME_MIN_DURATION_MS - 20),
    QUICK_FRAME_MIN_DURATION_MS
  );
  assert.equal(
    clampQuickFrameDurationMs(QUICK_FRAME_MAX_DURATION_MS + 20),
    QUICK_FRAME_MAX_DURATION_MS
  );
  assert.equal(
    clampQuickFrameDurationMs("bad", QUICK_FRAME_DEFAULT_DURATION_MS),
    QUICK_FRAME_DEFAULT_DURATION_MS
  );
});

test("shouldActivateQuickFrameWindow starts only after timeout in answering phase", () => {
  assert.equal(
    shouldActivateQuickFrameWindow({
      enabled: true,
      phase: "answering",
      isPaused: false,
      frameShowAt: null,
      frameHideAt: null,
      frameSyncTimeoutAt: 2_000,
      now: 1_999,
    }),
    false
  );
  assert.equal(
    shouldActivateQuickFrameWindow({
      enabled: true,
      phase: "answering",
      isPaused: false,
      frameShowAt: null,
      frameHideAt: null,
      frameSyncTimeoutAt: 2_000,
      now: 2_000,
    }),
    true
  );
  assert.equal(
    shouldActivateQuickFrameWindow({
      enabled: true,
      phase: "reveal",
      isPaused: false,
      frameShowAt: null,
      frameHideAt: null,
      frameSyncTimeoutAt: 2_000,
      now: 2_200,
    }),
    false
  );
});
