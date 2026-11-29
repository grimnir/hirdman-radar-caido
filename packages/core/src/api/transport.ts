import type { Reply } from "./reply";

/** The largest answer read; a larger one is refused before it is turned into text. */
export const MAX_BODY = 8 * 1024 * 1024;

export type TransportFailure =
  | "too-large"
  | "unreadable"
  | "altered"
  | "network"
  | "timeout"
  | "blocked-private"
  | "blocked-host";

export const TOO_LARGE_MESSAGE = `answer larger than ${MAX_BODY / (1024 * 1024)} MB`;

export class TransportError extends Error {
  constructor(
    readonly failure: TransportFailure,
    message: string,
  ) {
    super(message);
    this.name = "TransportError";
  }
}

export interface SendRequest {
  method: "GET" | "POST" | "DELETE";
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  projectId: string;
}

/** Sends one HTTP request. Rejects with TransportError; never follows redirects. */
export interface Transport {
  send(req: SendRequest): Promise<Reply>;
}

/**
 * Turns the body bytes of an answer into text. The transport has already inflated gzip, so this only decides
 * whether the body is readable: size cap, no encoding other than identity or gzip, valid UTF-8.
 */
export function readBody(
  bytes: Uint8Array,
  contentEncoding: string | undefined,
): string {
  const named = (contentEncoding ?? "").trim();
  const encoding = named.toLowerCase();
  if (bytes.length === 0) return "";
  if (encoding !== "" && encoding !== "identity" && encoding !== "gzip") {
    throw new TransportError(
      "unreadable",
      `answer compressed with ${named.slice(0, 64)}, which was not asked for`,
    );
  }
  if (bytes.length > MAX_BODY) {
    throw new TransportError("too-large", TOO_LARGE_MESSAGE);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new TransportError("unreadable", "answer is not valid UTF-8 text");
  }
}
