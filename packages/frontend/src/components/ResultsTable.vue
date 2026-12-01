<script setup lang="ts">
import {
  COLUMNS,
  type DomainHistory,
  DomainsOverview,
  filterRows,
  HEADER_TIPS,
  hostChecked,
  importantCount,
  importantText,
  jobStateFinished,
  leaksOutOfScope,
  OVERVIEW_COLUMNS,
  parseQuery,
  restHosts,
  ResultStore,
  type RowView,
  SHOW_FILTERS,
  showFilterLabel,
  startHereOrder,
} from "core";
import Button from "primevue/button";
import Column from "primevue/column";
import DataTable from "primevue/datatable";
import InputText from "primevue/inputtext";
import Select from "primevue/select";
import Splitter from "primevue/splitter";
import SplitterPanel from "primevue/splitterpanel";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";

import ConfirmDialog from "./ConfirmDialog.vue";
import { MARGIN, NameColumn } from "./name-column";
import {
  cellLook,
  cellTitle,
  COUNT_COLUMNS,
  FALLBACK_BACKGROUND,
  ROW_HEIGHT,
  SAMPLES,
  shownCell,
  type SortKey,
  sortRows,
} from "./results-view";
import { backgroundOf, bodyTextColor, type Rgb } from "./risk-colors";
import RowMenu from "./RowMenu.vue";
import SummaryLine from "./SummaryLine.vue";

import { checkMostImportant, checkRest, checkStale } from "@/state/checks";
import { blockedReason, type Radar } from "@/state/radar-state";
import {
  CHECK_THEM,
  emptyText,
  OPEN_SETTINGS,
  outOfScope,
  OVERVIEW_TIP,
  restLine,
  SEARCH_LABEL,
  SEARCH_PLACEHOLDER,
  searchTip,
  SETTINGS_TIP,
  SHOW_ALL,
  SHOW_LABEL,
  STALE_TIP,
  staleLabel,
} from "@/texts";

const { radar } = defineProps<{ radar: Radar }>();
const s = radar.state;

/** The selected rows, kept by host across refreshes; the row menu and the details pane read them. */
const selection = defineModel<RowView[]>("selection", { default: () => [] });
const emit = defineEmits<{
  /** Enter in the table: the keyboard goes to the details. */
  details: [];
}>();

const root = ref<HTMLElement>();
const splitBox = ref<HTMLElement>();
const search = ref<{ $el: HTMLInputElement }>();
const tableBox = ref<HTMLElement>();

const mac = /Mac/i.test(navigator.platform);

// One scope set for the whole render: rowView was made with it, and the filter and the order use the same.
const scopeSet = computed(() => s.project.scopeId !== undefined);

const domainRows = computed<RowView[]>(() => {
  const domain = s.domain;
  if (domain === undefined) return [];
  return [...s.rows.values()].filter((v) => v.result.domain === domain);
});

const query = computed(() => parseQuery(s.search));

const filtered = computed(() =>
  startHereOrder(
    filterRows(domainRows.value, s.show, query.value, scopeSet.value),
    scopeSet.value,
  ),
);

const sortKey = ref<SortKey>();
const shown = computed(() =>
  sortKey.value === undefined
    ? filtered.value
    : sortRows(filtered.value, sortKey.value),
);

const onSort = (e: { sortField?: unknown; sortOrder?: unknown }): void => {
  const column = COLUMNS.find((c) => c === e.sortField);
  const order = e.sortOrder === 1 || e.sortOrder === -1 ? e.sortOrder : 0;
  sortKey.value =
    column === undefined || order === 0 ? undefined : { column, order };
};

// Selection is by host: a refresh keeps the selected hosts that are still shown.
const selectedHosts = computed(
  () => new Set(selection.value.map((v) => v.host)),
);
const tableSelection = computed<RowView[]>({
  get: () => shown.value.filter((v) => selectedHosts.value.has(v.host)),
  set: (rows) => {
    selection.value = rows;
  },
});
watch(shown, () => {
  const kept = tableSelection.value;
  const same =
    kept.length === selection.value.length &&
    kept.every((v, i) => v === selection.value[i]);
  if (!same) selection.value = kept;
});

