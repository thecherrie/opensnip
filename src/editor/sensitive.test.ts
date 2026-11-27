import { describe, expect, it } from "vitest";
import { union, type OcrLine } from "./redact";
import { findSensitive, luhn, shannonEntropy } from "./sensitive";

/** One OCR line of 10px-wide characters, words split on whitespace. */
const mkLine = (text: string, y = 0): OcrLine => {
  const words: OcrLine["words"] = [];
  for (const m of text.matchAll(/\S+/g)) {
    words.push({ text: m[0], x: m.index! * 10, y, w: m[0].length * 10, h: 10 });
  }
  return { text, ...union(words), words };
};

const scan = (text: string) => findSensitive([mkLine(text)]);
const texts = (text: string) => scan(text).map((f) => f.text);

describe("personal data", () => {
  it("finds emails", () => {
    expect(texts("contact jane.doe+x@example.co.uk now")).toEqual(["jane.doe+x@example.co.uk"]);
    expect(texts("no at-sign here, or @handle")).toEqual([]);
  });

  it("finds labelled dates of birth, in several formats", () => {
    for (const date of ["03/14/1988", "1988-03-14", "14.03.88", "March 14, 1988", "14 Mar 1988"]) {
      expect(texts(`Date of birth: ${date}`)).toEqual([date]);
    }
    expect(texts("DOB 3/4/1990")).toEqual(["3/4/1990"]);
    expect(texts("D.O.B.: 03/14/1988")).toEqual(["03/14/1988"]);
    expect(texts("Born on 2 June 1975 in Leeds")).toEqual(["2 June 1975"]);
  });

  it("leaves unlabelled dates alone", () => {
    expect(texts("Due date: 03/14/2026")).toEqual([]);
    expect(texts("Updated March 14, 2026")).toEqual([]);
    expect(texts("Stubborn 03/14/2026")).toEqual([]);
  });

  it("finds card numbers that pass Luhn, across words", () => {
    const f = scan("card 4111 1111 1111 1111 exp");
    expect(f.map((x) => x.category)).toEqual(["card number"]);
    // One box covering all four words, none of "card" or "exp".
    expect(f[0].rect).toEqual({ x: 50, y: 0, w: 190, h: 10 });
    expect(texts("order 4111 1111 1111 1112")).toEqual([]);
  });

  it("finds SSN-style IDs but not invalid ones", () => {
    expect(texts("ssn 123-45-6789")).toEqual(["123-45-6789"]);
    expect(texts("ssn 000-12-3456")).toEqual([]);
    expect(texts("ref 2024-01-15")).toEqual([]);
  });

  it("finds phone numbers with separators only", () => {
    expect(texts("call (555) 123-4567")).toEqual(["(555) 123-4567"]);
    expect(texts("call +1 555-123-4567 today")).toEqual(["+1 555-123-4567"]);
    expect(texts("id 5551234567")).toEqual([]);
    expect(texts("version 1.2.3")).toEqual([]);
  });

  it("finds IP addresses except loopback", () => {
    expect(texts("ssh 192.168.1.20")).toEqual(["192.168.1.20"]);
    expect(texts("listening on 127.0.0.1")).toEqual([]);
    expect(texts("999.1.1.1")).toEqual([]);
  });
});

