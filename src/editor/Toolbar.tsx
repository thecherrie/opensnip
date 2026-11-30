import type { ReactNode } from "react";
import type { Tool } from "./shapes";
import type { Pii } from "../pii/usePii";

export const COLORS = [
  { name: "Red", value: "#ff3b30" },
  { name: "Orange", value: "#ff9500" },
  { name: "Yellow", value: "#ffcc00" },
  { name: "Green", value: "#34c759" },
  { name: "Blue", value: "#0a84ff" },
  { name: "Black", value: "#1c1c1e" },
  { name: "White", value: "#ffffff" },
] as const;

/** Stroke widths in points; multiplied by the capture's pixels per point. */
export const SIZES = [
  { name: "Thin", points: 2 },
  { name: "Medium", points: 4 },
  { name: "Thick", points: 7 },
] as const;

const icon = (path: ReactNode) => (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {path}
  </svg>
);

const TOOLS: { tool: Tool; label: string; key: string; icon: ReactNode }[] = [
  { tool: "select", label: "Select", key: "V", icon: icon(<path d="M5 3l10 6.5-4.5 1L13 16l-2 1-2.5-5.5L5 14.5z" />) },
  { tool: "arrow", label: "Arrow", key: "A", icon: icon(<><path d="M4 16L15 5" /><path d="M8 5h7v7" /></>) },
  { tool: "line", label: "Line", key: "L", icon: icon(<path d="M4 16L16 4" />) },
  { tool: "rect", label: "Rectangle", key: "R", icon: icon(<rect x="3.5" y="5" width="13" height="10" rx="1.5" />) },
  { tool: "ellipse", label: "Ellipse", key: "O", icon: icon(<ellipse cx="10" cy="10" rx="7" ry="5.5" />) },
  { tool: "text", label: "Text", key: "T", icon: icon(<><path d="M4.5 16L10 4l5.5 12" /><path d="M6.7 11.5h6.6" /></>) },
  {
    tool: "redact",
    label: "Redact text — click a word, drag across text, ⌥-click for the whole line",
    key: "X",
    icon: icon(<><path d="M3 4.5h10M3 15.5h7" /><rect x="3" y="7.5" width="14" height="5" rx="1" fill="currentColor" stroke="none" /></>),
  },
];

