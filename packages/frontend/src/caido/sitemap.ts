import { normalize } from "core";
import { watch } from "vue";

import type { Radar } from "@/state/radar-state";
import { siteMapNote } from "@/texts";

/** The icon of the mark: Caido draws it beside the entry. */
const ICON = "fas fa-exclamation-triangle";

type Marked = "HIGH" | "MEDIUM";

/** The host a site map entry stands for: its label without scheme, port and path. */
function entryHost(label: string): string | undefined {
  const bare = label
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "");
  return normalize(bare);
}

/**
 * Marks the entries of hosts with HIGH or MEDIUM risk in Caido's site map. Only entries that exist are marked: the plugin
 * adds none and changes no structure, because the site map is filled by traffic only. The marks follow the table's
 * rows and the entries Caido adds, and go when a host's risk does.
 */
export function markSitemap(radar: Radar): { stop(): void } {
  const sdk = radar.sdk;
  const marks = new Map<
    string,
    { risk: Marked; indicator: { remove(): void } }
  >();

  const sync = (): void => {
    const risky = new Map<string, Marked>();
    for (const v of radar.state.rows.values()) {
      if (v.risk === "HIGH" || v.risk === "MEDIUM") risky.set(v.host, v.risk);
    }
    const live = new Set<string>();
    for (const entry of sdk.sitemap.getTreeEntries()) {
      const host = entryHost(entry.label);
      const risk = host === undefined ? undefined : risky.get(host);
      if (risk === undefined) continue;
      live.add(entry.id);
      const had = marks.get(entry.id);
      if (had?.risk === risk) continue;
      had?.indicator.remove();
      marks.set(entry.id, {
        risk,
        indicator: sdk.sitemap.addEntryIndicator(entry.id, {
          icon: ICON,
          description: siteMapNote(risk),
        }),
      });
    }
    for (const [id, m] of marks) {
      if (live.has(id)) continue;
      m.indicator.remove();
      marks.delete(id);
    }
  };

  sync();
  const stopRows = watch(() => [...radar.state.rows.values()], sync);
  const entries = sdk.sitemap.onEntryChildStateUpdate(sync);
  return {
    stop: () => {
      stopRows();
      entries.stop();
      for (const m of marks.values()) m.indicator.remove();
      marks.clear();
    },
  };
}
