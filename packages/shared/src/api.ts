import type { Options } from "core";

import type {
  CopyKind,
  ExportKind,
  HostFactsDto,
  ImportResult,
  LoginExchange,
  ScopeCheckDto,
  Snapshot,
} from "./dto";

/**
 * Every backend method the page calls, for the current Caido project. Each one answers with a promise, which rejects
 * with "not wired" while the backend does not have the method yet.
 */
export type RadarApi = {
  snapshot(): Promise<Snapshot>;
  findAndCheck(domainOrUrl: string, rescan: boolean): Promise<void>;
  findSubdomains(d: string, rescan: boolean): Promise<void>;
  showSavedScan(d: string): Promise<void>;
  checkHosts(hosts: string[], again: boolean): Promise<void>;
  /** The `n` most important hosts not checked yet, of the domain or of every domain, as many as this hour allows. */
  checkTop(n: number, domain?: string): Promise<void>;
  /** Plans "Check in-scope hosts"; nothing is sent until the page passes the hosts to checkHosts. */
  checkInScope(): Promise<ScopeCheckDto>;
  cancelJob(id: number): Promise<void>;
  retryJob(id: number): Promise<void>;
  removeFinished(): Promise<void>;
  /** How many findings were created. */
  createFindings(hosts: string[]): Promise<number>;
  /**
   * `expectedProject` is the project the page showed the hosts of: the call is refused when another project is open now.
   * The same holds for remove, setScope and importJson.
   */
  triage(
    hosts: string[],
    status?: string,
    note?: string,
    expectedProject?: string,
  ): Promise<void>;
  remove(hosts: string[], expectedProject?: string): Promise<void>;
  setPrivate(on: boolean): Promise<void>;
  /** The scope selected at the top of Caido; undefined for "Unset Scope". */
  setScope(
    scopeId: string | undefined,
    expectedProject?: string,
  ): Promise<void>;
  getOptions(): Promise<Options>;
  /** Saves the given settings and answers with all of them as kept. */
  setOptions(o: Partial<Options>): Promise<Options>;
  /**
   * The rows of `hosts`, or of the whole table without them. `domain` is the domain the page shows: it names the file,
   * and the summary is of that domain, or of every domain without it.
   */
  exportFile(
    kind: ExportKind,
    hosts?: string[],
    domain?: string,
  ): Promise<{ name: string; text: string }>;
  importJson(text: string, expectedProject?: string): Promise<ImportResult>;
  copyText(kind: CopyKind, hosts: string[]): Promise<string>;
  diagnostics(): Promise<string>;
  /** Asks the server for /meta again, as the server line's Try again; nothing is sent in a Private project or without one. */
  checkServer(): Promise<void>;
  /** "Got it" on the first-run notice: it is not shown again, in any project. */
  dismissNotice(): Promise<void>;
  loginExchange(host: string): Promise<LoginExchange | undefined>;
  hostFacts(host: string): Promise<HostFactsDto | undefined>;
};
