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

function tokenize(value: string): string[] {
  return value
    .trim()
    .toLowerCase()
    .replace(/[_:.,!?"'()\\[\\]{}]/g, " ")
    .replace(/[–—-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function tokenKey(tokens: string[]): string {
  return tokens.join(" ");
}

type CanonicalResult = {
  canonicalByFolder: Map<string, string>;
  allTokens: Map<string, string[]>;
};

function buildCanonicalMap(animeDirs: string[]): CanonicalResult {
  const minTokens = 2;
  const allTokens = new Map<string, string[]>();
  const prefixToFolders = new Map<string, string[]>();

  for (const animeKey of animeDirs) {
    const tokens = tokenize(animeKey);
    allTokens.set(animeKey, tokens);
    for (let len = minTokens; len <= tokens.length; len += 1) {
      const key = tokenKey(tokens.slice(0, len));
      const list = prefixToFolders.get(key);
      if (list) {
        if (!list.includes(animeKey)) list.push(animeKey);
      } else {
        prefixToFolders.set(key, [animeKey]);
      }
    }
  }

  const canonicalByFolder = new Map<string, string>();
  for (const animeKey of animeDirs) {
    const tokens = allTokens.get(animeKey) ?? tokenize(animeKey);
    let chosenKey = tokenKey(tokens);

    for (let len = minTokens; len <= tokens.length; len += 1) {
      const key = tokenKey(tokens.slice(0, len));
      const group = prefixToFolders.get(key);
      if (group && group.length > 1) {
        chosenKey = key;
        break;
      }
    }

    const group = prefixToFolders.get(chosenKey) ?? [animeKey];
    let best = group[0];
    for (const candidate of group) {
      if (candidate.length < best.length) {
        best = candidate;
      }
    }
    canonicalByFolder.set(animeKey, best);
  }

  return { canonicalByFolder, allTokens };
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

  const { canonicalByFolder } = buildCanonicalMap(animeDirs);

  const slugSet = new Set<string>();
  const animeList: Anime[] = [];
  const animeByNormTitle = new Map<string, Anime>();
  const titleByFolder = new Map<string, string>();

  for (const animeKey of animeDirs) {
    const canonicalTitle = canonicalByFolder.get(animeKey) ?? animeKey;
    titleByFolder.set(animeKey, canonicalTitle);

    const normTitle = normalizeKey(canonicalTitle);
    if (animeByNormTitle.has(normTitle)) continue;

    const titleRu = canonicalTitle.trim();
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
    const canonicalTitle = titleByFolder.get(animeKey) ?? animeKey;
    const anime = animeByNormTitle.get(normalizeKey(canonicalTitle));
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
