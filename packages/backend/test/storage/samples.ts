import {
  breachSource,
  type Check,
  check,
  finding,
  type HostResult,
  type ResultStore,
} from "core";

import { TestClock } from "../../../core/test/fakes/test-clock";
import { Repo } from "../../src/storage/repo";
import { migrate } from "../../src/storage/schema";
import { NodeDb } from "../fakes/node-db";

export const NOW = Date.parse("2026-11-29T12:00:00Z");
const EPOCH = 0;
export const P1 = "11111111-1111-4111-8111-111111111111";
export const P2 = "22222222-2222-4222-8222-222222222222";

/** Java's check(s, domain, host): a check with counts 1..5 and no findings. */
export function plainCheck(host: string, work = 1): Check {
  return check({
    root: false,
    domain: host,
    hcCorpFound: work,
    hcOriginFound: 2,
    dbEmailCount: 3,
    dbUrlCount: 4,
    stealerCount: 5,
    hcChecked: true,
  });
}

/** A check with findings and sources, so a round trip covers every part of a row. */
export function richCheck(host: string): Check {
  return check({
    root: false,
    domain: host,
    hcCorpFound: 2,
    hcOriginFound: 7,
    dbEmailCount: 1,
    dbUrlCount: 1,
    stealerCount: 12,
    hcChecked: true,
    findings: [
      finding({
        kind: "stealer_logs",
        severity: "high",
        confidence: "firm",
        name: "Infostealer logs",
        detail: "12 records, it's \"quoted\" and 'single'",
        background: "<p>Infostealer logs hold sign-ins of this host.</p>",
        remediation: "<p>Reset the passwords.</p>",
      }),
    ],
    breachSources: [breachSource("Collection #1", "2019-01", 2)],
  });
}

export function apply(
  s: ResultStore,
  domain: string,
  c: Check,
  at = EPOCH,
): HostResult {
  s.apply(domain, c, at);
  return s.host(c.domain)!;
}

export interface Setup {
  readonly db: NodeDb;
  readonly clock: TestClock;
  readonly logs: string[];
  readonly causes: unknown[];
  readonly repo: Repo;
}

/** A migrated in-memory database with a repo over it; logs collect what the repo logged. */
export async function setup(db: NodeDb = new NodeDb()): Promise<Setup> {
  await migrate(db);
  const clock = new TestClock(NOW);
  const logs: string[] = [];
  const causes: unknown[] = [];
  const repo = new Repo(db, {
    clock,
    log: (message, cause) => {
      logs.push(message);
      if (cause !== undefined) causes.push(cause);
    },
  });
  return { db, clock, logs, causes, repo };
}

/** Another repo over the same database, as after a reload of the plugin. */
export function reopen(s: Setup): Repo {
  return new Repo(s.db, {
    clock: s.clock,
    log: (message, cause) => {
      s.logs.push(message);
      if (cause !== undefined) s.causes.push(cause);
    },
  });
}
