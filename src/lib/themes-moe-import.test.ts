import test from "node:test";
import assert from "node:assert/strict";
import {
  parseMalIdsInput,
  parseMalUsernamesInput,
} from "../tierlist/lib/convertAnimethemesCsv";

test("parseMalUsernamesInput normalizes profile urls and removes duplicates", () => {
  const parsed = parseMalUsernamesInput(
    "aqoshy, AQOSHY https://myanimelist.net/profile/Test_User @Another-User"
  );

  assert.deepEqual(parsed.usernames, ["aqoshy", "Test_User", "Another-User"]);
  assert.deepEqual(parsed.invalidTokens, []);
  assert.equal(parsed.duplicateCount, 1);
});

test("parseMalUsernamesInput reports invalid tokens", () => {
  const parsed = parseMalUsernamesInput(
    "valid_user bad/user !!! https://myanimelist.net/profile/"
  );

  assert.deepEqual(parsed.usernames, ["valid_user"]);
  assert.deepEqual(parsed.invalidTokens, ["bad/user", "!!!", "https://myanimelist.net/profile/"]);
  assert.equal(parsed.duplicateCount, 0);
});

test("parseMalIdsInput keeps backward compatibility", () => {
  const parsed = parseMalIdsInput("9253, 5114 9253 abc -1 0");

  assert.deepEqual(parsed.ids, [9253, 5114]);
  assert.deepEqual(parsed.invalidTokens, ["abc", "-1", "0"]);
  assert.equal(parsed.duplicateCount, 1);
});
