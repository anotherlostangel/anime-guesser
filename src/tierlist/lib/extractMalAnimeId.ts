const MAL_ANIME_HOSTS = new Set(["myanimelist.net", "www.myanimelist.net"]);
const THEMES_MOE_HOSTS = new Set(["themes.moe", "www.themes.moe"]);

function ensureUrl(input: string): string {
  if (/^https?:\/\//i.test(input)) {
    return input;
  }
  return `https://${input}`;
}

function parsePositiveInt(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    return null;
  }
  return value;
}

export function extractMalAnimeId(raw: string): number | null {
  const token = raw.trim();
  if (!token) {
    return null;
  }

  const direct = parsePositiveInt(token);
  if (direct !== null) {
    return direct;
  }

  let url: URL;
  try {
    url = new URL(ensureUrl(token));
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);

  if (MAL_ANIME_HOSTS.has(host)) {
    if (parts.length < 2 || parts[0]?.toLowerCase() !== "anime") {
      return null;
    }
    return parsePositiveInt(parts[1] ?? "");
  }

  if (THEMES_MOE_HOSTS.has(host)) {
    if (
      parts.length < 3 ||
      parts[0]?.toLowerCase() !== "list" ||
      parts[1]?.toLowerCase() !== "anime"
    ) {
      return null;
    }
    return parsePositiveInt(parts[2] ?? "");
  }

  return null;
}
