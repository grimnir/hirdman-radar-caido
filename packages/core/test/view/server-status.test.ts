import { describe, expect, it } from "vitest";

import {
  ApiException,
  type Limits,
  type Meta,
  MetaGate,
  OFF_FOR_PROJECT,
  REFRESH_GAP_MS,
  SERVER_LINE_UNEXPECTED,
  ServerStatus,
  SETTLE_MS,
  type StatusOptions,
} from "../../src/index";
import { limits, LIMITS_LINE, META, metaOf } from "../support/meta-samples";

const DEFAULT = "https://scan.hirdman.pro";
const OFF_LINE = "Private project: nothing is sent to the radar server.";

class Rig {
  gate = new MetaGate();
  answer: Meta | Error = META;
  metaCalls = 0;
  errors: string[] = [];
  causes: unknown[] = [];
  now = 0;
  options: StatusOptions = {
    serverUrl: DEFAULT,
    offForProject: false,
    directTls: false,
  };
  /** When set, an answer waits for it. */
  held: (() => void)[] = [];
  hold = false;
  readonly status: ServerStatus;

  constructor() {
    this.status = new ServerStatus({
      options: () => this.options,
      gate: this.gate,
      meta: () => this.meta(),
      log: (m, cause) => {
        this.errors.push(m);
        this.causes.push(cause);
      },
      nowMs: () => this.now,
    });
  }

  /* eslint-disable compat/compat -- the plugin runs in Caido's modern JavaScript runtime */
  meta(): Promise<Meta> {
    this.metaCalls++;
    const a = this.answer;
    const settle = (): Promise<Meta> =>
      a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
    if (!this.hold) return settle();
    return new Promise<Meta>((resolve, reject) => {
      this.held.push(() => {
        settle().then(resolve, reject);
      });
    });
  }

  /* eslint-enable compat/compat */

  get text(): string {
    return this.status.line.text;
  }
}

const unreachable = (): ApiException => ApiException.unreachable("refused");

function left(hostsLeft: number): Meta {
  return metaOf({ min: "0.1.0", limits: limits(50, 1.5, 300, hostsLeft) });
}

