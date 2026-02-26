import test from "node:test";
import assert from "node:assert/strict";
import { i18n, interpolate, localizeApiError } from "./i18n";

test("russian dictionary includes key UI sections", () => {
  assert.equal(i18n.app.loading.length > 0, true);
  assert.equal(i18n.home.title.length > 0, true);
  assert.equal(i18n.auth.title.length > 0, true);
  assert.equal(i18n.avatar.uploadButton.length > 0, true);
  assert.equal(i18n.profile.title.length > 0, true);
  assert.equal(i18n.multiplayer.title.length > 0, true);
  assert.equal(i18n.multiplayer.firstCorrectLeaderLabel.length > 0, true);
  assert.equal(i18n.menu.collectionCyrAL.length > 0, true);
  assert.equal(i18n.errors.resourceLoadFailed.length > 0, true);
});

test("interpolate replaces placeholders in localized templates", () => {
  const text = interpolate(i18n.multiplayer.answersLabel, {
    answered: 3,
    total: 10,
  });
  assert.equal(text, "Ответов 3/10");
});

test("localizeApiError translates common network errors", () => {
  assert.equal(
    localizeApiError("Failed to fetch"),
    i18n.errors.networkRequestFailed
  );
  assert.equal(
    localizeApiError("TypeError: Failed to fetch"),
    i18n.errors.networkRequestFailed
  );
});

test("localizeApiError translates quick-frame visibility guard error", () => {
  assert.equal(
    localizeApiError("Frame is not visible yet."),
    "Кадр ещё не показан."
  );
});
