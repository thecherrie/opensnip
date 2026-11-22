// Click-to-redact: turn OCR word boxes into redaction blocks. All coordinates
// are image pixels, like the rest of the editor model.

export type Rect = { x: number; y: number; w: number; h: number };
export type OcrWord = Rect & { text: string };
export type OcrLine = Rect & { text: string; words: OcrWord[] };

const contains = (r: Rect, x: number, y: number, tol = 0) =>
  x >= r.x - tol && x <= r.x + r.w + tol && y >= r.y - tol && y <= r.y + r.h + tol;

const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function union(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  return { x, y, w: right - x, h: bottom - y };
}

export type Hit = { line: OcrLine; word: OcrWord };

/** The word under `p` (within `tol` px), preferring the smallest box. */
export function wordAt(lines: OcrLine[], x: number, y: number, tol = 0): Hit | null {
  let best: Hit | null = null;
  for (const line of lines) {
    if (!contains(line, x, y, tol)) continue;
    for (const word of line.words) {
      if (!contains(word, x, y, tol)) continue;
      if (!best || word.w * word.h < best.word.w * best.word.h) best = { line, word };
    }
  }
  return best;
}

/** One box per line covering every word that `area` touches. */
export function wordsIn(lines: OcrLine[], area: Rect): Rect[] {
  const out: Rect[] = [];
  for (const line of lines) {
    if (!intersects(line, area)) continue;
    const hit = line.words.filter((w) => intersects(w, area));
    if (hit.length) out.push(union(hit));
  }
  return out;
}

/**
 * Grow a tight OCR box so the block also hides anti-aliasing, accents and
 * descenders, clamped to the image. `minPad` is in image pixels.
 */
export function padRect(r: Rect, minPad: number, imgW: number, imgH: number): Rect {
  const pad = Math.max(minPad, r.h * 0.15);
  const x = Math.max(0, r.x - pad);
  const y = Math.max(0, r.y - pad);
  const right = Math.min(imgW, r.x + r.w + pad);
  const bottom = Math.min(imgH, r.y + r.h + pad);
  return { x, y, w: right - x, h: bottom - y };
}

/** True when `r` is already hidden by one of `blocks` (1px slack). */
export function isCovered(r: Rect, blocks: Rect[]): boolean {
  return blocks.some(
    (b) => b.x <= r.x + 1 && b.y <= r.y + 1 && b.x + b.w >= r.x + r.w - 1 && b.y + b.h >= r.y + r.h - 1,
  );
}

/** Every OCR line that `area` touches, whole. */
export const linesIn = (lines: OcrLine[], area: Rect): Rect[] => lines.filter((l) => intersects(l, area));

/** The rectangle spanned by two drag points. */
export const rectFrom = (a: { x: number; y: number }, b: { x: number; y: number }): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(b.x - a.x),
  h: Math.abs(b.y - a.y),
});
