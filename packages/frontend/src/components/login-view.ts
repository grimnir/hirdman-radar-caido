/** A piece of a text, and whether it is a match of the search. */
interface Segment {
  readonly text: string;
  readonly hit: boolean;
}

/** The most matches marked: a long page with the word on every line is shown, but not marked all through. */
const MAX_HITS = 500;

/** The text in pieces, the matches of `needle` (case does not matter) marked; a single piece without a needle. */
export function segments(text: string, needle: string): Segment[] {
  if (needle === "") return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const word = needle.toLowerCase();
  const out: Segment[] = [];
  let from = 0;
  let hits = 0;
  while (hits < MAX_HITS) {
    const at = lower.indexOf(word, from);
    if (at < 0) break;
    if (at > from) out.push({ text: text.slice(from, at), hit: false });
    out.push({ text: text.slice(at, at + word.length), hit: true });
    from = at + word.length;
    hits++;
  }
  if (from < text.length) out.push({ text: text.slice(from), hit: false });
  return out;
}
