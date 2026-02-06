import { spawnSync } from "node:child_process";

function checkBinary(name: string): boolean {
  const result = spawnSync(name, ["-version"], { stdio: "ignore" });
  return result.status === 0;
}

export function ensureFfmpeg(): void {
  const hasFfmpeg = checkBinary("ffmpeg");
  const hasFfprobe = checkBinary("ffprobe");

  if (hasFfmpeg && hasFfprobe) return;

  const lines = [
    "Не найдены ffmpeg/ffprobe. Установите их и убедитесь, что они доступны в PATH.",
    "",
    "Windows:",
    "  winget install Gyan.FFmpeg",
    "  или choco install ffmpeg",
    "",
    "macOS:",
    "  brew install ffmpeg",
    "",
    "Linux (Debian/Ubuntu):",
    "  sudo apt install ffmpeg",
    "",
    "Linux (Fedora):",
    "  sudo dnf install ffmpeg",
  ];

  throw new Error(lines.join("\n"));
}

export function getDurationSeconds(filePath: string): number {
  const result = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ],
    { encoding: "utf8" }
  );

  if (result.status !== 0) {
    const stderr = result.stderr?.toString().trim();
    throw new Error(
      `ffprobe не смог прочитать длительность файла: ${filePath}\n${stderr}`
    );
  }

  const value = Number.parseFloat(String(result.stdout).trim());
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Некорректная длительность видео: ${filePath}`);
  }

  return value;
}