// The overview of all domains: core's DomainsOverview reads a store made of the page's rows and cards.
const overview = computed(() => {
  const store = new ResultStore();
  store.restore([...s.rows.values()].map((v) => v.result));
  const histories = new Map<string, DomainHistory>();
  for (const d of s.domains.values()) {
    if (d.card !== undefined) store.setCard(d.domain, d.card);
    histories.set(d.domain, d.history);
  }
  store.restoreHistories(histories);
  const o = new DomainsOverview(store);
  o.refresh();
  return o;
});
const overviewRows = computed(() => overview.value.rows);
const overviewCell = (
  row: (typeof overviewRows.value)[number],
  column: (typeof OVERVIEW_COLUMNS)[number],
): string => {
  const v = overview.value.cell(overviewRows.value.indexOf(row), column);
  return typeof v === "number" ? v.toLocaleString("en-US") : v;
};
const overviewSort =
  (column: (typeof OVERVIEW_COLUMNS)[number]) =>
  (row: (typeof overviewRows.value)[number]): string =>
    overviewCell(row, column);
const openDomain = (domain: string): void => {
  s.domain = domain;
};
const overviewPicked = ref<(typeof overviewRows.value)[number]>();
const openPicked = (): void => {
  if (overviewPicked.value !== undefined)
    openDomain(overviewPicked.value.domain);
};

const working = computed(() =>
  s.jobs.jobs.some((j) => !jobStateFinished(j.state)),
);

/** Why the table has no rows, or undefined while it has some. */
const empty = computed(() => {
  if (s.domain === undefined) {
    if (overviewRows.value.length > 0) return undefined;
    return emptyText(
      undefined,
      "",
      true,
      0,
      0,
      s.rows.size > 0,
      working.value,
      "",
    );
  }
  return emptyText(
    s.domain,
    showFilterLabel(s.show),
    s.show === "ALL",
    shown.value.length,
    domainRows.value.length,
    s.rows.size > 0,
    working.value,
    query.value.isEmpty ? "" : s.search,
  );
});

const showAll = (): void => {
  s.search = "";
  s.show = "ALL";
};

const SHOW_OPTIONS = SHOW_FILTERS.map((f) => ({
  label: showFilterLabel(f),
  value: f,
}));

// Hosts of the scanned domain that no check has reached: its root is checked and some subdomains are only found.
const rest = computed(() => {
  const domain = s.domain;
  if (domain === undefined) return undefined;
  const rows = domainRows.value;
  const top = rows.find((v) => v.host === domain);
  if (top === undefined || !hostChecked(top.result)) return undefined;
  const hosts = restHosts(
    rows.map((v) => v.result),
    (h) => s.rows.get(h)?.inScope === true,
  );
  return hosts.length === 0 ? undefined : { domain, hosts };
});
const limits = computed(() => s.meta.meta?.limits);
const importantN = computed(() =>
  rest.value === undefined
    ? 0
    : importantCount(limits.value, rest.value.hosts.length),
);
const offerImportant = computed(
  () =>
    rest.value !== undefined &&
    importantN.value > 0 &&
    importantN.value < rest.value.hosts.length,
);

// The buttons that ask the server for its limits are off while the question is on its way.
const busy = ref(false);
const guarded = async (call: () => Promise<void>): Promise<void> => {
  busy.value = true;
  try {
    await call();
  } finally {
    busy.value = false;
  }
};

const checkThem = (): void => {
  const r = rest.value;
  if (r === undefined || blockedReason(s) !== undefined) return;
  void guarded(() => checkRest(radar, r.domain, r.hosts));
};

const checkImportant = (): void => {
  const r = rest.value;
  if (r === undefined || blockedReason(s) !== undefined) return;
  void guarded(() =>
    checkMostImportant(radar, r.hosts.length, (n) =>
      radar.sdk.backend.checkTop(n, r.domain),
    ),
  );
};

