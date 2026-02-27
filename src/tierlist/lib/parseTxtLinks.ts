import type { Candidate } from "../types";
import { createId } from "./id";
import { extractYoutubeVideoId } from "./extractYoutubeVideoId";
import { extractAnimethemesInfo } from "./extractAnimethemesInfo";
import { makeThumbnailUrl } from "./makeThumbnailUrl";

export type ThemeTypeFilter = "op" | "ed";

export type ThemesMoeCardFilters = {
  allowedThemeTypes: ThemeTypeFilter[];
  removeThemesMoeDuplicates: boolean;
};

export type ParseResult = {
  candidates: Candidate[];
  invalidLines: string[];
  duplicateCount: number;
  themesMoeCardFilters?: ThemesMoeCardFilters;
};

export function parseTxtLinks(
  text: string,
  options?: { removeDuplicates?: boolean }
): ParseResult {
  const candidates: Candidate[] = [];
  const invalidLines: string[] = [];
  const seenKeys = new Set<string>();
  let duplicateCount = 0;

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const videoId = extractYoutubeVideoId(trimmed);
    if (videoId) {
      const key = `yt:${videoId}`;
      const isDuplicate = seenKeys.has(key);
      if (isDuplicate) {
        duplicateCount += 1;
        if (options?.removeDuplicates) {
          continue;
        }
      } else {
        seenKeys.add(key);
      }
      candidates.push({
        id: createId("c"),
        sourceUrl: trimmed,
        sourceType: "youtube",
        videoId,
        coverUrl: makeThumbnailUrl(videoId, "maxres"),
        coverFallbackUrl: makeThumbnailUrl(videoId, "hq")
      });
      continue;
    }

    const animethemesInfo = extractAnimethemesInfo(trimmed);
    if (animethemesInfo) {
      const key = `at:${animethemesInfo.canonicalUrl}`;
      const isDuplicate = seenKeys.has(key);
      if (isDuplicate) {
        duplicateCount += 1;
        if (options?.removeDuplicates) {
          continue;
        }
      } else {
        seenKeys.add(key);
      }
      let sourceUrl = trimmed;
      if (animethemesInfo.canonicalUrl.includes("/video/")) {
        const slug = animethemesInfo.canonicalUrl.split("/video/")[1];
        if (slug) {
          sourceUrl = `https://v.animethemes.moe/${slug}.webm`;
        }
      }
      candidates.push({
        id: createId("c"),
        sourceUrl,
        sourceType: "animethemes",
        coverUrl: animethemesInfo.coverUrl,
        coverFallbackUrl: animethemesInfo.coverFallbackUrl
      });
      continue;
    }

    invalidLines.push(trimmed);
  }

  return { candidates, invalidLines, duplicateCount };
}
