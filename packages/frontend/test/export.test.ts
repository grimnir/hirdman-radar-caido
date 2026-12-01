/* eslint-disable compat/compat -- tests run in Node */
import { Classic } from "@caido/primevue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { DEFAULT_OPTIONS, diagnostics, IMPORT_MAX_CHARS } from "core";
import PrimeVue from "primevue/config";
import type { ExportKind, ImportResult, RowDto } from "shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveText } from "../src/caido/downloads";
import ExportMenu from "../src/components/ExportMenu.vue";
import FooterLine from "../src/components/FooterLine.vue";
import { IMPORT_PIECE_BYTES } from "../src/state/export";
import { type Radar, useRadarState } from "../src/state/radar-state";
import {
  DIAGNOSTICS_COPIED,
  EXPORT_FAILED,
  importedText,
  importRefused,
  importStopped,
  importUnreadable,
  NO_PROJECT_HINT,
  savedLine,
  VERSION_TIP,
} from "../src/texts";

import { FakeSdk, PROJECT_A, row, settle, snapshot } from "./fakes/fake-sdk";

// Ports of the cases of Java ExportActionsTest that apply in Caido, and the diagnostics copy of RadarTab. Nothing here
// sends to the radar server, so every item works in a Private project too. A file is saved by the browser's download
// or, when that is not available, in Caido's Files.

const NOW = Date.parse("2026-11-30T12:00:00Z");

/** What the browser was asked to download: each anchor click, with the text of its Blob. */
interface Download {
  readonly name: string;
  readonly text: string;
}

let downloads: Download[];
let written: string[];
let blobs: Map<string, Blob>;
let restore: (() => void)[];

beforeEach(() => {
  downloads = [];
  written = [];
  blobs = new Map();
  restore = [];
  let n = 0;
  const create = vi.fn((b: Blob) => {
    const url = `blob:test/${++n}`;
    blobs.set(url, b);
    return url;
  });
  const original = {
    create: URL.createObjectURL,
    revoke: URL.revokeObjectURL,
    click: HTMLAnchorElement.prototype.click,
  };
  URL.createObjectURL = create;
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.href);
    if (blob === undefined) throw new Error(`unknown blob ${this.href}`);
    const name = this.download;
    // happy-dom's Blob reads asynchronously; the text is filled in below.
    const d: { name: string; text: string } = { name, text: "" };
    downloads.push(d);
    void blob.text().then((t) => {
      d.text = t;
    });
  };
  restore.push(() => {
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
    HTMLAnchorElement.prototype.click = original.click;
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (t: string) => {
        written.push(t);
        return Promise.resolve();
      },
    },
  });
});
afterEach(() => {
  for (const r of restore) r();
  document.body.innerHTML = "";
});

const plugins = [[PrimeVue, { unstyled: true, pt: Classic }]] as never;

interface Setup {
  fake: FakeSdk;
  radar: Radar;
  w: VueWrapper;
}

/** The menu over a page that shows `domain`'s rows (or All domains for undefined). */
async function menu(
  rows: RowDto[],
  over: {
    domain?: string | undefined;
    private?: boolean;
    noProject?: boolean;
  } = {
    domain: "example.com",
  },
  fake = new FakeSdk(),
): Promise<Setup> {
  fake.handlers.snapshot = () =>
    snapshot({
      rows,
      project: {
        ...(over.noProject === true
          ? {}
          : { projectId: "11111111-1111-4111-8111-111111111111" }),
        private: over.private === true,
        loadFailed: false,
        savingFails: false,
        privateSaveFailed: false,
        switchLoadFailed: false,
      },
    });
  fake.handlers.exportFile = (kind: ExportKind, _h, domain) => ({
    name: `hirdman-radar-${domain ?? "results"}.${kind === "summary" ? "md" : kind}`,
    text: `text of ${kind}`,
  });
  const radar = useRadarState(fake.sdk, () => NOW);
  await settle();
  radar.state.domain = over.domain;
  const w = mount(ExportMenu, {
    props: { radar },
    attachTo: document.body,
    global: { plugins },
  });
  await settle();
  return { fake, radar, w };
}

async function open(s: Setup): Promise<void> {
  await s.w.find("[data-export]").trigger("click");
  await settle();
}
const item = (s: Setup, id: string) =>
  s.w.find<HTMLButtonElement>(`[data-item="${id}"]`);
