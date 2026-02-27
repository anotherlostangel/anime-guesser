export type ThumbnailQuality = "maxres" | "hq";

export function makeThumbnailUrl(videoId: string, quality: ThumbnailQuality = "maxres") {
  const variant = quality === "maxres" ? "maxresdefault" : "hqdefault";
  return `https://img.youtube.com/vi/${videoId}/${variant}.jpg`;
}