/** The Show filter "Checked more than 7 days ago" offers to check the hosts it lists again. */
const staleShown = computed(
  () => s.show === "STALE" && s.domain !== undefined && shown.value.length > 0,
);
const checkStaleHosts = (): void => {
  if (blockedReason(s) !== undefined) return;
  const hosts = shown.value.map((v) => v.host);
  void guarded(() => checkStale(radar, hosts));
};

const outOfScopeCount = computed(() =>
  s.options.autoFindings && !s.options.includeOutOfScope
    ? leaksOutOfScope(domainRows.value)
    : 0,
);

// The table and the details share the space under the filters with a divider the user drags. The details start at
// their minimum, about DETAILS_LINES lines, so the table gets the rest; the minimum is a share of the height, so it is
// worked out from the height the box has now.
const DETAILS_MIN_PX = 280;
// A whole percent that holds the pixels; the epsilon keeps 280 of 1000 at 28, not 29.
const pct = (px: number, of: number): number =>
  Math.ceil((px / of) * 100 - 1e-9);
const splitHeight = ref(0);
const detailsMin = computed(() =>
  splitHeight.value === 0
    ? 30
    : Math.min(60, pct(DETAILS_MIN_PX, splitHeight.value)),
);
// The table keeps its header, about three rows and the "not checked yet" line.
const TABLE_MIN_PX = 170;
const tableMin = computed(() =>
  splitHeight.value === 0
    ? 15
    : Math.max(15, Math.min(40, pct(TABLE_MIN_PX, splitHeight.value))),
);
// The sizes a Splitter starts with, before the first measure. The Splitter takes its panels' sizes from their
// flex-basis, which is set on the elements, so the share is moved there (no new Splitter) while the user has not
// dragged the divider; after that their position stays.
const GUTTER = 8;
const DIVIDER_LABEL = "Resize the table and details";
let dragged = false;
const onDragStart = (): void => {
  dragged = true;
};
const placeDivider = (): void => {
  if (dragged) return;
  const panels = splitBox.value?.querySelectorAll<HTMLElement>(
    "[data-split] > [data-pc-name='splitterpanel']",
  );
  if (panels === undefined || panels.length !== 2) return;
  const details = detailsMin.value;
  const basis = (pct: number): string => `calc(${pct}% - ${GUTTER}px)`;
  const table = panels[0];
  const rest = panels[1];
  if (table !== undefined) table.style.flexBasis = basis(100 - details);
  if (rest !== undefined) rest.style.flexBasis = basis(details);
};
let splitWatch: ResizeObserver | undefined;

// Caido detaches the page when the user leaves it, and the browser zeroes the scroll of a detached scroller. The
// scroll is kept while the page is shown and put back when it is shown again, unless the user has scrolled since.
const scroller = (): HTMLElement | undefined =>
  tableBox.value?.querySelector<HTMLElement>(".p-virtualscroller") ?? undefined;
const savedScroll = { top: 0, left: 0 };
let pageHidden = false;
let scrolledSince = false;
// A table that is made again (after an empty state or the overview) starts at the top.
watch(tableBox, () => {
  savedScroll.top = 0;
  savedScroll.left = 0;
  scrolledSince = false;
});
const onTableScroll = (): void => {
  const el = scroller();
  // A scroll the browser reports while the page is detached or hidden is the zeroing, not the user.
  if (
    el === undefined ||
    pageHidden ||
    !el.isConnected ||
    el.clientHeight === 0
  )
    return;
  // The scroll that restoring made is not the user's.
  if (el.scrollTop !== savedScroll.top || el.scrollLeft !== savedScroll.left)
    scrolledSince = true;
  savedScroll.top = el.scrollTop;
  savedScroll.left = el.scrollLeft;
};
const restoreScroll = (): void => {
  const el = scroller();
  if (el === undefined || scrolledSince) return;
  el.scrollTop = savedScroll.top;
  el.scrollLeft = savedScroll.left;
};

