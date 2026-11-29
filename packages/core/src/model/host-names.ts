const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
/** Zones that never resolve on the internet; arpa covers home.arpa and reverse lookups. */
const INTERNAL_ZONES = new Set([
  "local",
  "localdomain",
  "internal",
  "intranet",
  "lan",
  "corp",
  "home",
  "arpa",
  "localhost",
  "test",
  "invalid",
  "example",
  "onion",
]);

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

function digit(d: number): string {
  return String.fromCharCode(d < 26 ? d + 97 : d + 22);
}

/** RFC 3492 encoding of one label that has non-ASCII characters. */
function punycode(label: string): string {
  const cps = Array.from(label, (c) => c.codePointAt(0) ?? 0);
  let out = cps
    .filter((c) => c < 128)
    .map((c) => String.fromCharCode(c))
    .join("");
  const basic = out.length;
  let handled = basic;
  if (basic > 0) out += "-";
  let n = INITIAL_N;
  let delta = 0;
  let bias = INITIAL_BIAS;
  while (handled < cps.length) {
    const m = Math.min(...cps.filter((c) => c >= n));
    delta += (m - n) * (handled + 1);
    n = m;
    for (const c of cps) {
      if (c < n) delta++;
      if (c === n) {
        let q = delta;
        for (let k = BASE; ; k += BASE) {
          const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
          if (q < t) break;
          out += digit(t + ((q - t) % (BASE - t)));
          q = Math.floor((q - t) / (BASE - t));
        }
        out += digit(q);
        bias = adapt(delta, handled + 1, handled === basic);
        delta = 0;
        handled++;
      }
    }
    delta++;
    n++;
  }
  return out;
}

/** UTS #46 "ignored" characters: soft hyphen, combining grapheme joiner, Mongolian variation selectors, zero-width space, word joiner, variation selectors, BOM. */
const IGNORED =
  // eslint-disable-next-line no-misleading-character-class
  /[\u00ad\u034f\u180b-\u180d\u180f\u200b\u2060\ufe00-\ufe0f\ufeff]/g;

/**
 * The name in its xn-- form, or undefined when a label cannot be made one. The target is UTS #46 non-transitional
 * processing, as browsers and WHATWG URL do it (so "straße.de" becomes xn--strae-oqa.de); Burp used IDNA2003, which
 * gives strasse.de. Known deviations: BiDi rules are not checked, and a label with U+200C or U+200D is rejected
 * because CONTEXTJ is not implemented.
 */
function toAscii(s: string): string | undefined {
  const mapped = s
    .normalize("NFKC")
    .toLowerCase()
    .replace(IGNORED, "")
    .replace(/[\u3002\uff0e\uff61]/g, ".");
  const labels = mapped.split(".");
  const out: string[] = [];
  for (const [i, label] of labels.entries()) {
    // A single empty last label is a trailing dot; the others are errors.
    if (label === "" && i < labels.length - 1) return undefined;
    if (/[\u200c\u200d]/.test(label)) return undefined;
    // eslint-disable-next-line no-control-regex
    const ascii = /^[\u0000-\u007f]*$/.test(label);
    if (!ascii && label.startsWith("xn--")) return undefined;
    const encoded = ascii ? label : `xn--${punycode(label)}`;
    if (encoded.length > 63) return undefined;
    out.push(encoded);
  }
  return out.join(".");
}

/** Java's String.trim: every character up to and including U+0020. */
function trim(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) <= 0x20) start++;
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end--;
  return s.slice(start, end);
}

/** The name in what was typed or pasted: a URL, user@host, host:port or *.name; undefined when there is none. */
export function domainInput(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let s = trim(raw).replace(SCHEME, "");
  if (s.startsWith("//")) s = s.slice(2);
  s = s.split(/[/\\?#]/, 1)[0] ?? "";
  s = s.slice(s.lastIndexOf("@") + 1);
  s = s.split(":", 1)[0] ?? "";
  // DNS knows national names only in their xn-- form.
  const ascii = toAscii(s.startsWith("*.") ? s.slice(2) : s);
  return ascii === undefined ? undefined : normalize(ascii);
}

/** The domain itself or a name under it; both normalized. */
export function within(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** A valid name outside the internal zones: only such names go to the server from traffic and scope checks. */
export function isPublic(raw: string | undefined): boolean {
  const h = normalize(raw);
  return (
    h !== undefined && !INTERNAL_ZONES.has(h.slice(h.lastIndexOf(".") + 1))
  );
}

/** Lower-cased name without the trailing dot, or undefined for IPs and anything that is not a DNS name. */
export function normalize(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let h = trim(raw).toLowerCase();
  if (h.endsWith(".")) h = h.slice(0, -1);
  if (h === "" || h.length > 253) return undefined;
  return isName(h) ? h : undefined;
}

/**
 * Two or more labels of 1 to 63 of a-z, 0-9 and inner hyphens, and a last label that is not all digits (that would be
 * an IPv4 address). A loop instead of a regex: this runs for every row of a project load and every host from traffic.
 */
function isName(h: string): boolean {
  let labels = 0;
  let start = 0;
  let digitsOnly = true;
  for (let i = 0; i <= h.length; i++) {
    if (i === h.length || h.charAt(i) === ".") {
      const length = i - start;
      if (
        length < 1 ||
        length > 63 ||
        h.charAt(start) === "-" ||
        h.charAt(i - 1) === "-"
      ) {
        return false;
      }
      labels++;
      if (i < h.length) {
        start = i + 1;
        digitsOnly = true;
      }
      continue;
    }
    const c = h.charAt(i);
    if ((c >= "a" && c <= "z") || c === "-") {
      digitsOnly = false;
    } else if (c < "0" || c > "9") {
      return false;
    }
  }
  return labels >= 2 && !digitsOnly;
}
