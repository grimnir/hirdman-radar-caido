import {
  filterRows,
  IMPORT_MAX_CHARS,
  importJson,
  ImportRefused,
  parseQuery,
  startHereOrder,
} from "core";
import type { ExportKind, ImportResult } from "shared";

import { messageOf } from "./errors";
import { type Radar, withoutProject } from "./radar-state";

import { saveText } from "@/caido/downloads";
import {
  DIAGNOSTICS_COPIED,
  EXPORT_FAILED,
  importedText,
  importRefused,
  importStopped,
  importUnreadable,
  NO_PROJECT_HINT,
  savedLine,
} from "@/texts";

/**
 * The hosts the table shows for the domain on screen and its filter and search, as Burp's export takes "the rows shown".
 * Empty in the overview of all domains, which has no host rows.
 */
function shownHosts(radar: Radar): string[] {
  const s = radar.state;
  if (s.domain === undefined) return [];
  const rows = [...s.rows.values()].filter((v) => v.result.domain === s.domain);
  const scopeSet = s.project.scopeId !== undefined;
  return startHereOrder(
    filterRows(rows, s.show, parseQuery(s.search), scopeSet),
    scopeSet,
  ).map((v) => v.host);
}

/** The date of the page's clock, as YYYY-MM-DD in UTC. */
function dateOf(radar: Radar): string {
  return new Date(radar.now()).toISOString().slice(0, 10);
}

/** `hirdman-radar-example.com.json` becomes `hirdman-radar-example.com-2026-11-30.json`. */
function dated(radar: Radar, name: string): string {
  const date = dateOf(radar);
  const dot = name.lastIndexOf(".");
  return dot <= 0
    ? `${name}-${date}`
    : `${name.slice(0, dot)}-${date}${name.slice(dot)}`;
}

/** Asks the backend for a file of the Export menu; a refusal is told in a toast and gives undefined. */
async function fileOf(
  radar: Radar,
  kind: ExportKind,
  hosts: string[],
  domain: string | undefined,
): Promise<{ name: string; text: string } | undefined> {
  try {
    // A missing last argument is left out: an undefined one would reach the backend as null.
    return domain === undefined
      ? await radar.sdk.backend.exportFile(kind, hosts)
      : await radar.sdk.backend.exportFile(kind, hosts, domain);
  } catch (e) {
    radar.sdk.window.showToast(
      `The export could not be made: ${messageOf(e)}`,
      { variant: "error" },
    );
    return undefined;
  }
}

/** Saves one file and says where it went; a save that fails both ways says so with Burp's text. */
async function save(
  radar: Radar,
  name: string,
  text: string,
): Promise<boolean> {
  try {
    const route = await saveText(radar.sdk, name, text);
    radar.sdk.window.showToast(savedLine(name, route), { variant: "info" });
    return true;
  } catch {
    radar.sdk.window.showToast(EXPORT_FAILED, { variant: "error" });
    return false;
  }
}

/**
 * JSON, CSV or JSON Lines of the rows shown, or the Markdown summary of the whole domain on screen (every domain in the
 * overview). The summary takes no hosts: an empty list stands in, as the backend reads the domain's own rows.
 */
export async function exportKind(
  radar: Radar,
  kind: ExportKind,
): Promise<void> {
  const summary = kind === "summary";
  const file = await fileOf(
    radar,
    kind,
    summary ? [] : shownHosts(radar),
    radar.state.domain,
  );
  if (file !== undefined) await save(radar, dated(radar, file.name), file.text);
}

/** The three target lists of the rows shown, saved one by one: hosts.txt, urls.txt and login-pages.txt. */
export async function exportTargets(radar: Radar): Promise<void> {
  const hosts = shownHosts(radar);
  for (const kind of ["hosts", "urls", "login-pages"] as const) {
    const file = await fileOf(radar, kind, hosts, radar.state.domain);
    if (file === undefined || !(await save(radar, file.name, file.text)))
      return;
  }
}

/**
 * The most a piece of an import may hold, in bytes of JSON text. Caido refuses a call from the page to the backend of about
 * 1.9 MB or more ("Payload too large"), so a bigger file goes in pieces well under that.
 */
export const IMPORT_PIECE_BYTES = 1_000_000;

/** An upper bound of the UTF-8 bytes of `s`: a UTF-16 unit takes at most 3 bytes, a surrogate pair 4. */
function bytesOf(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x7f) n += 2;
  return n;
}

/**
 * A file that is already known to be a valid export, cut into exports with the same head (tool, schema, domain, card and
 * the rest) and a run of its hosts each. A piece is at most IMPORT_PIECE_BYTES, unless one host is bigger alone.
 */
function piecesOf(text: string): string[] {
  const root = JSON.parse(text) as Record<string, unknown>;
  const head = bytesOf(JSON.stringify({ ...root, hosts: [] }));
  const pieces: string[] = [];
  let run: unknown[] = [];
  let size = head;
  const flush = (): void => {
    pieces.push(JSON.stringify({ ...root, hosts: run }));
    run = [];
    size = head;
  };
  for (const host of root.hosts as unknown[]) {
    const n = bytesOf(JSON.stringify(host)) + 1;
    if (run.length > 0 && size + n > IMPORT_PIECE_BYTES) flush();
    run.push(host);
    size += n;
  }
  if (run.length > 0 || pieces.length === 0) flush();
  return pieces;
}

