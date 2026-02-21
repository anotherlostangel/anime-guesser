import type { Anime, Dataset } from "./data";

export type TitleCollection = {
  id: string;
  label: string;
  animeIds: string[];
};

type MutableCollection = {
  label: string;
  ids: Set<string>;
};

const COLLECTION_ORDER = [
  "cyr_a_l",
  "cyr_m_ya",
  "lat_a_m",
  "lat_n_z",
  "digit",
  "other",
] as const;

const COLLECTION_LABEL: Record<(typeof COLLECTION_ORDER)[number], string> = {
  cyr_a_l: "Кириллица А-Л",
  cyr_m_ya: "Кириллица М-Я",
  lat_a_m: "Латиница A-M",
  lat_n_z: "Латиница N-Z",
  digit: "Цифры",
  other: "Символы",
};

function resolveCollectionId(title: string): (typeof COLLECTION_ORDER)[number] {
  const first = title.trim().charAt(0).toUpperCase();
  if (/[А-ЛЁ]/u.test(first)) return "cyr_a_l";
  if (/[М-Я]/u.test(first)) return "cyr_m_ya";
  if (/[A-M]/.test(first)) return "lat_a_m";
  if (/[N-Z]/.test(first)) return "lat_n_z";
  if (/\d/.test(first)) return "digit";
  return "other";
}

export function getPlayableAnime(dataset: Dataset): Anime[] {
  const withQuestions = new Set(dataset.questions.map((question) => question.correctAnimeId));
  return dataset.anime.filter((item) => withQuestions.has(item.id));
}

export function sanitizeSelectedAnimeIds(
  allAnimeIds: string[],
  selectedAnimeIds: string[] | null | undefined
): string[] {
  const allUnique = Array.from(new Set(allAnimeIds.filter(Boolean)));
  if (allUnique.length === 0) return [];
  if (!selectedAnimeIds || selectedAnimeIds.length === 0) return allUnique;

  const allowed = new Set(allUnique);
  const sanitized = Array.from(
    new Set(selectedAnimeIds.filter((id) => id && allowed.has(id)))
  );
  return sanitized.length > 0 ? sanitized : allUnique;
}

export function filterDatasetByAnimeIds(
  dataset: Dataset,
  selectedAnimeIds: string[]
): Dataset {
  if (!selectedAnimeIds.length) {
    return {
      anime: dataset.anime.slice(),
      questions: dataset.questions.slice(),
    };
  }

  const selected = new Set(selectedAnimeIds);
  const anime = dataset.anime.filter((item) => selected.has(item.id));
  const animeIds = new Set(anime.map((item) => item.id));
  const questions = dataset.questions.filter((item) => animeIds.has(item.correctAnimeId));
  return { anime, questions };
}

export function buildTitleCollections(anime: Anime[]): TitleCollection[] {
  const buckets = new Map<string, MutableCollection>();
  for (const item of anime) {
    const collectionId = resolveCollectionId(item.titleRu);
    if (!buckets.has(collectionId)) {
      buckets.set(collectionId, {
        label: COLLECTION_LABEL[collectionId],
        ids: new Set<string>(),
      });
    }
    buckets.get(collectionId)?.ids.add(item.id);
  }

  return COLLECTION_ORDER
    .map((id) => {
      const entry = buckets.get(id);
      if (!entry || entry.ids.size === 0) return null;
      return {
        id,
        label: entry.label,
        animeIds: Array.from(entry.ids),
      };
    })
    .filter((item): item is TitleCollection => Boolean(item));
}

