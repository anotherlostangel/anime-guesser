import test from "node:test";
import assert from "node:assert/strict";
import { createSeededRandomIndex, fisherYatesShuffle, pickOptions } from "./game";

test("fisherYatesShuffle keeps all elements and changes order with mocked RNG", () => {
  const scripted = [0, 0, 0];
  const randomIndex = (maxExclusive: number) => {
    const next = scripted.shift();
    if (next === undefined) {
      throw new Error("RNG was called more times than expected");
    }
    assert.ok(next >= 0 && next < maxExclusive);
    return next;
  };

  const source = [1, 2, 3, 4];
  const shuffled = fisherYatesShuffle(source, randomIndex);

  assert.deepEqual(source, [1, 2, 3, 4], "source array must stay unchanged");
  assert.notDeepEqual(shuffled, source, "order should change with provided RNG");
  assert.deepEqual(
    shuffled.slice().sort((a, b) => a - b),
    source.slice().sort((a, b) => a - b),
    "all elements must be preserved"
  );
});

test("correct option index is approximately uniform on 10k runs", () => {
  const runs = 10_000;
  const expected = runs / 4;
  const tolerance = expected * 0.12; // 12% smoke threshold
  const counts = [0, 0, 0, 0];
  const randomIndex = createSeededRandomIndex(0x5eeda11);
  const allIds = ["correct", "b", "c", "d", "e", "f", "g"];

  for (let i = 0; i < runs; i += 1) {
    const options = pickOptions("correct", allIds, {
      randomIndex,
      noRepeatAttempts: 0,
      previousCorrectIndex: null,
    });
    const correctIndex = options.indexOf("correct");
    assert.ok(correctIndex >= 0 && correctIndex < 4);
    counts[correctIndex] += 1;
  }

  counts.forEach((count, index) => {
    const delta = Math.abs(count - expected);
    assert.ok(
      delta <= tolerance,
      `index ${index} deviates too much: got ${count}, expected ~${expected}`
    );
  });
});

test("pickOptions never duplicates options and never puts correct into distractors", () => {
  const randomIndex = createSeededRandomIndex(0xabc12345);
  const allIds = ["correct", "a", "b", "c", "d", "d", "b", "a"];

  for (let i = 0; i < 500; i += 1) {
    const options = pickOptions("correct", allIds, {
      randomIndex,
      noRepeatAttempts: 0,
      previousCorrectIndex: null,
    });

    assert.equal(options.filter((id) => id === "correct").length, 1);
    assert.equal(new Set(options).size, options.length);
    for (const id of options) {
      assert.ok(allIds.includes(id) || id === "correct");
    }
  }
});

test("pickOptions uses the full candidate pool on large datasets", () => {
  const randomIndex = createSeededRandomIndex(0x8badf00d);
  const groups = {
    seasonA: Array.from({ length: 40 }, (_, i) => `seasonA_${i}`),
    seasonB: Array.from({ length: 40 }, (_, i) => `seasonB_${i}`),
    seasonC: Array.from({ length: 40 }, (_, i) => `seasonC_${i}`),
    movies: Array.from({ length: 40 }, (_, i) => `movies_${i}`),
  };
  const allIds = [
    "correct",
    ...groups.seasonA,
    ...groups.seasonB,
    ...groups.seasonC,
    ...groups.movies,
  ];

  const seenGroups = new Set<string>();

  for (let i = 0; i < 5_000; i += 1) {
    const options = pickOptions("correct", allIds, {
      randomIndex,
      noRepeatAttempts: 0,
      previousCorrectIndex: null,
    });
    for (const id of options) {
      if (id === "correct") continue;
      seenGroups.add(id.split("_")[0] ?? "");
    }
  }

  assert.deepEqual(
    Array.from(seenGroups).sort(),
    ["movies", "seasonA", "seasonB", "seasonC"]
  );
});
