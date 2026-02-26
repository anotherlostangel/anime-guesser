import type { Anime, Dataset } from "./data";
import { i18n } from "./i18n";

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

type CollectionId = (typeof COLLECTION_ORDER)[number];

const COLLECTION_LABEL: Record<CollectionId, string> = {
  cyr_a_l: i18n.menu.collectionCyrAL,
  cyr_m_ya: i18n.menu.collectionCyrMYa,
  lat_a_m: i18n.menu.collectionLatAM,
  lat_n_z: i18n.menu.collectionLatNZ,
  digit: i18n.menu.collectionDigit,
  other: i18n.menu.collectionOther,
};

function resolveCollectionId(title: string): CollectionId {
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

  const collections: TitleCollection[] = [];
  for (const id of COLLECTION_ORDER) {
    const entry = buckets.get(id);
    if (!entry || entry.ids.size === 0) continue;
    collections.push({
      id,
      label: entry.label,
      animeIds: Array.from(entry.ids),
    });
  }
  return collections;
}

