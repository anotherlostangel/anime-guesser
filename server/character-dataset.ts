import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export type CharacterDatasetAnime = {
  id: string;
  slug?: string;
  titleRu?: string;
};

export type CharacterDatasetQuestion = {
  id: string;
  name: string;
  image: string; // относительный путь от public/characters (например, "images/12345.jpg")
  position: number; // позиция в Shikimori-списке аниме (0 = первый)
  correctAnimeId: string;
};

export type CharacterDataset = {
  anime: CharacterDatasetAnime[];
  questions: CharacterDatasetQuestion[];
};

type CompactCharacterDataset = {
  format?: string;
  anime: CharacterDatasetAnime[];
  // [qid, animeIdx, position, name, imageRel]
  questions: Array<[string, number, number, string, string]>;
};

let cachedCharacterDataset: Promise<CharacterDataset> | null = null;

async function readJsonIfExists<T>(path: string): Promise<T | null> {
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function loadCharacterDataset(): Promise<CharacterDataset> {
  if (!cachedCharacterDataset) {
    cachedCharacterDataset = (async () => {
      const path = resolve(
        process.cwd(),
        "public",
        "characters",
        "data",
        "questions.json"
      );
      const data = await readJsonIfExists<CompactCharacterDataset>(path);
      if (!data || !Array.isArray(data.anime) || !Array.isArray(data.questions)) {
        return { anime: [], questions: [] };
      }
      const questions: CharacterDatasetQuestion[] = [];
      for (const entry of data.questions) {
        if (!Array.isArray(entry) || entry.length < 5) continue;
        const [id, animeIdx, position, name, image] = entry;
        if (
          typeof id !== "string" ||
          typeof animeIdx !== "number" ||
          typeof position !== "number" ||
          typeof name !== "string" ||
          typeof image !== "string"
        ) {
          continue;
        }
        const animeEntry = data.anime[animeIdx];
        if (!animeEntry || typeof animeEntry.id !== "string") continue;
        questions.push({
          id,
          name,
          image,
          position,
          correctAnimeId: animeEntry.id,
        });
      }
      return { anime: data.anime, questions };
    })();
  }
  return cachedCharacterDataset;
}
