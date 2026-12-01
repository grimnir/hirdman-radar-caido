<script setup lang="ts">
import { serverHost } from "core";
import Button from "primevue/button";
import Checkbox from "primevue/checkbox";
import { computed, nextTick, ref, watch } from "vue";

import { copyDiagnostics } from "@/state/export";
import { type Radar, withoutProject } from "@/state/radar-state";
import {
  EXPORT_DIAGNOSTICS,
  NO_PROJECT_HINT,
  OPEN_SETTINGS,
  PRIVATE_LABEL,
  privateTip,
  projectNotes,
  SETTINGS_TIP,
  TRY_AGAIN,
  VERSION_TIP,
} from "@/texts";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

const SITE = "https://hirdman.pro";
/** The site with source tags, so visits from Caido can be told apart. */
const SITE_LINK =
  "https://hirdman.pro/?utm_source=caido&utm_medium=plugin&utm_content=footer";

/** Where the version's right-click menu is open, if it is: its one item copies the diagnostics. */
const versionMenu = ref<{ x: number; y: number }>();
const versionOverlay = ref<HTMLElement>();
// The overlay takes the keyboard when the menu opens: a key press reaches only the focused element's ancestors.
watch(versionMenu, async (open) => {
  if (open === undefined) return;
  await nextTick();
  versionOverlay.value?.focus();
});
function copy(): void {
  versionMenu.value = undefined;
  void copyDiagnostics(radar);
}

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
      <div data-server-row class="flex min-w-0 flex-1 items-center gap-2">
        <!-- Before the line, as in Burp, so a long reason never pushes it out of sight. -->
        <Button
          v-if="s.meta.line.tryAgain"
          data-try-again
          :label="TRY_AGAIN"
          size="small"
          class="shrink-0"
          @click="radar.checkServer()"
        />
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
        <!-- Until the opened project's snapshot arrives, a tick would land on a project the page does not show. -->
        <Checkbox
          v-model="isPrivate"
          input-id="hr-private"
          binary
          :disabled="!s.loaded || withoutProject(s)"
          :title="withoutProject(s) ? NO_PROJECT_HINT : undefined"
        />
        <label
          for="hr-private"
          :title="withoutProject(s) ? NO_PROJECT_HINT : tip"
          >{{ PRIVATE_LABEL }}</label
        >
        <span data-private-help :title="tip">(?)</span>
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
        {{ OPEN_SETTINGS }}
      </button>
      <span
        data-version
        class="shrink-0"
        :title="VERSION_TIP"
        @contextmenu.prevent="
          versionMenu = { x: $event.clientX, y: $event.clientY }
        "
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
    <div
      v-if="versionMenu !== undefined"
      ref="versionOverlay"
      data-version-menu
      tabindex="-1"
      class="fixed inset-0 z-30 outline-none"
      @click="versionMenu = undefined"
      @contextmenu.prevent="versionMenu = undefined"
      @keydown.esc="versionMenu = undefined"
    >
      <div
        role="menu"
        class="fixed z-40 flex flex-col rounded border border-surface-600 bg-surface-800 py-1 text-sm shadow-lg"
        :style="{ left: `${versionMenu.x}px`, top: `${versionMenu.y}px` }"
      >
        <button
          data-copy-diagnostics
          type="button"
          role="menuitem"
          class="px-3 py-1 text-left hover:bg-surface-700"
          @click.stop="copy"
        >
          {{ EXPORT_DIAGNOSTICS }}
        </button>
      </div>
    </div>
  </div>
</template>
