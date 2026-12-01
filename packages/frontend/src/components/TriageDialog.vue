<script setup lang="ts">
import {
  CANCEL,
  MAX_NOTE,
  parseTriageStatus,
  STATUS_MENU,
  type TriageStatus,
} from "core";
import Button from "primevue/button";
import { computed, ref, watch } from "vue";

import ModalFrame from "./ModalFrame.vue";

import type { Radar } from "@/state/radar-state";
import {
  TRIAGE_OK,
  TRIAGE_STATUS_LABEL,
  triageCounter,
  triageNoteLabel,
  triageTitle,
} from "@/texts";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

// Port of Java TriageDialog: a status chooser and a note of at most MAX_NOTE characters. The note is edited for one
// host only; several hosts get the status and keep their own notes.
const status = ref<TriageStatus>("NEW");
const note = ref("");
const single = computed(() => s.triage?.hosts.length === 1);

watch(
  () => s.triage,
  (t) => {
    if (t === undefined) return;
    status.value = t.current.status;
    note.value = t.hosts.length === 1 ? t.current.note : "";
  },
  { immediate: true },
);

/** Cuts what passes the limit, so a paste of more fills the note instead of being refused. */
const onNote = (e: Event): void => {
  const area = e.target as HTMLTextAreaElement;
  note.value = area.value.slice(0, MAX_NOTE);
  area.value = note.value;
};

const save = (): void => {
  const t = s.triage;
  if (t === undefined) return;
  const hosts = [...t.hosts];
  const chosen = parseTriageStatus(status.value);
  const text = note.value;
  const project = radar.state.project.projectId;
  radar.closeTriage();
  void radar.attempt("The triage could not be saved", () =>
    // Several hosts keep their own notes: only the status is sent.
    hosts.length === 1
      ? radar.sdk.backend.triage(hosts, chosen, text, project)
      : radar.sdk.backend.triage(hosts, chosen, undefined, project),
  );
};
</script>

<template>
  <ModalFrame
    v-if="s.triage !== undefined"
    data-triage-dialog
    :label="triageTitle(s.triage.hosts.length)"
    @close="radar.closeTriage()"
  >
    <h2 class="font-bold">{{ triageTitle(s.triage.hosts.length) }}</h2>
    <div class="flex items-center gap-2">
      <label for="hr-triage-status">{{ TRIAGE_STATUS_LABEL }}</label>
      <select
        id="hr-triage-status"
        v-model="status"
        data-triage-status
        :data-initial="single ? undefined : ''"
        class="rounded border border-surface-600 bg-surface-900 px-2 py-1"
      >
        <option v-for="o in STATUS_MENU" :key="o.status" :value="o.status">
          {{ o.label }}
        </option>
      </select>
    </div>
    <div class="flex flex-col gap-1">
      <label for="hr-triage-note">{{ triageNoteLabel(single) }}</label>
      <!-- A note is the user's own text: bound as text, in a plain text area. -->
      <textarea
        id="hr-triage-note"
        data-triage-note
        :data-initial="single ? '' : undefined"
        :value="note"
        :disabled="!single"
        :maxlength="MAX_NOTE"
        rows="5"
        class="rounded border border-surface-600 bg-surface-900 px-2 py-1"
        @input="onNote"
      />
      <span data-triage-counter class="text-sm text-surface-400">{{
        triageCounter(note.length, MAX_NOTE)
      }}</span>
    </div>
    <div class="flex justify-end gap-2">
      <Button data-triage-ok :label="TRIAGE_OK" size="small" @click="save" />
      <Button
        data-triage-cancel
        :label="CANCEL"
        severity="secondary"
        size="small"
        @click="radar.closeTriage()"
      />
    </div>
  </ModalFrame>
</template>