// The table's own background decides the risk colours, as Burp reads Table.background.
const background = ref<Rgb>(FALLBACK_BACKGROUND);
const readBackground = (): void => {
  const next = backgroundOf(root.value) ?? FALLBACK_BACKGROUND;
  const now = background.value;
  // The same colour keeps the old object, so the cells are not drawn again for nothing.
  if (next.r !== now.r || next.g !== now.g || next.b !== now.b)
    background.value = next;
  // The text colour the cells inherit, read from a body cell once it is drawn.
  void nextTick(() => {
    const c = bodyTextColor(tableBox.value, root.value);
    const was = inherited.value;
    if (c?.r !== was?.r || c?.g !== was?.g || c?.b !== was?.b)
      inherited.value = c;
  });
};
const inherited = ref<Rgb | undefined>();

// The Host column is as wide as its longest name; the other columns as wide as their usual value.
const hostFit = new NameColumn();
const hostWidth = ref(0);
const canvas = document.createElement("canvas").getContext("2d");
const measure = (text: string): number => {
  if (canvas === null || root.value === undefined) return text.length * 8;
  canvas.font = getComputedStyle(root.value).font;
  return canvas.measureText(text).width;
};
const fitHost = (): void => {
  hostWidth.value = hostFit.refit({
    names: shown.value.map((v) => v.host),
    measure,
    header: measure("Host"),
    padding: 16,
    visible: root.value?.clientWidth ?? 0,
  });
};
watch(
  () => s.domain,
  () => {
    hostFit.reset();
  },
);
watch(shown, () => {
  fitHost();
});

// Every column keeps the width it is given and a long cell is cut with its tooltip; the table is as wide as its
// columns, or as the pane when that is wider, and the pane scrolls sideways for the rest.
const HEADER_ROOM = 16;
const TABLE_STYLE = {
  tableLayout: "fixed",
  width: "100%",
};

const columnStyle = (c: (typeof COLUMNS)[number]): Record<string, string> => {
  if (c === "Host") {
    const w = `${hostWidth.value}px`;
    return { width: w, minWidth: w };
  }
  const chars = Math.max(SAMPLES[c].length, c.length);
  // A fixed layout cuts the header of a short column at its sort arrow, so there is room for the cell padding too.
  const w = `calc(${chars}ch + ${MARGIN + HEADER_ROOM}px)`;
  // Status has a width too: a fixed layout gives a column without one only what the others leave, which can be 0.
  return { width: w, minWidth: w };
};

// A selected row takes the selection colours, as in Burp.
const shownLook = (v: RowView, c: (typeof COLUMNS)[number]) =>
  selectedHosts.value.has(v.host)
    ? {}
    : cellLook(v, c, s.show, background.value, inherited.value);

const searchTipText = computed(() => {
  const e = query.value.error;
  const tip = searchTip(mac);
  return e === undefined ? tip : `${e} ${tip}`;
});

// Ctrl+F (Cmd+F on a Mac) jumps to the search box, but only while this page is on screen.
const onPage = (): boolean => {
  const el = root.value;
  return (
    el !== undefined &&
    el.isConnected &&
    s.view === "results" &&
    (el.checkVisibility?.() ?? true)
  );
};
const onKey = (e: KeyboardEvent): void => {
  const key = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!key || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f") return;
  if (!onPage()) return;
  e.preventDefault();
  const box = search.value?.$el;
  box?.focus();
  box?.select();
};
// Caido's theme switch changes attributes of the page's root or body, so the colours are read again then.
let themeWatch: MutationObserver | undefined;
onMounted(() => {
  document.addEventListener("keydown", onKey);
  if (typeof ResizeObserver === "function" && splitBox.value !== undefined) {
    splitWatch = new ResizeObserver(() => {
      const height = splitBox.value?.clientHeight ?? 0;
      if (height === 0) {
        pageHidden = true;
        return;
      }
      splitHeight.value = height;
      placeDivider();
      if (pageHidden) {
        pageHidden = false;
        scrolledSince = false;
        void nextTick(restoreScroll);
        // The virtual scroller sizes itself after the page is back, so the position is put once more then.
        if (typeof requestAnimationFrame === "function")
          requestAnimationFrame(restoreScroll);
      }
    });
    splitWatch.observe(splitBox.value);
  }
  readBackground();
  fitHost();
  if (typeof MutationObserver === "function") {
    themeWatch = new MutationObserver(readBackground);
    const o = {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme", "data-mode"],
    };
    themeWatch.observe(document.documentElement, o);
    themeWatch.observe(document.body, o);
  }
});
onBeforeUnmount(() => {
  splitWatch?.disconnect();
  themeWatch?.disconnect();
  document.removeEventListener("keydown", onKey);
});
watch(shown, () => {
  readBackground();
});