type Imported = Extract<ImportResult, { kind: "imported" }>;

/**
 * Sends a big file to the backend in pieces, one call each, after the whole file was checked here. The result is the one
 * of a single import, as every host is in one piece only and the counts add up. When a piece fails, the answer says how
 * many hosts went in before it. Every piece names the project the import started in, so the backend refuses the
 * rest when another project opens meanwhile.
 */
async function importInPieces(
  radar: Radar,
  text: string,
  total: number,
): Promise<{ done: Imported } | { stopped: number; why: string }> {
  const sum = { added: 0, updated: 0, kept: 0, full: 0 };
  let hosts = 0;
  const project = radar.state.project.projectId;
  for (const piece of piecesOf(text)) {
    let r: ImportResult;
    try {
      r = await radar.sdk.backend.importJson(piece, project);
    } catch (e) {
      return { stopped: hosts, why: messageOf(e) };
    }
    if (r.kind === "refused") return { stopped: hosts, why: r.reason };
    hosts += r.hosts;
    sum.added += r.merged.added;
    sum.updated += r.merged.updated;
    sum.kept += r.merged.kept;
    sum.full += r.merged.full;
  }
  return {
    done: {
      kind: "imported",
      hosts: total,
      merged: sum,
      skipped: 0,
      notes: [],
    },
  };
}

/**
 * Port of ExportActions.read: the file is read whole, a BOM dropped, and the backend checks and merges it. A file above
 * IMPORT_PIECE_BYTES is checked here as a whole first and then sent in pieces, as Caido takes no bigger call.
 */
async function importFile(radar: Radar, file: File): Promise<void> {
  const toast = (text: string, variant: "info" | "error"): void => {
    radar.sdk.window.showToast(text, { variant, duration: 15_000 });
  };
  if (file.size > IMPORT_MAX_CHARS) {
    toast(importRefused(file.name, "the file is too large"), "error");
    return;
  }
  let text: string;
  try {
    text = await file.text();
    // A Byte Order Mark (U+FEFF) is dropped: the backend reads JSON, which does not allow one.
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  } catch {
    toast(importUnreadable(file.name), "error");
    return;
  }
  let result: ImportResult;
  let skipped = 0;
  let notes: readonly string[] = [];
  if (bytesOf(text) <= IMPORT_PIECE_BYTES) {
    try {
      result = await radar.sdk.backend.importJson(text);
    } catch (e) {
      toast(`${file.name} could not be imported: ${messageOf(e)}`, "error");
      return;
    }
    skipped = result.kind === "imported" ? result.skipped : 0;
    notes = result.kind === "imported" ? result.notes : [];
  } else {
    let read;
    try {
      read = importJson(text, radar.now());
    } catch (e) {
      if (!(e instanceof ImportRefused)) throw e;
      toast(importRefused(file.name, e.message), "error");
      return;
    }
    const sent = await importInPieces(radar, text, read.rows.length);
    if ("stopped" in sent) {
      toast(
        importStopped(file.name, sent.stopped, read.rows.length, sent.why),
        "error",
      );
      // The hosts of the earlier pieces are in the project.
      if (sent.stopped > 0) await radar.reload();
      return;
    }
    result = sent.done;
    // What a newer file had that this version skipped is counted over the whole file, not by piece.
    skipped = read.skipped;
    notes = read.notes;
  }
  if (result.kind === "refused") {
    toast(importRefused(file.name, result.reason), "error");
    return;
  }
  toast(importedText(file.name, result.merged, skipped, notes), "info");
  await radar.reload();
}

/** Opens the browser's file chooser; the chosen file is imported. Nothing happens when none is chosen. */
export function pickAndImport(radar: Radar): void {
  if (withoutProject(radar.state)) {
    radar.sdk.window.showToast(NO_PROJECT_HINT, { variant: "warning" });
    return;
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.style.display = "none";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.remove();
    if (file !== undefined) void importFile(radar, file);
  });
  // A chooser that is closed without a file only says "cancel": the input goes then too.
  input.addEventListener("cancel", () => {
    input.remove();
  });
  document.body.append(input);
  input.click();
}

/** The diagnostics block of the backend, copied as it is: it holds versions, the OS and counts, never a host or URL. */
export async function copyDiagnostics(radar: Radar): Promise<void> {
  let text: string;
  try {
    text = await radar.sdk.backend.diagnostics();
  } catch (e) {
    radar.sdk.window.showToast(
      `The diagnostics could not be made: ${messageOf(e)}`,
      { variant: "error" },
    );
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    radar.sdk.window.showToast(DIAGNOSTICS_COPIED, { variant: "info" });
  } catch (e) {
    radar.sdk.window.showToast(
      `The clipboard is not available: ${messageOf(e)}`,
      { variant: "error" },
    );
  }
}
