// Stands in for Caido's "caido:utils" in tests (see the alias in vitest.config.ts): a RequestSpec that only records
// what the plugin set on it.

export class RequestSpec {
  method = "GET";
  readonly headers: Record<string, string[]> = {};
  body: string | undefined;

  constructor(readonly url: string) {}

  setMethod(method: string): void {
    this.method = method;
  }

  setHeader(name: string, value: string): void {
    this.headers[name] = [value];
  }

  getHeaders(): Record<string, string[]> {
    return this.headers;
  }

  setBody(body: string): void {
    this.body = body;
  }
}
