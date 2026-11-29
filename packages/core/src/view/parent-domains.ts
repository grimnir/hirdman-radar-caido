/** A short zone list stands in for the public suffix list. */
const TWO_LABEL_ZONES: ReadonlySet<string> = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "me.uk",
  "ltd.uk",
  "plc.uk",
  "com.ru",
  "net.ru",
  "org.ru",
  "msk.ru",
  "spb.ru",
  "com.ua",
  "org.ua",
  "com.tr",
  "com.au",
  "net.au",
  "org.au",
  "co.jp",
  "ne.jp",
  "or.jp",
  "com.br",
  "com.cn",
  "co.nz",
  "co.za",
  "co.il",
  "com.kz",
  "com.by",
  "co.in",
]);

/** `vpn.b.example.co.uk` gives `b.example.co.uk, example.co.uk`; an apex gives itself; a bare zone nothing. */
export function parentDomains(host: string): string[] {
  const labels = host.split(".");
  const n = labels.length;
  const zone =
    n >= 2 && TWO_LABEL_ZONES.has(`${labels[n - 2]}.${labels[n - 1]}`) ? 2 : 1;
  if (n <= zone) return [];
  const out: string[] = [];
  for (let i = 1; i < n - zone; i++) out.push(labels.slice(i).join("."));
  return out.length === 0 ? [host] : out;
}

/** The registrable domain of a host, or the host itself when there is none. */
export function baseDomain(host: string): string {
  const p = parentDomains(host);
  return p.length === 0 ? host : p[p.length - 1]!;
}
