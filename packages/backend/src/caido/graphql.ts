import type { GraphQLResponse, GraphQLSDK } from "caido:utils";

// The shapes below were read from Caido 0.60.0's GraphQL schema (introspection of a local caido-cli): createRequest is
// the mutation of spike 5; findings has a reporter filter that matches one reporter only, so the counts of other
// reporters read every finding of the project, a page at a time.

const CREATE_REQUEST =
  "mutation ($input: CreateRequestInput!) { createRequest(input: $input) { id } }";
const FINDINGS_PAGE =
  "query ($after: String) { findings(first: 500, after: $after) { pageInfo { hasNextPage endCursor } nodes { id host reporter hidden } } }";
const PROJECTS = "query { projects { id } }";

/** 500 findings a page: past 100 000 findings of a project the counts stop reading. */
const MAX_PAGES = 200;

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
 * is stored as a request from the plugin without a response (spike 5), and HTTP History does not show it by default.
 */
export async function createRootRecord(
  gql: GraphQLSDK,
  host: string,
): Promise<string> {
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

/** Every finding of the current project, by any reporter; a node that does not read is left out. */
export async function findingNodes(gql: GraphQLSDK): Promise<FindingNode[]> {
  const out: FindingNode[] = [];
  let after: string | undefined;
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
      if (node !== undefined) out.push(node);
    }
    const next = info["endCursor"];
    if (info["hasNextPage"] !== true || typeof next !== "string") break;
    after = next;
  }
  return out;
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
