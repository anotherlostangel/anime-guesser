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
  const res = await fetch(url, { cache: "force-cache" });
  if (!res.ok) {
    throw new Error(`Не удалось загрузить ${url}`);
  }
  return (await res.json()) as T;
}

export function loadDataset(): Promise<Dataset> {
  if (!cached) {
    cached = Promise.all([
      fetchJson<Anime[]>("/data/anime.json"),
      fetchJson<Question[]>("/data/questions.json"),
    ]).then(([anime, questions]) => ({ anime, questions }));
  }
  return cached;
}