describe("server status", () => {
  it("serverCheckShowsTheLimitsAndTheNote", async () => {
    const r = new Rig();
    expect(r.status.footer).toBe(
      "Counts only: no accounts, passwords, raw records or dumps. Partial check, about a third of a full HIRDMAN review.",
    );
    await r.status.check();
    expect(r.text).toBe(LIMITS_LINE);
    expect(r.status.line.tryAgain).toBe(false);
    expect(r.status.footer).toBe(
      "Counts only, from the server. Partial check, about a third of a full HIRDMAN review.",
    );
    expect(r.gate.last()).toBe(META);
  });

  // not ported: aBappInstallIsToldToUpdateInTheBappStore, aJarInstallKeepsTheReleaseLink, aNewerReleaseLinkOpensItsPage:
  // Caido updates plugins from its store (design 2)

  it("unreachableServerOffersTryAgain", async () => {
    const r = new Rig();
    r.answer = unreachable();
    await r.status.check();
    expect(r.text).toBe(
      "Cannot reach scan.hirdman.pro. The plugin needs internet access, directly or through Caido's upstream proxy.",
    );
    expect(r.status.line.tryAgain).toBe(true);
    expect(r.status.line.links).toEqual([]);
    r.answer = META;
    await r.status.check();
    expect(r.text).toBe(LIMITS_LINE);
    expect(r.status.line.tryAgain).toBe(false);
    expect(r.status.line.links).toEqual([]);
  });

  it("unreachableNamesTheCertificateCheckWithDirectConnection", async () => {
    const r = new Rig();
    r.options = { serverUrl: DEFAULT, offForProject: false, directTls: true };
    r.answer = unreachable();
    await r.status.check();
    expect(r.text).toContain(
      "turn off Direct connection with certificate check in Hirdman Radar > Settings.",
    );
    expect(r.status.line.links.map((l) => l.action)).toEqual(["open-settings"]);
  });

  it("unexpectedServerErrorIsLoggedAndOffersTryAgain", async () => {
    const r = new Rig();
    r.answer = new Error("boom");
    await r.status.check();
    expect(r.text).toBe(
      "Could not check the radar server: unexpected error. Details are in Caido's plugin logs.",
    );
    expect(r.status.line.tryAgain).toBe(true);
    expect(r.errors).toEqual(["Hirdman Radar: server check failed"]);
    // The line sends the user to the logs, so the cause is logged with the message.
    expect((r.causes[0] as Error).message).toBe("boom");
    expect(SERVER_LINE_UNEXPECTED.tryAgain).toBe(true);
  });

  it("theReasonOfAFailedServerCheckIsLogged", async () => {
    const r = new Rig();
    r.answer = ApiException.malformed("no limits in /meta");
    await r.status.check();
    expect(r.text).toBe("The radar server sent an unexpected answer.");
    expect(r.errors).toHaveLength(1);
    expect(
      r.errors[0]!.startsWith("Hirdman Radar: server check failed: "),
    ).toBe(true);
    expect(r.errors[0]).toContain("no limits in /meta");
  });

  it("staleServerAnswerIsDropped", async () => {
    const r = new Rig();
    r.hold = true;
    r.answer = unreachable();
    const first = r.status.check();
    r.options = {
      serverUrl: "http://bad.example",
      offForProject: false,
      directTls: false,
    };
    await r.status.check();
    r.held[0]!();
    await first;
    expect(r.text).toBe("Server URL must start with https://");
  });

  it("aProjectTurnedOffIsShownWithoutAsking", async () => {
    const r = new Rig();
    r.options = { serverUrl: DEFAULT, offForProject: true, directTls: false };
    await r.status.check();
    expect(r.text).toBe(OFF_LINE);
    expect(OFF_FOR_PROJECT.text).toBe(OFF_LINE);
    // Trying again would give the same line.
    expect(r.status.line.tryAgain).toBe(false);
    expect(r.metaCalls).toBe(0);
  });

  it("turningTheProjectOffOrOnAsksAgain", async () => {
    const r = new Rig();
    r.status.watch();
    await r.status.whenIdle();
    r.options = { serverUrl: DEFAULT, offForProject: true, directTls: false };
    r.status.watch();
    await r.status.whenIdle();
    expect(r.text.startsWith("Private project")).toBe(true);
    r.options = { serverUrl: DEFAULT, offForProject: false, directTls: false };
    r.status.watch();
    await r.status.whenIdle();
    expect(r.metaCalls).toBe(2);
  });

  it("badServerUrlIsShownWithoutAsking", async () => {
    const r = new Rig();
    r.options = {
      serverUrl: "http://example.com",
      offForProject: false,
      directTls: false,
    };
    await r.status.check();
    expect(r.text).toBe("Server URL must start with https://");
    expect(r.metaCalls).toBe(0);
  });

  it("serverUrlChangeAsksAgainOnceTheUrlStopsChanging", async () => {
    const r = new Rig();
    r.status.watch();
    await r.status.whenIdle();
    expect(r.metaCalls).toBe(1);
    r.status.watch();
    expect(r.metaCalls).toBe(1);
    // Typing a URL changes it on every key: only the one that stays a second is asked.
    for (const url of ["https://o", "https://ot", "https://other.example"]) {
      r.options = { serverUrl: url, offForProject: false, directTls: false };
      r.now += 300;
      r.status.watch();
    }
    r.now += 900;
    r.status.watch();
    expect(r.metaCalls).toBe(1);
    r.now += 200;
    r.status.watch();
    await r.status.whenIdle();
    expect(r.metaCalls).toBe(2);
    r.now += 5000;
    r.status.watch();
    expect(r.metaCalls).toBe(2);
    expect(SETTLE_MS).toBe(1000);
  });

  it("anAnswerForAnEarlierServerUrlLeavesTheLine", async () => {
    const r = new Rig();
    await r.status.check();
    r.options = {
      serverUrl: "https://other.example",
      offForProject: false,
      directTls: false,
    };
    const before = r.status.line;
    r.gate.passed("https://scan.hirdman.pro", META);
    expect(r.status.line).toBe(before);
    r.gate.passed("https://other.example", META);
    expect(r.text).toBe(`Server: other.example. ${LIMITS_LINE}`);
  });

  // not ported: tlsVerificationTurnedOffIsShown: the plugin sends through Caido and has no TLS setting (design 2)

  it("metaFromAJobUpdatesTheLine", () => {
    const r = new Rig();
    r.gate.passed("https://scan.hirdman.pro", META);
    expect(r.text).toBe(LIMITS_LINE);
  });

  it("aFinishedJobRefreshesTheHostsLeftOnce", async () => {
    const r = new Rig();
    r.answer = left(240);
    await r.status.check();
    expect(r.text).toBe(
      "Free limits: 50 per check, 300 per hour; 240 left now, +5 a minute",
    );
    r.answer = left(190);
    // Two jobs finishing together ask once, a moment later.
    r.status.jobFinished();
    r.status.jobFinished();
    r.now += REFRESH_GAP_MS;
    r.status.watch();
    r.status.watch();
    await r.status.whenIdle();
    expect(r.metaCalls).toBe(2);
    expect(r.text).toBe(
      "Free limits: 50 per check, 300 per hour; 190 left now, +5 a minute",
    );
    // A job finishing right after waits out the gap, then asks.
    r.answer = left(150);
    r.status.jobFinished();
    r.status.watch();
    expect(r.metaCalls).toBe(2);
    r.now += REFRESH_GAP_MS;
    r.status.watch();
    await r.status.whenIdle();
    expect(r.metaCalls).toBe(3);
    expect(r.text).toBe(
      "Free limits: 50 per check, 300 per hour; 150 left now, +5 a minute",
    );
    r.status.watch();
    expect(r.metaCalls).toBe(3);
  });

  it("aFailedRefreshKeepsTheOldLine", async () => {
    const r = new Rig();
    r.answer = left(240);
    await r.status.check();
    const line = r.text;
    r.answer = unreachable();
    r.status.jobFinished();
    r.now += REFRESH_GAP_MS;
    r.status.watch();
    await r.status.whenIdle();
    expect(r.metaCalls).toBe(2);
    expect(r.text).toBe(line);
    expect(r.status.line.tryAgain).toBe(false);
    expect(r.gate.last()).toEqual(left(240));
    expect(r.errors[0]).toContain(
      "the server's limits could not be asked again",
    );
  });

  it("aPrivateProjectRefreshesNothing", async () => {
    const r = new Rig();
    r.options = { serverUrl: DEFAULT, offForProject: true, directTls: false };
    await r.status.check();
    r.status.jobFinished();
    r.now += REFRESH_GAP_MS;
    r.status.watch();
    await r.status.whenIdle();
    expect(r.metaCalls).toBe(0);
    expect(r.text).toBe(OFF_LINE);
  });

  // not ported: theServerLineKeepsItsFullTextInATip, serverTextIsNeverReadAsHtml: widget properties of the Swing
  // label; the frontend shows the text as text (Task 22).

  it("limitsNowAsksAfreshAndIsNullWhenUnknown", async () => {
    const r = new Rig();
    const fresh: Limits = limits(50, 1.5, 300, 120);
    r.answer = metaOf({ min: "0.1.0", limits: fresh });
    expect(await r.status.limitsNow(r.options)).toEqual(fresh);
    expect(r.metaCalls).toBe(1);
    r.answer = unreachable();
    expect(await r.status.limitsNow(r.options)).toBeUndefined();
    r.answer = new Error("boom");
    expect(await r.status.limitsNow(r.options)).toBeUndefined();
    const bad: StatusOptions = {
      serverUrl: "http://example.com",
      offForProject: false,
      directTls: false,
    };
    expect(await r.status.limitsNow(bad)).toBeUndefined();
    expect(r.metaCalls).toBe(3);
    expect(r.errors).toEqual([]);
  });

  it("limitsNowAsksNothingInAPrivateProject", async () => {
    const r = new Rig();
    const off: StatusOptions = {
      serverUrl: DEFAULT,
      offForProject: true,
      directTls: false,
    };
    expect(await r.status.limitsNow(off)).toBeUndefined();
    r.options = off;
    expect(await r.status.limitsNow()).toBeUndefined();
    expect(r.metaCalls).toBe(0);
  });
});
