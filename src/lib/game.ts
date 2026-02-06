export type Rng = () => number;

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  if (state === 0) state = 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export function makeSeed(): number {
  return (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0;
}

export function shuffle<T>(items: T[], rng: Rng): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function makeDeck(count: number, seed: number): number[] {
  const indices = Array.from({ length: count }, (_, i) => i);
  return shuffle(indices, createRng(seed));
}

export function pickOptions(
  correctId: string,
  allIds: string[],
  rng: Rng = Math.random
): string[] {
  const unique = new Set<string>();
  unique.add(correctId);
  if (allIds.length <= 4) {
    allIds.forEach((id) => unique.add(id));
    return shuffle(Array.from(unique), rng);
  }
  while (unique.size < 4) {
    const pick = allIds[Math.floor(rng() * allIds.length)];
    if (pick) unique.add(pick);
  }
  return shuffle(Array.from(unique), rng);
}