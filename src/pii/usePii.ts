import { useEffect, useRef, useState } from "react";
import type { OcrLine } from "../editor/redact";
import type { PiiFinding } from "./detect";
import type { PiiResponse } from "./worker";

/** "waiting" until there is text to check. */
export type Pii = { state: "waiting" | "running" | "done" | "error"; findings: PiiFinding[] };

/**
 * Checks `lines` for names and street addresses in a worker. Pass null until
 * the text is known. `onFound` runs if anything turns up.
 */
export function usePii(lines: OcrLine[] | null, onFound: () => void): Pii {
  const [result, setResult] = useState<{ lines: OcrLine[]; pii: Pii } | null>(null);
  const found = useRef(onFound);
  useEffect(() => {
    found.current = onFound;
  });

  useEffect(() => {
    if (!lines?.length) return;
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const finish = (pii: Pii) => {
      setResult({ lines, pii });
      worker.terminate(); // one check per screenshot; free the model's memory
    };
    const fail = (reason: string) => {
      console.warn("name detection failed:", reason);
      finish({ state: "error", findings: [] });
    };
    worker.onerror = (e) => fail(e.message);
    worker.onmessage = ({ data }: MessageEvent<PiiResponse>) => {
      if ("error" in data) return fail(data.error);
      finish({ state: "done", findings: data.findings });
      if (data.findings.length) found.current();
    };
    worker.postMessage({ id: 1, lines });
    return () => worker.terminate();
  }, [lines]);

  if (!lines) return { state: "waiting", findings: [] };
  if (!lines.length) return { state: "done", findings: [] };
  return result?.lines === lines ? result.pii : { state: "running", findings: [] };
}