async function pick(s: Setup, id: string): Promise<void> {
  await open(s);
  await item(s, id).trigger("click");
  await settle();
  // happy-dom's Blob.text() needs a moment.
  await new Promise((r) => setTimeout(r, 5));
}

const A = row("a.example.com");
const B = row("b.example.com");

describe("the Export menu, ExportActionsTest", () => {
  it("theMenuOffersTheExportsTheSummaryAndTheImport", async () => {
    const s = await menu([A]);
    await open(s);
    expect(s.w.find("[data-export]").text()).toContain("Export");
    expect(s.w.findAll("[data-item]").map((i) => i.text())).toEqual([
      "JSON",
      "CSV",
      "JSON Lines",
      "Targets",
      "Markdown summary",
      "Copy diagnostics",
      "Import JSON",
    ]);
  });

  it("JSON export file name is hirdman-radar-<domain>-<date>.json", async () => {
    const s = await menu([A, B]);
    await pick(s, "json");
    expect(downloads.map((d) => d.name)).toEqual([
      "hirdman-radar-example.com-2026-11-30.json",
    ]);
    expect(downloads[0]?.text).toBe("text of json");
  });

  it("the date is the page's clock, not the system clock", async () => {
    const s = await menu([A]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2031-01-01T00:00:00Z"));
    try {
      await pick(s, "csv");
    } finally {
      vi.useRealTimers();
    }
    expect(downloads.map((d) => d.name)).toEqual([
      "hirdman-radar-example.com-2026-11-30.csv",
    ]);
  });

  it("exportWritesTheRowsShown: the domain and the filter decide which hosts are asked for", async () => {
    const s = await menu([A, B]);
    s.radar.state.search = "a.example";
    await pick(s, "json");
    expect(s.fake.argsOf("exportFile")).toEqual([
      ["json", ["a.example.com"], "example.com"],
    ]);
    s.radar.state.search = "";
    await pick(s, "csv");
    expect(s.fake.argsOf("exportFile")[1]).toEqual([
      "csv",
      ["a.example.com", "b.example.com"],
      "example.com",
    ]);
  });

  it("jsonLinesWritesOneLinePerShownHost", async () => {
    const s = await menu([A, B]);
    s.radar.state.search = "b.example";
    await pick(s, "jsonl");
    expect(s.fake.argsOf("exportFile")).toEqual([
      ["jsonl", ["b.example.com"], "example.com"],
    ]);
    expect(downloads.map((d) => d.name)).toEqual([
      "hirdman-radar-example.com-2026-11-30.jsonl",
    ]);
  });

  it("targetsWriteThreeFilesFromTheShownRows", async () => {
    const s = await menu([A, B]);
    s.fake.handlers.exportFile = (kind: ExportKind) => ({
      name: {
        hosts: "hosts.txt",
        urls: "urls.txt",
        "login-pages": "login-pages.txt",
      }[kind as "hosts" | "urls" | "login-pages"],
      text: `list ${kind}`,
    });
    await pick(s, "targets");
    expect(s.fake.argsOf("exportFile").map((a) => a[0])).toEqual([
      "hosts",
      "urls",
      "login-pages",
    ]);
    for (const a of s.fake.argsOf("exportFile")) {
      expect(a[1]).toEqual(["a.example.com", "b.example.com"]);
    }
    expect(downloads.map((d) => d.name)).toEqual([
      "hosts.txt",
      "urls.txt",
      "login-pages.txt",
    ]);
    expect(downloads.map((d) => d.text)).toEqual([
      "list hosts",
      "list urls",
      "list login-pages",
    ]);
  });

  it("copySummaryCopiesTheWholeDomainWhateverTheFilter", async () => {
    const s = await menu([A, B]);
    s.radar.state.search = "a.example";
    await pick(s, "summary");
    // The summary is of the whole domain: no hosts are passed.
    expect(s.fake.argsOf("exportFile")).toEqual([
      ["summary", [], "example.com"],
    ]);
    expect(downloads.map((d) => d.name)).toEqual([
      "hirdman-radar-example.com-2026-11-30.md",
    ]);
  });

  it("theNewExportsAreOffInTheOverview, and the summary covers every domain", async () => {
    const s = await menu([A], { domain: undefined });
    await open(s);
    for (const id of ["json", "csv", "jsonl", "targets"]) {
      expect(item(s, id).element.disabled, id).toBe(true);
    }
    for (const id of ["summary", "diagnostics", "import"]) {
      expect(item(s, id).element.disabled, id).toBe(false);
    }
    await item(s, "summary").trigger("click");
    await settle();
    expect(s.fake.argsOf("exportFile")).toEqual([["summary", []]]);
    expect(downloads.map((d) => d.name)).toEqual([
      "hirdman-radar-results-2026-11-30.md",
    ]);
  });

  it("every item still works in a Private project: nothing here is sent", async () => {
    const s = await menu([A], { domain: "example.com", private: true });
    await open(s);
    for (const id of [
      "json",
      "csv",
      "jsonl",
      "targets",
      "summary",
      "diagnostics",
      "import",
    ]) {
      expect(item(s, id).element.disabled, id).toBe(false);
    }
  });

  it("the import is off with the reason while Caido has no project", async () => {
    const s = await menu([], { domain: undefined, noProject: true });
    await open(s);
    expect(item(s, "import").element.disabled).toBe(true);
    expect(item(s, "import").attributes("title")).toBe(NO_PROJECT_HINT);
  });

  it("waits for the project's snapshot", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => new Promise(() => undefined);
    const radar = useRadarState(fake.sdk, () => NOW);
    const w = mount(ExportMenu, {
      props: { radar },
      attachTo: document.body,
      global: { plugins },
    });
    await settle();
    expect(w.find<HTMLButtonElement>("[data-export]").element.disabled).toBe(
      true,
    );
  });

  it("a failed export says so and saves nothing", async () => {
    const s = await menu([A]);
    s.fake.handlers.exportFile = () => Promise.reject(new Error("no project"));
    await pick(s, "json");
    expect(downloads).toEqual([]);
    expect(s.fake.toasts.at(-1)?.message).toContain("no project");
  });

  it("a save that fails both ways is told with Burp's text", async () => {
    const s = await menu([A]);
    URL.createObjectURL = () => {
      throw new Error("blocked");
    };
    s.fake.filesError = new Error("full");
    await pick(s, "json");
    expect(s.fake.toasts.at(-1)?.message).toBe(EXPORT_FAILED);
  });

  it("says where the file went", async () => {
    const s = await menu([A]);
    await pick(s, "json");
    expect(s.fake.toasts.at(-1)?.message).toBe(
      savedLine("hirdman-radar-example.com-2026-11-30.json", "download"),
    );
  });
});

