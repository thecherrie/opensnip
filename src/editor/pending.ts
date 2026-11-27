// Combines what the rules and the PII model found into the boxes still to be
// redacted. Pure; coordinates are image pixels.

import { isCovered, padRect, union, type Rect } from "./redact";

const area = (r: Rect) => r.w * r.h;

/** True when the two share more than half of the smaller one. */
function sameSpot(a: Rect, b: Rect): boolean {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 && w * h > 0.5 * Math.min(area(a), area(b));
}

/**
 * One box for each spot, so text found twice is counted once. Overlapping
 * boxes are joined, never dropped, so nothing found loses its cover.
 */
export function mergeRects(rects: Rect[]): Rect[] {
  const out: Rect[] = [];
  for (let next of rects) {
    // A joined box is bigger and may now reach others, so look again.
    for (let i = out.findIndex((r) => sameSpot(r, next)); i >= 0; i = out.findIndex((r) => sameSpot(r, next))) {
      next = union([next, ...out.splice(i, 1)]);
    }
    out.push({ x: next.x, y: next.y, w: next.w, h: next.h });
  }
  return out;
}

/** Padded boxes for everything in `found` that `blocks` don't already hide. */
export const pendingBoxes = (found: Rect[], blocks: Rect[], minPad: number, imgW: number, imgH: number): Rect[] =>
  mergeRects(found)
    .map((r) => padRect(r, minPad, imgW, imgH))
    .filter((r) => !isCovered(r, blocks));
