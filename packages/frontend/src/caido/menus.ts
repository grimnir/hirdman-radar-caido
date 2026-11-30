import type { FrontendSDK } from "@/types";

/** The ids of the plugin's commands: the menus, the palette and the shortcuts all run these. */
export const COMMAND_IDS = {
  check: "hirdman-radar.check-hosts",
  find: "hirdman-radar.find-domain",
  show: "hirdman-radar.show",
  scope: "hirdman-radar.check-in-scope",
  importJson: "hirdman-radar.import-json",
  settings: "hirdman-radar.settings",
  private: "hirdman-radar.private",
} as const;

/**
 * Port of RadarMenu: Burp's three items on requests, here on the request rows (HTTP History, Sitemap), the request pane
 * and the response pane. Caido lists them under Plugins > Hirdman Radar. Nothing here would change Caido's scope or the
 * site map: Burp's "Add to scope" and "Add to site map" have no item. A menu item has no label or state of its own, so
 * a Private project is refused by the command, with the reason in a toast.
 */
export function registerMenus(sdk: FrontendSDK): void {
  for (const type of ["RequestRow", "Request", "Response"] as const) {
    for (const commandId of [
      COMMAND_IDS.check,
      COMMAND_IDS.find,
      COMMAND_IDS.show,
    ]) {
      sdk.menu.registerItem({ type, commandId });
    }
  }
}
