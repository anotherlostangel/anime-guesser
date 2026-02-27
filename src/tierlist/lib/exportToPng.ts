import type { Candidate, Tier } from "../types";

type ExportPngOptions = {
  tiers: Tier[];
  candidatesById: Record<string, Candidate | undefined>;
  filename?: string;
  backgroundColor?: string;
  sizeMode?: "comfortable" | "compact";
  pixelRatio?: number;
};

const OUTER_PADDING = 24;
const ROW_PADDING = 14;
const ROW_GAP = 12;
const HEADER_HEIGHT = 34;
const HEADER_TO_GRID_GAP = 12;
const HEADER_WIDTH = 190;
const GRID_PADDING = 8;
const GRID_GAP = 8;
const CARD_RADIUS = 10;
const GRID_MIN_HEIGHT = 120;
const GRID_COLS_COMFORTABLE = 8;
const GRID_COLS_COMPACT = 10;
const CARD_SIZE_COMFORTABLE = 96;
const CARD_SIZE_COMPACT = 80;
const PANEL_BG = "#171717";
const PANEL_BORDER = "#2d2d2d";
const GRID_BG = "#131313";
const GRID_BORDER = "#232323";
const TEXT_COLOR = "#f1f1f1";
const PLACEHOLDER_BG = "#1a1a1a";
const PLACEHOLDER_STROKE = "#2a2a2a";
const DEFAULT_BG = "#141414";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
    img.src = src;
  });
}

async function fetchImageObjectUrl(src: string): Promise<string | null> {
  if (!src) return null;
  if (src.startsWith("data:")) return src;
  try {
    const response = await fetch(src, {
      cache: "force-cache",
      mode: "cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob || blob.size === 0) return null;
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

async function drawImageWithFallback(
  ctx: CanvasRenderingContext2D,
  candidate: Candidate | undefined,
  x: number,
  y: number,
  size: number
) {
  drawRoundedRect(ctx, x, y, size, size, CARD_RADIUS, GRID_BORDER, "#141414", 1);
  const primary = candidate?.coverUrl ?? "";
  const fallback = candidate?.coverFallbackUrl ?? "";
  const candidates = [primary, fallback].filter(Boolean);

  for (const source of candidates) {
    let objectUrl: string | null = null;
    try {
      objectUrl = await fetchImageObjectUrl(source);
      if (!objectUrl) continue;
      const img = await loadImage(objectUrl);
      clipRoundedRect(ctx, x, y, size, size, CARD_RADIUS - 1);
      ctx.drawImage(img, x, y, size, size);
      ctx.restore();
      return;
    } catch {
      // Try next fallback.
    } finally {
      if (objectUrl && objectUrl.startsWith("blob:")) {
        URL.revokeObjectURL(objectUrl);
      }
    }
  }

  drawPlaceholder(ctx, x, y, size);
}

function drawPlaceholder(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  drawRoundedRect(ctx, x, y, size, size, CARD_RADIUS, GRID_BORDER, PLACEHOLDER_BG, 1);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x + 8, y + size - 10);
  ctx.lineTo(x + size - 8, y + 10);
  ctx.strokeStyle = PLACEHOLDER_STROKE;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  stroke: string,
  fill: string,
  strokeWidth = 2
) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  if (strokeWidth > 0) {
    ctx.lineWidth = strokeWidth;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  ctx.restore();
}

function clipRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.clip();
}

function fitText(ctx: CanvasRenderingContext2D, value: string, maxWidth: number): string {
  if (ctx.measureText(value).width <= maxWidth) return value;
  const ellipsis = "...";
  let left = 0;
  let right = value.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    const test = `${value.slice(0, mid).trimEnd()}${ellipsis}`;
    if (ctx.measureText(test).width <= maxWidth) {
      left = mid + 1;
    } else {
      right = mid;
    }
  }
  const clipped = value.slice(0, Math.max(0, left - 1)).trimEnd();
  return `${clipped}${ellipsis}`;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Failed to generate PNG blob."));
        return;
      }
      resolve(blob);
    }, "image/png");
  });
}

