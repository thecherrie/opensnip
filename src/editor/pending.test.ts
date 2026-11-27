import { describe, expect, it } from "vitest";
import { mergeRects, pendingBoxes } from "./pending";

const box = (x: number, w: number, y = 0) => ({ x, y, w, h: 10 });

describe("mergeRects", () => {
  it("counts the same spot once, covering both boxes", () => {
    expect(mergeRects([box(0, 100), box(0, 100)])).toEqual([box(0, 100)]);
    expect(mergeRects([box(0, 100), box(60, 60)])).toEqual([box(0, 120)]);
    expect(mergeRects([box(20, 30), box(0, 100)])).toEqual([box(0, 100)]);
  });

  it("keeps separate spots apart", () => {
    expect(mergeRects([box(0, 50), box(60, 50), box(0, 50, 20)])).toHaveLength(3);
    // A sliver of overlap, as between neighbouring boxes.
    expect(mergeRects([box(0, 50), box(48, 50)])).toHaveLength(2);
  });

  it("joins boxes that a later one bridges", () => {
    expect(mergeRects([box(0, 40), box(60, 40), box(10, 80)])).toEqual([box(0, 100)]);
  });
});

describe("pendingBoxes", () => {
  it("drops what is already hidden, and keeps what grew past a block", () => {
    const [block] = pendingBoxes([box(100, 50)], [], 2, 1000, 1000);
    expect(pendingBoxes([box(100, 50)], [block], 2, 1000, 1000)).toEqual([]);
    expect(pendingBoxes([box(100, 50), box(110, 70)], [block], 2, 1000, 1000)).toHaveLength(1);
  });
});
