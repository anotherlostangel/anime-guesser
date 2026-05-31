import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadEnvFile(): void {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) return;

  const raw = readFileSync(envPath, "utf8");
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = trimmed.slice(0, eqIndex).trim();
    if (!key || process.env[key] !== undefined) continue;

    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return parsed;
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off" || normalized === "") {
    return false;
  }
  return fallback;
}

function normalizeAccelPrefix(value: string, fallback: string): string {
  const raw = (value ?? "").trim();
  const candidate = raw.length > 0 ? raw : fallback;
  const withLeadingSlash = candidate.startsWith("/") ? candidate : `/${candidate}`;
  return withLeadingSlash.endsWith("/") ? withLeadingSlash : `${withLeadingSlash}/`;
}

loadEnvFile();

export const SERVER_PORT = intEnv("SERVER_PORT", 3001);
export const JWT_SECRET = process.env.JWT_SECRET ?? "dev_secret_change_me";
export const JWT_EXPIRES_USER_SEC = intEnv("JWT_EXPIRES_USER_SEC", 43200);
export const OWNER_RECONNECT_GRACE_SEC = intEnv("OWNER_RECONNECT_GRACE_SEC", 180);

export const INVITE_TTL_MS = 60 * 60 * 1000;
export const ROOM_MAX_PLAYERS = 99;
export const COOKIE_NAME = "afg_token";

export const LOGIN_RATE_LIMIT_MAX = 10;
export const LOGIN_RATE_LIMIT_WINDOW_SEC = 15 * 60;

export const STATIC_ACCEL_REDIRECT_ENABLED = boolEnv("STATIC_ACCEL_REDIRECT", false);
export const STATIC_ACCEL_FRAMES_PREFIX = normalizeAccelPrefix(
  process.env.STATIC_ACCEL_FRAMES_PREFIX ?? "",
  "/_internal/frames/"
);
export const STATIC_ACCEL_OPENINGS_PREFIX = normalizeAccelPrefix(
  process.env.STATIC_ACCEL_OPENINGS_PREFIX ?? "",
  "/_internal/openings/"
);
export const STATIC_ACCEL_CHARACTERS_PREFIX = normalizeAccelPrefix(
  process.env.STATIC_ACCEL_CHARACTERS_PREFIX ?? "",
  "/_internal/characters/"
);

export const CORS_ORIGIN: string[] | true = (() => {
  const raw = (process.env.CORS_ORIGIN ?? "").trim();
  if (!raw) return true;
  return raw.split(",").map((item) => item.trim()).filter(Boolean);
})();

export const RESEND_API_KEY = process.env.RESEND_API_KEY ?? "";
export const RESEND_FROM = process.env.RESEND_FROM ?? "Anime Quiz Arena <noreply@lorxray.ru>";
export const APP_PUBLIC_NAME = process.env.APP_PUBLIC_NAME ?? "Anime Quiz Arena";

export const EMAIL_CODE_TTL_MS = intEnv("EMAIL_CODE_TTL_MS", 10 * 60 * 1000);
export const EMAIL_CODE_RESEND_COOLDOWN_MS = intEnv("EMAIL_CODE_RESEND_COOLDOWN_MS", 60 * 1000);
export const EMAIL_CODE_MAX_ATTEMPTS = intEnv("EMAIL_CODE_MAX_ATTEMPTS", 5);

export const ADMIN_EMAILS: string[] = (process.env.ADMIN_EMAILS ?? "")
  .split(",")
  .map((email) => email.trim().toLowerCase())
  .filter(Boolean);
