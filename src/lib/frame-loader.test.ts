import test from "node:test";
import assert from "node:assert/strict";
import { buildFrameRequestUrl } from "./frame-loader";

test("buildFrameRequestUrl keeps source URL for first attempt", () => {
  const source = "/frames/title/frame_001.webp";
  assert.equal(buildFrameRequestUrl(source, 0), source);
});

test("buildFrameRequestUrl appends retry query for relative URLs", () => {
  assert.equal(
    buildFrameRequestUrl("/frames/title/frame_001.webp", 1),
    "/frames/title/frame_001.webp?_afg_retry=1"
  );
});

test("buildFrameRequestUrl preserves existing query and hash", () => {
  assert.equal(
    buildFrameRequestUrl("/frames/title/frame_001.webp?x=1#q", 2),
    "/frames/title/frame_001.webp?x=1&_afg_retry=2#q"
  );
});

test("buildFrameRequestUrl supports absolute URLs", () => {
  assert.equal(
    buildFrameRequestUrl("https://cdn.example.com/frame.webp", 3),
    "https://cdn.example.com/frame.webp?_afg_retry=3"
  );
});
