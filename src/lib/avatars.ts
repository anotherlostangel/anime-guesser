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
const AVATAR_EXTENSIONS = ["svg", "png", "jpg", "jpeg"] as const;
type AvatarExtension = (typeof AVATAR_EXTENSIONS)[number];

const AVATAR_EXTENSION_CACHE = new Map<AvatarId, AvatarExtension>();

export function isAvatarId(value: string): value is AvatarId {
  return AVATAR_SET.has(value);
}

function sanitizeAvatarId(id: string): AvatarId {
  return isAvatarId(id) ? id : AVATAR_IDS[0];
}

function buildAvatarPath(id: AvatarId, extension: AvatarExtension): string {
  return `/avatars/${id}.${extension}`;
}

export function getAvatarPath(id: string): string {
  const safeId = sanitizeAvatarId(id);
  const cachedExtension = AVATAR_EXTENSION_CACHE.get(safeId) ?? "svg";
  return buildAvatarPath(safeId, cachedExtension);
}

export function getAvatarCandidatePaths(id: string): string[] {
  const safeId = sanitizeAvatarId(id);
  const cachedExtension = AVATAR_EXTENSION_CACHE.get(safeId);
  const order = cachedExtension
    ? [
        cachedExtension,
        ...AVATAR_EXTENSIONS.filter((extension) => extension !== cachedExtension),
      ]
    : [...AVATAR_EXTENSIONS];

  return order.map((extension) => buildAvatarPath(safeId, extension));
}

export function rememberAvatarPath(id: string, resolvedPath: string): void {
  const safeId = sanitizeAvatarId(id);
  const lowerPath = resolvedPath.toLowerCase();
  const matched = AVATAR_EXTENSIONS.find((extension) =>
    lowerPath.endsWith(`.${extension}`)
  );

  if (matched) {
    AVATAR_EXTENSION_CACHE.set(safeId, matched);
  }
}

export function pickAvatarFromSeed(seed: string): AvatarId {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return AVATAR_IDS[hash % AVATAR_IDS.length];
}