describe("secrets", () => {
  it("finds well-known key formats", () => {
    expect(texts("key AKIAIOSFODNN7EXAMPLE")).toEqual(["AKIAIOSFODNN7EXAMPLE"]);
    expect(texts("ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8")).toHaveLength(1);
    expect(texts("sk-ant-api03-abcdefghijklmnopqrstuvwxyz")).toHaveLength(1);
    expect(texts("-----BEGIN RSA PRIVATE KEY-----")).toEqual(["-----BEGIN RSA PRIVATE KEY-----"]);
  });

  it("finds JWTs", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r";
    expect(texts(`jwt ${jwt}`)).toEqual([jwt]);
  });

  it("hides the value after password/secret/token labels", () => {
    expect(texts("password: hunter2")).toEqual(["hunter2"]);
    expect(texts("DB_PASSWORD=s3cr3tvalue")).toEqual(["s3cr3tvalue"]);
    expect(texts("export STRIPE_SECRET_KEY=abc12345")).toEqual(["abc12345"]);
    expect(texts("api_key = 'zzzz9999'")).toEqual(["zzzz9999"]);
  });

  it("ignores type annotations and masked values", () => {
    expect(texts("token: string")).toEqual([]);
    expect(texts("password: ••••••••")).toEqual([]);
    expect(texts("secret: null")).toEqual([]);
  });

  it("finds bearer tokens, cookies and credentialed URLs", () => {
    expect(texts("Authorization: Bearer abcDEF123456xyz")).toEqual(["abcDEF123456xyz"]);
    expect(texts("Cookie: sid=abc123; theme=dark")).toEqual(["sid=abc123; theme=dark"]);
    expect(texts("DATABASE_URL=postgres://user:pass@db.example.com/app")).toEqual([
      "postgres://user:pass@db.example.com/app",
    ]);
  });

  it("flags long random tokens but not git hashes or prose", () => {
    expect(texts("id Zk9XqP2mR7vL4tN8bC3wY6hJ1dF5gS0aQeU")).toHaveLength(1);
    expect(texts("commit 9fceb02d0ae598e95dc970b74767f19372d61af8")).toEqual([]);
    expect(texts("internationalization-and-localization-settings")).toEqual([]);
  });
});

describe("developer leaks", () => {
  it("finds home-directory paths", () => {
    expect(texts("at /Users/jane/app/src/main.rs")).toEqual(["/Users/jane/app/src/main.rs"]);
    expect(texts("cd /home/jane/projects")).toEqual(["/home/jane/projects"]);
    expect(texts(String.raw`C:\Users\Jane\Desktop\a.txt`)).toEqual([String.raw`C:\Users\Jane\Desktop\a.txt`]);
    expect(texts("/var/folders/zz/abc123/T/tmp.x")).toHaveLength(1);
  });

  it("stops a path at the line:column suffix", () => {
    expect(texts("/Users/jane/app/x.js:12:5")).toEqual(["/Users/jane/app/x.js"]);
  });

  it("leaves relative paths and localhost alone", () => {
    expect(texts("src/main.rs ./foo ../bar ~/dev")).toEqual([]);
    expect(texts("http://localhost:3000/api")).toEqual([]);
    expect(texts("/usr/local/bin/node")).toEqual([]);
  });

  it("finds shell prompts and ssh targets", () => {
    expect(texts("jane@macbook ~ %")).toEqual(["jane@macbook"]);
    expect(texts("jane@macbook:~/dev$")).toEqual(["jane@macbook"]);
  });

  it("finds internal hostnames but not .env.local", () => {
    expect(texts("host build01.corp")).toEqual(["build01.corp"]);
    expect(texts("edit .env.local")).toEqual([]);
  });
});

describe("findSensitive", () => {
  it("reports nothing on ordinary text", () => {
    expect(scan("The quick brown fox jumps over the lazy dog")).toEqual([]);
    expect(findSensitive([])).toEqual([]);
  });

  it("scans every line and does not double-report overlaps", () => {
    const lines = [mkLine("jane@example.com", 0), mkLine("password: hunter2", 20)];
    const f = findSensitive(lines);
    expect(f.map((x) => x.text)).toEqual(["jane@example.com", "hunter2"]);
    expect(f[1].rect.y).toBe(20);
    expect(scan("postgres://u:p@h.example.com/db")).toHaveLength(1);
  });

  it("falls back to the whole line when words don't line up", () => {
    const line = mkLine("jane@example.com");
    line.words = [{ text: "different", x: 0, y: 0, w: 10, h: 10 }];
    expect(findSensitive([line])[0].rect).toMatchObject({ x: line.x, w: line.w });
  });
});

describe("helpers", () => {
  it("luhn", () => {
    expect(luhn("4111111111111111")).toBe(true);
    expect(luhn("4111111111111112")).toBe(false);
  });
  it("entropy", () => {
    expect(shannonEntropy("aaaa")).toBe(0);
    expect(shannonEntropy("abcd")).toBe(2);
  });
});
