<script setup lang="ts">
import {
  DEFAULT_OPTIONS,
  LOWEST_LEVELS,
  MAX_ATTEMPTS,
  MIN_ATTEMPTS,
  type Options,
  type Risk,
  riskLabel,
  SETTING_LABELS,
  SETTINGS_DESCRIPTION,
} from "core";
import Checkbox from "primevue/checkbox";
import InputNumber from "primevue/inputnumber";
import InputText from "primevue/inputtext";
import Select from "primevue/select";
import { onMounted, ref } from "vue";

import type { Radar } from "@/state/radar-state";
import { SETTINGS_LOAD_FAILED } from "@/texts";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

type Flag = {
  [K in keyof Options]: Options[K] extends boolean ? K : never;
}[keyof Options];

/** The settings in the order of DEFAULT_OPTIONS, as core lists them. */
const KEYS = Object.keys(DEFAULT_OPTIONS) as (keyof Options)[];
const LEVELS = LOWEST_LEVELS.map((l) => ({ label: riskLabel(l), value: l }));

const idOf = (k: keyof Options): string => `hr-setting-${k}`;
const isFlag = (k: keyof Options): k is Flag =>
  typeof DEFAULT_OPTIONS[k] === "boolean";

// Another Caido window may have changed the settings since the snapshot: the page shows what is saved now.
onMounted(() => {
  void radar.attempt("The settings could not be read again", async () => {
    s.options = await radar.sdk.backend.getOptions();
  });
});

const save = (o: Partial<Options>): void => {
  void radar.setOptions(o);
};

const saveFlag = (k: Flag, v: boolean): void => {
  save({ [k]: v });
};

const saveLowest = (v: Risk): void => {
  save({ lowest: v });
};

const saveUrl = (e: Event): void => {
  // Always sent, even when it equals the shown value: after a refused save the shown value is the one that failed,
  // and the backend saves a setting given again.
  save({ serverUrl: (e.target as HTMLInputElement).value });
};

// A new key draws the attempts field again from the saved count.
const attemptsKey = ref(0);

const saveAttempts = (v: unknown): void => {
  if (typeof v !== "number") {
    // An emptied field keeps the saved count, and shows it again.
    attemptsKey.value++;
    return;
  }
  // Sent even when it equals the shown count: see saveUrl.
  save({ attempts: v });
};
</script>

<template>
  <div class="flex flex-col gap-4 p-4">
    <p>{{ SETTINGS_DESCRIPTION }}</p>
    <p v-if="s.settingsLoadFailed" data-settings-load-failed class="font-bold">
      {{ SETTINGS_LOAD_FAILED }}
    </p>
    <div
      v-for="k in KEYS"
      :key="k"
      :data-setting="k"
      class="flex max-w-3xl flex-col gap-1"
    >
      <div class="flex items-center gap-2">
        <template v-if="isFlag(k)">
          <Checkbox
            :model-value="s.options[k]"
            :input-id="idOf(k)"
            binary
            @update:model-value="saveFlag(k, $event)"
          />
          <label :for="idOf(k)">{{ SETTING_LABELS[k].label }}</label>
        </template>
        <template v-else-if="k === 'serverUrl'">
          <label :for="idOf(k)" class="shrink-0">{{
            SETTING_LABELS[k].label
          }}</label>
          <InputText
            :id="idOf(k)"
            class="w-96"
            :model-value="s.options.serverUrl"
            @change="saveUrl"
          />
        </template>
        <template v-else-if="k === 'lowest'">
          <label :for="idOf(k)" class="shrink-0">{{
            SETTING_LABELS[k].label
          }}</label>
          <Select
            :input-id="idOf(k)"
            :options="LEVELS"
            option-label="label"
            option-value="value"
            :model-value="s.options.lowest"
            @update:model-value="saveLowest"
          />
        </template>
        <template v-else-if="k === 'attempts'">
          <label :for="idOf(k)" class="shrink-0">{{
            SETTING_LABELS[k].label
          }}</label>
          <InputNumber
            :key="attemptsKey"
            :input-id="idOf(k)"
            :model-value="s.options.attempts"
            :min="MIN_ATTEMPTS"
            :max="MAX_ATTEMPTS"
            :use-grouping="false"
            show-buttons
            @update:model-value="saveAttempts"
          />
        </template>
      </div>
      <p data-info class="text-sm text-surface-400">
        {{ SETTING_LABELS[k].info }}
      </p>
    </div>
  </div>
</template>