describe("saveText", () => {
  it("falls back to Files when the download is unavailable", async () => {
    const fake = new FakeSdk();
    URL.createObjectURL = undefined as never;
    const route = await saveText(fake.sdk, "r.json", '{"a":1}');
    expect(route).toBe("files");
    expect(fake.files.map((f) => f.name)).toEqual(["r.json"]);
    expect(await fake.files[0]?.text()).toBe('{"a":1}');
    expect(downloads).toEqual([]);
  });

  it("falls back to Files when the download throws", async () => {
    const fake = new FakeSdk();
    URL.createObjectURL = () => {
      throw new Error("blocked");
    };
    expect(await saveText(fake.sdk, "r.csv", "a,b")).toBe("files");
    expect(fake.files).toHaveLength(1);
  });

  it("falls back to Files when an anchor has no download attribute", async () => {
    const fake = new FakeSdk();
    const proto = HTMLAnchorElement.prototype;
    const had = Object.getOwnPropertyDescriptor(proto, "download");

    delete (proto as unknown as Record<string, unknown>).download;
    try {
      expect(await saveText(fake.sdk, "r.md", "# x")).toBe("files");
    } finally {
      if (had !== undefined) Object.defineProperty(proto, "download", had);
    }
  });

  it("downloads first and leaves Files alone", async () => {
    const fake = new FakeSdk();
    expect(await saveText(fake.sdk, "r.json", "{}")).toBe("download");
    await new Promise((r) => setTimeout(r, 5));
    expect(downloads).toEqual([{ name: "r.json", text: "{}" }]);
    expect(fake.files).toEqual([]);
  });

  it("rejects when both ways fail", async () => {
    const fake = new FakeSdk();
    URL.createObjectURL = undefined as never;
    fake.filesError = new Error("full");
    await expect(saveText(fake.sdk, "r.json", "{}")).rejects.toThrow("full");
  });
});

const IMPORTED: ImportResult = {
  kind: "imported",
  hosts: 2,
  merged: { added: 1, updated: 1, kept: 0, full: 0 },
  skipped: 0,
  notes: [],
};

