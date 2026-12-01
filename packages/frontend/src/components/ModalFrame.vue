<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

const { label } = defineProps<{
  /** The dialog's name for screen readers. */
  label: string;
}>();
const emit = defineEmits<{ close: [] }>();

const box = ref<HTMLElement>();

const focusable = (): HTMLElement[] =>
  Array.from(
    box.value?.querySelectorAll<HTMLElement>(
      "button:not(:disabled), select, textarea:not(:disabled), input",
    ) ?? [],
  );

// The control that had the keyboard when the dialog opened gets it back when the dialog closes.
let opener: Element | undefined;

// The first control marked data-initial gets the keyboard, else the first one.
onMounted(async () => {
  opener = document.activeElement ?? undefined;
  await nextTick();
  const all = focusable();
  (box.value?.querySelector<HTMLElement>("[data-initial]") ?? all[0])?.focus();
});

onBeforeUnmount(() => {
  if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
});

// Escape closes; Tab stays inside the dialog while it is open.
const onKey = (e: KeyboardEvent): void => {
  if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
    return;
  }
  if (e.key !== "Tab") return;
  const all = focusable();
  const first = all[0];
  const last = all[all.length - 1];
  if (first === undefined || last === undefined) return;
  const active = document.activeElement;
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
};
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    @keydown="onKey"
  >
    <div
      ref="box"
      role="dialog"
      aria-modal="true"
      :aria-label="label"
      class="flex max-h-full w-full max-w-xl flex-col gap-3 overflow-auto rounded border border-surface-600 bg-surface-800 p-4"
    >
      <slot />
    </div>
  </div>
</template>
