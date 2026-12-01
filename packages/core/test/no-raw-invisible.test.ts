import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const PACKAGES = path.resolve(__dirname, "../..");

// Format, line and paragraph separators, spaces other than U+0020, variation selectors, the combining grapheme joiner,
// and control characters other than tab, line feed and carriage return. A reader (and GitHub) cannot see these, so a
// test that needs one writes it as an escape.
const INVISIBLE =
  /[\p{Cf}\p{Zl}\p{Zp}\p{Cc}\u034F\uFE00-\uFE0F\u180B-\u180F\u3164\uFFA0]|(?![ ])\p{Zs}/u;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      return e.name === "node_modules" || e.name === "dist" ? [] : sources(p);
    }
    return /\.(vue|ts)$/.test(e.name) ? [p] : [];
  });
}

describe("package sources", () => {
  it("hold no raw invisible or bidirectional character, only escapes", () => {
    const files = sources(PACKAGES);
    expect(files.length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const f of files) {
      readFileSync(f, "utf8")
        .split(/\r?\n/)
        .forEach((line, i) => {
          const m = INVISIBLE.exec(line.replaceAll("\t", " "));
          if (m !== null) {
            const code = (m[0].codePointAt(0) ?? 0)
              .toString(16)
              .toUpperCase()
              .padStart(4, "0");
            offenders.push(`${path.relative(PACKAGES, f)}:${i + 1} U+${code}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});
