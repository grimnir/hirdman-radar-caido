<script setup lang="ts">
import {
  ALL_DOMAINS,
  baseDomain,
  domainAsk,
  domainInput,
  freshAt,
  type JobKind,
  jobStateFinished,
  limitsEstimate,
  PRIVATE_HINT,
} from "core";
import Button from "primevue/button";
import Checkbox from "primevue/checkbox";
import InputText from "primevue/inputtext";
import Select from "primevue/select";
import { computed, ref } from "vue";

import type { Radar } from "@/state/radar-state";
import {
  CHECK_LABEL,
  CHECK_TIP,
  DOMAIN_LABEL,
  DOMAIN_PLACEHOLDER,
  FIND_LABEL,
  FIND_TIP,
  isHost,
  RESCAN_LABEL,
  RESCAN_TIP,
  RESULTS_LABEL,
  SAVED_LABEL,
  SAVED_TIP,
  scanBase,
  SCOPE_LABEL,
  SCOPE_READING,
  SCOPE_TIP,
  scopeNothing,
  scopeQuestion,
} from "@/texts";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

type Kind = Extract<
  JobKind,
  "FIND_AND_CHECK" | "FIND_SUBDOMAINS" | "SAVED_SCAN"
>;

const typed = ref("");
/** The line under the field; for a host typed it offers its domain, and names the job and kind that offer replaces. */
const hint = ref<{ text: string; base?: string; kind?: Kind; job?: number }>();
const reading = ref(false);
const field = ref<{ $el: HTMLInputElement }>();

// Nothing is sent from a Private project: the buttons are off and say why in their tooltip.
const off = computed(() => !s.loaded || s.private);
const why = (tip: string): string => (s.private ? PRIVATE_HINT : tip);

/** The Find and check tip adds what the typed domain may cost this hour, when its subdomains are already known. */
const checkTip = computed(() => {
  const d = domainInput(typed.value.trim());
  if (d === undefined) return CHECK_TIP;
  const now = radar.now();
  let hosts = 0;
  for (const v of s.rows.values()) {
    if (v.result.domain === d && (s.rescan || !freshAt(v.result, now))) hosts++;
  }
  const estimate = limitsEstimate(hosts, s.meta.meta?.limits);
  return estimate === undefined ? CHECK_TIP : `${CHECK_TIP} ${estimate}`;
});

/** The kind's job, called with the text as typed: the backend reads it as a domain or a URL. */
const queue = (kind: Kind, text: string, rescan: boolean): Promise<void> =>
  kind === "FIND_AND_CHECK"
    ? radar.sdk.backend.findAndCheck(text, rescan)
    : kind === "FIND_SUBDOMAINS"
      ? radar.sdk.backend.findSubdomains(text, rescan)
      : radar.sdk.backend.showSavedScan(text);

/** Port of Java RadarTab.submit. A typo is told in a line under the field, not in a dialog. */
async function submit(kind: Kind): Promise<void> {
  const raw = typed.value.trim();
  const ask = domainAsk(raw, s.private);
  if (ask.kind === "problem") {
    hint.value = ask.text === "" ? undefined : { text: ask.text };
    field.value?.$el.focus();
    return;
  }
  const domain = ask.domain;
  // A host is checked as typed; the line offers its registrable domain instead.
  const base = baseDomain(domain);
  const host = base !== domain;
  hint.value = host ? { text: isHost(domain, base), base, kind } : undefined;
  // A saved scan is never rescanned: it sends no check.
  const rescan = kind !== "SAVED_SCAN" && s.rescan;
  const ok = await radar.attempt("The job could not be started", () =>
    queue(kind, raw, rescan),
  );
  if (!ok) return;
  typed.value = domain;
  // The job list arrived before this answer, so the queued job is in it.
  const job = [...s.jobs.jobs]
    .reverse()
    .find(
      (j) =>
        j.kind === kind && j.domain === domain && !jobStateFinished(j.state),
    );
  if (host && job !== undefined && hint.value !== undefined) {
    hint.value = { ...hint.value, job: job.id };
  }
  if (rescan) s.rescan = false;
  s.domain = domain;
}

/** Replaces the job of the host typed with one for its domain. */
async function scanBaseDomain(): Promise<void> {
  const h = hint.value;
  if (h?.base === undefined || h.kind === undefined) return;
  const { base, kind, job } = h;
  if (job !== undefined) {
    await radar.attempt("The job could not be stopped", () =>
      radar.sdk.backend.cancelJob(job),
    );
  }
  typed.value = base;
  await submit(kind);
}

