import { header, type Reply } from "./reply";
import { oneLine } from "./text";

/** Error bodies above this size are not searched for a message. */
const MAX_ERROR_BODY = 64 * 1024;

/** Why the plugin stopped a request itself. */
export type BlockedBy = "altered" | "private" | "host";

export type ApiExceptionKind = "unreachable" | "http" | "malformed";

/** A failed call to the radar server: no answer, an HTTP error status, or an unreadable answer. */
export class ApiException extends Error {
  private constructor(
    readonly kind: ApiExceptionKind,
    /** HTTP status, 0 when there was no HTTP answer. */
    readonly status: number,
    /** Seconds from a Retry-After header of digits, or undefined. */
    readonly retryAfter: number | undefined,
    /** The server's error text, one line, or undefined. */
    readonly serverMessage: string | undefined,
    message: string,
    /** The plugin stopped the request itself; sending it again would not help. */
    readonly blocked: boolean,
    /** Set when `blocked` is true: which rule stopped the request. */
    readonly blockedBy: BlockedBy | undefined,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ApiException";
  }

  static unreachable(reason: string, cause?: unknown): ApiException {
    return new ApiException(
      "unreachable",
      0,
      undefined,
      undefined,
      `No answer from the server: ${reason}`,
      false,
      undefined,
      {
        cause,
      },
    );
  }

  static http(r: Reply): ApiException {
    const msg = errorText(r.body);
    return new ApiException(
      "http",
      r.status,
      retryAfter(r),
      msg,
      `HTTP ${r.status}${msg === undefined ? "" : `: ${msg}`}`,
      false,
      undefined,
    );
  }

  static malformed(why: string, cause?: unknown): ApiException {
    return new ApiException(
      "malformed",
      0,
      undefined,
      undefined,
      oneLine(`Unexpected answer: ${why}`),
      false,
      undefined,
      {
        cause,
      },
    );
  }

  /** The plugin stopped the request itself; counts as an unusable answer. */
  static blocked(reason: string, by: BlockedBy): ApiException {
    return new ApiException(
      "malformed",
      0,
      undefined,
      undefined,
      reason,
      true,
      by,
    );
  }
}

function retryAfter(r: Reply): number | undefined {
  const v = header(r, "Retry-After")?.trim();
  return v !== undefined && /^\d{1,9}$/.test(v) ? Number(v) : undefined;
}

function errorText(body: string): string | undefined {
  if (body === "" || body.length > MAX_ERROR_BODY) {
    return undefined;
  }
  try {
    const e = JSON.parse(body) as unknown;
    if (typeof e === "object" && e !== null && !Array.isArray(e)) {
      const err = (e as Record<string, unknown>)["error"];
      if (typeof err === "string") {
        return oneLine(err);
      }
    }
  } catch {
    // Not JSON (an HTML gateway page, say): there is no server message to show.
  }
  return undefined;
}
