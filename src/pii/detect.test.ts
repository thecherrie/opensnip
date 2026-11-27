import { describe, expect, it } from "vitest";
import { union, type OcrLine } from "../editor/redact";
import { categoryOf, detectPii, OVERLAP, type LabelModel, type Tokenizer } from "./detect";

/** One OCR line of 10px-wide characters, words split on whitespace. */
const mkLine = (text: string, y = 0): OcrLine => {
  const words: OcrLine["words"] = [];
  for (const m of text.matchAll(/\S+/g)) {
    words.push({ text: m[0], x: m.index * 10, y, w: m[0].length * 10, h: 10 });
  }
  return { text, ...union(words), words };
};

const CLS = 1;
const SEP = 2;

/**
 * A stand-in tokenizer and model. A word splits into pieces at "|", and each
 * piece is its own label: "x|B-SURNAME" is an unflagged piece then a surname.
 */
function fake() {
  const vocab = ["", "[CLS]", "[SEP]"];
  const inputs: string[][] = [];
  const tokenizer: Tokenizer = {
    encode(text, options) {
      const ids = text.split("|").filter(Boolean).map((p) => vocab.push(p) - 1);
      return { ids: options?.add_special_tokens === false ? ids : [CLS, ...ids, SEP] };
    },
  };
  const model: LabelModel = async (ids) => {
    inputs.push(ids.map((i) => vocab[i]));
    return ids.map((i) => (vocab[i].startsWith("B-") ? vocab[i] : "O"));
  };
  return { tokenizer, model, inputs };
}

const detect = (text: string, maxTokens = 512) => {
  const { tokenizer, model } = fake();
  return detectPii([mkLine(text)], tokenizer, model, maxTokens);
};

describe("categoryOf", () => {
  it("keeps names and street parts, and ignores the rest", () => {
    expect(categoryOf("B-GIVEN_NAME")).toBe("name");
    expect(categoryOf("I-SURNAME")).toBe("name");
    expect(categoryOf("B-STREET_NAME")).toBe("street address");
    for (const label of ["O", "B-CITY", "B-STATE", "B-ZIP_CODE", "B-EMAIL"]) {
      expect(categoryOf(label)).toBeUndefined();
    }
  });
});

describe("detectPii", () => {
  it("covers a whole word when only one later piece is flagged", async () => {
    const found = await detect("hi oka|B-SURNAME|for bye");
    expect(found).toHaveLength(1);
    expect(found[0].rect).toEqual({ x: 30, y: 0, w: 170, h: 10 });
  });

  it("joins neighbouring words of one category only", async () => {
    const found = await detect("B-GIVEN_NAME B-SURNAME B-STREET_NAME x B-SURNAME");
    expect(found.map((f) => f.category)).toEqual(["name", "street address", "name"]);
    expect(found[0].text).toBe("B-GIVEN_NAME B-SURNAME");
  });

  it("covers a building number only right beside a street name", async () => {
    const texts = async (line: string) => (await detect(line)).map((f) => f.text);
    const n = "B-BUILDING_NUMBER";
    const st = "B-STREET_NAME";
    expect(await texts(`${n} ${st}`)).toEqual([`${n} ${st}`]);
    expect(await texts(`${st} ${n}`)).toEqual([`${st} ${n}`]);
    expect(await texts(`${n} ${n} ${st}`)).toEqual([`${n} ${n} ${st}`]);
    expect(await texts(n)).toEqual([]);
    expect(await texts(`B-SURNAME ${n}`)).toEqual(["B-SURNAME"]);
    expect(await texts(`${n} x ${st}`)).toEqual([st]);
  });

  it("keeps a word with a building-number piece and any other flagged piece", async () => {
    const found = await detect("B-BUILDING_NUMBER|B-SURNAME");
    expect(found.map((f) => f.category)).toEqual(["name"]);
  });

  it("never joins words across lines", async () => {
    const { tokenizer, model } = fake();
    const lines = [mkLine("B-SURNAME", 0), mkLine("B-SURNAME", 20)];
    const found = await detectPii(lines, tokenizer, model, 512);
    expect(found.map((f) => f.rect.y)).toEqual([0, 20]);
  });

  it("doesn't run the model on empty input", async () => {
    const { tokenizer, model, inputs } = fake();
    expect(await detectPii([{ text: "", x: 0, y: 0, w: 0, h: 0, words: [] }], tokenizer, model, 512)).toEqual([]);
    expect(inputs).toEqual([]);
  });

  it("reads every piece of a long line, in windows within the limit", async () => {
    const maxTokens = OVERLAP + 12;
    const words = Array.from({ length: 200 }, (_, i) => `w${i}`);
    const { tokenizer, model, inputs } = fake();
    await detectPii([mkLine(words.join(" "))], tokenizer, model, maxTokens);

    expect(inputs.length).toBeGreaterThan(1);
    for (const input of inputs) {
      expect(input.length).toBeLessThanOrEqual(maxTokens);
      expect([input[0], input[input.length - 1]]).toEqual(["[CLS]", "[SEP]"]);
    }
    expect(new Set(inputs.flatMap((i) => i.slice(1, -1)))).toEqual(new Set(words));
  });

  it("finds something at the very end of a long line", async () => {
    const found = await detect(`${"x ".repeat(300)}B-SURNAME`, OVERLAP + 12);
    expect(found.map((f) => f.text)).toEqual(["B-SURNAME"]);
  });
});
