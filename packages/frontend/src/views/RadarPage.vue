<script setup lang="ts">
import Button from "primevue/button";

import FooterLine from "@/components/FooterLine.vue";
import { LOADING } from "@/state/page-texts";
import type { Radar } from "@/state/radar-state";
import SettingsPage from "@/views/SettingsPage.vue";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;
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
    <div v-else data-results class="flex min-h-0 flex-1 flex-col p-2">
      <!-- The toolbar, the jobs strip and the results table come here (Tasks 23 and 24). -->
      <p v-if="!s.loaded">{{ LOADING }}</p>
    </div>
    <FooterLine :radar="radar" class="border-t border-surface-700" />
  </div>
</template>
