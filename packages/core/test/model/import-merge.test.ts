import { beforeEach, describe, expect, it } from "vitest";

import {
  type HostResult,
  hostResult,
  ResultStore,
  withLogin,
} from "../../src/index";
import { counts, FORM, row, T1, T2, VPN } from "../support/store-samples";

describe("import merge", () => {
  let store: ResultStore;
  let heard: ReadonlySet<string>[];
  let checks: HostResult[];

  beforeEach(() => {
    store = new ResultStore();
    heard = [];
    checks = [];
    store.addDomainListener((d) => heard.push(d));
    store.addCheckListener((r) => checks.push(r));
  });

  it("theNewerCheckOfEachHostWins", () => {
    store.apply("example.com", counts("a.example.com", 1, 0, 0, 0), T1);
    store.apply("example.com", counts("b.example.com", 1, 0, 0, 0), T2);
    store.apply("example.com", counts("c.example.com", 1, 0, 0, 0), T1);
    heard.length = 0;
    checks.length = 0;
    const m = store.merge([
      row("a.example.com", 9, T2),
      row("b.example.com", 9, T1),
      row("c.example.com", 9, T1),
      row("d.example.com", 9, T1),
    ]);
    expect(m).toEqual({ added: 1, updated: 1, kept: 2, full: 0 });
    expect(store.host("a.example.com")!.stealer, "newer in the file").toBe(9);
    expect(store.host("b.example.com")!.stealer, "newer in the project").toBe(
      1,
    );
    expect(
      store.host("c.example.com")!.stealer,
      "a tie keeps the project's row",
    ).toBe(1);
    expect(store.host("d.example.com")!.stealer, "new host").toBe(9);
    expect(heard, "one change for the page and the project file").toEqual([
      new Set(["example.com"]),
    ]);
    expect(checks, "an import is no check: no findings, no Sitemap").toEqual(
      [],
    );
  });

  it("aHostNotCheckedYetNeverReplacesARow", () => {
    store.apply("example.com", counts("a.example.com", 1, 0, 0, 0), T1);
    const found = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "FOUND",
    });
    const other = hostResult({
      host: "b.example.com",
      domain: "example.com",
      status: "FOUND",
    });
    expect(store.merge([found, other])).toEqual({
      added: 1,
      updated: 0,
      kept: 1,
      full: 0,
    });
    expect(store.host("a.example.com")!.status).toBe("CHECKED");
    expect(store.host("b.example.com")!.status).toBe("FOUND");
  });

  it("theProjectsLoginPageStaysWhenItSaysMore", () => {
    store.found("example.com", ["a.example.com", "b.example.com"]);
    store.noteLogin("a.example.com", VPN);
    store.noteLogin("b.example.com", FORM);
    store.merge([
      withLogin(row("a.example.com", 2, T1), FORM),
      withLogin(row("b.example.com", 2, T1), VPN),
    ]);
    expect(store.host("a.example.com")!.login).toEqual(VPN);
    expect(store.host("b.example.com")!.login).toEqual(VPN);
  });

  it("nothingChangedTellsNoOne", () => {
    store.apply("example.com", counts("a.example.com", 1, 0, 0, 0), T2);
    heard.length = 0;
    expect(store.merge([row("a.example.com", 9, T1)])).toEqual({
      added: 0,
      updated: 0,
      kept: 1,
      full: 0,
    });
    expect(heard).toEqual([]);
  });

  it("newHostsStopAtTheProjectLimit", () => {
    store.apply("example.com", counts("a.example.com", 1, 0, 0, 0), T1);
    expect(
      store.merge(
        [
          row("b.example.com", 1, T1),
          row("c.example.com", 1, T1),
          row("a.example.com", 5, T2),
        ],
        2,
      ),
    ).toEqual({ added: 1, updated: 1, kept: 0, full: 1 });
    expect(store.all().map((r) => r.host)).toEqual([
      "a.example.com",
      "b.example.com",
    ]);
  });
});
