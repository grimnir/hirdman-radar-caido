import { ServerUrlError } from "./errors";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const ILLEGAL = /[\s\p{Cc}<>"{}|\\^`]/u;
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/su;
const HOST_PORT =
  /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._~%!$&'()*+,;=-]+)(?::(\d*))?$/;

const invalid = (): ServerUrlError =>
  new ServerUrlError("Server URL is not valid");
const httpsOnly = (): ServerUrlError =>
  new ServerUrlError("Server URL must start with https://");

/** Parses the Server URL setting: scheme, host and port only. The error message is shown to the user. */
export function parseServerUrl(raw: string | undefined): {
  origin: string;
  host: string;
} {
  let s = (raw ?? "").trim();
  while (s.endsWith("/")) {
    s = s.slice(0, -1);
  }
  if (s === "" || ILLEGAL.test(s)) {
    throw invalid();
  }
  const m = SCHEME.exec(s);
  if (m === null) {
    throw httpsOnly();
  }
  const scheme = (m[1] ?? "").toLowerCase();
  const rest = m[2] ?? "";
  if (!rest.startsWith("//")) {
    throw invalid();
  }
  const afterSlashes = rest.slice(2);
  const end = afterSlashes.search(/[/?#]/);
  const authority = end === -1 ? afterSlashes : afterSlashes.slice(0, end);
  const tail = end === -1 ? "" : afterSlashes.slice(end);
  const hp = HOST_PORT.exec(authority);
  if (
    hp === null ||
    authority.includes("@") ||
    tail.startsWith("?") ||
    tail.startsWith("#")
  ) {
    throw invalid();
  }
  if (tail !== "") {
    if (tail.includes("?") || tail.includes("#")) {
      throw invalid();
    }
    throw new ServerUrlError("Server URL must not contain a path");
  }
  const host = (hp[1] ?? "").toLowerCase();
  const port = hp[2];
  const allowed = scheme === "https" || (scheme === "http" && LOCAL.has(host));
  if (!allowed) {
    throw httpsOnly();
  }
  const origin = `${scheme}://${host}${port === undefined || port === "" ? "" : `:${Number(port)}`}`;
  return { origin, host };
}
