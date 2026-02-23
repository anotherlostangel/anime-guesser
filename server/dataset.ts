import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export type DatasetAnime = {
  id: string;
  key: string;
  slug: string;
  titleRu: string;
};

export type DatasetQuestion = {
  id: string;
  image: string;
  correctAnimeId: string;
};

export type Dataset = {
  anime: DatasetAnime[];
  questions: DatasetQuestion[];
};

let cachedDataset: Promise<Dataset> | null = null;

async function readJsonFile<T>(path: string): Promise<T> {
  const raw = await readFile(path, "utf8");
  return JSON.parse(raw) as T;
}

function normalizeDataset(data: Dataset): Dataset {
  const anime = Array.isArray(data.anime) ? data.anime : [];
  const questions = Array.isArray(data.questions) ? data.questions : [];
  return { anime, questions };
}

export async function loadDataset(): Promise<Dataset> {
  if (!cachedDataset) {
    cachedDataset = (async () => {
      const animePath = resolve(process.cwd(), "public", "data", "anime.json");
      const questionsPath = resolve(process.cwd(), "public", "data", "questions.json");
      const [anime, questions] = await Promise.all([
        readJsonFile<DatasetAnime[]>(animePath),
        readJsonFile<DatasetQuestion[]>(questionsPath),
      ]);
      return normalizeDataset({ anime, questions });
    })();
  }
  return cachedDataset;
}