const menu = ref<InstanceType<typeof RowMenu>>();

// A right click on an unselected row acts on that row alone, as elsewhere in Caido.
const onContext = (e: { originalEvent: Event; data: RowView }): void => {
  const ev = e.originalEvent as MouseEvent;
  ev.preventDefault();
  if (!selectedHosts.value.has(e.data.host)) selection.value = [e.data];
  menu.value?.open(ev.clientX, ev.clientY);
};

const onTableKey = (e: KeyboardEvent): void => {
  if (selection.value.length === 0) return;
  const copyKey = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (e.key === "Enter") {
    e.preventDefault();
    emit("details");
  } else if (e.key === "F2") {
    // Port of TriageActions' F2: the dialog of "Triage and note...", not while one is already open.
    e.preventDefault();
    if (s.triage === undefined) menu.value?.editTriage();
  } else if (copyKey && !e.altKey && e.key.toLowerCase() === "c") {
    // The table's own copy would take every cell; this copies host names like the menu.
    e.preventDefault();
    menu.value?.copyHosts();
  } else if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    menu.value?.removeSelected();
  } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
    e.preventDefault();
    const box = tableBox.value?.getBoundingClientRect();
    menu.value?.open((box?.left ?? 0) + 40, (box?.top ?? 0) + 40);
  }
};

defineExpose({
  /** Moves the keyboard back to the table, as Escape in the details does. */
  focus: async (): Promise<void> => {
    await nextTick();
    tableBox.value?.focus();
  },
});
</script>

