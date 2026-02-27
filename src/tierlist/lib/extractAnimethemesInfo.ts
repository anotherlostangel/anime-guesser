type AnimethemesInfo = {
  canonicalUrl: string;
  coverUrl?: string;
  coverFallbackUrl?: string;
};

const ANIMETHEMES_HOSTS = new Set([
  "animethemes.moe",
  "www.animethemes.moe",
  "v.animethemes.moe"
]);

function ensureUrl(input: string) {
  if (/^https?:\/\//i.test(input)) {
    return input;
  }
  return `https://${input}`;
}

function stripExtension(value: string) {
  return value.replace(/\.(webm|mp4|mkv|avi)$/i, "");
}

export function extractAnimethemesInfo(raw: string): AnimethemesInfo | null {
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
  if (!ANIMETHEMES_HOSTS.has(host)) {
    return null;
  }

  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 1) {
    return null;
  }

  if (host === "v.animethemes.moe") {
    const vSlug = stripExtension(segments[0] ?? "");
    if (!vSlug) {
      return null;
    }
    return {
      canonicalUrl: `https://animethemes.moe/video/${vSlug}`,
      coverUrl: `https://animethemes.moe/video/${vSlug}.jpg`,
      coverFallbackUrl: `https://animethemes.moe/video/${vSlug}.webp`
    };
  }

  const [section, rawSlug] = segments;
  const slug = rawSlug ? stripExtension(rawSlug) : undefined;
  if (!slug) {
    return null;
  }

  if (section === "video") {
    const titleGuess = encodeURIComponent(
      slug.replace(/[-_](OP|ED)\d+.*/i, "").replace(/[_-]+/g, " ").trim()
    );
    return {
      canonicalUrl: `https://animethemes.moe/video/${slug}`,
      coverUrl: `/api/animethemes/cover?title=${titleGuess}`,
      coverFallbackUrl: `https://animethemes.moe/video/${slug}.webp`
    };
  }

  if (section === "anime") {
    const encoded = encodeURIComponent(slug);
    const titleGuess = encodeURIComponent(slug.replace(/[_-]+/g, " "));
    return {
      canonicalUrl: `https://animethemes.moe/anime/${slug}`,
      coverUrl: `/api/animethemes/cover?slug=${encoded}&title=${titleGuess}`,
      coverFallbackUrl: `https://animethemes.moe/image/${encoded}.jpg`
    };
  }

  if (section === "theme") {
    return {
      canonicalUrl: `https://animethemes.moe/theme/${slug}`
    };
  }

  return null;
}
