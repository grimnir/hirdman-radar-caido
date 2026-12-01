<script setup lang="ts">
import {
  failedHosts,
  type RowView,
  STATUS_MENU,
  STATUS_MENU_LABEL,
} from "core";
import { computed, onBeforeUnmount, ref } from "vue";

import { importantOf, leaksOutside, menuEntries } from "./row-menu";
import TriageDialog from "./TriageDialog.vue";

import { hostsFileName, sendHostsToFiles } from "@/caido/files";
import { type ReplayNotes, sendLoginToReplay } from "@/caido/replay";
import { checkHosts, checkMostImportant } from "@/state/checks";
import type { Radar } from "@/state/radar-state";
import {
  filesLine,
  findingsLine,
  outOfScope,
  REMOVE,
  removeQuestion,
  replayLine,
} from "@/texts";

const { radar, selection, domainRows } = defineProps<{
  radar: Radar;
  /** The selected rows, in table order. */
  selection: readonly RowView[];
  /** The shown domain's rows, whatever the filter: "Re-check failed" takes the failed ones. */
  domainRows: readonly RowView[];
}>();
const emit = defineEmits<{
  /** The menu closed: the keyboard goes back to the table. */
  closed: [];
}>();
const s = radar.state;

const at = ref<{ x: number; y: number }>();
const statusOpen = ref(false);
const box = ref<HTMLElement>();

const hosts = (): string[] => selection.map((v) => v.host);
const failed = computed(() => failedHosts(domainRows));
const entries = computed(() =>
  menuEntries({
    selected: selection,
    failed: failed.value,
    private: s.private,
    limits: s.meta.meta?.limits,
  }),
);

const inform = (text: string): void => {
  radar.sdk.window.showToast(text, { variant: "info" });
};

const copy = async (text: string): Promise<void> => {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    radar.sdk.window.showToast(
      `The clipboard is not available: ${e instanceof Error ? e.message : String(e)}`,
      { variant: "error" },
    );
  }
};

const copyKind = async (
  kind: "hosts" | "csv" | "report" | "urls",
): Promise<void> => {
  const h = hosts();
  if (h.length === 0) return;
  try {
    await copy(await radar.sdk.backend.copyText(kind, h));
  } catch (e) {
    radar.sdk.window.showToast(
      `Nothing was copied: ${e instanceof Error ? e.message : String(e)}`,
      { variant: "error" },
    );
  }
};

/** Port of Java RadarTab.removeSelected: more than one host asks first, with Cancel as the default. */
const removeSelected = (): void => {
  const h = hosts();
  if (h.length === 0) return;
  const go = (): void => {
    void radar.attempt("The hosts could not be removed", () =>
      radar.sdk.backend.remove(h, radar.state.project.projectId),
    );
  };
  if (h.length > 1) radar.confirm(removeQuestion(h.length), go, REMOVE);
  else go();
};

const sendLogin = async (): Promise<void> => {
  const withLogin = selection
    .filter((v) => v.result.login !== undefined)
    .map((v) => v.host);
  const notes: ReplayNotes = { built: [], cut: 0 };
  try {
    const opened = await sendLoginToReplay(radar.sdk, withLogin, notes);
    inform(replayLine(opened, notes.cut, notes.built));
  } catch (e) {
    radar.sdk.window.showToast(
      `The login pages could not be sent to Replay: ${e instanceof Error ? e.message : String(e)}`,
      { variant: "error" },
    );
  }
};

const sendFiles = async (): Promise<void> => {
  const h = hosts();
  try {
    await sendHostsToFiles(radar.sdk, h, s.domain);
    inform(filesLine(h.length, hostsFileName(h, s.domain)));
  } catch (e) {
    radar.sdk.window.showToast(
      `The hosts could not be saved in Files: ${e instanceof Error ? e.message : String(e)}`,
      { variant: "error" },
    );
  }
};

const createFindings = async (): Promise<void> => {
  const rows = [...selection];
  const out = leaksOutside(rows, s.options.includeOutOfScope);
  let created = 0;
  const ok = await radar.attempt(
    "The findings could not be created",
    async () => {
      created = await radar.sdk.backend.createFindings(rows.map((v) => v.host));
    },
  );
  if (ok) {
    inform(
      findingsLine(created, rows.length, out === 0 ? "" : outOfScope(out)),
    );
  }
};

