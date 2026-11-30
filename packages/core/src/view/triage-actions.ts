import type { ResultStore } from "../model/result-store";
import {
  triage,
  type Triage,
  TRIAGE_STATUSES,
  type TriageStatus,
  triageStatusLabel,
} from "../model/triage";

import type { ColumnId } from "./columns";

export const TRIAGE_EDIT_LABEL = "Triage and note...";
export const STATUS_MENU_LABEL = "Set triage status";

/** The items of the status menu, in the order of the workflow. */
export const STATUS_MENU: readonly {
  readonly status: TriageStatus;
  readonly label: string;
}[] = TRIAGE_STATUSES.map((status) => ({
  status,
  label: triageStatusLabel(status),
}));

/** Opens the dialog for `hosts` hosts, starting from `current`; undefined when cancelled. */
export type TriageAsk = (
  current: Triage,
  hosts: number,
) => Triage | undefined | Promise<Triage | undefined>;

type TriageStore = Pick<ResultStore, "host" | "triage">;

/** Enables the items for the selection and words the first one for it. */
export function triageItems(selected: number): {
  readonly editEnabled: boolean;
  readonly statusEnabled: boolean;
  readonly editText: string;
} {
  return {
    editEnabled: selected > 0,
    statusEnabled: selected > 0,
    editText:
      selected > 1
        ? `Triage status of ${selected} hosts...`
        : TRIAGE_EDIT_LABEL,
  };
}

/** F2 opens the dialog only on a Triage cell. */
export function f2Applies(column: ColumnId): boolean {
  return column === "Triage";
}

/**
 * The dialog for the selected hosts. A note is edited for one host only; several hosts get a status and keep their own
 * notes.
 */
export async function editTriage(
  store: TriageStore,
  hosts: readonly string[],
  ask: TriageAsk,
): Promise<void> {
  const first = hosts[0];
  if (first === undefined) return;
  // From the store: the table may not have shown the last change yet.
  const current = store.host(first)?.triage ?? triage("NEW", "");
  const t = await ask(current, hosts.length);
  if (t === undefined) return;
  if (hosts.length === 1) {
    store.triage(hosts, () => t);
  } else {
    store.triage(hosts, (old) => triage(t.status, old.note));
  }
}

/** One status for every selected host, each keeping its note. */
export function setTriageStatus(
  store: TriageStore,
  hosts: readonly string[],
  status: TriageStatus,
): void {
  store.triage(hosts, (old) => triage(status, old.note));
}
