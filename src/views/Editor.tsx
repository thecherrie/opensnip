import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { Arrow, Circle, Ellipse, Image as KImage, Layer, Line, Rect, Stage, Text, Transformer } from "react-konva";
import Konva from "konva";
import {
  constrain,
  emptyHistory,
  fontSizeFor,
  historyReducer,
  isBox,
  isDegenerate,
  shapeFromDrag,
  TEXT_LINE_HEIGHT,
  translate,
  type BoxShape,
  type DrawTool,
  type LineShape,
  type Point,
  type Shape,
  type TextShape,
  type Tool,
} from "../editor/shapes";
import { Toolbar, COLORS, SIZES } from "../editor/Toolbar";
import {
  isCovered,
  linesIn,
  padRect,
  rectFrom,
  wordAt,
  wordsIn,
  type OcrLine,
  type Rect as Box,
} from "../editor/redact";

import { findSensitive } from "../editor/sensitive";
import { pendingBoxes } from "../editor/pending";
import { usePii, type Pii } from "../pii/usePii";

const params = new URLSearchParams(window.location.search);
const frameId = params.get("id") ?? "";
const imgW = Number(params.get("w"));
const imgH = Number(params.get("h"));
/** Image pixels per point: 2 on a Retina capture. */
const dpr = Number(params.get("scale")) || 1;

/** Off when the user has turned sensitive info detection off in Settings. */
const detectSensitive = params.get("detect") !== "0";

/** Breathing room around the image, in CSS px (matches EDITOR_CHROME_W / 2). */
const PAD = 24;
/** Drags shorter than this many screen px are treated as clicks. */
const MIN_DRAG_PX = 4;

/** Redaction blocks are always solid black when created. */
const REDACT_COLOR = "#000000";
const TEXT_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
/** Screen px of slack when clicking a word. */
const WORD_HIT_PX = 3;

const isMac = navigator.userAgent.includes("Mac");
let nextId = 0;
const newId = () => `s${++nextId}`;

type Drag = { tool: DrawTool; start: Point };
type Ocr = { state: "loading" | "ready" | "error"; lines: OcrLine[] };

/** What to tell the user about OCR when they pick the redact tool. */
const ocrNote = (ocr: Ocr): string | null => {
  if (ocr.state === "loading") return "Finding text…";
  if (ocr.state === "error") return "Text recognition unavailable — drag to cover an area";
  if (!ocr.lines.length) return "No text found — drag to cover an area";
  return null;
};

/** Where name detection stands, when that's worth telling the user. */
const piiNote = (pii: Pii): string | null => {
  if (pii.state === "running") return "Checking for names and addresses…";
  if (pii.state === "error") return "Name and address detection unavailable";
  return null;
};

const sameBoxes = (a: Box[], b: Box[]) =>
  a.length === b.length && a.every((r, i) => r.x === b[i].x && r.y === b[i].y && r.w === b[i].w && r.h === b[i].h);

