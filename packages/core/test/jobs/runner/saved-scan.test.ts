import { expect, it } from "vitest";

import {
  check,
  type Check,
  domainCard,
  domainCardLine,
  finding,
  type Job,
  type SavedScan,
  StatusText,
} from "../../../src/index";
import { http } from "../../fakes/fake-radar";

import { FOREIGN, Harness, OFF, options, sec } from "./harness";

function saved(finished: string, ...names: string[]): SavedScan {
  const subs: Check[] = names.map((h) =>
    check({
      root: false,
      domain: h,
      dbEmailCount: 3,
      dbUrlCount: 4,
      stealerCount: 2,
      hcChecked: true,
      findings: [
        finding({
          kind: "stealer_logs",
          severity: "high",
          confidence: "tentative",
          name: "Host found in infostealer logs",
          detail: "d",
          background: "b",
          remediation: "r",
        }),
      ],
      scannedAt: "2026-11-18T09:10:02Z",
      replayed: true,
    }),
  );
  return {
    domain: "example.com",
    status: "completed",
    scannedAt: finished,
    dbStats: {
      type: "db_stats",
      domain: "example.com",
      emailCount: 120,
      urlCount: 45,
      total: 165,
      risk: "high",
    },
    domainCheck: check({
      root: true,
      domain: "example.com",
      dbEmailCount: 100,
      dbUrlCount: 20,
      hcChecked: true,
      replayed: true,
    }),
    subdomains: subs,
    subdomainLimit: undefined,
    summary: { type: "done", totalSubdomains: names.length, uncheckedHosts: 0 },
  };
}

function savedJob(t: Harness): Job {
  return t.job("SAVED_SCAN", "example.com", [], false);
}

it("a saved scan fills the table with replayed rows and the card and checks nothing", async () => {
  const t = new Harness();
  t.radar.latests.push(
    saved("2026-11-18T09:12:40Z", "vpn.example.com", "mail.example.com"),
  );
  const j = savedJob(t);
  expect(await t.run(j)).toEqual([]);
  expect(j.state).toBe("DONE");
  expect(j.status).toBe(
    "Saved scan from 2026-11-18, nothing was checked now. 3 hosts, 2 with leaks.",
  );
  // No /meta, no job, no listing.
  expect(t.radar.calls).toEqual(["latest example.com 7d"]);
  const vpn = t.store.host("vpn.example.com")!;
  expect(vpn.replayed).toBe(true);
  expect(vpn.checkedAt).toBe(Date.parse("2026-11-18T09:10:02Z"));
  expect(vpn.stealer).toBe(2);
  const root = t.store.host("example.com")!;
  expect(root.wholeDomain).toBe(true);
  expect(root.checkedAt).toBe(Date.parse("2026-11-18T09:12:40Z"));
  expect(domainCardLine(t.store.card("example.com")!, "example.com")).toBe(
    "example.com: 120 emails and 45 URLs in breached databases, risk High. 2 subdomains found, 2 checked.",
  );
  expect(t.events).toContain(
    "Hirdman Radar: finished saved scan of example.com, 3 hosts, 2 with leaks, nothing was checked now",
  );
});

it("no saved scan is an answer not an error", async () => {
  const t = new Harness();
  const j = savedJob(t);
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(j.status).toBe(
    "No saved scan of example.com in the last 7 days. Nothing was checked.",
  );
  expect(StatusText.isNoSavedScan(j.status)).toBe(true);
  expect(t.store.all()).toEqual([]);
  expect(t.errors).toEqual([]);
});

it("a row checked more recently than the saved scan stays", async () => {
  const t = new Harness();
  t.store.apply(
    "example.com",
    check({ root: false, domain: "vpn.example.com", hcChecked: true }),
    Date.parse("2026-11-19T10:00:00Z"),
  );
  t.radar.latests.push(
    saved("2026-11-18T09:12:40Z", "vpn.example.com", "mail.example.com"),
  );
  const j = savedJob(t);
  await t.run(j);
  const vpn = t.store.host("vpn.example.com")!;
  expect(vpn.stealer).toBe(0);
  expect(vpn.checkedAt).toBe(Date.parse("2026-11-19T10:00:00Z"));
  expect(t.store.host("mail.example.com")?.stealer).toBe(2);
  expect(j.status).toBe(
    "Saved scan from 2026-11-18, nothing was checked now. 3 hosts, 1 with leaks. 1 host checked more recently was left as it was.",
  );
});

it("a saved large scan says so", async () => {
  const t = new Harness();
  t.radar.latests.push({
    ...saved("2026-11-18T09:12:40Z", "vpn.example.com"),
    subdomainLimit: { type: "subdomain_limit", count: 400, discovered: 612 },
  });
  const j = savedJob(t);
  await t.run(j);
  expect(j.status).toBe(
    "Saved scan from 2026-11-18, nothing was checked now. 2 hosts, 1 with leaks. Large perimeter: the 400 most important of 612 subdomains were checked.",
  );
  expect(t.radar.calls).toEqual(["latest example.com 7d"]);
});

it("a saved scan with hosts of other domains ignores them", async () => {
  const t = new Harness();
  t.radar.latests.push(
    saved("2026-11-18T09:12:40Z", "vpn.example.com", "evil.other.example.org"),
  );
  await t.run(savedJob(t));
  expect(t.store.host("evil.other.example.org")).toBeUndefined();
  expect(t.errors[0]).toMatch(new RegExp(`^${escape(FOREIGN)}`));
});

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

it("a saved scan is refused in a private project before any request", async () => {
  const t = new Harness();
  t.opts = options({ privateProject: true });
  const j = savedJob(t);
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(j.status).toBe(OFF);
  expect(t.radar.calls).toEqual([]);
});

it("a saved scan waits out the rate limit like any call", async () => {
  const t = new Harness();
  t.radar.latests.push(
    http(429, '{"error":"slow down"}', { "Retry-After": "10" }),
  );
  t.radar.latests.push(saved("2026-11-18T09:12:40Z", "vpn.example.com"));
  const j = savedJob(t);
  await t.run(j);
  expect(j.state).toBe("DONE");
  expect(t.pauses).toEqual([sec(10)]);
  expect(t.radar.calls).toEqual([
    "latest example.com 7d",
    "latest example.com 7d",
  ]);
});

it("a server error fails the saved scan without making jobs or checks", async () => {
  const t = new Harness();
  t.radar.latests.push(http(400, '{"error":"bad max_age"}'));
  const j = savedJob(t);
  await t.run(j);
  expect(j.state).toBe("FAILED");
  expect(t.radar.started).toEqual([]);
});

it("a cancel during the saved scan call stops the job", async () => {
  const t = new Harness();
  const j = savedJob(t);
  j.markCancelled(false);
  await t.run(j);
  expect(j.state).toBe("CANCELLED");
  expect(t.radar.calls).toEqual([]);
});

it("a saved scan whose rows are all newer leaves the card alone", async () => {
  const t = new Harness();
  t.store.apply(
    "example.com",
    check({ root: true, domain: "example.com", hcChecked: true }),
    Date.parse("2026-11-19T10:00:00Z"),
  );
  const mine = domainCard({
    emails: 1,
    urls: 2,
    risk: "low",
    found: 3,
    checked: 3,
  });
  t.store.setCard("example.com", mine);
  t.radar.latests.push({
    ...saved("2026-11-18T09:12:40Z"),
    summary: { type: "done", totalSubdomains: 0, uncheckedHosts: 0 },
  });
  await t.run(savedJob(t));
  expect(t.store.card("example.com")).toEqual(mine);
});
