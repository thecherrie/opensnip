// The real model on made-up lines. These record how it behaves today, misses
// and false matches included, so a change in model or matching shows up here.

import { beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error the project doesn't install Node's types
import { readFileSync } from "node:fs";
import { union, type OcrLine } from "../editor/redact";
import { detectPii } from "./detect";
import { createModel } from "./model";

const read = (name: string) => readFileSync(new URL(`../../public/models/rampart/${name}`, import.meta.url));
const json = (name: string) => JSON.parse(read(name).toString());

const mkLine = (text: string): OcrLine => {
  const words = [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], x: m.index * 10, y: 0, w: m[0].length * 10, h: 10 }));
  return { text, ...union(words), words };
};

let model: Awaited<ReturnType<typeof createModel>>;
beforeAll(async () => {
  model = await createModel({
    tokenizer: json("tokenizer.json"),
    tokenizerConfig: json("tokenizer_config.json"),
    config: json("config.json"),
    model: read("model_q4.onnx"),
  });
});

const detect = async (text: string) =>
  (await detectPii([mkLine(text)], model.tokenizer, model.run, model.maxTokens)).map((f) => f.text);

describe("names", () => {
  it.each([
    ["Hi Priya Raman, your order ships to Denver tomorrow.", "Priya Raman,"],
    ["Can you ask Marcus Bell about the invoice?", "Marcus Bell"],
    ["Priya Raman", "Priya Raman"],
    ["Full name: Marcus Bell", "Marcus Bell"],
    ["Assignee  Wei Zhang", "Wei Zhang"],
    ["Customer: Fatima Al-Sayed", "Fatima Al-Sayed"],
    ["john smith", "john smith"],
    ["Kenji Watanabe", "Kenji Watanabe"],
    ["Owner: Park Ji-woo", "Park Ji-woo"],
    ["Rahul Sharma commented 2h ago", "Rahul Sharma"],
    ["From: Omar Haddad", "Omar Haddad"],
    ["Dmitri Volkov", "Dmitri Volkov"],
    ["Reviewer  Chen Xiaoming", "Chen Xiaoming"],
    ["Chinwe Okafor joined the channel", "Chinwe Okafor"],
    ["maria garcia  10:42 AM", "maria garcia"],
    ["Assigned to Aaliyah Johnson", "Aaliyah Johnson"],
  ])("covers the name in %j", async (line, name) => {
    expect(await detect(line)).toEqual([name]);
  });
});

describe("other lines", () => {
  it("covers the street but leaves city, state and ZIP", async () => {
    expect(await detect("742 Evergreen Terrace, Springfield, IL 62704")).toEqual(["742 Evergreen Terrace,"]);
  });

  it.each([
    ["Assigned to Marcus Bell 3", ["Marcus Bell"]],
    ["Priya Raman 3", ["Priya Raman"]],
    ["Inbox 42", []],
  ])("leaves the lone number in %j", async (line, covered) => {
    expect(await detect(line)).toEqual(covered);
  });

  it("misses a date of birth", async () => {
    expect(await detect("Date of birth: 03/14/1988")).toEqual([]);
  });

  it("has one known false match", async () => {
    expect(await detect("File Edit View Window Help")).toEqual(["Edit"]);
  });

  it.each([
    "Save Changes", "Visual Studio Code", "Pull Request Settings", "Mark As Read", "New Pull Request",
    "Google Chrome", "Dark Mode  Auto Save", "Search or jump to...", "Main Branch Protection",
  ])("leaves %j alone", async (line) => {
    expect(await detect(line)).toEqual([]);
  });
});

describe("matching", () => {
  it("tokenizing word by word gives the same pieces as the whole line", () => {
    for (const line of ["Customer: Fatima Al-Sayed (admin), José O'Brien", "search or jump to... 10:42 AM  user@x.io"]) {
      const whole = model.tokenizer.encode(line, { add_special_tokens: false }).ids;
      const byWord = line.split(/\s+/).flatMap((w) => model.tokenizer.encode(w, { add_special_tokens: false }).ids);
      expect(byWord).toEqual(whole);
    }
  });

  it("finds a name past the model's size limit", async () => {
    const line = `${"open the file and save it ".repeat(120)}Assigned to Aaliyah Johnson`;
    expect(model.tokenizer.encode(line).ids.length).toBeGreaterThan(model.maxTokens);
    expect(await detect(line)).toContain("Aaliyah Johnson");
  });
});
