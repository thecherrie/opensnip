import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { formatHotkey, recordHotkey } from "../settings/hotkey";

type Field = "hotkeyRegion" | "hotkeyFullscreen";
type Settings = Record<Field, string> & { sensitiveDetection: boolean };
interface SettingsView {
  settings: Settings;
  defaults: Settings;
  hotkeysActive: boolean;
}

const FIELDS: { field: Field; label: string }[] = [
  { field: "hotkeyRegion", label: "Capture region" },
  { field: "hotkeyFullscreen", label: "Capture fullscreen" },
];

const MAC = navigator.userAgent.includes("Mac");

export default function SettingsWindow() {
  const [view, setView] = useState<SettingsView | null>(null);
  const [recording, setRecording] = useState<Field | null>(null);
  const [error, setError] = useState("");
  // Backend calls run one at a time, so "stop recording" can't overtake a save.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const run = (task: () => Promise<unknown>) => {
    queue.current = queue.current.then(task).catch((e: unknown) => setError(String(e)));
  };

  useEffect(() => {
    invoke<SettingsView>("settings_get")
      .then((v) => {
        setView(v);
        if (!v.hotkeysActive) {
          setError("The shortcuts aren't active. Another app may be using one; choose a different one.");
        }
      })
      .catch((e: unknown) => setError(String(e)));
  }, []);

  const start = (field: Field) => {
    setError("");
    setRecording(field);
    run(() => invoke("settings_recording", { recording: true }));
  };

  const stop = () => {
    setRecording(null);
    run(() => invoke("settings_recording", { recording: false }));
  };

  const save = (settings: Settings) => {
    run(async () => {
      await invoke("settings_set", { settings });
      setView((v) => v && { ...v, settings, hotkeysActive: true });
      setError("");
    });
  };

  const setDetection = (enabled: boolean) => {
    run(async () => {
      await invoke("settings_set_detection", { enabled });
      setView((v) => v && { ...v, settings: { ...v.settings, sensitiveDetection: enabled } });
    });
  };

  const onKeyDown = (e: React.KeyboardEvent, field: Field) => {
    if (recording !== field || !view) return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.code === "Escape") {
      setError("");
      stop();
      return;
    }
    const result = recordHotkey(e.nativeEvent, MAC);
    if (result.kind === "pending") return;
    if (result.kind === "invalid") {
      setError(result.reason);
      return;
    }
    const next = { ...view.settings, [field]: result.hotkey };
    const clash = FIELDS.find((f) => f.field !== field && next[f.field] === result.hotkey);
    if (clash) {
      setError(`That shortcut is already used for “${clash.label}”.`);
      return;
    }
    // Resume the old shortcuts first, so a failed save leaves them registered.
    stop();
    save(next);
  };

  if (!view) return <main className="settings">{error && <p className="settings-error">{error}</p>}</main>;

  const isDefault = FIELDS.every((f) => view.settings[f.field] === view.defaults[f.field]);

  return (
    <main className="settings">
      <h1>Keyboard shortcuts</h1>
      {FIELDS.map(({ field, label }) => (
        <div className="settings-row" key={field}>
          <span id={field}>{label}</span>
          <button
            type="button"
            className="settings-hotkey"
            aria-describedby={field}
            aria-pressed={recording === field}
            // WebKit doesn't focus a button on click, and key events need focus.
            onClick={(e) => {
              e.currentTarget.focus();
              if (recording !== field) start(field);
            }}
            onKeyDown={(e) => onKeyDown(e, field)}
            onBlur={() => recording === field && stop()}
          >
            {recording === field ? "Press shortcut…" : formatHotkey(view.settings[field], MAC)}
          </button>
        </div>
      ))}
      <p className={error ? "settings-error" : "settings-hint"} role="status">
        {error ||
          (recording
            ? "Press the new key combination, or Esc to cancel."
            : "Click a shortcut to change it. Changes save automatically.")}
      </p>
      <button
        type="button"
        className="settings-reset"
        disabled={isDefault && view.hotkeysActive}
        onClick={() => {
          setError("");
          // Only the shortcuts: the redaction switch stays as it is.
          save({ ...view.defaults, sensitiveDetection: view.settings.sensitiveDetection });
        }}
      >
        Restore defaults
      </button>

      <h1 className="settings-section">Redaction</h1>
      <label className="settings-row">
        <span>Detect sensitive info</span>
        <input
          type="checkbox"
          role="switch"
          aria-describedby="detection-hint"
          checked={view.settings.sensitiveDetection}
          onChange={(e) => setDetection(e.target.checked)}
        />
      </label>
      <p className="settings-hint" id="detection-hint">
        Suggests what to redact in new screenshots. You can always redact by hand.
      </p>
    </main>
  );
}
