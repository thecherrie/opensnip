import { describe, expect, it } from "vitest";
import {
  constrain,
  emptyHistory,
  historyReducer,
  isDegenerate,
  shapeFromDrag,
  translate,
  type Shape,
} from "./shapes";

const style = { id: "s1", color: "#f00", width: 4 };

describe("shapeFromDrag", () => {
  it("normalises a box dragged up and to the left", () => {
    expect(shapeFromDrag("rect", { x: 50, y: 40 }, { x: 10, y: 0 }, style)).toMatchObject({
      kind: "rect", x: 10, y: 0, w: 40, h: 40,
    });
  });

  it("keeps arrow direction from start to end", () => {
    const s = shapeFromDrag("arrow", { x: 50, y: 40 }, { x: 10, y: 0 }, style);
    expect(s).toMatchObject({ kind: "arrow", points: [50, 40, 10, 0] });
  });
});

describe("constrain", () => {
  it("makes boxes square in the drag direction", () => {
    expect(constrain("rect", { x: 0, y: 0 }, { x: -30, y: 10 })).toEqual({ x: -30, y: 30 });
  });

  it("snaps lines to 45 degrees, keeping length", () => {
    const p = constrain("line", { x: 0, y: 0 }, { x: 100, y: 10 });
    expect(p.x).toBeCloseTo(Math.hypot(100, 10));
    expect(p.y).toBeCloseTo(0);
    const d = constrain("arrow", { x: 0, y: 0 }, { x: 50, y: 45 });
    expect(d.x).toBeCloseTo(d.y);
  });
});

describe("isDegenerate", () => {
  it("rejects clicks but keeps thin shapes", () => {
    expect(isDegenerate(shapeFromDrag("rect", { x: 0, y: 0 }, { x: 2, y: 1 }, style), 4)).toBe(true);
    expect(isDegenerate(shapeFromDrag("rect", { x: 0, y: 0 }, { x: 80, y: 1 }, style), 4)).toBe(false);
    expect(isDegenerate(shapeFromDrag("arrow", { x: 0, y: 0 }, { x: 3, y: 0 }, style), 4)).toBe(true);
  });
});

describe("translate", () => {
  it("moves both kinds", () => {
    const box = shapeFromDrag("ellipse", { x: 0, y: 0 }, { x: 10, y: 10 }, style);
    expect(translate(box, 5, -5)).toMatchObject({ x: 5, y: -5, w: 10, h: 10 });
    const line = shapeFromDrag("line", { x: 0, y: 0 }, { x: 10, y: 10 }, style);
    expect(translate(line, 1, 2)).toMatchObject({ points: [1, 2, 11, 12] });
  });
});

describe("historyReducer", () => {
  const a: Shape[] = [shapeFromDrag("rect", { x: 0, y: 0 }, { x: 9, y: 9 }, style)];
  const b: Shape[] = [...a, shapeFromDrag("line", { x: 0, y: 0 }, { x: 9, y: 9 }, { ...style, id: "s2" })];

  it("undoes and redoes commits", () => {
    let h = historyReducer(emptyHistory, { type: "commit", shapes: a });
    h = historyReducer(h, { type: "commit", shapes: b });
    h = historyReducer(h, { type: "undo" });
    expect(h.present).toBe(a);
    h = historyReducer(h, { type: "redo" });
    expect(h.present).toBe(b);
  });

  it("drops the redo stack on a new commit and ignores no-ops", () => {
    let h = historyReducer(emptyHistory, { type: "commit", shapes: a });
    h = historyReducer(h, { type: "undo" });
    h = historyReducer(h, { type: "commit", shapes: b });
    expect(h.future).toEqual([]);
    expect(historyReducer(h, { type: "commit", shapes: h.present })).toBe(h);
    expect(historyReducer(emptyHistory, { type: "undo" })).toBe(emptyHistory);
  });
});
