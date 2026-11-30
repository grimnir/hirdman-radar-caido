<script setup lang="ts">
import {
  cardLine,
  DOMAIN_HISTORY_EMPTY,
  type DoneJob,
  DoneLine,
  importantCount,
  type OverviewRow,
  PRIVATE_HINT,
  QUIET_HOSTS,
  type RowView,
  sendQuestion,
  summaryLine,
  type ViewLink,
} from "core";
import Button from "primevue/button";
import { computed, reactive, watch } from "vue";

import type { Radar } from "@/state/radar-state";
import { CLOSE, overviewSummary } from "@/texts";

const { radar, domainRows, overview } = defineProps<{
  radar: Radar;
  /** The rows of the shown domain, whatever the filter. */
  domainRows: readonly RowView[];
  /** One row per domain, for the overview of all domains. */
  overview: readonly OverviewRow[];
}>();
const s = radar.state;

/** "3 hosts, 1 with leaks, 2 not checked yet, 1 failed" for the domain; the counts of all domains for the overview. */
const summary = computed(() =>
  s.domain === undefined
    ? overview.length === 0
      ? ""
      : overviewSummary(
          overview.length,
          overview.reduce((n, r) => n + r.hosts, 0),
          overview.reduce((n, r) => n + r.leaks, 0),
        )
    : summaryLine(
        s.domain,
        domainRows.map((v) => v.result),
      ),
);

/**
 * The domain's card from its last scan, the trend of its last checks and its top sources, each on a line of its own;
 * empty (and not shown) while there is nothing to say. Server text: bound as text.
 */
const card = computed(() => {
  const d = s.domain;
  if (d === undefined) return "";
  const stored = s.domains.get(d);
  return cardLine(
    d,
    domainRows.map((v) => v.result),
    stored?.card,
    stored?.history ?? DOMAIN_HISTORY_EMPTY,
  );
});

// The result of the last finished domain check or saved scan, kept until closed. Core's DoneLine decides what it says
// and offers; this copies it into reactive state.
let done = new DoneLine();
const shown = reactive<{
  visible: boolean;
  text: string;
  links: readonly ViewLink[];
  fresh: ViewLink | undefined;
}>({ visible: false, text: "", links: [], fresh: undefined });

const sync = (): void => {
  shown.visible = done.visible;
  shown.text = done.text;
  shown.links = done.links;
  shown.fresh = done.fresh;
};

const limits = computed(() => s.meta.meta?.limits);

const doneJobs = (): DoneJob[] =>
  s.jobs.jobs.map((j) => ({
    id: j.id,
    kind: j.kind,
    state: j.state,
    domain: j.domain,
    status: j.status,
    silentSources: j.silentSources,
  }));

const rowsOf = (domain: string) =>
  [...s.rows.values()]
    .filter((v) => v.result.domain === domain)
    .map((v) => v.result);

watch(
  () => s.jobs,
  () => {
    done.show(doneJobs(), rowsOf, (n) => importantCount(limits.value, n));
    sync();
  },
  { immediate: true },
);

// Another project has its own jobs and its own last result.
watch(
  () => s.project.projectId,
  () => {
    done = new DoneLine();
    sync();
    done.show(doneJobs(), rowsOf, (n) => importantCount(limits.value, n));
    sync();
  },
);

const needsSend = (link: ViewLink): boolean =>
  link.action === "check-top" || link.action === "fresh-check";

const reason = (link: ViewLink): string | undefined =>
  s.private && needsSend(link) ? PRIVATE_HINT : link.tip;

const run = (link: ViewLink): void => {
  const domain = link.domain;
  if (domain === undefined) return;
  switch (link.action) {
    case "show-login-leaks":
      s.domain = domain;
      // A search left from before would hide the rows the link counted.
      s.search = "";
      s.show = "LOGIN_WITH_LEAKS";
      return;
    case "rescan-domain":
      s.domain = domain;
      s.rescan = true;
      return;
    case "fresh-check":
      if (s.private) return;
      void radar
        .attempt("The check could not be started", () =>
          radar.sdk.backend.findAndCheck(domain, false),
        )
        .then((ok) => {
          if (ok) s.domain = domain;
        });
      return;
    case "check-top": {
      if (s.private) return;
      const n = link.count ?? 0;
      const send = (): void => {
        void radar
          .attempt("The hosts could not be checked", () =>
            radar.sdk.backend.checkTop(n, domain),
          )
          .then((ok) => {
            if (ok) {
              done.importantQueued();
              sync();
            }
          });
      };
      if (n > QUIET_HOSTS) radar.confirm(sendQuestion(n), send);
      else send();
      return;
    }
    default:
      return;
  }
};

const close = (): void => {
  done.close();
  sync();
};
</script>

<template>
  <div class="flex flex-col gap-1">
    <div
      v-if="shown.visible"
      data-done
      class="flex items-start gap-2 rounded border border-surface-600 px-2 py-1"
    >
      <div class="flex min-w-0 flex-1 flex-col">
        <!-- A saved scan's status and a domain's name are text from the server: bound as text, never as markup. -->
        <span data-done-text>{{ shown.text }}</span>
        <span v-if="shown.links.length > 0" class="flex flex-wrap gap-3">
          <button
            v-for="link in shown.links"
            :key="link.action"
            type="button"
            data-done-link
            :data-action="link.action"
            class="underline disabled:opacity-50"
            :disabled="s.private && needsSend(link)"
            :title="reason(link)"
            @click="run(link)"
          >
            {{ link.label }}
          </button>
        </span>
      </div>
      <Button
        v-if="shown.fresh !== undefined"
        data-fresh
        :label="shown.fresh.label"
        :disabled="s.private"
        :title="s.private ? PRIVATE_HINT : shown.fresh.tip"
        size="small"
        @click="run(shown.fresh)"
      />
      <Button
        data-done-close
        :label="CLOSE"
        severity="secondary"
        size="small"
        @click="close"
      />
    </div>
    <span data-summary>{{ summary }}</span>
    <span
      v-if="card !== ''"
      data-card
      class="whitespace-pre-line text-surface-300"
      >{{ card }}</span
    >
  </div>
</template>
