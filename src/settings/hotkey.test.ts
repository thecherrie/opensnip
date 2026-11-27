import { describe, expect, it } from "vitest";
import { formatHotkey, recordHotkey, type KeyPress } from "./hotkey";

function press(code: string, mods: Partial<KeyPress> = {}): KeyPress {
  return { code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods };
}

describe("recordHotkey", () => {
  it("records Cmd on macOS and Ctrl on Windows as CommandOrControl", () => {
    const want = { kind: "ok", hotkey: "CommandOrControl+Shift+2" };
    expect(recordHotkey(press("Digit2", { metaKey: true, shiftKey: true }), true)).toEqual(want);
    expect(recordHotkey(press("Digit2", { ctrlKey: true, shiftKey: true }), false)).toEqual(want);
  });

  it("keeps the other command-like modifier distinct", () => {
    expect(recordHotkey(press("KeyS", { ctrlKey: true }), true)).toEqual({ kind: "ok", hotkey: "Control+S" });
    expect(recordHotkey(press("KeyS", { metaKey: true }), false)).toEqual({ kind: "ok", hotkey: "Super+S" });
  });

  it("waits while only modifiers are held", () => {
    expect(recordHotkey(press("MetaLeft", { metaKey: true }), true)).toEqual({ kind: "pending" });
    expect(recordHotkey(press("ShiftRight", { shiftKey: true }), true)).toEqual({ kind: "pending" });
  });

  it("rejects keys that would swallow typing", () => {
    expect(recordHotkey(press("KeyA"), true).kind).toBe("invalid");
    expect(recordHotkey(press("KeyA", { shiftKey: true }), true).kind).toBe("invalid");
  });

  it("allows a function key on its own", () => {
    expect(recordHotkey(press("F6"), true)).toEqual({ kind: "ok", hotkey: "F6" });
  });

  it("rejects unsupported keys", () => {
    expect(recordHotkey(press("CapsLock", { metaKey: true }), true).kind).toBe("invalid");
    expect(recordHotkey(press("F25"), true).kind).toBe("invalid");
  });
});

describe("formatHotkey", () => {
  it("uses symbols in the macOS order", () => {
    expect(formatHotkey("CommandOrControl+Shift+2", true)).toBe("⇧⌘2");
    expect(formatHotkey("CommandOrControl+Control+Alt+ArrowUp", true)).toBe("⌃⌥⌘↑");
  });

  it("spells out names elsewhere", () => {
    expect(formatHotkey("CommandOrControl+Shift+2", false)).toBe("Ctrl+Shift+2");
    expect(formatHotkey("Super+Slash", false)).toBe("Win+/");
  });
});
