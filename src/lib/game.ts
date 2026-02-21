export type Rng = () => number;
export type RandomIndexFn = (maxExclusive: number) => number;

type DeckOptions = {
  getKey?: (index: number) => string;
  noRepeatAttempts?: number;
  randomIndex?: RandomIndexFn;
};

type PickOptionsConfig = {
  randomIndex?: RandomIndexFn;
  previousCorrectIndex?: number | null;
  noRepeatAttempts?: number;
};

const UINT32_RANGE = 0x1_0000_0000;
const DEFAULT_NO_REPEAT_ATTEMPTS = 2;

function ensurePositiveInt(maxExclusive: number): number {
  if (!Number.isFinite(maxExclusive) || maxExclusive <= 0) {
    throw new Error(`maxExclusive must be > 0, got ${maxExclusive}`);
  }
  return Math.floor(maxExclusive);
}

function getCryptoUint32(): number {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) {
    const value = new Uint32Array(1);
    cryptoObj.getRandomValues(value);
    return value[0] >>> 0;
  }
  return Math.floor(Math.random() * UINT32_RANGE) >>> 0;
}

function randomIndexFromUint32(
  maxExclusive: number,
  nextUint32: () => number
): number {
  const max = ensurePositiveInt(maxExclusive);
  const limit = UINT32_RANGE - (UINT32_RANGE % max);
  let sample = nextUint32() >>> 0;
  while (sample >= limit) {
    sample = nextUint32() >>> 0;
  }
  return sample % max;
}

function createSeededUint32(seed: number): () => number {
  let state = seed >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    // splitmix-like 32-bit mixer to avoid low-bit bias in modulo operations.
    state = (state + 0x9e3779b9) >>> 0;
    let value = state;
    value ^= value >>> 16;
    value = Math.imul(value, 0x21f0aaad);
    value ^= value >>> 15;
    value = Math.imul(value, 0x735a2d97);
    value ^= value >>> 15;
    return value >>> 0;
  };
}

export function createRng(seed: number): Rng {
  const nextUint32 = createSeededUint32(seed);
  return () => nextUint32() / UINT32_RANGE;
}

export function createCryptoRandomIndex(
  nextUint32: () => number = getCryptoUint32
): RandomIndexFn {
  return (maxExclusive: number) => randomIndexFromUint32(maxExclusive, nextUint32);
}

export function createSeededRandomIndex(seed: number): RandomIndexFn {
  const nextUint32 = createSeededUint32(seed);
  return (maxExclusive: number) => randomIndexFromUint32(maxExclusive, nextUint32);
}

export function makeSeed(): number {
  return getCryptoUint32();
}

export function fisherYatesShuffle<T>(
  items: T[],
  randomIndex: RandomIndexFn = createCryptoRandomIndex()
): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function shuffle<T>(items: T[], rng: Rng): T[] {
  const randomIndex: RandomIndexFn = (maxExclusive) =>
    Math.min(maxExclusive - 1, Math.floor(rng() * maxExclusive));
  return fisherYatesShuffle(items, randomIndex);
}

function buildUniqueCandidateIds(correctId: string, allIds: string[]): string[] {
  const unique = new Set<string>();
  for (const id of allIds) {
    if (!id || id === correctId) continue;
    unique.add(id);
  }
  return Array.from(unique);
}

function pickUniqueRandom<T>(
  items: T[],
  count: number,
  randomIndex: RandomIndexFn
): T[] {
  if (count <= 0 || items.length === 0) return [];
  const arr = items.slice();
  const take = Math.min(count, arr.length);
  // Partial Fisher-Yates: first `take` slots become random unique picks.
  for (let i = 0; i < take; i += 1) {
    const j = i + randomIndex(arr.length - i);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, take);
}

function applyNoImmediateRepeat(
  deck: number[],
  getKey: (index: number) => string,
  randomIndex: RandomIndexFn,
  noRepeatAttempts: number
): number[] {
  const adjusted = deck.slice();
  const attempts = Math.max(0, noRepeatAttempts);
  for (let i = 1; i < adjusted.length; i += 1) {
    const prevKey = getKey(adjusted[i - 1]);
    const currentKey = getKey(adjusted[i]);
    if (!prevKey || currentKey !== prevKey) continue;

    let swapIndex = -1;
    const tailLength = adjusted.length - (i + 1);
    if (tailLength > 0) {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const offset = randomIndex(tailLength);
        const candidate = i + 1 + offset;
        if (getKey(adjusted[candidate]) !== prevKey) {
          swapIndex = candidate;
          break;
        }
      }

      if (swapIndex < 0) {
        for (let candidate = i + 1; candidate < adjusted.length; candidate += 1) {
          if (getKey(adjusted[candidate]) !== prevKey) {
            swapIndex = candidate;
            break;
          }
        }
      }
    }

    if (swapIndex >= 0) {
      [adjusted[i], adjusted[swapIndex]] = [adjusted[swapIndex], adjusted[i]];
    }
  }
  return adjusted;
}

export function makeDeck(
  count: number,
  seed: number,
  options: DeckOptions = {}
): number[] {
  const indices = Array.from({ length: count }, (_, i) => i);
  if (indices.length <= 1) return indices;

  const randomIndex = options.randomIndex ?? createSeededRandomIndex(seed);
  const shuffled = fisherYatesShuffle(indices, randomIndex);
  if (!options.getKey) return shuffled;

  return applyNoImmediateRepeat(
    shuffled,
    options.getKey,
    randomIndex,
    options.noRepeatAttempts ?? DEFAULT_NO_REPEAT_ATTEMPTS
  );
}

export function pickOptions(
  correctId: string,
  allIds: string[],
  config: PickOptionsConfig = {}
): string[] {
  const randomIndex = config.randomIndex ?? createCryptoRandomIndex();
  const noRepeatAttempts = Math.max(
    0,
    config.noRepeatAttempts ?? DEFAULT_NO_REPEAT_ATTEMPTS
  );
  const candidatePool = buildUniqueCandidateIds(correctId, allIds);
  const distractorCount = Math.min(3, candidatePool.length);
  const distractors = pickUniqueRandom(candidatePool, distractorCount, randomIndex);
  const pool = [correctId, ...distractors];
  let picked = fisherYatesShuffle(pool, randomIndex);

  const previousCorrectIndex = config.previousCorrectIndex ?? null;
  if (previousCorrectIndex === null || pool.length <= 1) {
    return picked;
  }

  let currentCorrectIndex = picked.indexOf(correctId);
  for (
    let attempt = 0;
    attempt < noRepeatAttempts && currentCorrectIndex === previousCorrectIndex;
    attempt += 1
  ) {
    picked = fisherYatesShuffle(pool, randomIndex);
    currentCorrectIndex = picked.indexOf(correctId);
  }

  if (currentCorrectIndex === previousCorrectIndex) {
    const swapOffset = randomIndex(picked.length - 1);
    const swapIndex = (currentCorrectIndex + 1 + swapOffset) % picked.length;
    [picked[currentCorrectIndex], picked[swapIndex]] = [
      picked[swapIndex],
      picked[currentCorrectIndex],
    ];
  }

  return picked;
}
