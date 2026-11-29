import { createHash } from "node:crypto";

// Pulls the json examples out of the server's API document, so the parsers are tested on what the document shows.
// Only examples that are valid JSON become fixtures; the others (they use an ellipsis for omitted parts) are listed
// as skipped. A block with anything that looks like a secret, an address or a foreign host stops the run.

const SUBSTITUTE_EMAIL = "user@example.com";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const EMAIL_ALL = new RegExp(EMAIL.source, "g");
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const LONG_HEX = /[0-9a-fA-F]{32,}/;
const SECRETISH = /(?:api[_-]?key|secret|token|bearer|password)\s*[:=]\s*\S/i;
const HOST = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi;
const OK_HOSTS = [
  "example.com",
  "example.org",
  "example.net",
  "hirdman.pro",
  "github.com",
];

/** One example: the file name (without .json), where it stood in the document, and its content. */
interface Fixture {
  readonly name: string;
  readonly line: number;
  readonly json: Record<string, unknown>;
}

/** What a document gives: the fixtures, the examples that are not valid JSON, and how many emails were replaced. */
interface Extracted {
  readonly fixtures: Fixture[];
  readonly skipped: string[];
  readonly emails: number;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function slug(heading: string): string {
  const s = heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s.length > 60 ? s.slice(0, 60).replace(/-+$/, "") : s;
}

function strictObject(text: string): Record<string, unknown> | undefined {
  try {
    const e = JSON.parse(text) as unknown;
    return typeof e === "object" && e !== null && !Array.isArray(e)
      ? (e as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Replaces email addresses in every string value; returns how many values changed. */
function replaceEmails(e: unknown): number {
  let count = 0;
  const visit = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (EMAIL.test(v)) {
        count++;
        return v.replace(EMAIL_ALL, SUBSTITUTE_EMAIL);
      }
      return v;
    }
    count += replaceEmails(v);
    return v;
  };
  if (Array.isArray(e)) {
    e.forEach((v, i) => {
      e[i] = visit(v);
    });
  } else if (typeof e === "object" && e !== null) {
    const o = e as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      o[k] = visit(o[k]);
    }
  }
  return count;
}

function checkString(name: string, s: string): void {
  if (
    EMAIL.test(s.replaceAll(SUBSTITUTE_EMAIL, "")) ||
    IPV4.test(s) ||
    LONG_HEX.test(s) ||
    SECRETISH.test(s)
  ) {
    throw new Error(
      `fixture ${name} holds a value that looks like real data; drop it from the example by hand: ${s}`,
    );
  }
  for (const m of s.matchAll(HOST)) {
    const h = m[0].toLowerCase();
    if (!OK_HOSTS.some((ok) => h === ok || h.endsWith(`.${ok}`))) {
      throw new Error(
        `fixture ${name} names a host that is not an example: ${h}`,
      );
    }
  }
}

/** Stops on anything that is not a neutral example value. */
function check(name: string, e: unknown): void {
  if (typeof e === "string") {
    checkString(name, e);
  } else if (Array.isArray(e)) {
    e.forEach((v) => {
      check(name, v);
    });
  } else if (typeof e === "object" && e !== null) {
    for (const [k, v] of Object.entries(e)) {
      checkString(name, k);
      check(name, v);
    }
  }
}

/** Reads every json block; a name comes from the heading above the block. */
export function extract(markdown: string): Extracted {
  const fixtures: Fixture[] = [];
  const skipped: string[] = [];
  const uses = new Map<string, number>();
  let emails = 0;
  let heading = "document";
  const lines = markdown.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith("```")) {
      const start = i;
      let block = "";
      while (++i < lines.length && !(lines[i] ?? "").startsWith("```")) {
        block += `${lines[i] ?? ""}\n`;
      }
      if (line.trim() !== "```json") continue;
      const base = slug(heading);
      const n = (uses.get(base) ?? 0) + 1;
      uses.set(base, n);
      const name = n === 1 ? base : `${base}-${n}`;
      const json = strictObject(block);
      if (json === undefined) {
        skipped.push(`${name} (document line ${start + 1})`);
        continue;
      }
      emails += replaceEmails(json);
      check(name, json);
      fixtures.push({ name, line: start + 1, json });
    } else if (line.startsWith("#")) {
      heading = line.replace(/^#+\s*/, "");
    }
  }
  return { fixtures, skipped, emails };
}
