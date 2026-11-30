<script setup lang="ts">
import { DETAILS_TAB, DetailsModel, LOGIN_TAB, type RowView } from "core";
import { nextTick, ref, watch } from "vue";

import LoginPane from "./LoginPane.vue";

import type { Radar } from "@/state/radar-state";

const {
  radar,
  rows,
  now = undefined,
} = defineProps<{
  radar: Radar;
  /** The selected rows of the table. */
  rows: readonly RowView[];
  /** The time that dates a saved result ("Checked 5 min ago"); the page's clock by default. */
  now?: () => number;
}>();
const emit = defineEmits<{
  /** Escape in the details: the keyboard goes back to the table. */
  table: [];
}>();

const s = radar.state;

type TabId = "details" | "login";
const TABS: readonly { value: TabId; label: string }[] = [
  { value: "details", label: DETAILS_TAB },
  { value: "login", label: LOGIN_TAB },
];
const tab = ref<TabId>("details");
const area = ref<HTMLTextAreaElement>();
const model = new DetailsModel();
const text = ref(model.text);

// The details of the selected host come from the page's rows, so a check or a note that just landed shows.
const selected = () => rows.map((v) => s.rows.get(v.host)?.result ?? v.result);

watch(
  [() => rows, () => rows.map((v) => s.rows.get(v.host))],
  async () => {
    const shown = model.show(selected(), (now ?? radar.now)());
    text.value = model.text;
    if (shown.resetCaret) {
      // Another host: the text starts at the top again.
      await nextTick();
      area.value?.setSelectionRange(0, 0);
      if (area.value !== undefined) area.value.scrollTop = 0;
    }
  },
  { immediate: true },
);

const onlyRow = () => (rows.length === 1 ? rows[0] : undefined);

defineExpose({
  /** Enter in the table: the keyboard goes to the tab on show. */
  focus: async (): Promise<void> => {
    await nextTick();
    area.value?.focus();
  },
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div role="tablist" class="flex gap-1 border-b border-surface-700">
      <button
        v-for="t in TABS"
        :key="t.value"
        type="button"
        role="tab"
        :data-tab="t.value"
        :aria-selected="tab === t.value"
        :class="[
          'px-3 py-1',
          tab === t.value ? 'border-b-2 border-primary-400 font-bold' : '',
        ]"
        @click="tab = t.value"
      >
        {{ t.label }}
      </button>
    </div>
    <div class="min-h-0 flex-1">
      <!-- Text from the server is put in only as text: this area never renders markup. -->
      <textarea
        v-show="tab === 'details'"
        ref="area"
        data-details
        readonly
        :value="text"
        class="h-full w-full resize-none bg-transparent p-2 font-mono text-sm"
        @keydown.esc="emit('table')"
      />
      <!-- The login page is looked up only while its tab is open. -->
      <div v-if="tab === 'login'" class="h-full" @keydown.esc="emit('table')">
        <LoginPane :radar="radar" :row="onlyRow()" />
      </div>
    </div>
  </div>
</template>
