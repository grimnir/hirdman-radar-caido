<script setup lang="ts">
import { CANCEL, SEND } from "core";
import Button from "primevue/button";

import ModalFrame from "./ModalFrame.vue";

import type { Radar } from "@/state/radar-state";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;
</script>

<template>
  <!-- Port of Java SendConfirm.dialog: Cancel is the default, so a stray Enter sends nothing. -->
  <ModalFrame
    v-if="s.ask !== undefined"
    data-confirm
    label="Hirdman Radar"
    @close="radar.answer(false)"
  >
    <!-- The question holds server-independent text, but is bound as text all the same. -->
    <p data-confirm-text>{{ s.ask.question }}</p>
    <div class="flex justify-end gap-2">
      <Button
        data-send
        :label="s.ask.yes ?? SEND"
        size="small"
        @click="radar.answer(true)"
      />
      <Button
        data-cancel
        data-initial
        :label="CANCEL"
        severity="secondary"
        size="small"
        @click="radar.answer(false)"
      />
    </div>
  </ModalFrame>
</template>
