/**
 * Port of Burp's NameColumn: a column as wide as its longest name, measured with the cell font, up to about half of the
 * visible table, and never narrower than its header. A drag by the user is kept until `reset`.
 */

/** Room for the sort arrow and the sub-pixel rounding of the font, as Burp's NameColumn.MARGIN. */
export const MARGIN = 24;

interface FitInput {
  readonly names: readonly string[];
  /** Width of a text in the cell font, in px. */
  readonly measure: (text: string) => number;
  /** Width of the header text, in px. */
  readonly header: number;
  /** Padding of the cell, left and right, in px. */
  readonly padding: number;
  /** The visible width of the table; 0 or less when not known. */
  readonly visible: number;
}

/** The width in px: the longest name or the header, plus padding and margin, capped at half of the visible table. */
export function fitWidth(i: FitInput): number {
  let width = i.header;
  for (const name of i.names) width = Math.max(width, i.measure(name));
  const extra = i.padding + MARGIN;
  width += extra;
  if (i.visible > 0) {
    width = Math.min(width, Math.max(i.visible / 2, i.header + extra));
  }
  return Math.round(width);
}

/** The fitted width of one column, kept as the user dragged it once that happened. */
export class NameColumn {
  private dragged = false;
  private current = 0;

  get width(): number {
    return this.current;
  }

  /** The user dragged the column: the fit leaves it alone until `reset`. */
  drag(): void {
    this.dragged = true;
  }

  /** Forget a manual width: the next fit applies. */
  reset(): void {
    this.dragged = false;
  }

  /** Fits the column unless the user dragged it; returns the width in force. */
  refit(i: FitInput): number {
    if (!this.dragged) this.current = fitWidth(i);
    return this.current;
  }
}
