export const AVATAR_IDS = [
  "avatar-01",
  "avatar-02",
  "avatar-03",
  "avatar-04",
  "avatar-05",
  "avatar-06",
  "avatar-07",
  "avatar-08",
  "avatar-09",
  "avatar-10",
] as const;

export type AvatarId = (typeof AVATAR_IDS)[number];

const AVATAR_SET = new Set<string>(AVATAR_IDS);

export function isAvatarId(value: string): value is AvatarId {
  return AVATAR_SET.has(value);
}

export function getAvatarPath(id: string): string {
  const safeId = isAvatarId(id) ? id : AVATAR_IDS[0];
  return `/avatars/${safeId}.svg`;
}

export function pickAvatarFromSeed(seed: string): AvatarId {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return AVATAR_IDS[hash % AVATAR_IDS.length];
}
