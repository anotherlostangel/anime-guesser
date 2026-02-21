function normalizeComparable(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[–—-]/g, "-")
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ");
}

export function isCorrectAnswerId(selectedId: string, correctId: string): boolean {
  return normalizeComparable(selectedId) === normalizeComparable(correctId);
}

export function isSameAnswerTitle(left: string, right: string): boolean {
  return normalizeComparable(left) === normalizeComparable(right);
}