function computeLayout(
  tiers: Tier[],
  sizeMode: "comfortable" | "compact"
): {
  width: number;
  height: number;
  cardSize: number;
  gridCols: number;
  rowHeights: number[];
  gridWidth: number;
} {
  const cardSize = sizeMode === "compact" ? CARD_SIZE_COMPACT : CARD_SIZE_COMFORTABLE;
  const gridCols = sizeMode === "compact" ? GRID_COLS_COMPACT : GRID_COLS_COMFORTABLE;
  const gridInnerWidth = gridCols * cardSize + (gridCols - 1) * GRID_GAP;
  const gridWidth = GRID_PADDING * 2 + gridInnerWidth;
  const rowWidth = ROW_PADDING * 2 + HEADER_WIDTH + 12 + gridWidth;
  const rowHeights = tiers.map((tier) => {
    const rows = Math.max(1, Math.ceil(tier.itemIds.length / gridCols));
    const gridInnerHeight = rows * cardSize + (rows - 1) * GRID_GAP;
    const gridHeight = Math.max(GRID_MIN_HEIGHT, GRID_PADDING * 2 + gridInnerHeight);
    return ROW_PADDING * 2 + HEADER_HEIGHT + HEADER_TO_GRID_GAP + gridHeight;
  });
  const contentHeight =
    rowHeights.reduce((sum, height) => sum + height, 0) +
    Math.max(0, tiers.length - 1) * ROW_GAP;

  return {
    width: OUTER_PADDING * 2 + rowWidth,
    height: OUTER_PADDING * 2 + contentHeight,
    cardSize,
    gridCols,
    rowHeights,
    gridWidth,
  };
}

export async function exportToPng(options: ExportPngOptions) {
  const tiers = options.tiers;
  if (!tiers.length) {
    throw new Error("Nothing to export.");
  }

  const sizeMode = options.sizeMode ?? "comfortable";
  const pixelRatio = Math.max(1, Math.min(options.pixelRatio ?? 1.5, 2));
  const backgroundColor = options.backgroundColor ?? DEFAULT_BG;
  const layout = computeLayout(tiers, sizeMode);

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("Canvas context is unavailable.");
  }

  canvas.width = Math.ceil(layout.width * pixelRatio);
  canvas.height = Math.ceil(layout.height * pixelRatio);
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, layout.width, layout.height);

  ctx.font = '700 20px "Space Grotesk", "Trebuchet MS", sans-serif';
  ctx.textBaseline = "middle";

  let y = OUTER_PADDING;
  for (let tierIndex = 0; tierIndex < tiers.length; tierIndex += 1) {
    const tier = tiers[tierIndex];
    const rowHeight = layout.rowHeights[tierIndex];
    const rowX = OUTER_PADDING;
    const rowY = y;
    const rowW = layout.width - OUTER_PADDING * 2;

    drawRoundedRect(ctx, rowX, rowY, rowW, rowHeight, 22, PANEL_BORDER, PANEL_BG, 2);

    const headerX = rowX + ROW_PADDING;
    const headerY = rowY + ROW_PADDING;
    drawRoundedRect(ctx, headerX, headerY, 8, HEADER_HEIGHT, 999, "transparent", tier.color, 0);

    const titleX = headerX + 18;
    const titleMaxWidth = HEADER_WIDTH - 22;
    const tierTitle = fitText(ctx, tier.name || "Tier", titleMaxWidth);
    ctx.fillStyle = TEXT_COLOR;
    ctx.fillText(tierTitle, titleX, headerY + HEADER_HEIGHT / 2);

    const gridX = headerX + HEADER_WIDTH + 12;
    const gridY = headerY + HEADER_HEIGHT + HEADER_TO_GRID_GAP;
    const gridH = rowHeight - ROW_PADDING * 2 - HEADER_HEIGHT - HEADER_TO_GRID_GAP;
    drawRoundedRect(ctx, gridX, gridY, layout.gridWidth, gridH, 14, GRID_BORDER, GRID_BG, 1);

    for (let index = 0; index < tier.itemIds.length; index += 1) {
      const id = tier.itemIds[index];
      const candidate = options.candidatesById[id];
      const col = index % layout.gridCols;
      const row = Math.floor(index / layout.gridCols);
      const cardX = gridX + GRID_PADDING + col * (layout.cardSize + GRID_GAP);
      const cardY = gridY + GRID_PADDING + row * (layout.cardSize + GRID_GAP);
      await drawImageWithFallback(ctx, candidate, cardX, cardY, layout.cardSize);
    }

    y += rowHeight + ROW_GAP;
  }

  const blob = await canvasToBlob(canvas);
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = options.filename ?? "tierlist.png";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    canvas.width = 0;
    canvas.height = 0;
  }
}
