import type { Tier } from "../types";
import { createId } from "./id";

const DEFAULT_TIER_COLORS = [
  "#ff4d4d",
  "#ff8a3d",
  "#ffd166",
  "#6ee7b7",
  "#38bdf8",
  "#818cf8"
];

export function createDefaultTiers(): Tier[] {
  const names = ["S", "A", "B", "C", "D", "F"];
  return names.map((name, index) => ({
    id: createId("t"),
    name,
    color: DEFAULT_TIER_COLORS[index % DEFAULT_TIER_COLORS.length],
    itemIds: []
  }));
}

function hslToHex(hue: number, saturation: number, lightness: number) {
  const s = saturation / 100;
  const l = lightness / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;

  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  const toHex = (value: number) => Math.round((value + m) * 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function getUniqueTierColor(existingColors: string[]) {
  const used = new Set(existingColors.map((color) => color.toLowerCase()));
  for (const color of DEFAULT_TIER_COLORS) {
    if (!used.has(color.toLowerCase())) {
      return color;
    }
  }
  const baseHue = (existingColors.length * 47) % 360;
  for (let i = 0; i < 24; i += 1) {
    const color = hslToHex((baseHue + i * 15) % 360, 70, 55);
    if (!used.has(color.toLowerCase())) {
      return color;
    }
  }
  return "#9ca3af";
}
