<script setup lang="ts">
import {
  FULL_CHECK_URL,
  fullCheckText,
  hostLines,
  normalize,
  suggestsFullCheck,
} from "core";
import type { RowDto } from "shared";
import { computed, onMounted, ref, watch } from "vue";

import { checkHosts } from "@/state/checks";
import type { Radar } from "@/state/radar-state";
import {
  VIEW_CHECK,
  VIEW_CHECK_TIP,
  VIEW_PRIVATE,
  VIEW_QUEUED,
  VIEW_SHOW,
} from "@/texts";

/** What Caido gives a request view: the request, and in Replay the draft being edited, which is the one shown. */
const {
  radar,
  request = undefined,
  draft = undefined,
} = defineProps<{
  radar: Radar;
  request?: { host: string };
  draft?: { host: string };
}>();

const host = computed(() => normalize((draft ?? request)?.host ?? ""));
const facts = ref<RowDto>();
const queued = ref(false);
// Only the newest answer is shown.
let asked = 0;

async function load(): Promise<void> {
  const mine = ++asked;
  const h = host.value;
  let row: RowDto | undefined;
  if (h !== undefined) {
    try {
      // An undefined answer arrives from the backend as null.
      row = (await radar.sdk.backend.hostFacts(h)) ?? undefined;
    } catch {
      row = undefined;
    }
  }
  if (mine === asked) facts.value = row;
}

onMounted(load);
watch(host, () => {
  queued.value = false;
  void load();
});
// The row changed in the table (a check ended): the view catches up, and the queued note goes.
watch(
  () =>
    host.value === undefined ? undefined : radar.state.rows.get(host.value),
  () => {
    queued.value = false;
    void load();
  },
);

const lines = computed(() =>
  facts.value === undefined ? [] : hostLines(facts.value.result, radar.now()),
);
const fullCheck = computed(() =>
  facts.value !== undefined && suggestsFullCheck(facts.value.result)
    ? fullCheckText(facts.value.result)
    : undefined,
);
const off = computed(() => radar.state.private || !radar.state.loaded);

function checkAgain(): void {
  const h = host.value;
  if (h === undefined || off.value) return;
  checkHosts(radar, [h], true);
  queued.value = true;
}
</script>

<template>
  <div
    id="plugin--hirdman-radar"
    data-request-view
    class="flex h-full flex-col gap-2 overflow-auto p-2 text-sm"
  >
    <template v-if="facts !== undefined">
      <div class="flex flex-wrap items-center gap-2">
        <button
          data-check
          type="button"
          class="rounded border border-surface-600 px-2 py-1 hover:bg-surface-700 disabled:opacity-50"
          :disabled="off"
          :title="radar.state.private ? VIEW_PRIVATE : VIEW_CHECK_TIP"
          @click="checkAgain"
        >
          {{ VIEW_CHECK }}
        </button>
        <button
          data-show
          type="button"
          class="rounded border border-surface-600 px-2 py-1 hover:bg-surface-700"
          @click="radar.reveal([facts.result.host])"
        >
          {{ VIEW_SHOW }}
        </button>
        <span v-if="queued" data-queued>{{ VIEW_QUEUED }}</span>
      </div>
      <pre data-lines class="whitespace-pre-wrap break-words">{{
        lines.join("\n")
      }}</pre>
      <a
        v-if="fullCheck !== undefined"
        data-full-check
        class="underline"
        :href="FULL_CHECK_URL"
        target="_blank"
        rel="noopener noreferrer"
        >{{ fullCheck }}</a
      >
    </template>
  </div>
</template>
