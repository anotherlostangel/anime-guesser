import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { listDirs, listFiles, ensureDir } from "./lib/fswalk";
import { createRng, getSeedFromEnv, shuffle } from "./lib/rand";
import { slugify } from "./lib/slugify";

type DatasetConfig = {
  framesDir: string;
  framesPerVideo: number;
  minPercent: number;
  maxPercent: number;
  jitterPercent: number;
  maxWidth: number;
  maxHeight: number;
  outputFormat: string;
  quality: number;
  questionsTarget: number;
  concurrency: number;
};

type Anime = {
  id: string;
  key: string;
  slug: string;
  titleRu: string;
};

type Question = {
  id: string;
  image: string;
  correctAnimeId: string;
};

type FrameRef = {
  fileName: string;
  folderKey: string;
};

async function loadConfig(): Promise<DatasetConfig> {
  const configPath = path.resolve(process.cwd(), "dataset.config.json");
  const raw = await readFile(configPath, "utf8");
  return JSON.parse(raw) as DatasetConfig;
}

function normalizeKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function makeAnimeId(slug: string): string {
  return slug;
}

function makeQuestionId(
  animeId: string,
  folderKey: string,
  fileName: string
): string {
  const base = path.parse(fileName).name;
  const folderSlug = slugify(folderKey);
  return `${animeId}__${folderSlug}__${base}`;
}

function makeQuestion(anime: Anime, frame: FrameRef): Question {
  return {
    id: makeQuestionId(anime.id, frame.folderKey, frame.fileName),
    image: `/frames/${frame.folderKey}/${frame.fileName}`,
    correctAnimeId: anime.id,
  };
}

async function main() {
  const config = await loadConfig();
  const framesDir = path.resolve(process.cwd(), config.framesDir);

  let animeDirs: string[] = [];
  try {
    animeDirs = await listDirs(framesDir);
  } catch {
    throw new Error(
      `Frames folder not found: ${framesDir}. Add frames first.`
    );
  }

  if (animeDirs.length === 0) {
    throw new Error("No anime subfolders found in the frames directory.");
  }

  const slugSet = new Set<string>();
  const animeList: Anime[] = [];
  const animeByNormTitle = new Map<string, Anime>();

  for (const animeKey of animeDirs) {
    // Keep each folder as an independent title: no franchise-level season merge.
    const titleRu = animeKey.trim();
    const normTitle = normalizeKey(titleRu);
    if (animeByNormTitle.has(normTitle)) continue;
    if (!titleRu) {
      throw new Error(
        `Пустое имя папки не поддерживается: "${animeKey}".`
      );
    }

    const slug = slugify(titleRu);
    if (slugSet.has(slug)) {
      throw new Error(`Конфликт slug: ${slug}. Проверьте имена папок.`);
    }

    slugSet.add(slug);

    const entry: Anime = {
      id: makeAnimeId(slug),
      key: titleRu,
      slug,
      titleRu,
    };

    animeByNormTitle.set(normTitle, entry);
    animeList.push(entry);
  }

  const seed = getSeedFromEnv() ?? Date.now();
  const rng = createRng(seed);

  const questionsByAnime = new Map<string, FrameRef[]>();
  for (const anime of animeList) {
    questionsByAnime.set(anime.id, []);
  }

  for (const animeKey of animeDirs) {
    const anime = animeByNormTitle.get(normalizeKey(animeKey));
    if (!anime) continue;

    const dir = path.join(framesDir, animeKey);
    let files: string[] = [];
    try {
      files = await listFiles(dir);
    } catch {
      console.warn(`Внимание: нет кадров для ${animeKey} (${dir}).`);
      continue;
    }

    const webpFiles = files.filter((file) =>
      file.toLowerCase().endsWith(".webp")
    );
    const list = questionsByAnime.get(anime.id);
    if (!list) continue;
    list.push(
      ...webpFiles.sort().map((fileName) => ({
        fileName,
        folderKey: animeKey,
      }))
    );
  }

  const totalFrames = Array.from(questionsByAnime.values()).reduce(
    (acc, list) => acc + list.length,
    0
  );

  if (totalFrames === 0) {
    throw new Error(
      "Кадры не найдены. Сначала выполните npm run extract:frames."
    );
  }

  let questions: Question[] = [];

  if (config.questionsTarget === 0 || config.questionsTarget >= totalFrames) {
    for (const anime of animeList) {
      const frames = questionsByAnime.get(anime.id) ?? [];
      for (const frame of frames) {
        questions.push(makeQuestion(anime, frame));
      }
    }
  } else {
    const pools = shuffle(
      animeList.map((anime) => ({
        anime,
        frames: shuffle(questionsByAnime.get(anime.id) ?? [], rng),
      })),
      rng
    );

    const target = config.questionsTarget;
    let index = 0;
    while (questions.length < target) {
      const pool = pools[index % pools.length];
      if (pool.frames.length > 0) {
        const frame = pool.frames.shift();
        if (frame) {
          questions.push(makeQuestion(pool.anime, frame));
        }
      }

      index += 1;
      if (index > pools.length * target) break;
      if (pools.every((entry) => entry.frames.length === 0)) break;
    }
  }

  const dataDir = path.resolve(process.cwd(), "public", "data");
  await ensureDir(dataDir);

  const animePath = path.join(dataDir, "anime.json");
  const questionsPath = path.join(dataDir, "questions.json");

  await writeFile(animePath, `${JSON.stringify(animeList, null, 2)}\n`, "utf8");
  await writeFile(
    questionsPath,
    `${JSON.stringify(questions, null, 2)}\n`,
    "utf8"
  );

  console.log(`SEED=${seed}`);
  console.log(`Аниме: ${animeList.length}`);
  console.log(`Вопросы: ${questions.length}`);
  console.log(`Готово: ${animePath}`);
  console.log(`Готово: ${questionsPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