async function importing(
  s: Setup,
  file: File,
  answer:
    | ImportResult
    | Error
    | ((text: string) => ImportResult | Promise<ImportResult>) = IMPORTED,
): Promise<void> {
  s.fake.handlers.importJson = (text: string) =>
    answer instanceof Error
      ? Promise.reject(answer)
      : typeof answer === "function"
        ? answer(text)
        : answer;
  await open(s);
  await item(s, "import").trigger("click");
  await settle();
  const input =
    document.body.querySelector<HTMLInputElement>("input[type=file]");
  if (input === null) throw new Error("no file chooser");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
  await settle();
  await new Promise((r) => setTimeout(r, 5));
}

describe("Import JSON, ExportActionsTest", () => {
  it("import reports added, updated and kept", async () => {
    const s = await menu([A]);
    await importing(s, new File(["{}"], "hirdman-radar-example.com.json"));
    expect(s.fake.toasts.at(-1)?.message).toBe(
      "Imported hirdman-radar-example.com.json: 1 new host, 1 updated with a newer check. Nothing was sent to the radar server.",
    );
    expect(s.fake.argsOf("importJson")).toEqual([["{}"]]);
    await importing(s, new File(["{}"], "hirdman-radar-example.com.json"), {
      ...IMPORTED,
      merged: { added: 0, updated: 0, kept: 2, full: 0 },
    });
    expect(s.fake.toasts.at(-1)?.message).toBe(
      "Imported hirdman-radar-example.com.json: 2 kept (the project's check is as new or newer). Nothing was sent to the radar server.",
    );
  });

  it("aNewerFileIsImportedAndWhatWasSkippedIsListed", async () => {
    const s = await menu([A]);
    await importing(s, new File(["{}"], "newer.json"), {
      kind: "imported",
      hosts: 1,
      merged: { added: 1, updated: 0, kept: 0, full: 0 },
      skipped: 2,
      notes: [
        'unknown field "extra"',
        'host 2 (c.example.com): unknown status "archived"',
      ],
    });
    expect(s.fake.toasts.at(-1)?.message).toBe(
      'Imported newer.json: 1 new host. Nothing was sent to the radar server. Skipped as unknown to this version: unknown field "extra"; host 2 (c.example.com): unknown status "archived".',
    );
  });

  it("more skipped than listed ends with how many more, and left out hosts are said", () => {
    expect(
      importedText("n.json", { added: 0, updated: 0, kept: 0, full: 3 }, 5, [
        "a",
        "b",
      ]),
    ).toBe(
      "Imported n.json: 3 left out (the project holds as many hosts as it can). Nothing was sent to the radar server. Skipped as unknown to this version: a; b; and 3 more.",
    );
    expect(
      importedText("n.json", { added: 0, updated: 0, kept: 0, full: 0 }, 0, []),
    ).toBe("Imported n.json: no hosts. Nothing was sent to the radar server.");
  });

  it("aFileThatIsNotAnExportIsRefusedAndNothingChanges", async () => {
    const s = await menu([A]);
    await importing(s, new File(["x"], "bad.json"), {
      kind: "refused",
      reason: 'host 1 (a.example.com): unknown field "evil"',
    });
    expect(s.fake.toasts.at(-1)).toEqual({
      message:
        'Could not import bad.json: host 1 (a.example.com): unknown field "evil". Only a JSON export of Hirdman Radar can be imported.',
      variant: "error",
    });
    expect(s.fake.toasts.at(-1)?.message).toBe(
      importRefused("bad.json", 'host 1 (a.example.com): unknown field "evil"'),
    );
  });

  it("aFileTooLargeIsNotRead", async () => {
    const s = await menu([A]);
    const big = new File(["x"], "big.json");
    Object.defineProperty(big, "size", { value: IMPORT_MAX_CHARS + 1 });
    const read = vi.spyOn(big, "text");
    await importing(s, big);
    expect(read).not.toHaveBeenCalled();
    expect(s.fake.argsOf("importJson")).toEqual([]);
    expect(s.fake.toasts.at(-1)?.message).toBe(
      importRefused("big.json", "the file is too large"),
    );
  });

  it("aFileThatCannotBeReadIsSaid", async () => {
    const s = await menu([A]);
    const gone = new File(["x"], "gone.json");
    vi.spyOn(gone, "text").mockRejectedValue(new Error("denied"));
    await importing(s, gone);
    expect(s.fake.argsOf("importJson")).toEqual([]);
    expect(s.fake.toasts.at(-1)?.message).toBe(importUnreadable("gone.json"));
  });

  it("a Byte Order Mark at the start of the file is dropped before the import", async () => {
    const s = await menu([A]);
    const BOM = String.fromCharCode(0xfeff);
    const f = new File([`${BOM}{"tool":"Hirdman Radar"}`], "bom.json");
    vi.spyOn(f, "text").mockResolvedValue(`${BOM}{"tool":"Hirdman Radar"}`);
    await importing(s, f);
    expect(s.fake.argsOf("importJson")).toEqual([['{"tool":"Hirdman Radar"}']]);
  });

  it("a backend failure is told", async () => {
    const s = await menu([A]);
    await importing(s, new File(["{}"], "a.json"), new Error("no project"));
    expect(s.fake.toasts.at(-1)?.message).toContain("no project");
  });

  it("aCancelledImportReadsNothing: no file chosen means no call", async () => {
    const s = await menu([A]);
    await open(s);
    await item(s, "import").trigger("click");
    await settle();
    const input =
      document.body.querySelector<HTMLInputElement>("input[type=file]");
    Object.defineProperty(input, "files", { value: [], configurable: true });
    input?.dispatchEvent(new Event("change"));
    await settle();
    expect(s.fake.argsOf("importJson")).toEqual([]);
    expect(s.fake.toasts).toEqual([]);
  });

  it("the page asks the backend for the state again once rows were imported", async () => {
    const s = await menu([A]);
    const before = s.fake.argsOf("snapshot").length;
    await importing(s, new File(["{}"], "a.json"));
    expect(s.fake.argsOf("snapshot").length).toBe(before + 1);
  });

  it("the Import JSON command opens the file chooser from anywhere", async () => {
    const { init } = await import("../src/index");
    const fake = new FakeSdk();
    init(fake.sdk);
    await settle();
    const clicks = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => undefined);
    await fake.commands
      .get("hirdman-radar.import-json")
      ?.run({ type: "BaseContext" });
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(fake.argsOf("importJson")).toEqual([]);
    clicks.mockRestore();
  });
});

