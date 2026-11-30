import { expect, it } from "vitest";

import { StatusText } from "../../src/index";

// A fixed zone, so the tests do not depend on the machine's time zone.
const moscow = (ms: number): string => {
  const m = Math.floor((ms + 3 * 3_600_000) / 60_000);
  const hh = Math.floor(m / 60) % 24;
  return `${String(hh).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const utc = (ms: number): string => moscow(ms - 3 * 3_600_000);
const at = (iso: string): number => Date.parse(iso);

it("waiting and queue", () => {
  expect(StatusText.waiting()).toBe("Waiting in plugin queue");
  expect(StatusText.waitingFor("Check hosts: 2000 hosts")).toBe(
    "Waiting for Check hosts: 2000 hosts",
  );
  expect(StatusText.serverQueue(2, 40)).toBe("Server queue: #2, about 40 s");
  expect(StatusText.serverQueue(5, 230)).toBe("Server queue: #5, about 4 min");
  expect(StatusText.finding()).toBe("Finding subdomains");
});

it("checking with time left", () => {
  expect(StatusText.checking(37, 120, 1.5)).toBe(
    "Checking 37 of 120, about 56 s left",
  );
  expect(StatusText.checking(0, 400, 1.5)).toBe(
    "Checking 0 of 400, about 5 min left",
  );
  expect(StatusText.checking(10, 190, 1.5)).toBe(
    "Checking 10 of 190, about 2 min left",
  );
  expect(StatusText.checking(120, 120, 1.5)).toBe("Checking 120 of 120");
  expect(StatusText.checking(3, 9, 0)).toBe("Checking 3 of 9");
});

it("done", () => {
  expect(StatusText.done(120, 9, 0, false)).toBe(
    "Done: 120 hosts, 9 with leaks",
  );
  expect(StatusText.done(120, 9, 3, false)).toBe(
    "Done: 120 hosts, 9 with leaks, 3 failed",
  );
  expect(StatusText.summary(120, 9, 40, 3)).toBe(
    "120 hosts, 9 with leaks, 40 not checked yet, 3 failed",
  );
  expect(StatusText.summary(1, 0, 0, 0)).toBe("1 host, 0 with leaks");
  expect(StatusText.summary(3, 1, 0, 1)).toBe(
    "3 hosts, 1 with leaks, 1 failed",
  );
  expect(StatusText.summary(3, 1, 2, 0)).toBe(
    "3 hosts, 1 with leaks, 2 not checked yet",
  );
  expect(StatusText.done(1, 0, 0, false)).toBe("Done: 1 host, 0 with leaks");
  expect(StatusText.doneFound(38)).toBe("Done: 38 hosts");
  expect(StatusText.doneFound(1)).toBe("Done: 1 host");
  expect(StatusText.done(2, 1, 0, true)).toBe(
    "Done: 2 hosts, 1 with leaks. Not rescanned: the domain was scanned less than an hour ago, so that scan is shown.",
  );
});

it("waits", () => {
  expect(StatusText.retrying("Server unavailable (HTTP 502)", 7600, 3, 5)).toBe(
    "Server unavailable (HTTP 502). Retrying in 8 s, attempt 3 of 5.",
  );
  expect(StatusText.rateLimited(60_000)).toBe(
    "Rate limited by the server. Waiting 60 s.",
  );
  // The moment, in local time: a duration said once goes stale while the job waits.
  expect(StatusText.hourlyLimit(at("2026-11-26T11:05:00Z"), moscow)).toBe(
    "Hourly limit reached. Continues at 14:05.",
  );
  expect(StatusText.hourlyLimit(at("2026-11-26T11:05:59Z"), moscow)).toBe(
    "Hourly limit reached. Continues at 14:05.",
  );
  expect(StatusText.hourlyLimit(at("2026-11-26T00:00:30Z"), utc)).toBe(
    "Hourly limit reached. Continues at 00:00.",
  );
  expect(StatusText.busy(30_000)).toBe(
    "Busy with other jobs from your address. Waiting 30 s.",
  );
});

it("endings", () => {
  expect(StatusText.failed("The server stopped the job")).toBe(
    "Failed: The server stopped the job",
  );
  expect(StatusText.cancelled()).toBe("Cancelled");
});

it("skipped and all fresh say what was not sent", () => {
  expect(StatusText.skipped(12)).toBe(
    ". 12 hosts checked in the last 24 h were skipped.",
  );
  expect(StatusText.skipped(1)).toBe(
    ". 1 host checked in the last 24 h was skipped.",
  );
  expect(StatusText.skipped(0)).toBe("");
  expect(StatusText.allFresh(12)).toBe(
    "Nothing sent: all 12 hosts were checked in the last 24 h. Use Check again to check them anyway.",
  );
  expect(StatusText.allFresh(1)).toBe(
    "Nothing sent: the host was checked in the last 24 h. Use Check again to check it anyway.",
  );
});

it("a repeat says what it sent", () => {
  expect(StatusText.nothingNew("example.com")).toBe(
    "Nothing new for example.com: no new subdomains, and every host was checked in the last 24 h. Tick Rescan to scan again.",
  );
  expect(StatusText.REPEAT).toBe(
    ". Only new subdomains and failed checks were sent. Tick Rescan to scan again.",
  );
});

it("recheck and hourly limit and large perimeter lines", () => {
  expect(StatusText.recheckAt(at("2026-11-26T09:07:10Z"), utc)).toBe(
    "Retry at 09:07",
  );
  expect(StatusText.doneAtHourlyLimit(120, 9, 40, 3, false)).toBe(
    "Done: 120 hosts, 9 with leaks, 40 not checked yet, 3 failed",
  );
  expect(StatusText.doneAtHourlyLimit(120, 9, 40, 0, true)).toBe(
    `Done: 120 hosts, 9 with leaks, 40 not checked yet${StatusText.SAVED_SCAN}`,
  );
  expect(StatusText.largePerimeter(500, 900, true)).toBe(
    "the 500 most important of 900 subdomains were checked; the rest are listed as Not checked yet.",
  );
  expect(StatusText.largePerimeter(500, 900, false)).toBe(
    "the 500 most important of 900 subdomains were checked.",
  );
});

it("settings texts name the Caido page", () => {
  expect(StatusText.SETTINGS_PATH).toBe("Hirdman Radar > Settings");
  expect(
    StatusText.namesSettings(StatusText.cannotReach("scan.example.com", true)),
  ).toBe(true);
  // Without Direct connection there is no certificate check to turn off, so the text sends nowhere.
  expect(
    StatusText.namesSettings(StatusText.cannotReach("scan.example.com")),
  ).toBe(false);
  expect(StatusText.namesSettings("nothing")).toBe(false);
});

it("saved scan lines", () => {
  expect(StatusText.savedScan(at("2026-11-26T23:59:00Z"), 3, 1, 0)).toBe(
    "Saved scan from 2026-11-26, nothing was checked now. 3 hosts, 1 with leaks.",
  );
  expect(StatusText.savedScan(undefined, 1, 0, 1)).toBe(
    "Saved scan, nothing was checked now. 1 host, 0 with leaks. 1 host checked more recently was left as it was.",
  );
  expect(StatusText.noSavedScan("example.com")).toBe(
    "No saved scan of example.com in the last 7 days. Nothing was checked.",
  );
  expect(StatusText.isNoSavedScan(StatusText.noSavedScan("example.com"))).toBe(
    true,
  );
});
