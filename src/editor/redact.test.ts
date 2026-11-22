import { describe, expect, it } from "vitest";
import { isCovered, linesIn, padRect, union, wordAt, wordsIn, type OcrLine } from "./redact";

const line = (y: number, words: [string, number, number][]): OcrLine => {
  const ws = words.map(([text, x, w]) => ({ text, x, y, w, h: 10 }));
  return { text: words.map((w) => w[0]).join(" "), ...union(ws), words: ws };
};

const lines = [
  line(0, [["hello", 0, 50], ["world", 60, 50]]),
  line(20, [["jane@example.com", 0, 160]]),
];

describe("wordAt", () => {
  it("finds the word under the point", () => {
    expect(wordAt(lines, 70, 5)?.word.text).toBe("world");
    expect(wordAt(lines, 10, 25)?.word.text).toBe("jane@example.com");
  });

  it("misses the gap between words unless within tolerance", () => {
    expect(wordAt(lines, 55, 5)).toBeNull();
    expect(wordAt(lines, 55, 5, 6)?.word.text).toMatch(/hello|world/);
  });

  it("returns null off any text", () => {
    expect(wordAt(lines, 500, 500)).toBeNull();
  });
});

describe("wordsIn", () => {
  it("merges the touched words of each line into one box", () => {
    expect(wordsIn(lines, { x: 40, y: 0, w: 30, h: 30 })).toEqual([
      { x: 0, y: 0, w: 110, h: 10 },
      { x: 0, y: 20, w: 160, h: 10 },
    ]);
  });

  it("only covers the words the area touches", () => {
    expect(wordsIn(lines, { x: 65, y: 2, w: 5, h: 2 })).toEqual([{ x: 60, y: 0, w: 50, h: 10 }]);
  });

  it("is empty when the area holds no text", () => {
    expect(wordsIn(lines, { x: 300, y: 300, w: 10, h: 10 })).toEqual([]);
  });
});

describe("padRect", () => {
  it("pads by at least the minimum and clamps to the image", () => {
    expect(padRect({ x: 1, y: 10, w: 20, h: 10 }, 4, 100, 100)).toEqual({ x: 0, y: 6, w: 25, h: 18 });
  });

  it("pads tall text proportionally", () => {
    expect(padRect({ x: 50, y: 50, w: 10, h: 40 }, 2, 200, 200)).toEqual({ x: 44, y: 44, w: 22, h: 52 });
  });
});

describe("isCovered", () => {
  it("detects a box already inside a block", () => {
    expect(isCovered({ x: 10, y: 10, w: 5, h: 5 }, [{ x: 9, y: 9, w: 10, h: 10 }])).toBe(true);
    expect(isCovered({ x: 10, y: 10, w: 5, h: 5 }, [{ x: 12, y: 9, w: 10, h: 10 }])).toBe(false);
  });
});

describe("linesIn", () => {
  it("returns whole lines the area touches", () => {
    expect(linesIn(lines, { x: 65, y: 2, w: 5, h: 2 })).toEqual([lines[0]]);
  });
});
