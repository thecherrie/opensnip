// Regex scan for sensitive text in OCR output: personal data, secrets, and the
// things developers leak in screenshots (home-directory paths, shell prompts,
// env values). Pure and offline; all coordinates are image pixels.
//
// This only looks at what OCR read. It is a safety net, not a guarantee.

import { union, type OcrLine, type Rect } from "./redact";

export type FindingGroup = "personal" | "secret" | "dev";

export type Finding = {
  rect: Rect;
  /** Human-readable kind, e.g. "email" or "file path". */
  category: string;
  group: FindingGroup;
  /** The matched text. */
  text: string;
};

type Rule = {
  category: string;
  group: FindingGroup;
  /**
   * Group 1 is the text to hide and must be the *end* of the match; anything
   * before it is boundary context only.
   */
  re: RegExp;
  validate?: (value: string, match: RegExpExecArray) => boolean;
};

const digitsOf = (s: string) => s.replace(/\D/g, "");

export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Words that follow `token:` in code and type annotations, not real secrets. */
const NOT_A_SECRET = new Set([
  "string", "number", "boolean", "bool", "null", "nil", "none", "undefined", "true", "false",
  "required", "optional", "any", "void", "object", "int", "str", "bytes", "secret", "password",
  "token", "value", "here", "changeme", "example", "your", "xxxx", "env",
]);

const BOUND = String.raw`(?:^|[^\w])`;

const MONTH = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
/** 03/14/1988, 1988-03-14, March 14, 1988 or 14 Mar 1988. */
const DATE = [
  String.raw`\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})`,
  String.raw`\d{4}[/.-]\d{1,2}[/.-]\d{1,2}`,
  MONTH + String.raw`\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}`,
  String.raw`\d{1,2}(?:st|nd|rd|th)?[\s-]+` + MONTH + String.raw`,?[\s-]+\d{4}`,
].join("|");