<template>
  <div ref="root" class="flex min-h-0 flex-col gap-1">
    <SummaryLine
      :radar="radar"
      :domain-rows="domainRows"
      :overview="overviewRows"
    />
    <div class="flex flex-wrap items-center gap-2">
      <label for="hr-show">{{ SHOW_LABEL }}</label>
      <Select
        v-model="s.show"
        input-id="hr-show"
        :options="SHOW_OPTIONS"
        option-label="label"
        option-value="value"
        :disabled="s.domain === undefined"
        size="small"
      />
      <label for="hr-search">{{ SEARCH_LABEL }}</label>
      <InputText
        id="hr-search"
        ref="search"
        v-model="s.search"
        :placeholder="SEARCH_PLACEHOLDER"
        :title="searchTipText"
        :invalid="query.error !== undefined"
        :disabled="s.domain === undefined"
        size="small"
        class="w-64"
      />
      <Button
        v-if="staleShown"
        data-stale
        :label="staleLabel(shown.length)"
        :disabled="blockedReason(s) !== undefined || busy"
        :title="blockedReason(s) ?? STALE_TIP"
        size="small"
        @click="checkStaleHosts"
      />
    </div>
    <p v-if="outOfScopeCount > 0" data-scope-hint class="flex gap-2">
      <span>{{ outOfScope(outOfScopeCount) }}</span>
      <button
        type="button"
        class="shrink-0 underline"
        :title="SETTINGS_TIP"
        @click="radar.openSettings()"
      >
        {{ OPEN_SETTINGS }}
      </button>
    </p>
    <div ref="splitBox" class="min-h-0 flex-1">
      <Splitter
        layout="vertical"
        :gutter-size="GUTTER"
        data-split
        :pt="{ gutterHandle: { 'aria-label': DIVIDER_LABEL } }"
        class="h-full"
        @resizestart="onDragStart"
      >
        <SplitterPanel
          :size="70"
          :min-size="tableMin"
          class="flex min-h-0 flex-col gap-1"
        >
          <div
            v-if="empty !== undefined"
            data-empty
            class="flex flex-col items-start gap-2 p-6"
          >
            <p data-empty-text>{{ empty }}</p>
            <Button
              v-if="s.domain !== undefined && domainRows.length > 0"
              data-show-all
              :label="SHOW_ALL"
              size="small"
              @click="showAll"
            />
          </div>
          <div
            v-else-if="s.domain === undefined"
            data-overview
            class="min-h-0 flex-1"
            :title="OVERVIEW_TIP"
          >
            <DataTable
              v-model:selection="overviewPicked"
              :value="overviewRows"
              data-key="domain"
              selection-mode="single"
              scrollable
              scroll-height="flex"
              removable-sort
              size="small"
              @row-dblclick="openDomain($event.data.domain)"
              @keydown.enter="openPicked"
            >
              <Column
                v-for="c in OVERVIEW_COLUMNS"
                :key="c"
                :field="c"
                sortable
                :sort-field="overviewSort(c)"
              >
                <template #header>
                  <span>{{ c }}</span>
                </template>
                <template #body="{ data }">
                  <!-- The domain risk is the server's word: a value that looks like markup is text. -->
                  <span
                    :data-col="c"
                    :class="
                      c === 'Domain' ||
                      c === 'Domain risk' ||
                      c === 'Last check'
                        ? ''
                        : 'block text-right'
                    "
                    >{{ overviewCell(data, c) }}</span
                  >
                </template>
              </Column>
            </DataTable>
          </div>
          <div
            v-else
            ref="tableBox"
            data-table
            tabindex="-1"
            class="min-h-0 flex-1"
            @keydown="onTableKey"
            @scroll.capture="onTableScroll"
          >
            <DataTable
              v-model:selection="tableSelection"
              :value="shown"
              data-key="host"
              lazy
              scrollable
              scroll-height="flex"
              :virtual-scroller-options="{ itemSize: ROW_HEIGHT }"
              selection-mode="multiple"
              :meta-key-selection="true"
              removable-sort
              :sort-field="sortKey?.column"
              :sort-order="sortKey?.order"
              resizable-columns
              column-resize-mode="expand"
              :table-style="TABLE_STYLE"
              size="small"
              :row-class="() => 'h-7'"
              context-menu
              @sort="onSort"
              @row-contextmenu="onContext"
              @column-resize-end="hostFit.drag()"
            >
              <Column
                v-for="c in COLUMNS"
                :key="c"
                :field="c"
                sortable
                :style="columnStyle(c)"
              >
                <template #header>
                  <span data-header :title="HEADER_TIPS[c]">{{ c }}</span>
                </template>
                <template #body="{ data }">
                  <!-- Server text only ever goes in as text. -->
                  <span
                    :data-col="c"
                    :title="cellTitle(c, data.tooltip[c], data.cells[c])"
                    :class="[
                      'block truncate',
                      COUNT_COLUMNS.has(c) ? 'text-right' : '',
                    ]"
                    :style="shownLook(data, c)"
                    >{{ shownCell(c, data.cells[c]) }}</span
                  >
                </template>
              </Column>
            </DataTable>
          </div>
          <div
            v-if="rest !== undefined"
            data-rest
            class="flex items-center gap-2"
          >
            <span class="min-w-0 flex-1">{{
              restLine(rest.hosts.length, rest.domain)
            }}</span>
            <Button
              v-if="offerImportant"
              data-check-important
              :label="importantText(importantN)"
              :disabled="blockedReason(s) !== undefined || busy"
              :title="blockedReason(s)"
              size="small"
              @click="checkImportant"
            />
            <Button
              data-check-rest
              :label="CHECK_THEM"
              :disabled="blockedReason(s) !== undefined || busy"
              :title="blockedReason(s)"
              size="small"
              @click="checkThem"
            />
          </div>
        </SplitterPanel>
        <SplitterPanel :size="30" :min-size="detailsMin" class="min-h-0">
          <slot name="details" />
        </SplitterPanel>
      </Splitter>
    </div>
    <RowMenu
      ref="menu"
      :radar="radar"
      :selection="selection"
      :domain-rows="domainRows"
      @closed="tableBox?.focus()"
    />
    <ConfirmDialog :radar="radar" />
  </div>
</template>
