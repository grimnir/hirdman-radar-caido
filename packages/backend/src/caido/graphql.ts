import type { GraphQLResponse, GraphQLSDK } from "caido:utils";
import { normalize } from "core";

// The shapes below were read from Caido 0.60.0's GraphQL schema (introspection of a local caido-cli): createRequest is
// the mutation that makes a request record; findings has a reporter filter that matches one reporter only, so the counts of other
// reporters read every finding of the project, a page at a time.

const CREATE_REQUEST =
  "mutation ($input: CreateRequestInput!) { createRequest(input: $input) { id } }";
const FINDINGS_PAGE =
  "query ($after: String) { findings(first: 500, after: $after) { pageInfo { hasNextPage endCursor } nodes { id host reporter hidden } } }";
const PROJECTS = "query { projects { id } }";
// Caido's own HTTP History menu reads and writes a row's colour through these (checked on caido-cli): a request
// without a colour has color null, and an id the current project does not hold gives request null.
const REQUEST_COLOR =
  "query ($id: ID!) { request(id: $id) { metadata { color } } }";
const SET_REQUEST_COLOR =
  "mutation ($id: ID!, $input: UpdateRequestMetadataInput!) { updateRequestMetadata(id: $id, input: $input) { metadata { color } } }";

/** 500 findings a page: past 100 000 findings of a project the counts stop reading. */
const MAX_PAGES = 200;
const TOO_MANY_FINDINGS = `Hirdman Radar: the project holds more findings than the plugin reads (${String(MAX_PAGES * 500)}), the rest were left out of the counts`;
const ODD_FINDINGS = (n: number): string =>
  `Hirdman Radar: ${String(n)} findings from Caido could not be read and were left out of the counts`;
const NO_CURSOR =
  "Hirdman Radar: Caido's list of findings said it goes on but gave no place to go on from, the rest were left out of the counts";

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 of an ASCII string; Caido's backend has no global btoa or Buffer in its types. */
function base64Ascii(s: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0x7f) throw new TypeError("only ASCII text is encoded");
    bytes.push(c);
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a = 0, b = 0, c = 0] = bytes.slice(i, i + 3);
    const n = (a << 16) | (b << 8) | c;
    out += BASE64[(n >> 18) & 63] ?? "";
    out += BASE64[(n >> 12) & 63] ?? "";
    out += i + 1 < bytes.length ? (BASE64[(n >> 6) & 63] ?? "") : "=";
    out += i + 2 < bytes.length ? (BASE64[n & 63] ?? "") : "=";
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The data of an answer, or an error with Caido's messages. */
function dataOf(r: GraphQLResponse<unknown>, what: string): unknown {
  const errors = r.errors ?? [];
  if (errors.length > 0) {
    throw new Error(
      `Caido refused ${what}: ${errors.map((e) => e.message).join("; ")}`,
    );
  }
  if (r.data === undefined || r.data === null) {
    throw new Error(`Caido gave no answer to ${what}`);
  }
  return r.data;
}

/**
 * Makes the `GET /` record of a host in the current project and returns its request id. Nothing is sent: the record
 * is stored as a request from the plugin without a response, and HTTP History does not show it by default.
 */
export async function createRootRecord(
  gql: GraphQLSDK,
  host: string,
): Promise<string> {
  // Only a normalized host name goes into the record's Host line.
  if (normalize(host) !== host) {
    throw new Error("a GET / record is made only for a normalized host name");
  }
  const input = {
    host,
    port: 443,
    isTls: true,
    method: "GET",
    path: "/",
    query: "",
    raw: base64Ascii(`GET / HTTP/1.1\r\nHost: ${host}\r\n\r\n`),
    source: "PLUGIN",
  };
  const data = dataOf(
    await gql.execute(CREATE_REQUEST, { input }),
    "the GET / record",
  );
  const made = isRecord(data) ? data["createRequest"] : undefined;
  const id = isRecord(made) ? made["id"] : undefined;
  if (typeof id !== "string" || id === "") {
    throw new Error("Caido gave no id for the GET / record");
  }
  return id;
}

