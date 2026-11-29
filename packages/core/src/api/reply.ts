/** An HTTP answer; header names are lower-cased, the first of two equal names wins. */
export interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export function reply(
  status: number,
  headers: Record<string, string> | undefined,
  body: string | undefined,
): Reply {
  const lower: Record<string, string> = {};
  if (headers !== undefined) {
    for (const [k, v] of Object.entries(headers)) {
      const name = k.toLowerCase();
      if (!(name in lower)) lower[name] = v;
    }
  }
  return { status, headers: lower, body: body ?? "" };
}

export function header(r: Reply, name: string): string | undefined {
  return Object.hasOwn(r.headers, name.toLowerCase())
    ? r.headers[name.toLowerCase()]
    : undefined;
}
