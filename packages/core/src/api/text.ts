export const MAX_TEXT = 300;

const GAP = /^[\p{Cc}\p{Z}\p{Cf}]$/u;

function isHighSurrogate(c: string): boolean {
  const code = c.charCodeAt(0);
  return code >= 0xd800 && code <= 0xdbff;
}

/** Server text made safe for one-line display: control, format and space runs become one space, 300 chars max. */
export function oneLine(s: string): string {
  const b: string[] = [];
  let gap = false;
  for (let i = 0; i < s.length && b.length < MAX_TEXT; i++) {
    const c = s.charAt(i);
    if (GAP.test(c)) {
      gap = b.length > 0;
      continue;
    }
    if (gap) {
      b.push(" ");
      gap = false;
      if (b.length === MAX_TEXT) {
        break;
      }
    }
    b.push(c);
  }
  const last = b[b.length - 1];
  if (last !== undefined && (last === " " || isHighSurrogate(last))) {
    b.pop();
  }
  return b.join("");
}
