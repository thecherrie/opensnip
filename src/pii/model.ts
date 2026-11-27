// Runs Rampart with ONNX Runtime. The caller loads the files, so the same code
// serves the app's worker and the tests.

import { Tokenizer } from "@huggingface/tokenizers";
// The "wasm" entry is the CPU-only build, the smallest runtime.
import * as ort from "onnxruntime-web/wasm";
import type { LabelModel } from "./detect";

// Threads need cross-origin isolation, which the app's pages don't have.
ort.env.wasm.numThreads = 1;

export type ModelFiles = {
  tokenizer: object;
  tokenizerConfig: object;
  config: { id2label: Record<string, string>; max_position_embeddings: number };
  model: ArrayBuffer | Uint8Array;
};

export async function createModel({ tokenizer, tokenizerConfig, config, model }: ModelFiles) {
  const session = await ort.InferenceSession.create(new Uint8Array(model));

  const run: LabelModel = async (ids) => {
    const tensor = (values: bigint[]) => new ort.Tensor("int64", BigInt64Array.from(values), [1, ids.length]);
    const all: Record<string, ort.Tensor> = {
      input_ids: tensor(ids.map(BigInt)),
      attention_mask: tensor(ids.map(() => 1n)),
      token_type_ids: tensor(ids.map(() => 0n)),
    };
    const feeds = Object.fromEntries(session.inputNames.map((n) => [n, all[n]]));
    const { logits } = await session.run(feeds);
    const data = logits.data as Float32Array;
    const n = logits.dims[2];

    // The highest score wins. Low-confidence flags count too: for redaction,
    // covering too much is the safer mistake.
    return ids.map((_, i) => {
      const row = data.subarray(i * n, (i + 1) * n);
      let best = 0;
      for (let j = 1; j < n; j++) if (row[j] > row[best]) best = j;
      return config.id2label[best];
    });
  };

  return {
    tokenizer: new Tokenizer(tokenizer, tokenizerConfig),
    run,
    maxTokens: config.max_position_embeddings,
  };
}
