import { describe, expect, it } from "vitest";

import { parseQuery, QUERY_NONE, ResultStore } from "../../src/index";
import {
  checked as checkHost,
  hostsOf,
  leak,
  type MarksOf,
  shown,
} from "../support/view-samples";

const scope: MarksOf = (h) => ({ inScope: !h.startsWith("out") });

function setup(): {
  store: ResultStore;
  checked: (host: string, stealer: number, work: number) => void;
  hosts: (
    show?: Parameters<typeof shown>[1],
    query?: Parameters<typeof shown>[2],
  ) => string[];
} {
  const store = new ResultStore();
  return {
    store,
    checked: (host, stealer, work) => {
      checkHost(
        store,
        host,
        stealer,
        work,
        0,
        0,
        0,
        stealer + work > 0 ? [leak("high")] : [],
      );
    },
    hosts: (show, query) =>
      hostsOf(shown(store, show, query, { marks: scope, scopeSet: true })),
  };
}

describe("search", () => {
  it("theQueryNarrowsTheRowsTogetherWithTheFilter", () => {
    const { checked, hosts } = setup();
    checked("vpn.example.com", 5, 0);
    checked("vpn-old.example.com", 0, 0);
    checked("mail.example.com", 5, 0);
    checked("out-vpn.example.com", 9, 9);
    expect(hosts()).toHaveLength(4);
    expect(hosts("ALL", "vpn")).toEqual([
      "vpn.example.com",
      "vpn-old.example.com",
      "out-vpn.example.com",
    ]);
    expect(hosts("WITH_LEAKS", "vpn")).toEqual([
      "vpn.example.com",
      "out-vpn.example.com",
    ]);
    expect(hosts("WITH_LEAKS", "vpn scope:out stealer>=9")).toEqual([
      "out-vpn.example.com",
    ]);
    expect(hosts("WITH_LEAKS", QUERY_NONE)).toHaveLength(3);
    expect(hosts("ALL", QUERY_NONE)).toHaveLength(4);
  });

  it("aQueryThatDoesNotParseLeavesTheRowsAlone", () => {
    const { checked, hosts } = setup();
    checked("vpn.example.com", 5, 0);
    checked("mail.example.com", 0, 0);
    expect(hosts("ALL", "mail")).toEqual(["mail.example.com"]);
    const bad = parseQuery("mail nonsense:1");
    expect(hosts("ALL", bad)).toHaveLength(2);
    expect(bad.error).toBeDefined();
  });

  it("theSearchFollowsNewResults", () => {
    const { checked, hosts } = setup();
    checked("vpn.example.com", 5, 0);
    expect(hosts("ALL", "stealer>0")).toHaveLength(1);
    checked("sso.example.com", 2, 0);
    expect(hosts("ALL", "stealer>0")).toHaveLength(2);
    checked("sso.example.com", 0, 0);
    expect(hosts("ALL", "stealer>0")).toEqual(["vpn.example.com"]);
  });

  // not ported: aSameQueryDoesNotRedrawTheTable counts Swing TableModelEvents; the frontend decides when to redraw.
});
