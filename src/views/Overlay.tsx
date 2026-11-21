import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

type Rect = { x: number; y: number; width: number; height: number };

const params = new URLSearchParams(window.location.search);
const monitorId = params.get("monitor") ?? "";
const imgW = Number(params.get("w"));
const imgH = Number(params.get("h"));
const focus = params.get("focus") === "true";

/** Drags shorter than this (CSS px) in both directions count as a click. */
const MIN_DRAG = 3;

function normalise(r: Rect): Rect {
  return {
    x: Math.min(r.x, r.x + r.width),
    y: Math.min(r.y, r.y + r.height),
    width: Math.abs(r.width),
    height: Math.abs(r.height),
  };
}

const cancel = () => invoke("overlay_cancel");

export default function Overlay() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [sel, setSel] = useState<Rect | null>(null);
  const dragging = useRef(false);
  const done = useRef(false);

  // Paint the frozen frame, then ask Rust to show the window.
  useEffect(() => {
    let stale = false;
    (async () => {
      try {
        const res = await fetch(convertFileSrc(monitorId, "shot"));
        if (!res.ok) throw new Error(`frame fetch failed: ${res.status}`);
        const buf = await res.arrayBuffer();
        if (stale) return;
        const canvas = canvasRef.current!;
        canvas.width = imgW;
        canvas.height = imgH;
        const data = new ImageData(new Uint8ClampedArray(buf), imgW, imgH);
        canvas.getContext("2d")!.putImageData(data, 0, 0);
      } catch (e) {
        console.error(e);
      }
      if (!stale) await invoke("overlay_ready", { focus });
    })();
    return () => {
      stale = true;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return cancel();
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragging.current = true;
    setSel({ x: e.clientX, y: e.clientY, width: 0, height: 0 });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    setSel((s) => s && { ...s, width: e.clientX - s.x, height: e.clientY - s.y });
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!dragging.current || !sel) return;
    dragging.current = false;
    const rect = normalise({ ...sel, width: e.clientX - sel.x, height: e.clientY - sel.y });
    if (rect.width < MIN_DRAG && rect.height < MIN_DRAG) {
      setSel(null);
      return;
    }
    if (done.current) return;
    done.current = true;
    invoke("overlay_commit", {
      selection: { rect, cssWidth: window.innerWidth, cssHeight: window.innerHeight },
    }).catch((err) => {
      console.error(err);
      cancel();
    });
  };

  const r = sel && normalise(sel);
  const scale = imgW / window.innerWidth;

  return (
    <div
      className="overlay"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={canvasRef} className="overlay-frame" />
      {r ? (
        <div
          className="overlay-selection"
          style={{ left: r.x, top: r.y, width: r.width, height: r.height }}
        >
          <span className="overlay-size">
            {Math.round(r.width * scale)} × {Math.round(r.height * scale)}
          </span>
        </div>
      ) : (
        <div className="overlay-dim" />
      )}
    </div>
  );
}
