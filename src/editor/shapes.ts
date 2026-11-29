// Annotation model for the editor. All coordinates are image pixels, so the
// drawing is independent of how large the window shows it.

export type Tool = "select" | "arrow" | "line" | "rect" | "ellipse" | "text" | "redact";
/** Tools that make a shape by dragging; text is typed instead. */
export type DrawTool = Exclude<Tool, "select" | "text">;

type Base = { id: string; color: string; width: number };
/** `redact` is an opaque block filled with `color`, drawn beneath annotations. */
export type BoxShape = Base & { kind: "rect" | "ellipse" | "redact"; x: number; y: number; w: number; h: number };
export type LineShape = Base & { kind: "arrow" | "line"; points: [number, number, number, number] };
/** `x`, `y` is the top left corner; `width` sets the font size. */
export type TextShape = Base & { kind: "text"; x: number; y: number; text: string };
export type Shape = BoxShape | LineShape | TextShape;

export type Point = { x: number; y: number };

export const TEXT_LINE_HEIGHT = 1.2;
/** Font size in image px for a stroke width: 14, 20 and 29 pt for the three sizes. */
export const fontSizeFor = (width: number, pxPerPoint: number) => 8 * pxPerPoint + width * 3;

const isBoxKind = (k: Shape["kind"]): k is BoxShape["kind"] => k === "rect" || k === "ellipse" || k === "redact";
export const isBox = (s: Shape): s is BoxShape => isBoxKind(s.kind);

/** Snap the drag vector to 45° steps (lines) or a square (boxes). */
export function constrain(kind: DrawTool, a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (isBoxKind(kind)) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: a.x + Math.sign(dx || 1) * side, y: a.y + Math.sign(dy || 1) * side };
  }
  const len = Math.hypot(dx, dy);
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: a.x + Math.cos(angle) * len, y: a.y + Math.sin(angle) * len };
}

/** Build the shape for a drag from `a` to `b`. */
export function shapeFromDrag(
  kind: DrawTool,
  a: Point,
  b: Point,
  style: { id: string; color: string; width: number },
): Shape {
  if (isBoxKind(kind)) {
    return {
      ...style,
      kind,
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(b.x - a.x),
      h: Math.abs(b.y - a.y),
    };
  }
  return { ...style, kind, points: [a.x, a.y, b.x, b.y] };
}

/** True when a shape is too small to be anything but a stray click. */
export function isDegenerate(s: Shape, minSize: number): boolean {
  if (s.kind === "text") return !s.text.trim();
  if (isBox(s)) return s.w < minSize && s.h < minSize;
  const [x1, y1, x2, y2] = s.points;
  return Math.hypot(x2 - x1, y2 - y1) < minSize;
}

export function translate(s: Shape, dx: number, dy: number): Shape {
  if (isBox(s) || s.kind === "text") return { ...s, x: s.x + dx, y: s.y + dy };
  const [x1, y1, x2, y2] = s.points;
  return { ...s, points: [x1 + dx, y1 + dy, x2 + dx, y2 + dy] };
}

// Undo history -------------------------------------------------------------

export type History = { past: Shape[][]; present: Shape[]; future: Shape[][] };
export type HistoryAction =
  | { type: "commit"; shapes: Shape[] }
  | { type: "undo" }
  | { type: "redo" };

const HISTORY_LIMIT = 200;

export const emptyHistory: History = { past: [], present: [], future: [] };

export function historyReducer(h: History, a: HistoryAction): History {
  switch (a.type) {
    case "commit":
      if (a.shapes === h.present) return h;
      return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: a.shapes, future: [] };
    case "undo":
      if (!h.past.length) return h;
      return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] };
    case "redo":
      if (!h.future.length) return h;
      return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
  }
}