type Props = {
  tool: Tool;
  onTool: (t: Tool) => void;
  color: string;
  onColor: (c: string) => void;
  size: number;
  onSize: (i: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  canDelete: boolean;
  onDelete: () => void;
  zoom: number;
  busy: boolean;
  status: string | null;
  onCopy: () => void;
  /** The clipboard holds the image as it looks now. */
  copied: boolean;
  onNewCapture: () => void;
  onSave: () => void;
  /** "⌘" or "Ctrl+" for shortcut hints. */
  mod: string;
  /** Sensitive info detection is on; the shield button is hidden otherwise. */
  showSensitive: boolean;
  /** Sensitive items found so far that aren't redacted yet. */
  sensitiveCount: number;
  /** False while OCR is loading or unavailable. */
  sensitiveReady: boolean;
  /** Text recognition or name detection is still running. */
  checking: boolean;
  /** Name and address detection, which finishes after the other checks. */
  piiState: Pii["state"];
  /** The review panel and highlights are showing. */
  reviewOpen: boolean;
  onToggleReview: () => void;
};

/** Hover text for the shield button. Never "nothing found" before every check is done. */
function sensitiveTitle(p: Props): string {
  if (!p.sensitiveReady && p.checking) return "Checking for sensitive info…";
  if (!p.sensitiveReady) return "Sensitive info detection needs text recognition";
  const note =
    p.piiState === "error"
      ? " (name and address detection unavailable)"
      : p.piiState === "done"
        ? ""
        : " (still checking for names and addresses)";
  if (p.sensitiveCount) return `Review ${p.sensitiveCount} sensitive ${p.sensitiveCount === 1 ? "item" : "items"}${note}`;
  return `No sensitive info found${p.piiState === "done" ? "" : " yet"}${note}`;
}

export function Toolbar(p: Props) {
  return (
    <div className="editor-toolbar">
      <div className="tb-group">
        <button className="tb-action tb-primary tb-new" title="Take a new screenshot" disabled={p.busy}
          onClick={p.onNewCapture}>
          {icon(<><path d="M3 7a1.5 1.5 0 011.5-1.5H7L8.2 4h3.6L13 5.5h2.5A1.5 1.5 0 0117 7v7.5a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 013 14.5z" /><circle cx="10" cy="10.5" r="3" /></>)}
          New photo
        </button>
      </div>

      <div className="tb-sep" />

      <div className="tb-group" role="radiogroup" aria-label="Tool">
        {TOOLS.map((t) => (
          <button key={t.tool} className="tb-btn" role="radio" aria-checked={p.tool === t.tool}
            title={`${t.label} (${t.key})`} onClick={() => p.onTool(t.tool)}>
            {t.icon}
          </button>
        ))}
      </div>

      {p.showSensitive && (
        <div className="tb-group">
          <button className="tb-btn tb-sensitive" aria-label={sensitiveTitle(p)} aria-busy={p.checking} disabled={p.busy || p.sensitiveCount === 0}
            title={sensitiveTitle(p)}
            aria-pressed={p.reviewOpen} onClick={p.onToggleReview}>
            {p.checking
              ? <span className="tb-spinner" aria-hidden />
              : icon(<><path d="M10 3l6 2.5v4.5c0 3.5-2.5 6-6 7-3.5-1-6-3.5-6-7V5.5z" /><path d="M10 7.5v3.5" /><path d="M10 13.2v.1" /></>)}
            {p.sensitiveCount > 0 && <span className="tb-badge">{p.sensitiveCount}</span>}
          </button>
        </div>
      )}

      <div className="tb-sep" />

      <div className="tb-group" role="radiogroup" aria-label="Colour">
        {COLORS.map((c, i) => (
          <button key={c.value} className="tb-swatch" role="radio" aria-checked={p.color === c.value}
            title={`${c.name} (${i + 1})`} style={{ "--swatch": c.value } as React.CSSProperties}
            onClick={() => p.onColor(c.value)} />
        ))}
      </div>

      <div className="tb-sep" />

      <div className="tb-group" role="radiogroup" aria-label="Stroke width">
        {SIZES.map((s, i) => (
          <button key={s.name} className="tb-btn" role="radio" aria-checked={p.size === i} title={s.name}
            onClick={() => p.onSize(i)}>
            <span className="tb-dot" style={{ width: 3 + s.points * 1.3, height: 3 + s.points * 1.3 }} />
          </button>
        ))}
      </div>

      <div className="tb-sep" />

      <div className="tb-group">
        <button className="tb-btn" title={`Undo (${p.mod}Z)`} disabled={!p.canUndo} onClick={p.onUndo}>
          {icon(<><path d="M7 5L3.5 8.5 7 12" /><path d="M4 8.5h8a4 4 0 010 8H9" /></>)}
        </button>
        <button className="tb-btn" title={`Redo (${p.mod}⇧Z)`} disabled={!p.canRedo} onClick={p.onRedo}>
          {icon(<><path d="M13 5l3.5 3.5L13 12" /><path d="M16 8.5H8a4 4 0 000 8h3" /></>)}
        </button>
        <button className="tb-btn" title="Delete (⌫)" disabled={!p.canDelete} onClick={p.onDelete}>
          {icon(<><path d="M4 6h12" /><path d="M8 6V4h4v2" /><path d="M5.5 6l.8 10h7.4l.8-10" /></>)}
        </button>
      </div>

      <div className="tb-spacer">
        {p.status && <span className="tb-status" role="status">{p.status}</span>}
      </div>

      <span className="tb-zoom" title="Zoom">{Math.round(p.zoom * 100)}%</span>
      <button className="tb-action" disabled={p.busy} onClick={p.onSave} title={`Save as PNG (${p.mod}S)`}>
        Save…
      </button>
      <button className="tb-action tb-primary tb-copy" disabled={p.busy} onClick={p.onCopy}
        title={`Copy to clipboard (${p.mod}C)`}>
        {p.copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
