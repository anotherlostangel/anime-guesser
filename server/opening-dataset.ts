import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export type OpeningDatasetAnime = {
  id: string;
  key: string;
  slug: string;
  titleRu: string;
};

export type OpeningDatasetQuestion = {
  id: string;
  audio: string;
  video?: string;
  durationSec?: number;
  themeType?: string;
  themeName?: string;
  correctAnimeId: string;
};

export type OpeningDataset = {
  anime: OpeningDatasetAnime[];
  questions: OpeningDatasetQuestion[];
};

let cachedOpeningDataset: Promise<OpeningDataset> | null = null;

async function readJsonFile<T>(path: string): Promise<T> {
  const raw = await readFile(path, "utf8");
  return JSON.parse(raw) as T;
}

function normalizeOpeningDataset(data: OpeningDataset): OpeningDataset {
  const anime = Array.isArray(data.anime) ? data.anime : [];
  const questions = Array.isArray(data.questions) ? data.questions : [];
  return { anime, questions };
}

export async function loadOpeningDataset(): Promise<OpeningDataset> {
  if (!cachedOpeningDataset) {
    cachedOpeningDataset = (async () => {
      const animePath = resolve(process.cwd(), "public", "openings", "data", "anime.json");
      const questionsPath = resolve(process.cwd(), "public", "openings", "data", "questions.json");
      const [anime, questions] = await Promise.all([
        readJsonFile<OpeningDatasetAnime[]>(animePath),
        readJsonFile<OpeningDatasetQuestion[]>(questionsPath),
      ]);
      return normalizeOpeningDataset({ anime, questions });
    })();
  }
  return cachedOpeningDataset;
}

