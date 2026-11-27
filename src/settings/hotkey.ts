/**
 * Hotkeys as "CommandOrControl+Shift+2" strings, the format the Rust side
 * registers and saves.
 */

export type KeyPress = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export type Recorded =
  /** Only modifiers are down so far; keep listening. */
  | { kind: "pending" }
  | { kind: "invalid"; reason: string }
  | { kind: "ok"; hotkey: string };

const MODIFIER_CODE = /^(Meta|Control|Alt|Shift|OS)(Left|Right)?$/;
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/;
// `KeyboardEvent.code` values the Rust shortcut parser accepts. Escape is
// left out because it cancels recording.
const SUPPORTED_CODE =
  /^(Key[A-Z]|Digit\d|Numpad(\d|Add|Decimal|Divide|Enter|Equal|Multiply|Subtract)|Arrow(Up|Down|Left|Right)|Backquote|Backslash|BracketLeft|BracketRight|Comma|Equal|Minus|Period|Quote|Semicolon|Slash|Backspace|Enter|Space|Tab|Delete|End|Home|Insert|PageDown|PageUp|PrintScreen|ScrollLock|Pause)$/;

export function recordHotkey(e: KeyPress, mac: boolean): Recorded {
  if (MODIFIER_CODE.test(e.code)) return { kind: "pending" };
  const isFunctionKey = FUNCTION_KEY.test(e.code);
  if (!isFunctionKey && !SUPPORTED_CODE.test(e.code)) {
    return { kind: "invalid", reason: "That key can't be used in a shortcut." };
  }
  const primary = mac ? e.metaKey : e.ctrlKey;
  const secondary = mac ? e.ctrlKey : e.metaKey;
  if (!isFunctionKey && !primary && !secondary && !e.altKey) {
    const names = mac ? "⌘, ⌃ or ⌥" : "Ctrl, Alt or Win";
    return { kind: "invalid", reason: `Include ${names} in the shortcut.` };
  }
  const parts: string[] = [];
  if (primary) parts.push("CommandOrControl");
  if (secondary) parts.push(mac ? "Control" : "Super");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  // "KeyS" -> "S", "Digit2" -> "2", matching how the defaults are written.
  parts.push(e.code.replace(/^(Key|Digit)/, ""));
  return { kind: "ok", hotkey: parts.join("+") };
}

const MAC_SYMBOLS: Record<string, string> = {
  CommandOrControl: "⌘",
  Control: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Enter: "↩",
  Tab: "⇥",
  Backspace: "⌫",
  Delete: "⌦",
};
const OTHER_NAMES: Record<string, string> = { CommandOrControl: "Ctrl", Control: "Ctrl", Super: "Win" };
const KEY_SYMBOLS: Record<string, string> = {
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Backquote: "`", Backslash: "\\", BracketLeft: "[", BracketRight: "]",
  Comma: ",", Equal: "=", Minus: "-", Period: ".", Quote: "'", Semicolon: ";", Slash: "/",
};
// macOS lists modifiers in this order: ⌃⌥⇧⌘.
const MAC_ORDER = ["Control", "Alt", "Shift", "CommandOrControl"];

export function formatHotkey(hotkey: string, mac: boolean): string {
  const parts = hotkey.split("+");
  const key = parts.pop() ?? "";
  if (mac) parts.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
  const names = [...parts, key].map(
    (p) => (mac ? MAC_SYMBOLS[p] : OTHER_NAMES[p]) ?? KEY_SYMBOLS[p] ?? p,
  );
  return names.join(mac ? "" : "+");
}