// Order is priority: when two findings overlap, the earlier rule wins.
const RULES: Rule[] = [
  // --- secrets -------------------------------------------------------------
  {
    category: "private key",
    group: "secret",
    re: /(-----BEGIN [A-Z ]*PRIVATE KEY-----)/g,
  },
  {
    category: "connection string",
    group: "secret",
    re: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@\S+)/gi,
  },
  {
    category: "API key",
    group: "secret",
    re: new RegExp(
      BOUND +
        String.raw`((?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}|sk-[A-Za-z0-9_-]{20,})(?![\w-])`,
      "g",
    ),
  },
  {
    category: "JWT",
    group: "secret",
    re: new RegExp(BOUND + String.raw`(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})`, "g"),
  },
  {
    category: "bearer token",
    group: "secret",
    re: /\bBearer\s+([A-Za-z0-9._~+/=-]{12,})/gi,
  },
  {
    category: "cookie",
    group: "secret",
    re: /\b(?:Set-)?Cookie\s*:\s*(\S.*)$/gi,
  },
  {
    category: "password or secret",
    group: "secret",
    re: /\b[\w-]*(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|credentials?|private[_-]?key|access[_-]?key)[\w-]*["']?\s*[:=]\s*["']?([^\s"',;]{4,})/gi,
    validate: (v) => /[A-Za-z0-9]/.test(v) && !NOT_A_SECRET.has(v.toLowerCase()) && !/^[{(<$[]/.test(v),
  },

  // --- personal ------------------------------------------------------------
  {
    category: "email",
    group: "personal",
    re: /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g,
  },
  {
    // Only a labelled date: on its own, a birthday looks like any other date.
    category: "date of birth",
    group: "personal",
    re: new RegExp(
      String.raw`\b(?:date\s+of\s+birth|birth\s*date|d\.?o\.?b\.?|born(?:\s+on)?)(?![a-z])\s*[:=-]?\s*(` + DATE + String.raw`)(?!\d)`,
      "gi",
    ),
  },
  {
    category: "card number",
    group: "personal",
    re: new RegExp(BOUND + String.raw`(\d(?:[ -]?\d){12,18})(?!\d)`, "g"),
    validate: (v) => {
      const d = digitsOf(v);
      return d.length >= 13 && d.length <= 19 && luhn(d);
    },
  },
  {
    category: "ID number",
    group: "personal",
    re: new RegExp(BOUND.replace("\\w", "\\d-") + String.raw`(\d{3}-\d{2}-\d{4})(?![\d-])`, "g"),
    validate: (v) => {
      const [a, g, s] = v.split("-");
      return a !== "000" && a !== "666" && a[0] !== "9" && g !== "00" && s !== "0000";
    },
  },
  {
    category: "phone number",
    group: "personal",
    re: new RegExp(
      BOUND.replace("\\w", "\\w.") +
        String.raw`((?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}|\+\d{1,3}[\s.-]?\d{2,4}(?:[\s.-]\d{2,5}){2,3})(?![\w.-])`,
      "g",
    ),
    validate: (v) => {
      const n = digitsOf(v).length;
      return n >= 10 && n <= 15;
    },
  },
  {
    category: "IBAN",
    group: "personal",
    re: new RegExp(BOUND + String.raw`([A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?)(?![\w])`, "g"),
    validate: (v) => digitsOf(v).length >= 10 && v.replace(/\s/g, "").length >= 15,
  },
  {
    category: "IP address",
    group: "personal",
    re: new RegExp(
      BOUND.replace("\\w", "\\d.") +
        String.raw`((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})(?!\d|\.\d)`,
      "g",
    ),
    validate: (v) => !/^(127\.|0\.0\.0\.0$|255\.255\.255\.255$)/.test(v),
  },

  // --- developer leaks -----------------------------------------------------
  {
    category: "file path",
    group: "dev",
    re: new RegExp(
      BOUND.replace("\\w", "\\w./~-") +
        String.raw`(/(?:Users|home)/[^\s"'<>|:;,)\]]+|/(?:private/)?var/folders/[^\s"'<>|:;,)\]]+)`,
      "g",
    ),
  },
  {
    category: "file path",
    group: "dev",
    re: /\b([A-Za-z]:\\(?:Users|Documents and Settings)\\[^\s"'<>|*?:;,)\]]+)/g,
  },
  {
    category: "network path",
    group: "dev",
    re: /(?:^|[^\\\w])(\\\\[\w.$-]+\\[^\s"'<>|]+)/g,
  },
  {
    category: "user@host",
    group: "dev",
    re: /\b([a-z_][a-z0-9_-]{0,31}@[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*)(?=[:\s]*(?:[~/%$#]|$))/gi,
  },
  {
    category: "internal host",
    group: "dev",
    re: /\b((?:[a-z0-9-]+\.)+(?:internal|corp|intranet|lan|local))\b/gi,
    // `.env.local`, `next.config.local` and friends are file names, not hosts.
    validate: (v) => !/^(?:env|config|settings|secrets?|development|production|test)\./i.test(v),
  },

  // --- catch-all -----------------------------------------------------------
  {
    category: "secret token",
    group: "secret",
    re: new RegExp(BOUND.replace("\\w", "\\w+/=-") + String.raw`([A-Za-z0-9+/_-]{32,}={0,2})(?![\w+/=-])`, "g"),
    // Hex hashes (git SHAs) top out at 4 bits of entropy; real tokens exceed it.
    validate: (v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v) && shannonEntropy(v) >= 4.2,
  },
];

type Span = { start: number; end: number; rect: Rect };

/** Character range of each OCR word in `line.text`, in order. */
function wordSpans(line: OcrLine): Span[] {
  const spans: Span[] = [];
  let from = 0;
  for (const w of line.words) {
    const i = line.text.indexOf(w.text, from);
    if (i < 0) return [];
    spans.push({ start: i, end: i + w.text.length, rect: w });
    from = i + w.text.length;
  }
  return spans;
}

const area = (r: Rect) => r.w * r.h;

function overlapRatio(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.max(1, Math.min(area(a), area(b)));
}

/** Sensitive text found in `lines`, one finding per distinct region. */
export function findSensitive(lines: OcrLine[]): Finding[] {
  const out: Finding[] = [];
  for (const line of lines) {
    const spans = wordSpans(line);
    const found: Finding[] = [];
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      for (let m = rule.re.exec(line.text); m; m = rule.re.exec(line.text)) {
        if (m[0].length === 0) rule.re.lastIndex++;
        const value = m[1];
        if (!value || (rule.validate && !rule.validate(value, m))) continue;
        const end = m.index + m[0].length;
        const start = end - value.length;
        const hit = spans.filter((s) => s.start < end && s.end > start).map((s) => s.rect);
        const rect = hit.length ? union(hit) : line;
        // A higher-priority rule already claimed this region.
        if (found.some((f) => overlapRatio(f.rect, rect) > 0.5)) continue;
        found.push({ rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h }, category: rule.category, group: rule.group, text: value });
      }
    }
    out.push(...found);
  }
  return out;
}
