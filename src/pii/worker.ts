// Runs PII detection off the UI thread. Everything is loaded from the app's own
// files; the code sends screenshot text nowhere.

import type { OcrLine } from "../editor/redact";
import { detectPii, type PiiFinding } from "./detect";
import { createModel } from "./model";

export type PiiRequest = { id: number; lines: OcrLine[] };
export type PiiResponse = { id: number; findings: PiiFinding[] } | { id: number; error: string };

const BASE = "/models/rampart/";

async function fetchOk(name: string): Promise<Response> {
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`couldn't load ${name} (${res.status})`);
  return res;
}

async function load() {
  const [tokenizer, tokenizerConfig, config, model] = await Promise.all([
    fetchOk("tokenizer.json").then((r) => r.json()),
    fetchOk("tokenizer_config.json").then((r) => r.json()),
    fetchOk("config.json").then((r) => r.json()),
    fetchOk("model_q4.onnx").then((r) => r.arrayBuffer()),
  ]);
  return createModel({ tokenizer, tokenizerConfig, config, model });
}

let model: ReturnType<typeof load> | null = null;

self.onmessage = async ({ data }: MessageEvent<PiiRequest>) => {
  let reply: PiiResponse;
  try {
    const { tokenizer, run, maxTokens } = await (model ??= load());
    reply = { id: data.id, findings: await detectPii(data.lines, tokenizer, run, maxTokens) };
  } catch (e) {
    reply = { id: data.id, error: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(reply);
};
