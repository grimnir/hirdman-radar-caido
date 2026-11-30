import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// The plugin never sends the radar server an API key: no file under any package's src names the header.
const PACKAGES = join(import.meta.dirname, "..", "..");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return files(path);
    return [path];
  });
}

describe("no API key", () => {
  it("no file under packages/*/src mentions X-API-Key", () => {
    const sources = readdirSync(PACKAGES, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .flatMap((e) => {
        const src = join(PACKAGES, e.name, "src");
        try {
          return files(src);
        } catch {
          return [];
        }
      });
    expect(sources.some((f) => f.includes(join("backend", "src")))).toBe(true);
    expect(sources.some((f) => f.includes(join("core", "src")))).toBe(true);
    for (const file of sources) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/x-api-key/i);
    }
  });
});
