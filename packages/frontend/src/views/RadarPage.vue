<script setup lang="ts">
import type { RowView } from "core";
import Button from "primevue/button";
import { ref, watch } from "vue";

import DetailsPane from "@/components/DetailsPane.vue";
import ExportMenu from "@/components/ExportMenu.vue";
import FooterLine from "@/components/FooterLine.vue";
import JobsStrip from "@/components/JobsStrip.vue";
import NoticePanel from "@/components/NoticePanel.vue";
import ResultsTable from "@/components/ResultsTable.vue";
import Toolbar from "@/components/Toolbar.vue";
import type { Radar } from "@/state/radar-state";
import { LOADING, SCOPE_RELOAD_NOTE } from "@/texts";
import SettingsPage from "@/views/SettingsPage.vue";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

const selection = ref<RowView[]>([]);
const table = ref<InstanceType<typeof ResultsTable>>();
const details = ref<InstanceType<typeof DetailsPane>>();

// The selected hosts are shared with the commands and shortcuts, and "Show in Hirdman Radar" selects from outside.
const sameHosts = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((h, i) => h === b[i]);
watch(selection, (rows) => {
  const hosts = rows.map((v) => v.host);
  if (!sameHosts(hosts, s.selected)) s.selected = hosts;
});
watch(
  () => s.selected,
  (hosts) => {
    if (
      sameHosts(
        hosts,
        selection.value.map((v) => v.host),
      )
    )
      return;
    selection.value = hosts.flatMap((h) => s.rows.get(h) ?? []);
  },
);
</script>

<template>
  <div class="flex h-full flex-col">
    <div v-if="s.view === 'settings'" class="flex min-h-0 flex-1 flex-col">
      <div class="flex items-center gap-2 px-4 pt-3">
        <Button
          data-back
          label="Back to results"
          size="small"
          @click="s.view = 'results'"
        />
        <span class="font-bold">Hirdman Radar &gt; Settings</span>
      </div>
      <div class="min-h-0 flex-1 overflow-auto">
        <SettingsPage :radar="radar" />
      </div>
    </div>
    <div v-else data-results class="flex min-h-0 flex-1 flex-col gap-2 p-2">
      <NoticePanel v-if="!s.noticeSeen" :radar="radar" />
      <p v-if="s.scopeNote" data-scope-note>{{ SCOPE_RELOAD_NOTE }}</p>
      <div class="flex items-start gap-2">
        <Toolbar :radar="radar" class="min-w-0 flex-1" />
        <ExportMenu :radar="radar" />
      </div>
      <JobsStrip :radar="radar" />
      <p v-if="!s.loaded">{{ LOADING }}</p>
      <template v-else>
        <ResultsTable
          ref="table"
          v-model:selection="selection"
          :radar="radar"
          class="min-h-0 flex-1"
          @details="details?.focus()"
        >
          <template #details>
            <DetailsPane
              ref="details"
              :radar="radar"
              :rows="selection"
              class="h-full"
              @table="table?.focus()"
            />
          </template>
        </ResultsTable>
      </template>
    </div>
    <FooterLine :radar="radar" class="border-t border-surface-700" />
  </div>
</template>