const run = (id: string): void => {
  close();
  switch (id) {
    case "check":
      checkHosts(radar, hosts());
      return;
    case "check-again":
      checkHosts(radar, hosts(), true);
      return;
    case "recheck-failed":
      checkHosts(radar, failed.value);
      return;
    case "check-top": {
      const ordered = importantOf(selection);
      void checkMostImportant(radar, ordered.length, (n) =>
        radar.sdk.backend.checkHosts(ordered.slice(0, n), false),
      );
      return;
    }
    case "send-login-to-replay":
      void sendLogin();
      return;
    case "send-hosts-to-files":
      void sendFiles();
      return;
    case "create-findings":
      void createFindings();
      return;
    case "copy-hosts":
      void copyKind("hosts");
      return;
    case "copy-csv":
      void copyKind("csv");
      return;
    case "copy-report":
      void copyKind("report");
      return;
    case "copy-urls":
      void copyKind("urls");
      return;
    case "triage":
      editTriage();
      return;
    case "remove":
      removeSelected();
      return;
  }
};

/** From the page's row: the table may not have shown the last change yet, but the page's copy is the backend's. */
const editTriage = (): void => {
  const first = selection[0];
  if (first === undefined) return;
  radar.askTriage(hosts(), (s.rows.get(first.host) ?? first).result.triage);
};

const setStatus = (status: string): void => {
  const h = hosts();
  close();
  void radar.attempt("The triage could not be saved", () =>
    radar.sdk.backend.triage(
      h,
      status,
      undefined,
      radar.state.project.projectId,
    ),
  );
};

const onEntry = (id: string): void => {
  if (id === "triage-status") statusOpen.value = !statusOpen.value;
  else run(id);
};

function close(): void {
  if (at.value === undefined) return;
  at.value = undefined;
  statusOpen.value = false;
  document.removeEventListener("mousedown", onOutside, true);
  emit("closed");
}

function onOutside(e: Event): void {
  if (
    box.value !== undefined &&
    e.target instanceof Node &&
    box.value.contains(e.target)
  )
    return;
  close();
}

onBeforeUnmount(() => {
  document.removeEventListener("mousedown", onOutside, true);
});

const width = 260;
const height = 420;
const style = computed(() => ({
  left: `${Math.max(0, Math.min(at.value?.x ?? 0, window.innerWidth - width))}px`,
  top: `${Math.max(0, Math.min(at.value?.y ?? 0, window.innerHeight - height))}px`,
}));

const items = (): HTMLElement[] =>
  Array.from(
    box.value?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [],
  );

const onKey = (e: KeyboardEvent): void => {
  if (e.key === "Escape") {
    e.preventDefault();
    close();
    return;
  }
  const move = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (move === 0) return;
  e.preventDefault();
  const all = items();
  const i = all.indexOf(document.activeElement as HTMLElement);
  all[(i + move + all.length) % all.length]?.focus();
};

defineExpose({
  /** Opens the menu at the point; with nothing selected it does not open. */
  open: (x: number, y: number): void => {
    if (selection.length === 0) return;
    at.value = { x, y };
    statusOpen.value = false;
    document.addEventListener("mousedown", onOutside, true);
    setTimeout(() => items()[0]?.focus(), 0);
  },
  /** Ctrl+C / Cmd+C on the table: the host names, as the menu's "Copy hosts". */
  copyHosts: (): void => {
    void copyKind("hosts");
  },
  removeSelected,
  editTriage,
});
</script>

<template>
  <div
    v-if="at !== undefined"
    ref="box"
    data-row-menu
    role="menu"
    class="fixed z-40 flex min-w-56 flex-col rounded border border-surface-600 bg-surface-800 py-1 text-sm shadow-lg"
    :style="style"
    @keydown="onKey"
  >
    <template v-for="(e, i) in entries" :key="e.id">
      <hr
        v-if="i > 0 && entries[i - 1]?.group !== e.group"
        class="my-1 border-surface-600"
      />
      <template v-if="e.id === 'triage-status'">
        <button
          type="button"
          role="menuitem"
          data-item="triage-status"
          :aria-expanded="statusOpen"
          :disabled="!e.enabled"
          class="px-3 py-1 text-left hover:bg-surface-700 disabled:opacity-50"
          @click="onEntry(e.id)"
        >
          {{ STATUS_MENU_LABEL }} &#9656;
        </button>
        <template v-if="statusOpen">
          <button
            v-for="o in STATUS_MENU"
            :key="o.status"
            type="button"
            role="menuitem"
            :data-status="o.status"
            class="py-1 pl-8 pr-3 text-left hover:bg-surface-700"
            @click="setStatus(o.status)"
          >
            {{ o.label }}
          </button>
        </template>
      </template>
      <button
        v-else
        type="button"
        role="menuitem"
        :data-item="e.id"
        :disabled="!e.enabled"
        :title="e.tip"
        class="px-3 py-1 text-left hover:bg-surface-700 disabled:opacity-50"
        @click="onEntry(e.id)"
      >
        {{ e.label }}
      </button>
    </template>
  </div>
  <TriageDialog :radar="radar" />
</template>
