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

/** A computed CSS colour as RGB; undefined for anything else and for a transparent colour. */
export function parseColor(text: string): Rgb | undefined {
  const m = COLOR.exec(text.trim());
  if (m === null) return undefined;
  const alpha = m[4] === undefined ? 1 : Number.parseFloat(m[4]);
  if (alpha === 0) return undefined;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
}

/** The first opaque background colour of the element or its parents; undefined when none is set. */
export function backgroundOf(el: Element | undefined): Rgb | undefined {
  for (let e = el; e !== undefined; e = e.parentElement ?? undefined) {
    const c = parseColor(getComputedStyle(e).backgroundColor);
    if (c !== undefined) return c;
  }
  return undefined;
}
