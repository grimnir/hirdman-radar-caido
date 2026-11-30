import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(vue|ts)$/.test(e.name) ? [p] : [];
  });
}

describe("frontend sources", () => {
  it("frontend sources contain no v-html", () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((f) =>
      /v-html|innerHTML|outerHTML|insertAdjacentHTML/.test(
        readFileSync(f, "utf8"),
      ),
    );
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });
});
