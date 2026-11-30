<script setup lang="ts">
import Button from "primevue/button";

import type { Radar } from "@/state/radar-state";
import { GOT_IT, NOTICE, OPEN_SETTINGS, SETTINGS_TIP } from "@/texts";

const { radar } = defineProps<{ radar: Radar }>();
</script>

<template>
  <!-- What leaves Caido, shown until "Got it", in any project (Burp's RadarTab notice). -->
  <div
    data-notice
    class="flex items-start gap-4 rounded border border-surface-600 px-2 py-1.5"
  >
    <div class="flex min-w-0 flex-1 flex-col">
      <p v-for="line in NOTICE" :key="line" data-notice-line>{{ line }}</p>
    </div>
    <div class="flex shrink-0 items-center gap-2">
      <button
        data-notice-settings
        type="button"
        class="underline"
        :title="SETTINGS_TIP"
        @click="radar.openSettings()"
      >
        {{ OPEN_SETTINGS }}
      </button>
      <Button
        data-got-it
        :label="GOT_IT"
        size="small"
        @click="radar.dismissNotice()"
      />
    </div>
  </div>
</template>
