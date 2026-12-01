import type { FrontendSDK } from "@/types";

/** The Replay collection the sessions go to. */
export const COLLECTION = "Hirdman Radar";

/** Sessions made by one action; a longer selection is cut (Java BurpRepeater.MAX_TABS). */
export const MAX_SESSIONS = 10;

/** What one action left out or had to build, for the line that tells the user. */
export interface ReplayNotes {
  /** Hosts whose login page had no stored request: the session holds a new GET on the login path (host + path). */
  built: string[];
  /** Hosts with a login page that were not opened because of MAX_SESSIONS. */
  cut: number;
}

const TLS_PORT = 443;
const PLAIN_PORT = 80;

/** The name of a host's session. */
const sessionName = (host: string): string => `Radar: ${host}`;

/** The raw GET Replay holds when Caido stored no request: the host and the login path, and nothing else. */
function rawGet(host: string, path: string): string {
  return `GET ${path} HTTP/1.1\r\nHost: ${host}\r\n\r\n`;
}

/**
 * Where a stored request goes: the port of its Host header, 443 without one. Port 80 is the one plain-HTTP port; any
 * other counts as TLS, as the login pages the plugin finds are https.
 */
function connectionOf(
  raw: string,
  host: string,
): { host: string; port: number; isTLS: boolean } {
  const line = /^host:[ \t]*(.+?)[ \t]*\r?$/im.exec(raw)?.[1];
  const port = Number(/:(\d{1,5})$/.exec(line ?? "")?.[1] ?? TLS_PORT);
  return { host, port, isTLS: port !== PLAIN_PORT };
}

/** The collection being made, per SDK: a second send that comes while Caido is still making it waits for the same one. */
const making = new WeakMap<FrontendSDK, Promise<string>>();

/** The collection named COLLECTION, made on first use. */
async function collectionId(sdk: FrontendSDK): Promise<string> {
  const found = sdk.replay.getCollections().find((c) => c.name === COLLECTION);
  if (found !== undefined) return found.id;
  let pending = making.get(sdk);
  if (pending === undefined) {
    pending = sdk.replay
      .createCollection(COLLECTION)
      .then((c) => c.id)
      .finally(() => {
        making.delete(sdk);
      });
    making.set(sdk, pending);
  }
  return pending;
}

/**
 * Port of Java BurpRepeater.send: a Replay session named "Radar: host" for the login page of each host, in the
 * collection "Hirdman Radar". The request is the one Caido stored, or else a raw GET on the login path. At most
 * MAX_SESSIONS hosts are taken (the caller passes the hosts with a login page). Sessions are only created: nothing is sent, and a request built
 * here is only put into its session, so this works in a Private project too. Answers how many sessions were made.
 */
export async function sendLoginToReplay(
  sdk: FrontendSDK,
  hosts: readonly string[],
  notes: ReplayNotes = { built: [], cut: 0 },
): Promise<number> {
  // One session per host, whatever the order or repeats of the selection.
  const wanted = [...new Set(hosts)];
  const chosen = wanted.slice(0, MAX_SESSIONS);
  notes.cut = wanted.length - chosen.length;
  const pages: { host: string; raw: string; builtPath?: string }[] = [];
  for (const host of chosen) {
    // An undefined answer arrives from the backend as null.
    const exchange = (await sdk.backend.loginExchange(host)) ?? undefined;
    let page: { raw: string; builtPath?: string } | undefined;
    if (exchange !== undefined) {
      page = { raw: exchange.request };
    } else {
      const login = (await sdk.backend.hostFacts(host))?.result.login;
      if (login !== undefined) {
        page = { raw: rawGet(host, login.path), builtPath: login.path };
      }
    }
    if (page === undefined) continue;
    pages.push({ host, ...page });
  }
  if (pages.length === 0) return 0;
  const collection = await collectionId(sdk);
  for (const p of pages) {
    const session = await sdk.replay.createSession(
      {
        type: "Raw",
        raw: p.raw,
        connectionInfo: connectionOf(p.raw, p.host),
      },
      collection,
    );
    await sdk.replay.renameSession(session.id, sessionName(p.host));
    if (p.builtPath !== undefined) notes.built.push(`${p.host}${p.builtPath}`);
  }
  return pages.length;
}
