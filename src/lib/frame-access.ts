export const FRAME_SOURCE_PREFIX = "/frames/";
export const SAFE_FRAME_API_PREFIX = "/api/frame/";

export type SafeQuestionRef = {
  id: string;
  image: string;
  correctAnimeId: string;
  sourceFramePath: string;
};

function fnv1aBase36(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function buildSafeQuestionId(index: number, sourceFramePath: string): string {
  const normalizedIndex = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0;
  const indexToken = normalizedIndex.toString(36);
  const digest = fnv1aBase36(`${indexToken}:${sourceFramePath}`);
  return `q_${indexToken}_${digest}`;
}

export function buildSafeFrameUrl(questionId: string): string {
  return `${SAFE_FRAME_API_PREFIX}${encodeURIComponent(questionId)}`;
}

export function normalizeFrameSourcePath(sourceImage: string): string | null {
  const raw = sourceImage.trim();
  if (!raw.startsWith(FRAME_SOURCE_PREFIX)) return null;

  const rawPath = raw.slice(FRAME_SOURCE_PREFIX.length).split("?")[0]?.split("#")[0] ?? "";
  if (!rawPath) return null;
  if (rawPath.includes("\0") || rawPath.includes("\\")) return null;

  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }

  const segments = decodedPath.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return null;
  }

  return segments.join("/");
}

export function createSafeQuestionRef(input: {
  index: number;
  correctAnimeId: string;
  sourceImage: string;
}): SafeQuestionRef | null {
  const sourceFramePath = normalizeFrameSourcePath(input.sourceImage);
  if (!sourceFramePath) return null;

  const id = buildSafeQuestionId(input.index, sourceFramePath);
  return {
    id,
    image: buildSafeFrameUrl(id),
    correctAnimeId: input.correctAnimeId,
    sourceFramePath,
  };
}
