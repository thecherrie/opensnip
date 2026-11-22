import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { Arrow, Circle, Ellipse, Image as KImage, Layer, Line, Rect, Stage, Transformer } from "react-konva";
import type Konva from "konva";
import {
  constrain,
  emptyHistory,
  historyReducer,
  isBox,
  isDegenerate,
  shapeFromDrag,
  translate,
  type DrawTool,
  type LineShape,
  type Point,
  type Shape,
  type Tool,
} from "../editor/shapes";
import { Toolbar, COLORS, SIZES } from "../editor/Toolbar";

const params = new URLSearchParams(window.location.search);
const frameId = params.get("id") ?? "";
const imgW = Number(params.get("w"));
const imgH = Number(params.get("h"));
/** Image pixels per point: 2 on a Retina capture. */
const dpr = Number(params.get("scale")) || 1;

/** Breathing room around the image, in CSS px (matches EDITOR_CHROME_W / 2). */
const PAD = 24;
/** Drags shorter than this many screen px are treated as clicks. */
const MIN_DRAG_PX = 4;

const isMac = navigator.userAgent.includes("Mac");
let nextId = 0;
const newId = () => `s${++nextId}`;

type Drag = { tool: DrawTool; start: Point };

export default function Editor() {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const uiLayerRef = useRef<Konva.Layer>(null);
  const trRef = useRef<Konva.Transformer>(null);

  const [base, setBase] = useState<HTMLCanvasElement | null>(null);
  const [scale, setScale] = useState(0);
  const [tool, setTool] = useState<Tool>("arrow");
  const [color, setColor] = useState<string>(COLORS[0].value);
  const [size, setSize] = useState(1);
  const [history, dispatch] = useReducer(historyReducer, emptyHistory);
  const shapes = history.present;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Shape | null>(null);
  /** Live endpoint positions while a line/arrow handle is dragged. */
  const [override, setOverride] = useState<{ id: string; points: LineShape["points"] } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const readySent = useRef(false);

  const strokeWidth = SIZES[size].points * dpr;
  const selected = shapes.find((s) => s.id === selectedId) ?? null;

  // Load the captured frame into an offscreen canvas.
  useEffect(() => {
    let stale = false;
    (async () => {
      try {
        const res = await fetch(convertFileSrc(frameId, "shot"));
        if (!res.ok) throw new Error(`frame fetch failed: ${res.status}`);
        const buf = await res.arrayBuffer();
        if (stale) return;
        const c = document.createElement("canvas");
        c.width = imgW;
        c.height = imgH;
        c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(buf), imgW, imgH), 0, 0);
        setBase(c);
      } catch (e) {
        console.error(e);
        setStatus("Couldn't load the screenshot");
      }
    })();
    return () => {
      stale = true;
    };
  }, []);

  // Fit the image to the window (never larger than 1:1 in points).
  useLayoutEffect(() => {
    const el = containerRef.current!;
    const fit = () => {
      const w = el.clientWidth - PAD * 2;
      const h = el.clientHeight - PAD * 2;
      setScale(Math.max(0.01, Math.min(w / imgW, h / imgH, 1 / dpr)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Show the window once the frame is on screen.
  useEffect(() => {
    if (!base || !scale || readySent.current) return;
    readySent.current = true;
    requestAnimationFrame(() => invoke("editor_ready").catch(console.error));
  }, [base, scale]);

  // Attach the resize handles to the selected box.
  useEffect(() => {
    const tr = trRef.current;
    if (!tr) return;
    const node = selected && isBox(selected) ? stageRef.current?.findOne(`#${selected.id}`) : null;
    tr.nodes(node ? [node] : []);
  }, [selected, shapes]);

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), 4000);
    return () => clearTimeout(t);
  }, [status]);

  const commit = useCallback((next: Shape[]) => dispatch({ type: "commit", shapes: next }), []);
  const replace = (s: Shape) => commit(shapes.map((x) => (x.id === s.id ? s : x)));

  const toImage = (clientX: number, clientY: number): Point => {
    const r = stageRef.current!.container().getBoundingClientRect();
    return {
      x: Math.min(imgW, Math.max(0, (clientX - r.left) / scale)),
      y: Math.min(imgH, Math.max(0, (clientY - r.top) / scale)),
    };
  };

  // Drawing ----------------------------------------------------------------

  const onStagePointerDown = (e: Konva.KonvaEventObject<PointerEvent>) => {
    if (e.evt.button !== 0 || busy) return;
    if (tool === "select") {
      if (e.target.name() === "base" || e.target === e.target.getStage()) setSelectedId(null);
      return;
    }
    setSelectedId(null);
    const start = toImage(e.evt.clientX, e.evt.clientY);
    drag.current = { tool, start };
    const style = { id: newId(), color, width: strokeWidth };
    const update = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      let end = toImage(ev.clientX, ev.clientY);
      if (ev.shiftKey) end = constrain(d.tool, d.start, end);
      setDraft(shapeFromDrag(d.tool, d.start, end, style));
    };
    const finish = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", update);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      const d = drag.current;
      drag.current = null;
      setDraft(null);
      if (!d || ev.type === "pointercancel") return;
      let end = toImage(ev.clientX, ev.clientY);
      if (ev.shiftKey) end = constrain(d.tool, d.start, end);
      const shape = shapeFromDrag(d.tool, d.start, end, style);
      if (!isDegenerate(shape, MIN_DRAG_PX / scale)) {
        dispatch({ type: "commit", shapes: [...history.present, shape] });
        // Hand straight over to the select tool with the new shape selected,
        // so its handles are ready for adjusting.
        setTool("select");
        setSelectedId(shape.id);
      }
    };
    window.addEventListener("pointermove", update);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  // Selected-shape edits ---------------------------------------------------

  const onDragEnd = (s: Shape) => (e: Konva.KonvaEventObject<DragEvent>) => {
    const node = e.target;
    setDraggingId(null);
    if (s.kind === "rect") return replace({ ...s, x: node.x(), y: node.y() });
    if (s.kind === "ellipse") return replace({ ...s, x: node.x() - s.w / 2, y: node.y() - s.h / 2 });
    const [dx, dy] = [node.x(), node.y()];
    node.position({ x: 0, y: 0 }); // react-konva won't reset an unchanged prop
    replace(translate(s, dx, dy));
  };

  const onTransformEnd = (s: Shape) => (e: Konva.KonvaEventObject<Event>) => {
    if (!isBox(s)) return;
    const node = e.target;
    const [sx, sy] = [node.scaleX(), node.scaleY()];
    node.scale({ x: 1, y: 1 });
    if (s.kind === "rect") {
      replace({ ...s, x: node.x(), y: node.y(), w: node.width() * sx, h: node.height() * sy });
    } else {
      const el = node as Konva.Ellipse;
      const [rx, ry] = [el.radiusX() * sx, el.radiusY() * sy];
      replace({ ...s, x: el.x() - rx, y: el.y() - ry, w: rx * 2, h: ry * 2 });
    }
  };

  const pickColor = (c: string) => {
    setColor(c);
    if (selected && selected.color !== c) replace({ ...selected, color: c });
  };
  const pickSize = (i: number) => {
    setSize(i);
    const w = SIZES[i].points * dpr;
    if (selected && selected.width !== w) replace({ ...selected, width: w });
  };
  const pickTool = (t: Tool) => {
    setTool(t);
    if (t !== "select") setSelectedId(null);
  };
  const deleteSelected = () => {
    if (!selected) return;
    commit(shapes.filter((s) => s.id !== selected.id));
    setSelectedId(null);
  };

  // Output -----------------------------------------------------------------

  /** Render image + annotations at full resolution, without selection UI. */
  const flatten = (): Uint8Array => {
    const stage = stageRef.current!;
    const ui = uiLayerRef.current!;
    const prev = { width: stage.width(), height: stage.height(), scale: stage.scaleX() };
    ui.visible(false);
    stage.size({ width: imgW, height: imgH });
    stage.scale({ x: 1, y: 1 });
    try {
      const canvas = stage.toCanvas({ x: 0, y: 0, width: imgW, height: imgH, pixelRatio: 1 });
      const data = canvas.getContext("2d")!.getImageData(0, 0, imgW, imgH).data;
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } finally {
      stage.size({ width: prev.width, height: prev.height });
      stage.scale({ x: prev.scale, y: prev.scale });
      ui.visible(true);
    }
  };

  const output = async (cmd: "editor_copy" | "editor_save") => {
    if (busy || !base) return;
    setBusy(true);
    try {
      const rgba = flatten();
      const saved = await invoke<boolean | null>(cmd, rgba, {
        headers: { "x-width": String(imgW), "x-height": String(imgH) },
      });
      if (saved === false) setBusy(false); // save dialog cancelled
    } catch (e) {
      console.error(e);
      setStatus(String(e));
      setBusy(false);
    }
  };
  const close = () => invoke("editor_close").catch(console.error);

  // Keyboard ---------------------------------------------------------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod) {
        if (k === "c") output("editor_copy");
        else if (k === "s") output("editor_save");
        else if (k === "z") dispatch({ type: e.shiftKey ? "redo" : "undo" });
        else if (k === "y" && !isMac) dispatch({ type: "redo" });
        else if (k === "w") close();
        else return;
        e.preventDefault();
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "Escape") {
        if (drag.current) return;
        if (selectedId) setSelectedId(null);
        else close();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        deleteSelected();
      } else {
        const t = ({ v: "select", a: "arrow", l: "line", r: "rect", o: "ellipse" } as const)[k as "v"];
        if (t) pickTool(t);
        else if (k >= "1" && k <= String(COLORS.length)) pickColor(COLORS[Number(k) - 1].value);
        else return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Rendering --------------------------------------------------------------

  const hit = (w: number) => Math.max(w, 14 / (scale || 1));
  const selectable = tool === "select" && !busy;
  const setCursor = (c: string) => {
    const el = stageRef.current?.container();
    if (el) el.style.cursor = c;
  };

  const renderShape = (raw: Shape, interactive: boolean) => {
    const s = override && override.id === raw.id && !isBox(raw) ? { ...raw, points: override.points } : raw;
    const common = {
      key: s.id,
      id: s.id,
      stroke: s.color,
      strokeWidth: s.width,
      strokeScaleEnabled: false,
      hitStrokeWidth: hit(s.width),
      // Always listening: toggling `listening` leaves Konva's hit canvas stale
      // until the next redraw, so the first click after switching tools missed.
      listening: interactive,
      draggable: interactive && selectable,
      onPointerDown: () => selectable && setSelectedId(s.id),
      onDragStart: () => {
        setSelectedId(s.id);
        setDraggingId(s.id);
      },
      onDragEnd: onDragEnd(s),
      onTransformEnd: onTransformEnd(s),
      onMouseEnter: () => selectable && setCursor("move"),
      onMouseLeave: () => setCursor(""),
    };
    switch (s.kind) {
      case "rect":
        return <Rect {...common} x={s.x} y={s.y} width={s.w} height={s.h} lineJoin="round" />;
      case "ellipse":
        return <Ellipse {...common} x={s.x + s.w / 2} y={s.y + s.h / 2} radiusX={s.w / 2} radiusY={s.h / 2} />;
      case "line":
        return <Line {...common} points={s.points} lineCap="round" />;
      case "arrow": {
        const head = s.width * 3 + 4 * dpr;
        return (
          <Arrow {...common} points={s.points} fill={s.color} pointerLength={head} pointerWidth={head}
            lineCap="round" lineJoin="round" />
        );
      }
    }
  };

  const handles = (() => {
    if (!selected || isBox(selected) || draggingId === selected.id || !selectable) return null;
    const pts = override?.id === selected.id ? override.points : selected.points;
    const r = 6 / scale;
    return [0, 1].map((end) => (
      <Circle
        key={end}
        x={pts[end * 2]}
        y={pts[end * 2 + 1]}
        radius={r}
        fill="#fff"
        stroke="#0a84ff"
        strokeWidth={1.5 / scale}
        draggable
        onMouseEnter={() => setCursor("crosshair")}
        onMouseLeave={() => setCursor("")}
        onDragMove={(e) => {
          const p = [...pts] as LineShape["points"];
          p[end * 2] = e.target.x();
          p[end * 2 + 1] = e.target.y();
          setOverride({ id: selected.id, points: p });
        }}
        onDragEnd={() => {
          if (override) replace({ ...selected, points: override.points });
          setOverride(null);
        }}
      />
    ));
  })();

  return (
    <div className="editor">
      <Toolbar
        tool={tool}
        onTool={pickTool}
        color={selected?.color ?? color}
        onColor={pickColor}
        size={selected ? Math.max(0, SIZES.findIndex((s) => s.points * dpr === selected.width)) : size}
        onSize={pickSize}
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        onUndo={() => dispatch({ type: "undo" })}
        onRedo={() => dispatch({ type: "redo" })}
        canDelete={!!selected}
        onDelete={deleteSelected}
        zoom={scale * dpr}
        busy={busy}
        status={status}
        onCopy={() => output("editor_copy")}
        onSave={() => output("editor_save")}
        mod={isMac ? "⌘" : "Ctrl+"}
      />
      <div className="editor-canvas" ref={containerRef}>
        {base && scale > 0 && (
          <Stage
            ref={stageRef}
            className="editor-stage"
            width={Math.round(imgW * scale)}
            height={Math.round(imgH * scale)}
            scaleX={scale}
            scaleY={scale}
            style={{ cursor: tool === "select" ? "default" : "crosshair" }}
            onPointerDown={onStagePointerDown}
          >
            <Layer>
              <KImage name="base" image={base} width={imgW} height={imgH} />
            </Layer>
            <Layer>
              {shapes.map((s) => renderShape(s, true))}
              {draft && renderShape(draft, false)}
            </Layer>
            <Layer ref={uiLayerRef}>
              <Transformer
                ref={trRef}
                rotateEnabled={false}
                flipEnabled={false}
                ignoreStroke
                keepRatio={false}
                anchorSize={9}
                anchorCornerRadius={2}
                anchorStroke="#0a84ff"
                borderStroke="#0a84ff"
                boundBoxFunc={(oldBox, box) => (box.width < 4 || box.height < 4 ? oldBox : box)}
              />
              {handles}
            </Layer>
          </Stage>
        )}
      </div>
    </div>
  );
}
