// Turns the PII model's per-piece labels into boxes over OCR words. Pure: the
// tokenizer and the model are passed in.
//
// The model reads "pieces" (a word can be several), and its output says nothing
// about where they sat in the text. So each OCR word is tokenized on its own,
// remembering which word every piece came from. If any piece of a word is
// flagged, the whole word is covered.

import { union, type OcrLine, type Rect } from "../editor/redact";

export type PiiCategory = "name" | "street address";

export type PiiFinding = {
  rect: Rect;
  category: PiiCategory;
  /** The covered words. */
  text: string;
};

/**
 * Model labels that get covered. Emails, phone numbers and IDs are left to the
 * rules in `editor/sensitive.ts`. City, state and ZIP stay visible.
 */
const CATEGORY: Record<string, PiiCategory> = {
  GIVEN_NAME: "name",
  SURNAME: "name",
  BUILDING_NUMBER: "street address",
  STREET_NAME: "street address",
  SECONDARY_ADDRESS: "street address",
};

/** "B-SURNAME" -> "name"; "O" and labels we ignore -> undefined. */
export const categoryOf = (label: string): PiiCategory | undefined => CATEGORY[label.slice(2)];

const BUILDING = "BUILDING_NUMBER";
const STREET = "STREET_NAME";

/**
 * The model also calls stray numbers ("Inbox 42") building numbers, so those
 * count only with a street name right before or after them on the same line.
 * `kinds` holds each word's label without its "B-" or "I-".
 */
function dropLoneBuildingNumbers(kinds: (string | undefined)[]): (string | undefined)[] {
  const out = [...kinds];
  for (let i = 0; i < kinds.length; ) {
    let end = i + 1;
    if (kinds[i] === BUILDING) {
      while (kinds[end] === BUILDING) end++;
      if (kinds[i - 1] !== STREET && kinds[end] !== STREET) out.fill(undefined, i, end);
    }
    i = end;
  }
  return out;
}

export type Tokenizer = {
  encode(text: string, options?: { add_special_tokens?: boolean }): { ids: number[] };
};

/** Takes token ids, markers included, and returns one label per id. */
export type LabelModel = (ids: number[]) => Promise<string[]>;

/** Pieces shared by neighbouring windows, so neither cut loses its context. */
export const OVERLAP = 32;

/**
 * The kind of covered label on each word of one line (undefined: leave it). A
 * word counts as a building number only if no piece says anything else.
 */
async function wordKinds(
  words: string[],
  tokenizer: Tokenizer,
  model: LabelModel,
  maxTokens: number,
): Promise<(string | undefined)[]> {
  const pieces = words.flatMap((w, word) =>
    tokenizer.encode(w, { add_special_tokens: false }).ids.map((id) => ({ id, word })),
  );
  const out = new Array<string | undefined>(words.length);
  if (!pieces.length) return out;

  // The [CLS] and [SEP] markers the model expects around every input.
  const [cls, sep] = tokenizer.encode("").ids;
  const size = maxTokens - 2;

  // A line too long for the model is read in overlapping windows, so that no
  // part of it goes unchecked. A word flagged in either window stays flagged.
  for (let start = 0; ; start += size - OVERLAP) {
    const window = pieces.slice(start, start + size);
    const labels = await model([cls, ...window.map((p) => p.id), sep]);
    window.forEach((p, i) => {
      const label = labels[i + 1];
      if (categoryOf(label) && (out[p.word] === undefined || out[p.word] === BUILDING)) {
        out[p.word] = label.slice(2);
      }
    });
    if (start + size >= pieces.length) return out;
  }
}

/**
 * Names and street addresses in `lines`. Neighbouring words of one category
 * share a box.
 */
export async function detectPii(
  lines: OcrLine[],
  tokenizer: Tokenizer,
  model: LabelModel,
  maxTokens: number,
): Promise<PiiFinding[]> {
  const out: PiiFinding[] = [];
  for (const { words } of lines) {
    const kinds = await wordKinds(words.map((w) => w.text), tokenizer, model, maxTokens);
    const categories = dropLoneBuildingNumbers(kinds).map((k) => k && CATEGORY[k]);
    for (let i = 0; i < words.length; ) {
      const category = categories[i];
      let end = i + 1;
      if (category) {
        while (end < words.length && categories[end] === category) end++;
        const run = words.slice(i, end);
        out.push({ rect: union(run), category, text: run.map((w) => w.text).join(" ") });
      }
      i = end;
    }
  }
  return out;
}
