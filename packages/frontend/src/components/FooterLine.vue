<script setup lang="ts">
import { serverHost } from "core";
import Checkbox from "primevue/checkbox";
import { computed } from "vue";

import { PRIVATE_LABEL, privateTip, projectNotes } from "@/state/page-texts";
import type { Radar } from "@/state/radar-state";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

const SITE = "https://hirdman.pro";
/** The site with source tags, so visits from Caido can be told apart. */
const SITE_LINK =
  "https://hirdman.pro/?utm_source=caido&utm_medium=plugin&utm_content=footer";
const SETTINGS_TIP = "Opens Hirdman Radar > Settings.";

const tip = computed(() => privateTip(serverHost(s.options)));
const notes = computed(() => projectNotes(s.project));
const settingsLink = computed(() =>
  s.meta.line.links.find((l) => l.action === "open-settings"),
);
const isPrivate = computed({
  get: () => s.private,
  set: (on: boolean) => {
    void radar.setPrivate(on);
  },
});
</script>

<template>
  <div class="flex flex-col gap-1 px-2 py-1 text-sm">
    <div class="flex items-center gap-3">
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <span data-server-line class="truncate" :title="s.meta.line.text">{{
          s.meta.line.text
        }}</span>
        <button
          v-if="settingsLink !== undefined"
          data-server-line-link
          type="button"
          class="shrink-0 underline"
          :title="settingsLink.tip ?? SETTINGS_TIP"
          @click="radar.openSettings()"
        >
          {{ settingsLink.label }}
        </button>
        <span
          v-for="note in notes"
          :key="note.text"
          data-project-note
          class="shrink-0 font-bold"
          :title="note.tip"
          >{{ note.text }}</span
        >
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <Checkbox v-model="isPrivate" input-id="hr-private" binary />
        <label for="hr-private" :title="tip">{{ PRIVATE_LABEL }}</label>
        <span :title="tip">(?)</span>
      </div>
    </div>
    <div class="flex items-center gap-3 text-surface-400">
      <span data-footer-note class="min-w-0 flex-1 truncate">{{
        s.meta.footer
      }}</span>
      <button
        data-open-settings
        type="button"
        class="shrink-0 underline"
        :title="SETTINGS_TIP"
        @click="radar.openSettings()"
      >
        Open settings
      </button>
      <span data-version class="shrink-0" title="Plugin version."
        >Hirdman Radar {{ s.pluginVersion }}</span
      >
      <a
        class="shrink-0 underline"
        :href="SITE_LINK"
        :title="SITE"
        target="_blank"
        rel="noopener noreferrer"
        >hirdman.pro</a
      >
    </div>
  </div>
</template>