/** Port of Java ScopeCheckButton: the plan is read first, and nothing is sent before the user agrees. */
async function checkInScope(): Promise<void> {
  if (s.private) return;
  reading.value = true;
  try {
    let plan;
    try {
      plan = await radar.sdk.backend.checkInScope();
    } catch (e) {
      radar.sdk.window.showToast(
        `HTTP History could not be read: ${e instanceof Error ? e.message : String(e)}`,
        { variant: "error" },
      );
      return;
    }
    const texts = {
      hosts: plan.hosts.length,
      recent: plan.recent,
      internal: plan.internal,
      ...(plan.hostsLeft === undefined ? {} : { hostsLeft: plan.hostsLeft }),
      ...(plan.requestsLeftOut === true
        ? { requestsLeftOut: true as const }
        : {}),
    };
    if (plan.hosts.length === 0) {
      radar.sdk.window.showToast(scopeNothing(texts), { variant: "info" });
      return;
    }
    // Always asked, however few hosts: the plan comes from requests the user did not pick.
    const hosts = [...plan.hosts];
    radar.confirm(scopeQuestion(texts), () => {
      void radar.attempt("The hosts could not be checked", () =>
        radar.sdk.backend.checkHosts(hosts, false),
      );
    });
  } finally {
    reading.value = false;
  }
}

// The domains of the table, and the one on screen while its first rows are on the way.
const domains = computed(() => {
  const set = new Set<string>();
  for (const v of s.rows.values()) set.add(v.result.domain);
  if (s.domain !== undefined) set.add(s.domain);
  return [...set].sort();
});
const options = computed(() =>
  domains.value.length === 0
    ? []
    : [ALL_DOMAINS, ...domains.value].map((d) => ({ label: d, value: d })),
);
const chosen = computed({
  get: () => s.domain ?? ALL_DOMAINS,
  set: (d: string) => {
    s.domain = d === ALL_DOMAINS ? undefined : d;
  },
});
</script>

<template>
  <div class="flex flex-col gap-1">
    <div class="flex flex-wrap items-center gap-2">
      <label for="hr-domain">{{ DOMAIN_LABEL }}</label>
      <InputText
        id="hr-domain"
        ref="field"
        v-model="typed"
        :placeholder="DOMAIN_PLACEHOLDER"
        :disabled="!s.loaded"
        size="small"
        class="w-64"
        @keydown.enter="submit('FIND_AND_CHECK')"
      />
      <Button
        data-find
        :label="FIND_LABEL"
        :disabled="off"
        :title="why(FIND_TIP)"
        size="small"
        @click="submit('FIND_SUBDOMAINS')"
      />
      <Button
        data-check
        :label="CHECK_LABEL"
        :disabled="off"
        :title="why(checkTip)"
        size="small"
        @click="submit('FIND_AND_CHECK')"
      />
      <Button
        data-saved
        :label="SAVED_LABEL"
        :disabled="off"
        :title="why(SAVED_TIP)"
        size="small"
        @click="submit('SAVED_SCAN')"
      />
      <span class="flex items-center gap-1" :title="RESCAN_TIP">
        <Checkbox v-model="s.rescan" input-id="hr-rescan" binary />
        <label for="hr-rescan">{{ RESCAN_LABEL }}</label>
      </span>
      <Button
        data-scope-check
        :label="reading ? SCOPE_READING : SCOPE_LABEL"
        :disabled="off || reading"
        :title="why(SCOPE_TIP)"
        size="small"
        @click="checkInScope"
      />
    </div>
    <p v-if="hint !== undefined" data-domain-hint class="flex gap-2 pl-2">
      <span>{{ hint.text }}</span>
      <button
        v-if="hint.base !== undefined"
        data-scan-base
        type="button"
        class="shrink-0 underline"
        @click="scanBaseDomain"
      >
        {{ scanBase(hint.base) }}
      </button>
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <label for="hr-domains">{{ RESULTS_LABEL }}</label>
      <Select
        v-model="chosen"
        input-id="hr-domains"
        data-domains
        :options="options"
        option-label="label"
        option-value="value"
        :disabled="options.length === 0"
        size="small"
      />
    </div>
  </div>
</template>
