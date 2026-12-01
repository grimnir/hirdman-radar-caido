<script setup lang="ts">
import { jobStateFinished, pendingText, StatusText } from "core";
import Button from "primevue/button";
import type { JobDto } from "shared";
import { computed } from "vue";

import { blockedReason, type Radar } from "@/state/radar-state";
import {
  JOB_CANCEL,
  JOB_RETRY,
  JOB_RETRY_NOW,
  JOB_STOP,
  JOBS_TITLE,
  OPEN_SETTINGS,
  otherProjectJobs,
  REMOVE_FINISHED,
  SETTINGS_TIP,
} from "@/texts";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

const jobs = computed(() => s.jobs.jobs);
const finished = computed(() =>
  jobs.value.filter((j) => jobStateFinished(j.state)),
);
const pending = computed(() =>
  s.pending.projects.map((p) =>
    pendingText(p.findings, p.projectName, p.ifInScope),
  ),
);
const other = computed(() => s.jobs.otherProjectJobs);
const shown = computed(
  () => jobs.value.length > 0 || other.value > 0 || pending.value.length > 0,
);

/** The buttons the job's state allows, as Java JobsPanel.Row.update. */
function buttons(
  j: JobDto,
): { id: string; label: string; sends: boolean; stop: boolean }[] {
  switch (j.state) {
    case "WAITING":
    case "RUNNING":
      return [{ id: "cancel", label: JOB_CANCEL, sends: false, stop: true }];
    case "RETRYING":
      return [
        { id: "retry", label: JOB_RETRY_NOW, sends: true, stop: false },
        { id: "stop", label: JOB_STOP, sends: false, stop: true },
      ];
    case "FAILED":
      return [{ id: "retry", label: JOB_RETRY, sends: true, stop: false }];
    default:
      return [];
  }
}

const press = (j: JobDto, b: { stop: boolean }): void => {
  if (!b.stop && blockedReason(s) !== undefined) return;
  void radar.attempt(
    b.stop ? "The job could not be stopped" : "The job could not be retried",
    () =>
      b.stop
        ? radar.sdk.backend.cancelJob(j.id)
        : radar.sdk.backend.retryJob(j.id),
  );
};

const removeFinished = (): void => {
  void radar.attempt("The finished jobs could not be removed", () =>
    radar.sdk.backend.removeFinished(),
  );
};
</script>

<template>
  <fieldset
    v-if="shown"
    data-jobs
    class="flex flex-col gap-0.5 rounded border border-surface-600 px-2 pb-1"
  >
    <legend class="px-1">{{ JOBS_TITLE }}</legend>
    <div
      v-for="j in jobs"
      :key="j.id"
      data-job
      :data-state="j.state"
      class="flex items-center gap-3"
    >
      <!-- Job names and statuses hold server text (a domain, a reason): bound as text, never as markup. -->
      <span data-job-name class="shrink-0">{{ j.name }}</span>
      <span data-job-status class="min-w-0 flex-1 truncate" :title="j.status">{{
        j.status
      }}</span>
      <span class="flex shrink-0 items-center gap-1">
        <button
          v-if="StatusText.namesSettings(j.status)"
          data-job-settings
          type="button"
          class="underline"
          :title="SETTINGS_TIP"
          @click="radar.openSettings()"
        >
          {{ OPEN_SETTINGS }}
        </button>
        <Button
          v-for="b in buttons(j)"
          :key="b.id"
          :data-job-button="b.id"
          :label="b.label"
          :disabled="b.sends && blockedReason(s) !== undefined"
          :title="b.sends ? blockedReason(s) : undefined"
          size="small"
          severity="secondary"
          @click="press(j, b)"
        />
      </span>
    </div>
    <div v-if="finished.length > 0" class="flex justify-end">
      <Button
        data-remove-finished
        :label="REMOVE_FINISHED"
        size="small"
        severity="secondary"
        @click="removeFinished"
      />
    </div>
    <p v-if="other > 0" data-other-jobs>{{ otherProjectJobs(other) }}</p>
    <p v-for="(t, i) in pending" :key="i" data-pending>{{ t }}</p>
  </fieldset>
</template>
