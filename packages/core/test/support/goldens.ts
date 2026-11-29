import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The golden files of the 0.3 formats, under test/fixtures/format. Tests only read them. `project-0.2.json` is history and
 * is never regenerated, nor are the `*-0.1.0.json` and `*-0.2.0.json` files: the v0.1.0 and v0.2.0 builds wrote them from
 * one synthetic check.
 */
const DIR = join(import.meta.dirname, "..", "fixtures", "format");

export function readGolden(name: string): string {
  return readFileSync(join(DIR, name), "utf8");
}
