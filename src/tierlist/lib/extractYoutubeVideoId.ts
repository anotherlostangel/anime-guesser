const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com"
]);

function ensureUrl(input: string) {
  if (/^https?:\/\//i.test(input)) {
    return input;
  }
  return `https://${input}`;
}

function cleanVideoId(value?: string | null) {
  if (!value) {
    return null;
  }
  const trimmed = value.split("&")[0].split("?")[0];
  if (/^[a-zA-Z0-9_-]{6,}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function extractYoutubeVideoId(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(ensureUrl(trimmed));
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (host === "youtu.be" || host === "www.youtu.be") {
    const segment = url.pathname.split("/").filter(Boolean)[0];
    return cleanVideoId(segment);
  }

  if (!YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  const path = url.pathname;
  if (path === "/watch" || path === "/watch/") {
    return cleanVideoId(url.searchParams.get("v"));
  }

  if (path.startsWith("/shorts/")) {
    const segment = path.split("/").filter(Boolean)[1];
    return cleanVideoId(segment);
  }

  if (path.startsWith("/embed/")) {
    const segment = path.split("/").filter(Boolean)[1];
    return cleanVideoId(segment);
  }

  return null;
}
