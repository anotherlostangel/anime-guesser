import test from "node:test";
import assert from "node:assert/strict";
import { isCorrectAnswerId, isSameAnswerTitle } from "./answer-check";

test("answer id comparison treats different seasons as different titles", () => {
  assert.equal(isCorrectAnswerId("aot-season-1", "aot-season-2"), false);
  assert.equal(
    isSameAnswerTitle("Attack on Titan Season 1", "Attack on Titan Season 2"),
    false
  );
});

test("answer id comparison keeps useful normalization for case and spaces", () => {
  assert.equal(isCorrectAnswerId("  AOT-Season-2 ", "aot-season-2"), true);
  assert.equal(
    isSameAnswerTitle("RE:ZERO   Season 2", "re:zero season 2"),
    true
  );
});