/** An export of `n` hosts of example.org, each with a long text so that the file passes the piece size. */
function bigExport(n: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      tool: "Hirdman Radar",
      schema: 2,
      version: "0.3.0",
      domain: "example.org",
      ...extra,
      hosts: Array.from({ length: n }, (_, i) => ({
        host: `h${i}.example.org`,
        domain: "example.org",
        status: "found",
        latest_breach: "x".repeat(900),
      })),
    },
    null,
    2,
  );
}

/** A backend that answers a piece as the real one does for rows that are all new. */
const addAll = (text: string): ImportResult => {
  const n = (JSON.parse(text) as { hosts: unknown[] }).hosts.length;
  return {
    kind: "imported",
    hosts: n,
    merged: { added: n, updated: 0, kept: 0, full: 0 },
    skipped: 0,
    notes: [],
  };
};

const hostsOf = (text: string): string[] =>
  (JSON.parse(text) as { hosts: { host: string }[] }).hosts.map((h) => h.host);

describe("Import JSON chooser", () => {
  it("a cancelled file chooser leaves no input in the page", async () => {
    const s = await menu([A]);
    await open(s);
    await item(s, "import").trigger("click");
    await settle();
    const input = document.body.querySelector("input[type=file]");
    expect(input).not.toBeNull();
    input?.dispatchEvent(new Event("cancel"));
    expect(document.body.querySelector("input[type=file]")).toBeNull();
    expect(s.fake.argsOf("importJson")).toEqual([]);
  });
});

