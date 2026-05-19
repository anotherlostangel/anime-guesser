import { i18n, interpolate, localizeApiError } from "./i18n";

export type Anime = {
  id: string;
  key: string;
  slug: string;
  titleRu: string;
};

export type Question = {
  id: string;
  image: string;
  correctAnimeId: string;
};

export type OpeningQuestion = {
  id: string;
  audio: string;
  video?: string;
  durationSec?: number;
  themeType?: string;
  themeName?: string;
  correctAnimeId: string;
};

export type Dataset = {
  anime: Anime[];
  questions: Question[];
};

export type OpeningDataset = {
  anime: Anime[];
  questions: OpeningQuestion[];
};

let cached: Promise<Dataset> | null = null;
let cachedOpenings: Promise<OpeningDataset> | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "force-cache" });
  } catch (error) {
    throw new Error(
      localizeApiError(error instanceof Error ? error.message : String(error))
    );
  }

  if (!res.ok) {
    throw new Error(interpolate(i18n.errors.resourceLoadFailed, { url }));
  }

  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(interpolate(i18n.errors.resourceLoadFailed, { url }));
  }
}

type CompactDatasetV1 = {
  format: "compact-v1";
  anime: Anime[];
  questions: Array<[string, number]>;
};

function isCompactDatasetV1(value: unknown): value is CompactDatasetV1 {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { format?: unknown }).format === "compact-v1"
  );
}

function expandCompactDataset(compact: CompactDatasetV1): Dataset {
  const anime = Array.isArray(compact.anime) ? compact.anime : [];
  const questions: Question[] = [];
  for (const entry of compact.questions) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [id, animeIdx] = entry;
    if (typeof id !== "string" || typeof animeIdx !== "number") continue;
    const animeEntry = anime[animeIdx];
    if (!animeEntry) continue;
    questions.push({
      id,
      image: `/api/frame/${id}`,
      correctAnimeId: animeEntry.id,
    });
  }
  return { anime, questions };
}

export function loadDataset(): Promise<Dataset> {
  if (!cached) {
    cached = fetchJson<Dataset | CompactDatasetV1>("/api/dataset").then((raw) =>
      isCompactDatasetV1(raw) ? expandCompactDataset(raw) : (raw as Dataset)
    );
  }
  return cached;
}

export type CharacterQuestion = {
  id: string;
  name: string;
  image: string;
  position: number;
  correctAnimeId: string;
};

export type CharacterDataset = {
  anime: Anime[];
  questions: CharacterQuestion[];
};

let cachedCharacters: Promise<CharacterDataset> | null = null;

type CompactCharacterDatasetV1 = {
  format: "compact-v1";
  anime: Anime[];
  questions: Array<[string, number, number, string]>;
};

function isCompactCharacterDatasetV1(value: unknown): value is CompactCharacterDatasetV1 {
  if (!value || typeof value !== "object") return false;
  const cast = value as { format?: unknown; questions?: unknown };
  return (
    cast.format === "compact-v1" && Array.isArray(cast.questions) && Array.isArray((cast as { anime?: unknown }).anime)
  );
}

function expandCompactCharacterDataset(
  compact: CompactCharacterDatasetV1
): CharacterDataset {
  const anime = Array.isArray(compact.anime) ? compact.anime : [];
  const questions: CharacterQuestion[] = [];
  for (const entry of compact.questions) {
    if (!Array.isArray(entry) || entry.length < 4) continue;
    const [id, animeIdx, position, name] = entry;
    if (
      typeof id !== "string" ||
      typeof animeIdx !== "number" ||
      typeof position !== "number" ||
      typeof name !== "string"
    ) {
      continue;
    }
    const animeEntry = anime[animeIdx];
    if (!animeEntry) continue;
    questions.push({
      id,
      name,
      image: `/api/character/${id}`,
      position,
      correctAnimeId: animeEntry.id,
    });
  }
  return { anime, questions };
}

export function loadCharacterDataset(): Promise<CharacterDataset> {
  if (!cachedCharacters) {
    cachedCharacters = fetchJson<unknown>("/api/characters").then((raw) => {
      if (isCompactCharacterDatasetV1(raw)) return expandCompactCharacterDataset(raw);
      return { anime: [], questions: [] };
    });
  }
  return cachedCharacters;
}

export async function loadOpeningDataset(): Promise<OpeningDataset> {
  if (!cachedOpenings) {
    cachedOpenings = (async () => {
      const [anime, questions] = await Promise.all([
        fetchJson<Anime[]>("/openings/data/anime.json"),
        fetchJson<OpeningQuestion[]>("/openings/data/questions.json"),
      ]);
      return {
        anime: Array.isArray(anime) ? anime : [],
        questions: Array.isArray(questions) ? questions : [],
      };
    })();
  }
  return cachedOpenings;
}
