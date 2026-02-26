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

export type Dataset = {
  anime: Anime[];
  questions: Question[];
};

let cached: Promise<Dataset> | null = null;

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

export function loadDataset(): Promise<Dataset> {
  if (!cached) {
    cached = fetchJson<Dataset>("/api/dataset");
  }
  return cached;
}
