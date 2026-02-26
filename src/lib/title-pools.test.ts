import test from "node:test";
import assert from "node:assert/strict";
import type { Dataset } from "./data";
import { createSeededRandomIndex, pickOptions } from "./game";
import { i18n } from "./i18n";
import {
  buildTitleCollections,
  filterDatasetByAnimeIds,
  getPlayableAnime,
  sanitizeSelectedAnimeIds,
} from "./title-pools";

const datasetFixture: Dataset = {
  anime: [
    { id: "a1", key: "a1", slug: "a1", titleRu: "Attack on Titan Season 1" },
    { id: "a2", key: "a2", slug: "a2", titleRu: "Атака титанов Season 2" },
    { id: "a3", key: "a3", slug: "a3", titleRu: "Bleach" },
    { id: "a4", key: "a4", slug: "a4", titleRu: "91 Days" },
  ],
  questions: [
    { id: "q1", image: "/x/1.webp", correctAnimeId: "a1" },
    { id: "q2", image: "/x/2.webp", correctAnimeId: "a2" },
    { id: "q3", image: "/x/3.webp", correctAnimeId: "a3" },
  ],
};

test("selected anime filter limits both questions and distractor pools", () => {
  const playable = getPlayableAnime(datasetFixture);
  const selectedIds = sanitizeSelectedAnimeIds(
    playable.map((item) => item.id),
    ["a1", "a2"]
  );
  const filtered = filterDatasetByAnimeIds(datasetFixture, selectedIds);

  assert.deepEqual(
    filtered.anime.map((item) => item.id).sort(),
    ["a1", "a2"]
  );
  assert.ok(filtered.questions.every((item) => selectedIds.includes(item.correctAnimeId)));

  const allIds = filtered.anime.map((item) => item.id);
  const randomIndex = createSeededRandomIndex(0x1badb002);

  for (let i = 0; i < 250; i += 1) {
    const options = pickOptions("a1", allIds, {
      randomIndex,
      noRepeatAttempts: 0,
      previousCorrectIndex: null,
    });
    assert.ok(options.every((item) => selectedIds.includes(item)));
  }
});

test("sanitizeSelectedAnimeIds falls back to all when selection is stale", () => {
  const allIds = ["a1", "a2", "a3"];
  assert.deepEqual(sanitizeSelectedAnimeIds(allIds, null), allIds);
  assert.deepEqual(sanitizeSelectedAnimeIds(allIds, ["x", "y"]), allIds);
  assert.deepEqual(sanitizeSelectedAnimeIds(allIds, ["a2", "x"]), ["a2"]);
});

test("buildTitleCollections creates stable non-empty buckets", () => {
  const collections = buildTitleCollections(datasetFixture.anime);
  assert.ok(collections.length > 0);
  assert.ok(collections.every((item) => item.animeIds.length > 0));
  const labels = new Set(collections.map((item) => item.label));
  assert.ok(labels.has(i18n.menu.collectionLatAM));
  assert.ok(labels.has(i18n.menu.collectionCyrAL));
  assert.ok(labels.has(i18n.menu.collectionDigit));
  const ids = new Set(collections.flatMap((item) => item.animeIds));
  assert.ok(ids.has("a1"));
  assert.ok(ids.has("a2"));
  assert.ok(ids.has("a4"));
});

