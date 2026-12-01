<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";

import {
  copyDiagnostics,
  exportKind,
  exportTargets,
  pickAndImport,
} from "@/state/export";
import { type Radar, withoutProject } from "@/state/radar-state";
import {
  EXPORT_CSV,
  EXPORT_DIAGNOSTICS,
  EXPORT_JSON,
  EXPORT_JSONL,
  EXPORT_LABEL,
  EXPORT_SUMMARY,
  EXPORT_SUMMARY_TIP,
  EXPORT_TARGETS,
  EXPORT_TARGETS_TIP,
  IMPORT_JSON,
  NO_PROJECT_HINT,
} from "@/texts";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

const opened = ref(false);
const box = ref<HTMLElement>();

/** Port of ExportActions.syncItems: the host exports are off in the overview of all domains, which has no rows. */
const rows = computed(() => s.domain !== undefined);

interface Entry {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly tip?: string;
  readonly run: () => unknown;
  /** A separator comes before the item. */
  readonly after?: boolean;
}

const entries = computed<Entry[]>(() => [
  {
    id: "json",
    label: EXPORT_JSON,
    enabled: rows.value,
    run: () => exportKind(radar, "json"),
  },
  {
    id: "csv",
    label: EXPORT_CSV,
    enabled: rows.value,
    run: () => exportKind(radar, "csv"),
  },
  {
    id: "jsonl",
    label: EXPORT_JSONL,
    enabled: rows.value,
    run: () => exportKind(radar, "jsonl"),
  },
  {
    id: "targets",
    label: EXPORT_TARGETS,
    enabled: rows.value,
    tip: EXPORT_TARGETS_TIP,
    run: () => exportTargets(radar),
  },
  {
    id: "summary",
    label: EXPORT_SUMMARY,
    enabled: true,
    tip: EXPORT_SUMMARY_TIP,
    run: () => exportKind(radar, "summary"),
    after: true,
  },
  {
    id: "diagnostics",
    label: EXPORT_DIAGNOSTICS,
    enabled: true,
    run: () => copyDiagnostics(radar),
  },
  {
    id: "import",
    label: IMPORT_JSON,
    enabled: !withoutProject(s),
    ...(withoutProject(s) ? { tip: NO_PROJECT_HINT } : {}),
    run: () => pickAndImport(radar),
    after: true,
  },
]);

function close(): void {
  opened.value = false;
  document.removeEventListener("click", onOutside, true);
}
function onOutside(e: Event): void {
  if (box.value !== undefined && !box.value.contains(e.target as Node)) close();
}
function toggle(): void {
  if (opened.value) {
    close();
    return;
  }
  opened.value = true;
  document.addEventListener("click", onOutside, true);
}
function pick(e: Entry): void {
  if (!e.enabled) return;
  close();
  void e.run();
}
onBeforeUnmount(close);
</script>

<template>
  <div ref="box" class="relative shrink-0" @keydown.esc="close">
    <button
      data-export
      type="button"
      class="rounded border border-surface-600 px-3 py-1 text-sm hover:bg-surface-700 disabled:opacity-50"
      aria-haspopup="menu"
      :aria-expanded="opened"
      :disabled="!s.loaded"
      @click="toggle"
    >
      {{ EXPORT_LABEL }} &#9662;
    </button>
    <div
      v-if="opened"
      role="menu"
      class="absolute right-0 z-40 mt-1 flex min-w-48 flex-col rounded border border-surface-600 bg-surface-800 py-1 text-sm shadow-lg"
    >
      <template v-for="e in entries" :key="e.id">
        <hr v-if="e.after" class="my-1 border-surface-600" />
        <button
          type="button"
          role="menuitem"
          :data-item="e.id"
          :disabled="!e.enabled"
          :title="e.tip"
          class="px-3 py-1 text-left hover:bg-surface-700 disabled:opacity-50"
          @click="pick(e)"
        >
          {{ e.label }}
        </button>
      </template>
    </div>
  </div>
</template>