/** Takes the stage from the event, so no ref is read while rendering. */
const setCursor = (e: Konva.KonvaEventObject<MouseEvent>, cursor: string) => {
  const el = e.target.getStage()?.container();
  if (el) el.style.cursor = cursor;
};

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
  /** The annotations as last copied; any edit makes the clipboard out of date. */
  const [copiedShapes, setCopiedShapes] = useState<Shape[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  /** The text being typed, new or existing. It joins the history when finished. */
  const [editing, setEditing] = useState<TextShape | null>(null);
  const readySent = useRef(false);
  const [ocr, setOcr] = useState<Ocr>({ state: "loading", lines: [] });
  const ocrStarted = useRef(false);
  /** Blocks the redact tool would add at the pointer (image px), for preview. */
  const [redactPreview, setRedactPreview] = useState<Box[]>([]);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const redacting = useRef(false);
  /** The sensitive-data review panel was closed (by the user or by redacting). */
  const [reviewDismissed, setReviewDismissed] = useState(false);

  // Names and addresses take longer than the rules, so they arrive later. The
  // review opens again for them, even if it was closed in the meantime.
  const pii = usePii(detectSensitive && ocr.state === "ready" ? ocr.lines : null, () => setReviewDismissed(false));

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

  // Find the text in the frame up front, so the redact tool is ready when
  // the user picks it. Runs on a Rust background thread.
  useEffect(() => {
    if (!base || ocrStarted.current) return;
    ocrStarted.current = true;
    invoke<OcrLine[]>("editor_ocr")
      .then((lines) => setOcr({ state: "ready", lines }))
      .catch((e) => {
        console.warn("OCR failed:", e);
        setOcr({ state: "error", lines: [] });
      });
  }, [base]);

  // Attach the resize handles to the selected box.
  useEffect(() => {
    const tr = trRef.current;
    if (!tr) return;
    const node = selected && (isBox(selected) || selected.kind === "text") ? stageRef.current?.findOne(`#${selected.id}`) : null;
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
    // A click outside the text being typed only finishes it.
    if (editing) return (document.activeElement as HTMLElement | null)?.blur();
    if (tool === "redact") return startRedact(e.evt);
    if (tool === "text") return startText(e);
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

  // Text -------------------------------------------------------------------

  const startText = (down: Konva.KonvaEventObject<PointerEvent>) => {
    const existing = shapes.find((s) => s.id === down.target.id());
    const at = toImage(down.evt.clientX, down.evt.clientY);
    const half = (fontSizeFor(strokeWidth, dpr) * TEXT_LINE_HEIGHT) / 2;
    setSelectedId(null);
    // Open the field once the button is up, or the click would take its focus away.
    window.addEventListener(
      "pointerup",
      () =>
        setEditing(
          existing?.kind === "text"
            ? existing
            : { id: newId(), kind: "text", color, width: strokeWidth, x: at.x, y: Math.max(0, at.y - half), text: "" },
        ),
      { once: true },
    );
  };

  /** Keep what was typed. Clearing existing text deletes it. */
  const finishText = () => {
    if (!editing) return;
    setEditing(null);
    const old = shapes.find((s) => s.id === editing.id);
    if (isDegenerate(editing, 0)) {
      if (old) commit(shapes.filter((s) => s !== old));
      return;
    }
    if (!old) commit([...shapes, editing]);
    else if (old.kind === "text" && old.text !== editing.text) replace(editing);
    setTool("select");
    setSelectedId(editing.id);
  };

  // Redaction --------------------------------------------------------------

  /**
   * The blocks a click at `a` (or a drag from `a` to `b`) would add: padded
   * word boxes (whole lines with ⌥), minus text that is already hidden. A drag
   * over no text covers the dragged area itself, so OCR misses can still be
   * hidden by hand.
   */
  const redactTargets = (a: Point, b: Point | null, wholeLine: boolean): Box[] => {
    let found: Box[];
    if (!b) {
      const hit = wordAt(ocr.lines, a.x, a.y, WORD_HIT_PX / scale);
      found = hit ? [wholeLine ? hit.line : hit.word] : [];
    } else {
      const area = rectFrom(a, b);
      found = wholeLine ? linesIn(ocr.lines, area) : wordsIn(ocr.lines, area);
      if (!found.length) {
        // No text under a thin sliver: ignore it rather than add a hairline.
        const min = MIN_DRAG_PX / scale;
        return area.w >= min && area.h >= min ? [area] : [];
      }
    }
    const blocks = shapes.filter((s) => s.kind === "redact");
    return found.map((r) => padRect(r, 2 * dpr, imgW, imgH)).filter((r) => !isCovered(r, blocks as Box[]));
  };

  /**
   * Padded boxes for every sensitive item found so far that isn't already hidden,
   * so the count falls as items are redacted and a second click adds nothing.
   */
  const pendingSensitive = useMemo(() => {
    if (!detectSensitive) return [];
    const blocks = shapes.filter((s) => s.kind === "redact") as Box[];
    const found = [...findSensitive(ocr.lines), ...pii.findings].map((f) => f.rect);
    return pendingBoxes(found, blocks, 2 * dpr, imgW, imgH);
  }, [ocr.lines, pii.findings, shapes]);

  const redactSensitive = () => {
    if (!pendingSensitive.length) return;
    const added: BoxShape[] = pendingSensitive.map((r) => ({ ...r, id: newId(), kind: "redact", color: REDACT_COLOR, width: 0 }));
    commit([...shapes, ...added]);
    setReviewDismissed(true);
  };

  /**
   * While open, the pending items are highlighted on the image and nothing
   * changes until the user confirms. It opens by itself when the scan finds
   * something; the shield button toggles it.
   */
  const reviewOpen = !reviewDismissed && !busy && pendingSensitive.length > 0;

  const startRedact = (down: PointerEvent) => {
    setSelectedId(null);
    const start = toImage(down.clientX, down.clientY);
    const isClick = (p: Point) => Math.hypot(p.x - start.x, p.y - start.y) < MIN_DRAG_PX / scale;
    redacting.current = true;
    const update = (ev: PointerEvent) => {
      const end = toImage(ev.clientX, ev.clientY);
      const click = isClick(end);
      setMarquee(click ? null : rectFrom(start, end));
      setRedactPreview(redactTargets(start, click ? null : end, ev.altKey));
    };
    const finish = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", update);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      redacting.current = false;
      setMarquee(null);
      setRedactPreview([]);
      if (ev.type === "pointercancel") return;
      const end = toImage(ev.clientX, ev.clientY);
      const rects = redactTargets(start, isClick(end) ? null : end, ev.altKey);
      if (!rects.length) return;
      const added: BoxShape[] = rects.map((r) => ({ ...r, id: newId(), kind: "redact", color: REDACT_COLOR, width: 0 }));
      // Stay in the redact tool: people usually hide several things in a row.
      commit([...shapes, ...added]);
    };
    window.addEventListener("pointermove", update);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  /** Hover preview: highlight the word a click would hide. */
  const onStageMouseMove = (e: Konva.KonvaEventObject<MouseEvent>) => {
    if (tool !== "redact" || redacting.current || busy) return;
    const p = toImage(e.evt.clientX, e.evt.clientY);
    const next = redactTargets(p, null, e.evt.altKey);
    if (!sameBoxes(next, redactPreview)) setRedactPreview(next);
    setCursor(e, next.length ? "pointer" : "crosshair");
  };

  // Selected-shape edits ---------------------------------------------------

  const onDragEnd = (s: Shape) => (e: Konva.KonvaEventObject<DragEvent>) => {
    const node = e.target;
    setDraggingId(null);
    if (s.kind === "rect" || s.kind === "redact" || s.kind === "text") return replace({ ...s, x: node.x(), y: node.y() });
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
    if (s.kind === "rect" || s.kind === "redact") {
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
    if (t !== "redact") setRedactPreview([]);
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
      if (cmd === "editor_copy") {
        setCopiedShapes(shapes);
        setBusy(false);
      } else if (saved === false) setBusy(false); // save dialog cancelled
    } catch (e) {
      console.error(e);
      setStatus(String(e));
      setBusy(false);
    }
  };
  const newCapture = () =>
    invoke("editor_new_capture").catch((e) => {
      console.error(e);
      setStatus(String(e));
    });
  const close = () => invoke("editor_close").catch(console.error);

  // Keyboard ---------------------------------------------------------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      const k = e.key.toLowerCase();
      // Typing handles its own keys; only closing the window still applies.
      if (e.target instanceof HTMLTextAreaElement && !(mod && k === "w")) return;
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
        if (drag.current || redacting.current) return;
        if (reviewOpen) setReviewDismissed(true);
        else if (selectedId) setSelectedId(null);
        else close();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        deleteSelected();
      } else {
        const t = ({ v: "select", a: "arrow", l: "line", r: "rect", o: "ellipse", t: "text", x: "redact" } as const)[k as "v"];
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

  const renderShape = (raw: Shape, interactive: boolean) => {
    const s = override && override.id === raw.id && (raw.kind === "line" || raw.kind === "arrow") ? { ...raw, points: override.points } : raw;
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
      onMouseEnter: (e: Konva.KonvaEventObject<MouseEvent>) => selectable && setCursor(e, "move"),
      onMouseLeave: (e: Konva.KonvaEventObject<MouseEvent>) => setCursor(e, ""),
    };
    switch (s.kind) {
      case "text":
        return (
          <Text {...common} stroke={undefined} strokeWidth={0} hitStrokeWidth={0} fill={s.color} x={s.x} y={s.y}
            text={s.text} fontSize={fontSizeFor(s.width, dpr)} fontFamily={TEXT_FONT} lineHeight={TEXT_LINE_HEIGHT}
            visible={editing?.id !== s.id}
            onDblClick={() => {
              if (!selectable) return;
              setSelectedId(null);
              setEditing(s);
            }} />
        );
      case "rect":
        return <Rect {...common} x={s.x} y={s.y} width={s.w} height={s.h} lineJoin="round" />;
      case "redact":
        return <Rect {...common} stroke={undefined} strokeWidth={0} fill={s.color} x={s.x} y={s.y} width={s.w} height={s.h} />;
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
    if (!selected || isBox(selected) || selected.kind === "text" || draggingId === selected.id || !selectable) return null;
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
        onMouseEnter={(e) => setCursor(e, "crosshair")}
        onMouseLeave={(e) => setCursor(e, "")}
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

  /** Screen-space size and place of the text field, matching how Konva draws the text. */
  const textFieldStyle = (s: TextShape): React.CSSProperties => {
    const fontSize = fontSizeFor(s.width, dpr) * scale;
    const lines = s.text.split("\n");
    const measure = new Konva.Text({ fontSize, fontFamily: TEXT_FONT });
    const width = Math.max(...lines.map((line) => measure.measureSize(line).width));
    measure.destroy();
    return {
      left: s.x * scale,
      top: s.y * scale,
      width: Math.ceil(width) + fontSize, // room for the caret and the next letter
      height: lines.length * fontSize * TEXT_LINE_HEIGHT,
      font: `${fontSize}px/${TEXT_LINE_HEIGHT} ${TEXT_FONT}`,
      color: s.color,
    };
  };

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
        status={status ?? (tool === "redact" ? ocrNote(ocr) : null) ?? piiNote(pii)}
        onCopy={() => output("editor_copy")}
        copied={copiedShapes === shapes}
        onNewCapture={newCapture}
        onSave={() => output("editor_save")}
        mod={isMac ? "⌘" : "Ctrl+"}
        showSensitive={detectSensitive}
        sensitiveCount={pendingSensitive.length}
        sensitiveReady={ocr.state === "ready"}
        piiState={pii.state}
        checking={detectSensitive && (ocr.state === "loading" || pii.state === "running")}
        reviewOpen={reviewOpen}
        onToggleReview={() => setReviewDismissed(reviewOpen)}
      />
      <div className="editor-canvas" ref={containerRef}>
        {reviewOpen && (
          <div className="sensitive-panel" role="dialog" aria-label="Sensitive data">
            <strong>
              {pendingSensitive.length} sensitive {pendingSensitive.length === 1 ? "item" : "items"} detected
            </strong>
            <p>Review the highlighted text. Detection can miss things.</p>
            {piiNote(pii) && <p role="status">{piiNote(pii)}</p>}
            <div className="sensitive-panel-actions">
              <button className="tb-action" onClick={() => setReviewDismissed(true)}>Cancel</button>
              <button className="tb-action tb-primary" onClick={redactSensitive}>Redact</button>
            </div>
          </div>
        )}
        {base && scale > 0 && (
          <div className="editor-stage-wrap">
            <Stage
              ref={stageRef}
              className="editor-stage"
              width={Math.round(imgW * scale)}
              height={Math.round(imgH * scale)}
              scaleX={scale}
              scaleY={scale}
              style={{ cursor: tool === "select" ? "default" : tool === "text" ? "text" : "crosshair" }}
              onPointerDown={onStagePointerDown}
              onMouseMove={onStageMouseMove}
              onMouseLeave={() => setRedactPreview([])}
            >
              <Layer>
                <KImage name="base" image={base} width={imgW} height={imgH} />
              </Layer>
              <Layer>
                {/* Redactions sit on the image, beneath every other annotation. */}
                {shapes.filter((s) => s.kind === "redact").map((s) => renderShape(s, true))}
                {shapes.filter((s) => s.kind !== "redact").map((s) => renderShape(s, true))}
                {draft && renderShape(draft, false)}
              </Layer>
              <Layer ref={uiLayerRef}>
                <Transformer
                  ref={trRef}
                  rotateEnabled={false}
                  resizeEnabled={selected?.kind !== "text"}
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
                {reviewOpen && pendingSensitive.map((r, i) => (
                  <Rect key={`sensitive-${i}`} x={r.x} y={r.y} width={r.w} height={r.h} listening={false}
                    fill="rgba(255, 204, 0, 0.35)" stroke="#ff9500" strokeWidth={2 / scale} />
                ))}
                {redactPreview.map((r, i) => (
                  <Rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} listening={false}
                    fill="rgba(10, 132, 255, 0.28)" stroke="#0a84ff" strokeWidth={1 / scale} />
                ))}
                {marquee && (
                  <Rect x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} listening={false}
                    stroke="#0a84ff" strokeWidth={1 / scale} dash={[4 / scale, 3 / scale]} />
                )}
              </Layer>
            </Stage>
            {editing && (
              <textarea
                key={editing.id}
                className="editor-text-input"
                style={textFieldStyle(editing)}
                value={editing.text}
                aria-label="Annotation text"
                autoFocus
                wrap="off"
                spellCheck={false}
                onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
                onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                onBlur={finishText}
                onKeyDown={(e) => {
                  const mod = isMac ? e.metaKey : e.ctrlKey;
                  const done = e.key === "Escape" || (e.key === "Enter" && !e.shiftKey) || (mod && e.key === "s");
                  if (!done || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.blur();
                }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
