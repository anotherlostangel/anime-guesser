export type Candidate = {
  id: string;
  title?: string;
  sourceUrl: string;
  sourceType: "youtube" | "animethemes" | "image";
  videoId?: string;
  coverUrl?: string;
  coverFallbackUrl?: string;
};

export type Tier = {
  id: string;
  name: string;
  color: string;
  itemIds: string[];
};

export type TierState = {
  tiers: Tier[];
  unrankedIds: string[];
};
