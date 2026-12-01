import type { RowView } from "core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cellLook } from "../src/components/results-view";
import {
  backgroundOf,
  bodyTextColor,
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
    expect(parseColor("rgba(43, 43, 43, 1)")).toEqual(rgb(0x2b2b2b));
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
    expect(parseColor("color(srgb 0 0 0 / 1)")).toEqual(BLACK);
    expect(parseColor("rgb(10 20 30 / 0)")).toBeUndefined();
  });
});

describe("a colour that is not fully opaque is not the background", () => {
  it("any alpha below 1 is skipped, in rgb() and color(srgb ...)", () => {
    expect(parseColor("rgba(43, 43, 43, 0.5)")).toBeUndefined();
    expect(parseColor("rgb(43 43 43 / 10%)")).toBeUndefined();
    expect(parseColor("color(srgb 0 0 0 / 0.5)")).toBeUndefined();
  });

  it("backgroundOf walks up past a faint overlay to the next ancestor", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.style.backgroundColor = "rgb(10, 20, 30)";
    inner.style.backgroundColor = "rgba(255, 255, 255, 0.1)";
    outer.append(inner);
    document.body.append(outer);
    expect(backgroundOf(inner)).toEqual({ r: 10, g: 20, b: 30 });
    outer.remove();
  });
});

describe("the text colour the cells inherit", () => {
  const cellOf = (host: HTMLElement, color: string, selected: boolean) => {
    const tr = document.createElement("tr");
    if (selected) tr.setAttribute("data-p-selected", "true");
    const td = document.createElement("td");
    td.style.color = color;
    tr.append(td);
    host.append(tr);
  };

  it("is read from a row that is not selected, never from the selection", () => {
    const table = document.createElement("div");
    const body = document.createElement("tbody");
    table.append(body);
    document.body.append(table);
    cellOf(body, "rgb(255, 0, 0)", true);
    cellOf(body, "rgb(120, 108, 98)", false);
    expect(bodyTextColor(table, undefined)).toEqual({ r: 120, g: 108, b: 98 });
    table.remove();
  });

  it("falls back to the given element while there is no unselected row", () => {
    const table = document.createElement("div");
    const fb = document.createElement("div");
    fb.style.color = "rgb(1, 2, 3)";
    document.body.append(table, fb);
    expect(bodyTextColor(table, fb)).toEqual({ r: 1, g: 2, b: 3 });
    expect(bodyTextColor(undefined, undefined)).toBeUndefined();
    table.remove();
    fb.remove();
  });
});

describe("a fresh breach on a light and a dark table", () => {
  const fresh = {
    breachDay: 20_000,
    nowMs: 20_000 * 86_400_000,
    risk: "NONE",
    sort: {},
  } as unknown as RowView;
  const rgbOf = (text: string | undefined): Rgb => {
    const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(String(text));
    return { r: Number(m?.[1]), g: Number(m?.[2]), b: Number(m?.[3]) };
  };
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
    // The theme's text colour is not known here: the cell gets an explicit dark one that reads on the wash.
    const look = cellLook(fresh, "Latest breach", "ALL", cream);
    expect(look.color).toBeDefined();
    expect(contrast(rgbOf(look.color), washed)).toBeGreaterThanOrEqual(
      MIN_CONTRAST,
    );
  });

  it("a muted grey theme text that does not reach AA on the wash is replaced, a readable one is kept", () => {
    // The cream of the light theme and a muted grey that does not reach 4.5:1 on its wash.
    const cream = rgb(0xfdf4ee);
    const washed = bgOf(cream);
    const weak = { r: 150, g: 145, b: 140 };
    expect(contrast(weak, washed)).toBeLessThan(MIN_CONTRAST);
    const fixed = cellLook(fresh, "Latest breach", "ALL", cream, weak);
    expect(contrast(rgbOf(fixed.color), washed)).toBeGreaterThanOrEqual(
      MIN_CONTRAST,
    );
    const strong = rgb(0x333333);
    expect(
      cellLook(fresh, "Latest breach", "ALL", cream, strong).color,
    ).toBeUndefined();
  });

  it("the dark theme keeps its light text and gets an explicit one only when that does not read", () => {
    expect(
      cellLook(fresh, "Latest breach", "ALL", DARK_BG, rgb(0xe0e0e0)).color,
    ).toBeUndefined();
    const look = cellLook(
      fresh,
      "Latest breach",
      "ALL",
      DARK_BG,
      rgb(0x444444),
    );
    expect(look.color).toBeDefined();
  });

  it("a risk word on the light table is the light theme red and reads on it", () => {
    const cream = rgb(0xfdf4ee);
    const high = { ...fresh, risk: "HIGH" } as unknown as RowView;
    const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(
      String(cellLook(high, "Risk", "ALL", cream).color),
    );
    const text = { r: Number(m?.[1]), g: Number(m?.[2]), b: Number(m?.[3]) };
    expect(text).toEqual(riskText("HIGH", false));
    expect(contrast(text, cream)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it("a dark background gets a dark wash", () => {
    expect(isDark(bgOf(DARK_BG))).toBe(true);
  });
});

type RiskColors = {
  parseColor: (text: string) => Rgb | undefined;
};

describe("the canvas conversion of colours the regexes do not know", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  /** A 2d context whose fillStyle keeps only valid text (a real one ignores what it cannot parse). */
  function stubCanvas(pixel: number[], context: boolean = true): void {
    let style = "#000000";
    const ctx = {
      get fillStyle() {
        return style;
      },
      set fillStyle(v: string) {
        if (v.startsWith("oklch(") || v.startsWith("#")) style = v;
      },
      clearRect: () => undefined,
      fillRect: () => undefined,
      getImageData: () => ({ data: pixel }),
    };
    vi.spyOn(document, "createElement").mockImplementation(
      () => ({ getContext: () => (context ? ctx : null) }) as never,
    );
  }

  const fresh = async (): Promise<RiskColors> => {
    vi.resetModules();
    return import("../src/components/risk-colors");
  };

  it("an oklch colour comes back as the canvas's pixel", async () => {
    stubCanvas([37, 39, 45, 255]);
    const m = await fresh();
    expect(m.parseColor("oklch(0.2732 0.0115 271)")).toEqual({
      r: 37,
      g: 39,
      b: 45,
    });
  });

  it("text that is not a colour, a transparent pixel and a missing canvas give undefined", async () => {
    stubCanvas([37, 39, 45, 255]);
    expect((await fresh()).parseColor("nonsense")).toBeUndefined();
    stubCanvas([37, 39, 45, 0]);
    expect(
      (await fresh()).parseColor("oklch(0.2732 0.0115 271)"),
    ).toBeUndefined();
    stubCanvas([37, 39, 45, 255], false);
    expect(
      (await fresh()).parseColor("oklch(0.2732 0.0115 271)"),
    ).toBeUndefined();
  });

  it("an oklch colour with an alpha below 1 is skipped like a transparent one", async () => {
    stubCanvas([37, 39, 45, 26]);
    expect(
      (await fresh()).parseColor("oklch(0.2732 0.0115 271 / 0.1)"),
    ).toBeUndefined();
  });

  it("the answer for a text is kept: the canvas is asked once", async () => {
    stubCanvas([1, 2, 3, 255]);
    const m = await fresh();
    m.parseColor("oklch(0.5 0.01 100)");
    m.parseColor("oklch(0.5 0.01 100)");
    expect(document.createElement).toHaveBeenCalledTimes(1);
    expect(m.parseColor("oklch(0.5 0.01 100)")).toEqual({ r: 1, g: 2, b: 3 });
  });
});
