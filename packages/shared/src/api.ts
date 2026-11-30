import type { Options } from "core";

import type {
  CopyKind,
  ExportKind,
  HostFactsDto,
  ImportResult,
  LoginExchange,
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
  checkTop(n: number, domain?: string): Promise<void>;
  checkInScope(): Promise<void>;
  cancelJob(id: number): Promise<void>;
  retryJob(id: number): Promise<void>;
  removeFinished(): Promise<void>;
  /** How many findings were created. */
  createFindings(hosts: string[]): Promise<number>;
  triage(hosts: string[], status?: string, note?: string): Promise<void>;
  remove(hosts: string[]): Promise<void>;
  setPrivate(on: boolean): Promise<void>;
  /** The scope selected at the top of Caido; undefined for "Unset Scope". */
  setScope(scopeId: string | undefined): Promise<void>;
  getOptions(): Promise<Options>;
  /** Saves the given settings and answers with all of them as kept. */
  setOptions(o: Partial<Options>): Promise<Options>;
  /** The rows of `hosts`, or of the whole table without them. */
  exportFile(
    kind: ExportKind,
    hosts?: string[],
  ): Promise<{ name: string; text: string }>;
  importJson(text: string): Promise<ImportResult>;
  copyText(kind: CopyKind, hosts: string[]): Promise<string>;
  diagnostics(): Promise<string>;
  loginExchange(host: string): Promise<LoginExchange | undefined>;
  hostFacts(host: string): Promise<HostFactsDto | undefined>;
};
