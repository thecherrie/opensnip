// Learning script: the model steps from src/pii/model.ts, printing each one.
// The app tokenizes one OCR word at a time; this takes the whole line.
// It runs in Node, so it reads files from disk instead of using fetch.
//
// Usage: node scripts/pii-trace.mjs "Assigned to Daniel Okoro"

import { readFileSync } from "node:fs";
import { Tokenizer } from "@huggingface/tokenizers";
import * as ort from "onnxruntime-web/wasm";

const text = process.argv[2] ?? "Assigned to Daniel Okoro";
const dir = new URL("../public/models/rampart/", import.meta.url);
const read = (name) => readFileSync(new URL(name, dir));
const json = (name) => JSON.parse(read(name));

// Load the three things the model needs.
ort.env.wasm.numThreads = 1;
const tokenizer = new Tokenizer(json("tokenizer.json"), json("tokenizer_config.json"));
const labels = json("config.json").id2label; // number -> label name
const session = await ort.InferenceSession.create(new Uint8Array(read("model_q4.onnx")));

console.log(`\n1. TEXT IN\n   ${JSON.stringify(text)}`);

// The model can't read letters. The tokenizer cuts the text into pieces from a
// fixed vocabulary and swaps each piece for its number.
const { ids, tokens } = tokenizer.encode(text);
console.log("\n2. TOKENIZER: text -> pieces -> numbers");
tokens.forEach((t, i) => console.log(`   ${t.padEnd(14)} ${ids[i]}`));

// The model takes lists of whole numbers of the same length.
const tensor = (values) => new ort.Tensor("int64", BigInt64Array.from(values), [1, ids.length]);
const all = {
  input_ids: tensor(ids.map(BigInt)), // which pieces
  attention_mask: tensor(ids.map(() => 1n)), // 1 = pay attention to this one
  token_type_ids: tensor(ids.map(() => 0n)), // all 0: there's only one text
};
const feeds = Object.fromEntries(session.inputNames.map((n) => [n, all[n]]));

// Run the model.
const { logits } = await session.run(feeds);
const n = logits.dims[2];
console.log(`\n3. MODEL OUTPUT\n   shape [${logits.dims}] = 1 line, ${ids.length} pieces, ${n} possible labels each`);

// Each piece gets one raw score per label. Softmax turns the scores into
// shares that add up to 1. The biggest share wins.
console.log("\n4. TOP 3 LABELS FOR EACH PIECE   (O means: not personal information)");
tokens.forEach((token, i) => {
  if (i === 0 || i === tokens.length - 1) return; // [CLS] and [SEP] are markers
  const row = Array.from(logits.data.subarray(i * n, (i + 1) * n));
  const total = row.reduce((sum, v) => sum + Math.exp(v), 0);
  const top = row
    .map((v, j) => [labels[j], Math.exp(v) / total])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  console.log(`   ${token.padEnd(14)} ${top.map(([l, p]) => `${l} ${p.toFixed(2)}`).join("   ")}`);
});
console.log();