/** One finding of the current project as the counts read it. */
interface FindingNode {
  readonly id: string;
  readonly host: string;
  readonly reporter: string;
  readonly hidden: boolean;
}

function nodeOf(v: unknown): FindingNode | undefined {
  if (!isRecord(v)) return undefined;
  const { id, host, reporter, hidden } = v;
  if (
    typeof id !== "string" ||
    typeof host !== "string" ||
    typeof reporter !== "string" ||
    typeof hidden !== "boolean"
  ) {
    return undefined;
  }
  return { id, host, reporter, hidden };
}

/** What a read of the list left out, by kind, with the line that says so. */
export interface LeftOut {
  readonly kind: "unreadable" | "too-many" | "no-cursor";
  readonly line: string;
}

/** The findings read, and what was left out: nodes that do not read, a list longer than the plugin reads. */
interface FindingList {
  readonly nodes: readonly FindingNode[];
  readonly leftOut: readonly LeftOut[];
}

/**
 * Every finding of the current project, by any reporter. Nodes that do not read are left out, a list longer than the
 * plugin reads is cut, and a list that says it goes on without a cursor ends there; each is named in `leftOut` for the
 * caller to log.
 */
export async function findingNodes(gql: GraphQLSDK): Promise<FindingList> {
  const out: FindingNode[] = [];
  const leftOut: LeftOut[] = [];
  let after: string | undefined;
  let odd = 0;
  let more = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = dataOf(
      await gql.execute(FINDINGS_PAGE, { after }),
      "the list of findings",
    );
    const conn = isRecord(data) ? data["findings"] : undefined;
    const nodes = isRecord(conn) ? conn["nodes"] : undefined;
    const info = isRecord(conn) ? conn["pageInfo"] : undefined;
    if (!Array.isArray(nodes) || !isRecord(info)) {
      throw new Error("Caido's list of findings could not be read");
    }
    for (const n of nodes) {
      const node = nodeOf(n);
      if (node === undefined) odd++;
      else out.push(node);
    }
    const next = info["endCursor"];
    more = info["hasNextPage"] === true;
    if (!more) break;
    if (typeof next !== "string") {
      leftOut.push({ kind: "no-cursor", line: NO_CURSOR });
      more = false;
      break;
    }
    after = next;
  }
  if (odd > 0) leftOut.unshift({ kind: "unreadable", line: ODD_FINDINGS(odd) });
  if (more) leftOut.push({ kind: "too-many", line: TOO_MANY_FINDINGS });
  return { nodes: out, leftOut };
}

/** The ids of every project Caido lists. */
export async function projectIds(gql: GraphQLSDK): Promise<string[]> {
  const data = dataOf(await gql.execute(PROJECTS), "the list of projects");
  const list = isRecord(data) ? data["projects"] : undefined;
  if (!Array.isArray(list)) {
    throw new Error("Caido's list of projects could not be read");
  }
  return list.flatMap((p) =>
    isRecord(p) && typeof p["id"] === "string" ? [p["id"]] : [],
  );
}

/**
 * The HTTP History colour of a request of the current project: "" when it has none (Caido says null), undefined when
 * the project holds no request with that id.
 */
export async function requestColor(
  gql: GraphQLSDK,
  id: string,
): Promise<string | undefined> {
  const data = dataOf(
    await gql.execute(REQUEST_COLOR, { id }),
    "the colour of a request",
  );
  const request = isRecord(data) ? data["request"] : undefined;
  if (request === null) return undefined;
  const metadata = isRecord(request) ? request["metadata"] : undefined;
  const color = isRecord(metadata) ? metadata["color"] : undefined;
  if (color === null) return "";
  if (typeof color !== "string") {
    throw new Error(
      "Caido's answer about the colour of a request could not be read",
    );
  }
  return color;
}

/** Sets the HTTP History colour of a request of the current project; the colour is all that changes. */
export async function setRequestColor(
  gql: GraphQLSDK,
  id: string,
  color: string,
): Promise<void> {
  dataOf(
    await gql.execute(SET_REQUEST_COLOR, { id, input: { color } }),
    "the colour of a request",
  );
}