describe("Import JSON of a file above the piece size", () => {
  const BIG = bigExport(1300);
  const piecesOf = (s: Setup): string[] =>
    s.fake.argsOf("importJson").map((a) => a[0] as string);

  it("the fixture is above the piece size and below the file limit", () => {
    expect(BIG.length).toBeGreaterThan(IMPORT_PIECE_BYTES);
    expect(BIG.length).toBeLessThan(IMPORT_MAX_CHARS);
  });

  it("goes to the backend in several calls, each under the piece size, and one summary adds them up", async () => {
    const s = await menu([A]);
    await importing(s, new File([BIG], "big.json"), addAll);
    const sent = piecesOf(s);
    expect(sent.length).toBeGreaterThan(1);
    for (const t of sent) {
      expect(new TextEncoder().encode(t).length).toBeLessThanOrEqual(
        IMPORT_PIECE_BYTES,
      );
    }
    // Every host goes once, in file order.
    expect(sent.flatMap(hostsOf)).toEqual(hostsOf(BIG));
    const done = s.fake.toasts.filter((t) => t.variant === "info");
    expect(done).toHaveLength(1);
    expect(done[0]?.message).toBe(
      importedText(
        "big.json",
        { added: 1300, updated: 0, kept: 0, full: 0 },
        0,
        [],
      ),
    );
  });

  it("asks the backend for the state again once, after the last piece", async () => {
    const s = await menu([A]);
    const before = s.fake.argsOf("snapshot").length;
    await importing(s, new File([BIG], "big.json"), addAll);
    expect(s.fake.argsOf("snapshot").length).toBe(before + 1);
  });

  it("sums updated, kept and left out across the pieces", async () => {
    const s = await menu([A]);
    let call = 0;
    await importing(s, new File([BIG], "big.json"), (text) => {
      const n = hostsOf(text).length;
      call++;
      return {
        kind: "imported",
        hosts: n,
        merged:
          call === 1
            ? { added: 0, updated: n, kept: 0, full: 0 }
            : { added: 0, updated: 0, kept: n - 1, full: 1 },
        skipped: 0,
        notes: [],
      };
    });
    const sent = piecesOf(s);
    expect(sent.length).toBeGreaterThan(1);
    const first = hostsOf(sent[0] as string).length;
    expect(s.fake.toasts.at(-1)?.message).toBe(
      importedText(
        "big.json",
        {
          added: 0,
          updated: first,
          kept: 1300 - first - (sent.length - 1),
          full: sent.length - 1,
        },
        0,
        [],
      ),
    );
  });

  it("drops a Byte Order Mark before the pieces are cut", async () => {
    const s = await menu([A]);
    const f = new File(["x"], "bom.json");
    vi.spyOn(f, "text").mockResolvedValue(String.fromCharCode(0xfeff) + BIG);
    await importing(s, f, addAll);
    const sent = piecesOf(s);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.every((t) => t.startsWith("{"))).toBe(true);
  });

  it("checks the whole file first: a bad host in the last piece refuses it and nothing is sent", async () => {
    const s = await menu([A]);
    const bad = JSON.parse(BIG) as { hosts: Record<string, unknown>[] };
    bad.hosts[1299] = { ...bad.hosts[1299], evil: true };
    await importing(s, new File([JSON.stringify(bad)], "bad.json"), addAll);
    expect(s.fake.argsOf("importJson")).toEqual([]);
    expect(s.fake.toasts.at(-1)?.message).toBe(
      importRefused(
        "bad.json",
        'host 1300 (h1299.example.org): unknown field "evil"',
      ),
    );
  });

  it("a file of a newer schema reports what was skipped once, as one import would", async () => {
    const s = await menu([A]);
    const text = bigExport(1300, { schema: 3, surprise: 1 });
    await importing(s, new File([text], "newer.json"), addAll);
    expect(s.fake.toasts.at(-1)?.message).toBe(
      importedText(
        "newer.json",
        { added: 1300, updated: 0, kept: 0, full: 0 },
        1,
        ['unknown field "surprise"'],
      ),
    );
  });

  it("a piece that fails stops the import and says how many hosts went in before it", async () => {
    const s = await menu([A]);
    const before = s.fake.argsOf("snapshot").length;
    let call = 0;
    await importing(s, new File([BIG], "big.json"), (text) => {
      call++;
      if (call === 2) throw new Error("Payload too large");
      return addAll(text);
    });
    const sent = piecesOf(s);
    expect(sent).toHaveLength(2);
    const imported = hostsOf(sent[0] as string).length;
    expect(s.fake.toasts.at(-1)).toEqual({
      message: importStopped("big.json", imported, 1300, "Payload too large"),
      variant: "error",
    });
    // Rows were written, so the page is refreshed.
    expect(s.fake.argsOf("snapshot").length).toBe(before + 1);
  });

  it("a piece the backend refuses stops the import the same way", async () => {
    const s = await menu([A]);
    let call = 0;
    await importing(s, new File([BIG], "big.json"), (text) => {
      call++;
      return call === 2
        ? { kind: "refused", reason: "the file is empty" }
        : addAll(text);
    });
    const sent = piecesOf(s);
    expect(sent).toHaveLength(2);
    const imported = hostsOf(sent[0] as string).length;
    expect(s.fake.toasts.at(-1)?.message).toBe(
      importStopped("big.json", imported, 1300, "the file is empty"),
    );
  });

  it("names the project it started in on every piece, and stops with the hosts so far when the backend says another is open", async () => {
    const s = await menu([A]);
    let call = 0;
    await importing(s, new File([BIG], "big.json"), (text) => {
      call++;
      if (call === 2) {
        throw new Error("The open project changed; the import stopped.");
      }
      return addAll(text);
    });
    const args = s.fake.argsOf("importJson");
    expect(args.map((a) => a[1])).toEqual([PROJECT_A, PROJECT_A]);
    const imported = hostsOf(piecesOf(s)[0] as string).length;
    expect(s.fake.toasts.at(-1)).toEqual({
      message: importStopped(
        "big.json",
        imported,
        1300,
        "The open project changed; the import stopped.",
      ),
      variant: "error",
    });
  });

  it("a failure of the first piece says that none went in", async () => {
    const s = await menu([A]);
    await importing(s, new File([BIG], "big.json"), new Error("no project"));
    expect(s.fake.argsOf("importJson")).toHaveLength(1);
    expect(s.fake.toasts.at(-1)?.message).toBe(
      importStopped("big.json", 0, 1300, "no project"),
    );
  });
});

