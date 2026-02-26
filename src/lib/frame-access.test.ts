import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSafeFrameUrl,
  createSafeQuestionRef,
  normalizeFrameSourcePath,
} from "./frame-access";

test("createSafeQuestionRef hides source folder name in public id/url", () => {
  const ref = createSafeQuestionRef({
    index: 42,
    correctAnimeId: "anime-1",
    sourceImage: "/frames/secret-folder/frame_0042.webp",
  });

  assert.ok(ref);
  assert.equal(ref?.image.startsWith("/api/frame/"), true);
  assert.equal(ref?.id.includes("secret-folder"), false);
  assert.equal(ref?.image.includes("secret-folder"), false);
  assert.equal(ref?.sourceFramePath, "secret-folder/frame_0042.webp");
});

test("normalizeFrameSourcePath strips query/hash and rejects traversal", () => {
  assert.equal(
    normalizeFrameSourcePath("/frames/folder/frame.webp?retry=1#frag"),
    "folder/frame.webp"
  );
  assert.equal(normalizeFrameSourcePath("/frames/folder/../frame.webp"), null);
  assert.equal(normalizeFrameSourcePath("/frames/folder/%2e%2e/frame.webp"), null);
});

test("buildSafeFrameUrl always points to safe API route", () => {
  assert.equal(buildSafeFrameUrl("q_abc 123"), "/api/frame/q_abc%20123");
});
