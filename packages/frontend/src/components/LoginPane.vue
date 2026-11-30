<script setup lang="ts">
import type { RowView } from "core";
import Button from "primevue/button";
import InputText from "primevue/inputtext";
import type { LoginExchange } from "shared";
import { computed, onBeforeUnmount, ref, watch } from "vue";

import { segments } from "./login-view";

import type { Radar } from "@/state/radar-state";
import {
  LOGIN_FAILED,
  LOGIN_LOOKING,
  LOGIN_NO_RESPONSE,
  LOGIN_NONE,
  LOGIN_NOT_FOUND,
  LOGIN_PICK,
  LOGIN_REQUEST,
  LOGIN_RESPONSE,
  LOGIN_SEARCH,
  LOGIN_SEARCH_LABEL,
  LOOK_AGAIN,
  LOOK_AGAIN_TIP,
} from "@/texts";

/** Hosts remembered, the least recently used going first. */
const CACHE = 200;
/** A selection must stay this long before the lookup starts. */
const DEBOUNCE_MS = 300;

const { radar, row } = defineProps<{
  radar: Radar;
  /** The one row now selected, or undefined for none or several. */
  row: RowView | undefined;
}>();

/** What the tab says instead of the page, or undefined while it shows one. */
const message = ref<string | undefined>(LOGIN_PICK);
const exchange = ref<LoginExchange>();
const needle = ref(LOGIN_SEARCH);

// Answers by host and login path; an entry without an exchange is "none found". Only this component touches it.
interface Answer {
  readonly found: LoginExchange | undefined;
}
const cache = new Map<string, Answer>();
let key: string | undefined;
// Counts the selections: a lookup that waits, or an answer on its way, for an older one is dropped.
let generation = 0;

const display = (found: LoginExchange | undefined): void => {
  if (found === undefined) {
    exchange.value = undefined;
    message.value = LOGIN_NOT_FOUND;
    return;
  }
  exchange.value = found;
  message.value = undefined;
};

const look = async (host: string, k: string, mine: number): Promise<void> => {
  let found: LoginExchange | undefined;
  try {
    // An undefined answer arrives from the backend as null.
    found = (await radar.sdk.backend.loginExchange(host)) ?? undefined;
  } catch {
    if (mine === generation) {
      // The key stays, so a refresh of the table does not ask again; Look again does.
      exchange.value = undefined;
      message.value = LOGIN_FAILED;
    }
    return;
  }
  if (mine !== generation) return;
  cache.set(k, { found });
  if (cache.size > CACHE) {
    const eldest = cache.keys().next();
    if (eldest.done !== true) cache.delete(eldest.value);
  }
  display(found);
};

/** Only the one selected row with a login page is looked up; the same row again changes nothing. */
const show = (r: RowView | undefined): void => {
  const login = r?.result.login;
  if (r === undefined || login === undefined) {
    generation++;
    key = undefined;
    exchange.value = undefined;
    message.value = r === undefined ? LOGIN_PICK : LOGIN_NONE;
    return;
  }
  const k = `${r.host} ${login.path}`;
  if (k === key) return;
  key = k;
  const mine = ++generation;
  const hit = cache.get(k);
  if (hit !== undefined) {
    // Least recently used goes last.
    cache.delete(k);
    cache.set(k, hit);
    display(hit.found);
    return;
  }
  exchange.value = undefined;
  message.value = LOGIN_LOOKING;
  setTimeout(() => {
    if (mine === generation) void look(r.host, k, mine);
  }, DEBOUNCE_MS);
};

watch(
  () => row,
  (r) => {
    show(r);
  },
  { immediate: true },
);

/** Forgets the answer for the host on screen and looks again. */
const again = (): void => {
  const r = row;
  if (r === undefined || key === undefined) return;
  cache.delete(key);
  key = undefined;
  show(r);
};

onBeforeUnmount(() => {
  generation++;
  cache.clear();
});

const parts = computed(() =>
  segments(exchange.value?.response ?? "", needle.value),
);
const matches = computed(() => parts.value.filter((p) => p.hit).length);

defineExpose({ again });
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-1 p-1">
    <div class="flex items-center gap-2">
      <Button
        data-look-again
        :label="LOOK_AGAIN"
        :title="LOOK_AGAIN_TIP"
        :disabled="row?.result.login === undefined"
        size="small"
        @click="again"
      />
      <template v-if="exchange !== undefined">
        <label for="hr-login-search">{{ LOGIN_SEARCH_LABEL }}</label>
        <InputText
          id="hr-login-search"
          v-model="needle"
          data-login-search
          size="small"
          class="w-48"
        />
        <span data-login-matches>{{ matches }}</span>
      </template>
    </div>
    <!-- Text from the host and the server is only ever bound as text, never as markup. -->
    <p v-if="message !== undefined" data-login-message class="p-2">
      {{ message }}
    </p>
    <div v-else class="grid min-h-0 flex-1 grid-cols-2 gap-2">
      <div class="flex min-h-0 flex-col">
        <span class="font-bold">{{ LOGIN_REQUEST }}</span>
        <pre
          data-login-request
          class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all font-mono text-sm"
          >{{ exchange?.request }}</pre>
      </div>
      <div class="flex min-h-0 flex-col">
        <span class="font-bold">{{ LOGIN_RESPONSE }}</span>
        <p v-if="exchange?.response === undefined" data-login-no-response>
          {{ LOGIN_NO_RESPONSE }}
        </p>
        <pre
          v-else
          data-login-response
          class="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all font-mono text-sm"
        ><template v-for="(p, i) in parts" :key="i"><mark v-if="p.hit" data-login-hit>{{ p.text }}</mark><template v-else>{{ p.text }}</template></template></pre>
      </div>
    </div>
  </div>
</template>
