import type { RowView } from "core";
import { describe, expect, it } from "vitest";

import { cellLook } from "../src/components/results-view";
import {
  contrast,
  isDark,
  MIN_CONTRAST,
  parseColor,
  readable,
  type Rgb,
  riskText,
  wash,
} from "../src/components/risk-colors";

// Port of Java RiskColorsTest.

const rgb = (hex: number): Rgb => ({
  r: (hex >> 16) & 0xff,
  g: (hex >> 8) & 0xff,
  b: hex & 0xff,
});
const WHITE = rgb(0xffffff);
const BLACK = rgb(0x000000);
const LIGHT_BG = WHITE;
const DARK_BG = rgb(0x2b2b2b);
/** Table backgrounds of both themes, the striped rows included. */
const LIGHT_ROWS = [LIGHT_BG, rgb(0xeeeeee), rgb(0xf2f2f2)];
const DARK_ROWS = [DARK_BG, rgb(0x383838), rgb(0x333333)];

describe("RiskColors", () => {
  it("riskColorsMeetContrastOnEveryRow", () => {
    for (const r of ["HIGH", "MEDIUM"] as const) {
      for (const bg of LIGHT_ROWS) {
        const c = riskText(r, false);
        expect(c).toBeDefined();
        expect(contrast(c as Rgb, bg)).toBeGreaterThanOrEqual(4.5);
      }
      for (const bg of DARK_ROWS) {
        expect(isDark(bg)).toBe(true);
        const c = riskText(r, true);
        expect(c).toBeDefined();
        expect(contrast(c as Rgb, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("colorsAreTheSpecOnes", () => {
    expect(riskText("HIGH", false)).toEqual(rgb(0xc62828));
    expect(riskText("HIGH", true)).toEqual(rgb(0xff7b7b));
    expect(riskText("MEDIUM", false)).toEqual(rgb(0xa84d08));
    expect(riskText("MEDIUM", true)).toEqual(rgb(0xf59e0b));
    expect(riskText("LOW", false)).toBeUndefined();
    expect(riskText("NONE", true)).toBeUndefined();
  });

  it("contrastIsTheWcagRatio", () => {
    expect(contrast(BLACK, WHITE)).toBeCloseTo(21, 2);
    expect(contrast(WHITE, BLACK)).toBeCloseTo(21, 2);
    expect(contrast(DARK_BG, DARK_BG)).toBeCloseTo(1, 3);
    expect(contrast(rgb(0x767676), WHITE)).toBeCloseTo(4.54, 2);
  });

  it("darkMeansADimBackground", () => {
    expect(isDark(DARK_BG)).toBe(true);
    expect(isDark(LIGHT_BG)).toBe(false);
    expect(isDark(rgb(0x808080))).toBe(false);
    expect(isDark(rgb(0x7e7e7e))).toBe(true);
    expect(isDark(undefined)).toBe(false);
  });

  it("readableFallsBackWhenFaint", () => {
    const fallback = "theme";
    expect(readable(rgb(0x767676), fallback, WHITE)).toEqual(rgb(0x767676));
    expect(readable(rgb(0x999999), fallback, WHITE)).toBe(fallback);
    expect(readable(undefined, fallback, WHITE)).toBe(fallback);
    expect(readable(rgb(0x999999), fallback, undefined)).toBe(fallback);
  });

  it("aWashKeepsTextReadableOnBothThemes", () => {
    const washedLight = wash(WHITE, "MEDIUM");
    const washedDark = wash(DARK_BG, "MEDIUM");
    expect(washedLight).not.toEqual(WHITE);
    expect(washedDark).not.toEqual(DARK_BG);
    expect(contrast(BLACK, washedLight)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(contrast(rgb(0xbbbbbb), washedDark)).toBeGreaterThanOrEqual(
      MIN_CONTRAST,
    );
    expect(wash(WHITE, "LOW")).toEqual(WHITE);
  });

  it("a computed colour is read as RGB and a transparent one is not a colour", () => {
    expect(parseColor("rgb(43, 43, 43)")).toEqual(rgb(0x2b2b2b));
    expect(parseColor("rgba(43, 43, 43, 0.5)")).toEqual(rgb(0x2b2b2b));
    expect(parseColor("rgba(0, 0, 0, 0)")).toBeUndefined();
    expect(parseColor("transparent")).toBeUndefined();
    expect(parseColor("")).toBeUndefined();
  });

  it("colour functions a theme computes to are read, not dropped", () => {
    expect(parseColor("color(srgb 0.992 0.957 0.933)")).toEqual({
      r: 253,
      g: 244,
      b: 238,
    });
    expect(parseColor("color(srgb 1 1 1 / 0)")).toBeUndefined();
    expect(parseColor("color(srgb 0 0 0 / 0.5)")).toEqual(BLACK);
    expect(parseColor("rgb(10 20 30 / 0)")).toBeUndefined();
  });
});

describe("a fresh breach on a light and a dark table", () => {
  const fresh = {
    breachDay: 20_000,
    nowMs: 20_000 * 86_400_000,
    risk: "NONE",
    sort: {},
  } as unknown as RowView;
  const bgOf = (b: Rgb): Rgb => {
    const look = cellLook(fresh, "Latest breach", "ALL", b);
    const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(String(look.background));
    return { r: Number(m?.[1]), g: Number(m?.[2]), b: Number(m?.[3]) };
  };

  it("a light background gets a light wash, not a dark bar", () => {
    const cream = rgb(0xfdf4ee);
    const washed = bgOf(cream);
    expect(isDark(washed)).toBe(false);
    expect(contrast(washed, cream)).toBeLessThan(1.3);
  });

  it("a dark background gets a dark wash", () => {
    expect(isDark(bgOf(DARK_BG))).toBe(true);
  });
});
