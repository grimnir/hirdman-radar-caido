import {
  hasLeaks,
  importantCount,
  importantText,
  type Limits,
  PRIVATE_HINT,
  restHosts,
  ROW_MENU,
  type RowView,
  triageItems,
} from "core";

import {
  NO_PROJECT_HINT,
  REPLAY_TIP,
  REPORT_TIP,
  SEND_FILES,
  SEND_FILES_TIP,
} from "@/texts";

/** One line of the row menu as it is drawn for the current selection. */
interface MenuEntry {
  readonly id: string;
  readonly label: string;
  readonly group: number;
  readonly enabled: boolean;
  /** The hover text: what the item does, or why it is off. */
  readonly tip?: string;
}

/** Core's row menu, with the item that has no Burp row: the hosts as a file in Caido's Files, after the Replay item. */
const ITEMS = ROW_MENU.flatMap((i) =>
  i.id === "send-login-to-replay"
    ? [i, { id: "send-hosts-to-files", label: SEND_FILES, group: i.group }]
    : [i],
);

/** The items that send host names to the radar server: off, with the reason, in a Private project. */
const SENDS = new Set(["check", "check-top", "check-again", "recheck-failed"]);

interface MenuInput {
  readonly selected: readonly RowView[];
  /** The hosts of the shown domain whose check failed, whatever the filter or the selection. */
  readonly failed: readonly string[];
  readonly private: boolean;
  /** Caido has no project open: the items that send are off with the reason, as in a Private project. */
  readonly noProject?: boolean;
  /** The last /meta's limits: they decide whether "Check the N most important" is offered, and its label. */
  readonly limits: Limits | undefined;
}

/** The selected rows that are only found, most important first: what "Check the most important" takes. */
export function importantOf(selected: readonly RowView[]): string[] {
  const scope = new Map(selected.map((v) => [v.host, v.inScope === true]));
  return restHosts(
    selected.map((v) => v.result),
    (h) => scope.get(h) === true,
  );
}

/**
 * Port of Java RadarTab.prepareRowMenu: the menu's items with what the selection allows. "Check the most important"
 * is offered only when the hour allows fewer hosts than the selection holds not checked yet, and says how many.
 */
export function menuEntries(i: MenuInput): MenuEntry[] {
  const any = i.selected.length > 0;
  const found = importantOf(i.selected).length;
  const n = importantCount(i.limits, found);
  const offer = n > 0 && n < found;
  const anyLogin = i.selected.some((v) => v.result.login !== undefined);
  return ITEMS.map((item): MenuEntry => {
    let label = item.label;
    let enabled = any;
    let tip: string | undefined;
    switch (item.id) {
      case "check-top":
        label = importantText(offer ? n : 0);
        enabled = offer;
        break;
      case "recheck-failed":
        enabled = i.failed.length > 0;
        break;
      case "send-login-to-replay":
        enabled = anyLogin;
        tip = REPLAY_TIP;
        break;
      case "send-hosts-to-files":
        tip = SEND_FILES_TIP;
        break;
      case "copy-report":
        tip = REPORT_TIP;
        break;
      case "triage":
        label = triageItems(i.selected.length).editText;
        break;
    }
    if ((i.noProject === true || i.private) && SENDS.has(item.id)) {
      enabled = false;
      tip = i.noProject === true ? NO_PROJECT_HINT : PRIVATE_HINT;
    }
    return { id: item.id, label, group: item.group, enabled, tip };
  });
}

/** How many of the rows have leaks and are out of Caido's scope: findings skip them unless that is turned on. */
export function leaksOutside(
  selected: readonly RowView[],
  includeOutOfScope: boolean,
): number {
  return includeOutOfScope
    ? 0
    : selected.filter((v) => hasLeaks(v.result) && v.inScope === false).length;
}
