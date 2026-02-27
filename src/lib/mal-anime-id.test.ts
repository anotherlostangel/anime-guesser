import test from "node:test";
import assert from "node:assert/strict";
import { extractMalAnimeId } from "../tierlist/lib/extractMalAnimeId";

test("extractMalAnimeId parses plain numeric MAL id", () => {
  assert.equal(extractMalAnimeId("12345"), 12345);
  assert.equal(extractMalAnimeId("001"), 1);
});

test("extractMalAnimeId parses MAL anime URL", () => {
  assert.equal(
    extractMalAnimeId("https://myanimelist.net/anime/59978/Sousou_no_Frieren_2nd_Season"),
    59978
  );
  assert.equal(extractMalAnimeId("myanimelist.net/anime/9253"), 9253);
});

test("extractMalAnimeId parses themes.moe anime list URL", () => {
  assert.equal(extractMalAnimeId("https://themes.moe/list/anime/17074"), 17074);
});

test("extractMalAnimeId returns null for invalid values", () => {
  assert.equal(extractMalAnimeId(""), null);
  assert.equal(extractMalAnimeId("abc"), null);
  assert.equal(extractMalAnimeId("https://myanimelist.net/profile/aqoshy"), null);
  assert.equal(extractMalAnimeId("https://example.com/anime/123"), null);
});
