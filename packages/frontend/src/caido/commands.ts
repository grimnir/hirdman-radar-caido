import { baseDomain, menuModel } from "core";

import { COMMAND_IDS } from "./menus";

import { checkHosts, checkInScope } from "@/state/checks";
import { pickAndImport } from "@/state/export";
import { PAGE_PATH, type Radar, withoutProject } from "@/state/radar-state";
import {
  CMD_CHECK,
  CMD_FIND,
  CMD_IMPORT,
  CMD_PRIVATE,
  CMD_SETTINGS,
  CMD_SHOW,
  findQueued,
  NO_HOSTS,
  NO_PROJECT_HINT,
  NOT_LOADED,
  PRIVATE_REFUSED,
  privateNow,
  SCOPE_LABEL,
} from "@/texts";

/** Distinct hosts taken from a selection, as Burp's RadarMenu.MAX_HOSTS: a history can select tens of thousands of rows. */
const MAX_HOSTS = 1000;

/** The group the commands have in the command palette. */
const GROUP = "Hirdman Radar";

/** Port of RadarHotKeys.KEYS: rare combinations; Caido's shortcut gets no selection, so these act on the plugin table. */
const SHORTCUTS: readonly (readonly [string, string])[] = [
  [COMMAND_IDS.check, "R"],
  [COMMAND_IDS.show, "T"],
  [COMMAND_IDS.find, "Y"],
];

/** What a command is run with; Caido gives the menus the pane's request and the shortcuts and palette nothing. */
type Context =
  | { type: "BaseContext" }
  | { type: "RequestRowContext"; requests: { host: string }[] }
  | { type: "RequestContext"; request: { host: string } }
  | { type: "ResponseContext"; request: { host: string } };

/** The distinct raw host names of the chosen requests, at most MAX_HOSTS; not normalized. */
function distinct(raw: readonly string[]): string[] {
  return [...new Set(raw)].slice(0, MAX_HOSTS);
}

/**
 * Registers the commands, puts them in the command palette and gives three of them their shortcuts. The commands that
 * can start a check refuse a Private project, with the reason in a toast; a shortcut or palette command run outside the
 * plugin page only opens the page: Caido gives it no selection, and what a check sends is chosen on the page.
 */
export function registerCommands(radar: Radar): { stop(): void } {
  const sdk = radar.sdk;
  const s = radar.state;
  // Caido tells the page it shows; until it has, another page is assumed, which only opens the plugin page.
  let onPage = false;
  const pages = sdk.navigation.onPageChange((e) => {
    onPage = e.path === PAGE_PATH || e.path.endsWith(PAGE_PATH);
  });

  const tell = (text: string): void => {
    sdk.window.showToast(text, { variant: "warning" });
  };

  /** The host names the user chose, or undefined when a command without a context was run away from the page. */
  const chosen = (ctx: Context): string[] | undefined => {
    switch (ctx.type) {
      case "RequestRowContext":
        return distinct(ctx.requests.map((r) => r.host));
      case "RequestContext":
      case "ResponseContext":
        return [ctx.request.host];
      case "BaseContext":
        return onPage ? distinct(s.selected) : undefined;
    }
  };

  /** Whether the command may send host names; says why not. A project whose Private switch is unknown counts as Private. */
  const mayCheck = (): boolean => {
    if (!s.loaded) {
      tell(NOT_LOADED);
      return false;
    }
    if (withoutProject(s)) {
      tell(NO_PROJECT_HINT);
      return false;
    }
    if (s.private) {
      tell(PRIVATE_REFUSED);
      return false;
    }
    return true;
  };

  /** A question waits on the plugin page; whoever asked from another page is taken there to answer it. */
  const showQuestion = (): void => {
    if (s.ask !== undefined) radar.open();
  };

  const check = (ctx: Context): void => {
    const raw = chosen(ctx);
    if (raw === undefined) {
      radar.open();
      return;
    }
    if (!mayCheck()) return;
    const hosts = menuModel(raw).checkHosts;
    if (hosts.length === 0) {
      tell(NO_HOSTS);
      return;
    }
    checkHosts(radar, hosts);
    showQuestion();
  };

  const find = async (ctx: Context): Promise<void> => {
    const raw = chosen(ctx);
    if (raw === undefined) {
      radar.open();
      return;
    }
    if (!mayCheck()) return;
    const first = menuModel(raw).checkHosts[0];
    if (first === undefined) {
      tell(NO_HOSTS);
      return;
    }
    const domain = baseDomain(first);
    const ok = await radar.attempt("The job could not be started", () =>
      radar.sdk.backend.findAndCheck(domain, false),
    );
    if (!ok) return;
    s.domain = domain;
    sdk.window.showToast(findQueued(domain), { variant: "info" });
  };

  const show = (ctx: Context): void => {
    const raw = chosen(ctx);
    if (raw === undefined) {
      radar.open();
      return;
    }
    radar.reveal(raw);
  };

  const scope = async (): Promise<void> => {
    if (!mayCheck()) return;
    await checkInScope(radar);
    showQuestion();
  };

  const togglePrivate = async (): Promise<void> => {
    if (!s.loaded) {
      tell(NOT_LOADED);
      return;
    }
    if (withoutProject(s)) {
      tell(NO_PROJECT_HINT);
      return;
    }
    await radar.setPrivate(!s.private);
    sdk.window.showToast(privateNow(s.private), { variant: "info" });
  };

  const commands: readonly [string, string, (ctx: Context) => unknown][] = [
    [COMMAND_IDS.check, CMD_CHECK, check],
    [COMMAND_IDS.find, CMD_FIND, find],
    [COMMAND_IDS.show, CMD_SHOW, show],
    [COMMAND_IDS.scope, SCOPE_LABEL, scope],
    // Opens the file chooser where the user is: the result is a toast, and nothing is sent.
    [COMMAND_IDS.importJson, CMD_IMPORT, () => pickAndImport(radar)],
    [COMMAND_IDS.settings, CMD_SETTINGS, () => radar.openSettings()],
    [COMMAND_IDS.private, CMD_PRIVATE, togglePrivate],
  ];
  for (const [id, name, run] of commands) {
    sdk.commands.register(id, {
      name,
      group: GROUP,
      run: (ctx) => run(ctx) as Promise<void> | void,
    });
    sdk.commandPalette.register(id);
  }
  for (const [id, key] of SHORTCUTS) {
    try {
      sdk.shortcuts.register(id, ["Control", "Alt", "Shift", key]);
    } catch {
      // Caido refused a combination that is taken: the command is still in the menus and the palette.
    }
  }
  return { stop: () => pages.stop() };
}
