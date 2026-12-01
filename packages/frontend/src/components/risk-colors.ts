import type { Risk } from "core";

/** Port of Burp's RiskColors: risk text colours for a light and a dark theme, the wash and the WCAG contrast check. */

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export const MIN_CONTRAST = 4.5;
const WASH = 0.18;

const rgb = (hex: number): Rgb => ({
  r: (hex >> 16) & 0xff,
  g: (hex >> 8) & 0xff,
  b: hex & 0xff,
});

const HIGH_LIGHT = rgb(0xc62828);
const HIGH_DARK = rgb(0xff7b7b);
const MEDIUM_LIGHT = rgb(0xa84d08);
const MEDIUM_DARK = rgb(0xf59e0b);

/** Undefined for Low and none: those use the theme's text colour. */
export function riskText(r: Risk, dark: boolean): Rgb | undefined {
  switch (r) {
    case "HIGH":
      return dark ? HIGH_DARK : HIGH_LIGHT;
    case "MEDIUM":
      return dark ? MEDIUM_DARK : MEDIUM_LIGHT;
    default:
      return undefined;
  }
}

/** A background darker than half brightness means the dark theme. */
export function isDark(background: Rgb | undefined): boolean {
  if (background === undefined) return false;
  return Math.max(background.r, background.g, background.b) / 255 < 0.5;
}

const mix = (base: number, wash: number): number =>
  Math.round(base * (1 - WASH) + wash * WASH);

/** The background with a soft wash of the risk's text colour; the background itself for Low and none. */
export function wash(background: Rgb, r: Risk): Rgb {
  const c = riskText(r, isDark(background));
  if (c === undefined) return background;
  return {
    r: mix(background.r, c.r),
    g: mix(background.g, c.g),
    b: mix(background.b, c.b),
  };
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function luminance(c: Rgb): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/** WCAG 2 contrast ratio, 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `preferred` when it reads well on `background`, else `fallback`. */
export function readable<F>(
  preferred: Rgb | undefined,
  fallback: F,
  background: Rgb | undefined,
): Rgb | F {
  if (
    preferred === undefined ||
    background === undefined ||
    contrast(preferred, background) < MIN_CONTRAST
  ) {
    return fallback;
  }
  return preferred;
}

export function css(c: Rgb): string {
  return `rgb(${c.r}, ${c.g}, ${c.b})`;
}

const COLOR =
  /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)$/;
const SRGB =
  /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/;

const alphaOf = (text: string | undefined): number => {
  if (text === undefined) return 1;
  const a = Number.parseFloat(text);
  return text.endsWith("%") ? a / 100 : a;
};

let probe: CanvasRenderingContext2D | undefined;
let probed = false;

/**
 * Any other CSS colour (oklch, oklab, lab, hsl, hex, a name): the browser's own canvas converts it to sRGB. Undefined
 * where there is no canvas or the text is not a colour.
 */
function viaCanvas(text: string): Rgb | undefined {
  if (converted.has(text)) return converted.get(text);
  const c = convert(text);
  // Theme colours repeat on every read, so the answers are kept; the cache stays small.
  if (converted.size >= CACHE_MAX) converted.clear();
  converted.set(text, c);
  return c;
}

const CACHE_MAX = 64;
const converted = new Map<string, Rgb | undefined>();

function convert(text: string): Rgb | undefined {
  try {
    if (!probed) {
      probed = true;
      probe =
        document
          .createElement("canvas")
          .getContext("2d", { willReadFrequently: true }) ?? undefined;
    }
    if (probe === undefined) return undefined;
    // A text that is not a colour leaves fillStyle as it was, so two different starts tell it apart.
    probe.fillStyle = "#000000";
    probe.fillStyle = text;
    const first = probe.fillStyle;
    probe.fillStyle = "#ffffff";
    probe.fillStyle = text;
    if (first !== probe.fillStyle) return undefined;
    probe.clearRect(0, 0, 1, 1);
    probe.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
    if (
      r === undefined ||
      g === undefined ||
      b === undefined ||
      a === undefined ||
      a < 255
    )
      return undefined;
    return { r, g, b };
  } catch {
    return undefined;
  }
}

/**
 * A computed CSS colour as RGB; undefined for anything else and for a colour that is not fully opaque (the background
 * then comes from the next ancestor). Browsers give `rgb()` for
 * plain colours but `color(srgb ...)`, `oklch()` and the like for what a theme builds with colour functions.
 */
export function parseColor(text: string): Rgb | undefined {
  const t = text.trim();
  const m = COLOR.exec(t);
  if (m !== null) {
    if (alphaOf(m[4]) < 1) return undefined;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }
  const c = SRGB.exec(t);
  if (c !== null) {
    if (alphaOf(c[4]) < 1) return undefined;
    const ch = (v: string | undefined): number =>
      Math.min(255, Math.round(Number(v) * 255));
    return { r: ch(c[1]), g: ch(c[2]), b: ch(c[3]) };
  }
  if (t === "" || t === "transparent") return undefined;
  return viaCanvas(t);
}

/** The first opaque background colour of the element or its parents; undefined when none is set. */
export function backgroundOf(el: Element | undefined): Rgb | undefined {
  for (let e = el; e !== undefined; e = e.parentElement ?? undefined) {
    const c = parseColor(getComputedStyle(e).backgroundColor);
    if (c !== undefined) return c;
  }
  return undefined;
}

/**
 * The text colour the cells of a table inherit: that of a body cell of a row that is not selected (a selected row
 * has the selection's own colours), or of `fallback` while there is no such row. Undefined when it cannot be read.
 */
export function bodyTextColor(
  table: Element | undefined,
  fallback: Element | undefined,
): Rgb | undefined {
  const cell =
    table?.querySelector("tbody tr:not([data-p-selected='true']) td") ??
    fallback;
  return cell instanceof Element
    ? parseColor(getComputedStyle(cell).color)
    : undefined;
}
