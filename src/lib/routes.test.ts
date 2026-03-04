import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRoute } from "./routes";

test("normalizeRoute resolves supported routes", () => {
  assert.equal(normalizeRoute("/"), "/");
  assert.equal(normalizeRoute("/game/frame"), "/game/frame");
  assert.equal(normalizeRoute("/game/opening"), "/game/opening");
  assert.equal(normalizeRoute("/tier-list"), "/tier-list");
  assert.equal(normalizeRoute("/multiplayer"), "/multiplayer");
  assert.equal(normalizeRoute("/multiplayer/opening"), "/multiplayer/opening");
});

test("normalizeRoute trims trailing slash and falls back to home", () => {
  assert.equal(normalizeRoute("/game/frame/"), "/game/frame");
  assert.equal(normalizeRoute("/unknown"), "/");
  assert.equal(normalizeRoute(""), "/");
  assert.equal(normalizeRoute(undefined), "/");
});

