import type { Candidate, Tier } from "../types";

export type TierState = {
  tiers: Tier[];
  unrankedIds: string[];
};

export type ImportJsonResult = {
  candidates: Candidate[];
  tierState: TierState;
};

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isCandidate(value: any): value is Candidate {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (!isString(value.id) || !isString(value.sourceUrl)) {
    return false;
  }
  if (
    value.sourceType !== "youtube" &&
    value.sourceType !== "animethemes" &&
    value.sourceType !== "image"
  ) {
    return false;
  }
  return true;
}

function isTier(value: any): value is Tier {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (!isString(value.id) || !isString(value.name) || !isString(value.color)) {
    return false;
  }
  if (!Array.isArray(value.itemIds) || !value.itemIds.every(isString)) {
    return false;
  }
  return true;
}

export function importTierlistJson(text: string): ImportJsonResult {
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid export");
  }

  const tiers = Array.isArray((raw as any).tiers)
    ? (raw as any).tiers.filter(isTier)
    : null;
  const unrankedIds = Array.isArray((raw as any).unrankedIds)
    ? (raw as any).unrankedIds.filter(isString)
    : null;
  const candidatesById =
    (raw as any).candidatesById && typeof (raw as any).candidatesById === "object"
      ? (raw as any).candidatesById
      : null;

  if (!tiers || !unrankedIds || !candidatesById) {
    throw new Error("Invalid export");
  }

  const candidates = Object.values(candidatesById).filter(isCandidate);
  if (candidates.length === 0) {
    throw new Error("Invalid export");
  }

  return { candidates, tierState: { tiers, unrankedIds } };
}
