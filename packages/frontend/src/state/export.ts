import { filterRows, IMPORT_MAX_CHARS, parseQuery, startHereOrder } from "core";
import type { ExportKind } from "shared";

import type { Radar } from "./radar-state";

import { saveText } from "@/caido/downloads";
import {
  DIAGNOSTICS_COPIED,
  EXPORT_FAILED,
  importedText,
  importRefused,
  importUnreadable,
  savedLine,
} from "@/texts";

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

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

/** Port of ExportActions.read: the file is read whole, a BOM dropped, and the backend checks and merges it. */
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
  let result;
  try {
    result = await radar.sdk.backend.importJson(text);
  } catch (e) {
    toast(`${file.name} could not be imported: ${messageOf(e)}`, "error");
    return;
  }
  if (result.kind === "refused") {
    toast(importRefused(file.name, result.reason), "error");
    return;
  }
  toast(
    importedText(file.name, result.merged, result.skipped, result.notes),
    "info",
  );
  await radar.reload();
}

/** Opens the browser's file chooser; the chosen file is imported. Nothing happens when none is chosen. */
export function pickAndImport(radar: Radar): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.style.display = "none";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.remove();
    if (file !== undefined) void importFile(radar, file);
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
