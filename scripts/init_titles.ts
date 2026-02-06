import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import readline from "node:readline";
import { ensureDir, listDirs } from "./lib/fswalk";

type TitlesConfig = Record<
  string,
  {
    titleRu: string;
    note?: string;
  }
>;

type DatasetConfig = {
  videosDir: string;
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
  titlesFile: string;
};

const args = new Set(process.argv.slice(2));
const editAll = args.has("--edit");
const forceAll = args.has("--force");

async function loadConfig(): Promise<DatasetConfig> {
  const configPath = path.resolve(process.cwd(), "dataset.config.json");
  const raw = await readFile(configPath, "utf8");
  return JSON.parse(raw) as DatasetConfig;
}

async function loadTitles(filePath: string): Promise<TitlesConfig> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as TitlesConfig;
  } catch {
    return {};
  }
}

async function saveTitles(filePath: string, data: TitlesConfig): Promise<void> {
  await ensureDir(path.dirname(filePath));
  const json = JSON.stringify(data, null, 2);
  await writeFile(filePath, `${json}\n`, "utf8");
}

function createPrompt() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const ask = (question: string) =>
    new Promise<string>((resolve) => {
      rl.question(question, (answer) => resolve(answer));
    });

  return { rl, ask };
}

async function main() {
  const config = await loadConfig();
  const videosDir = path.resolve(process.cwd(), config.videosDir);
  const titlesPath = path.resolve(process.cwd(), config.titlesFile);

  let animeDirs: string[] = [];
  try {
    animeDirs = await listDirs(videosDir);
  } catch {
    console.error(
      `Папка с видео не найдена: ${videosDir}. Создайте ее и подпапки с аниме.`
    );
    process.exit(1);
  }

  if (animeDirs.length === 0) {
    console.log(`Videos folder is empty: ${videosDir}. Add anime subfolders.`);
    return;
  }

  const titles = await loadTitles(titlesPath);
  const { rl, ask } = createPrompt();

  try {
    for (const animeKey of animeDirs) {
      const existing = titles[animeKey]?.titleRu?.trim();
      const needsPrompt =
        forceAll || editAll || !existing || existing.length === 0;

      if (!needsPrompt) continue;

      const label = existing ? ` (Enter чтобы оставить: ${existing})` : "";
      let answer = await ask(`Русское название для "${animeKey}"${label}: `);
      answer = answer.trim();

      if (!answer && existing) {
        continue;
      }

      if (!answer) {
        console.log("Пустое значение сохранено. Можно заполнить позже.");
        titles[animeKey] = {
          ...titles[animeKey],
          titleRu: titles[animeKey]?.titleRu ?? "",
        };
        continue;
      }

      titles[animeKey] = {
        ...titles[animeKey],
        titleRu: answer,
      };
    }
  } finally {
    rl.close();
  }

  await saveTitles(titlesPath, titles);
  console.log(`Готово: ${titlesPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
