import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return e.name.endsWith(".ts") ? [path] : [];
  });
}

describe("core stays free of Caido", () => {
  it("noSourceFileImportsFromCaido", () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      // from "x", import "x" (side effect), import("x"), require("x")
      expect(readFileSync(file, "utf8"), file).not.toMatch(
        /(from\s*|import\s*\(?\s*|require\s*\(\s*)["'](caido:|@caido\/)/,
      );
    }
  });
});

describe("the check itself", () => {
  const PATTERN =
    /(from\s*|import\s*\(?\s*|require\s*\(\s*)["'](caido:|@caido\/)/;

  it("catchesEveryFormOfImport", () => {
    for (const text of [
      'import { x } from "@caido/sdk-backend";',
      "import 'caido:utils';",
      'import "@caido/sdk-backend";',
      'const m = await import("caido:utils");',
      'const m = require("@caido/sdk-frontend");',
    ]) {
      expect(text).toMatch(PATTERN);
    }
    expect([
      'import { x } from "./caido-like";',
      'import "vitest";',
    ]).not.toEqual(expect.arrayContaining([expect.stringMatching(PATTERN)]));
  });
});