describe("Copy diagnostics, RadarTab", () => {
  it("the menu copies the backend's text as it is", async () => {
    const s = await menu([A]);
    s.fake.handlers.diagnostics = () =>
      "Hirdman Radar diagnostics\nPlugin: 0.3.0\n";
    await pick(s, "diagnostics");
    expect(written).toEqual(["Hirdman Radar diagnostics\nPlugin: 0.3.0\n"]);
    expect(s.fake.toasts.at(-1)?.message).toBe(DIAGNOSTICS_COPIED);
  });

  it("the text the backend builds has no host name, URL or Server URL", () => {
    const text = diagnostics({
      caidoVersion: "0.60.0",
      pluginVersion: "0.3.0",
      os: "Darwin 27.0.0",
      options: {
        ...DEFAULT_OPTIONS,
        serverUrl: "https://radar.example.org:8443/private/path",
      },
      privateProject: true,
      rows: 3,
      jobs: 1,
      orphanProjects: 0,
    });
    expect(text).toContain("Caido: 0.60.0");
    expect(text).toContain("Plugin: 0.3.0");
    expect(text).toContain("OS: Darwin 27.0.0");
    expect(text).toContain("Server URL: custom");
    expect(text).not.toMatch(/example\.org|8443|private\/path|https?:/);
  });

  it("a clipboard that is not there is told", async () => {
    const s = await menu([A]);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new Error("denied")),
      },
    });
    s.fake.handlers.diagnostics = () => "text";
    await pick(s, "diagnostics");
    expect(s.fake.toasts.at(-1)?.message).toContain("denied");
  });

  it("a right click on the version copies it too, and the tip says so", async () => {
    const fake = new FakeSdk();
    fake.handlers.diagnostics = () => "diag text";
    const radar = useRadarState(fake.sdk, () => NOW);
    await settle();
    const w = mount(FooterLine, {
      props: { radar },
      attachTo: document.body,
      global: { plugins },
    });
    await settle();
    const version = w.find("[data-version]");
    expect(version.attributes("title")).toBe(VERSION_TIP);
    expect(VERSION_TIP).toBe(
      "Plugin version. Right-click to copy diagnostics for a problem report.",
    );
    await version.trigger("contextmenu");
    await w.find("[data-copy-diagnostics]").trigger("click");
    await settle();
    expect(written).toEqual(["diag text"]);
    expect(w.find("[data-copy-diagnostics]").exists()).toBe(false);
  });
});

describe("what an export carries", () => {
  it("passes the file text through unchanged and names no setting", async () => {
    const s = await menu([A]);
    s.fake.handlers.exportFile = () => ({
      name: "hirdman-radar-example.com.json",
      text: '{"tool":"Hirdman Radar"}',
    });
    await pick(s, "json");
    expect(downloads[0]?.text).toBe('{"tool":"Hirdman Radar"}');
    // The page asks for hosts and a domain only; no setting or Server URL goes with the request.
    expect(JSON.stringify(s.fake.argsOf("exportFile"))).not.toMatch(
      /serverUrl|https?:/i,
    );
  });
});
