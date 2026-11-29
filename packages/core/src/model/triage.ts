/** The review statuses of a host. */
export const TRIAGE_STATUSES = [
  "NEW",
  "IN_PROGRESS",
  "DONE",
  "IGNORED",
  "REPORTED",
] as const;

export type TriageStatus = (typeof TRIAGE_STATUSES)[number];

const LABELS: Record<TriageStatus, string> = {
  NEW: "New",
  IN_PROGRESS: "In progress",
  DONE: "Done",
  IGNORED: "Ignored",
  REPORTED: "Reported",
};

export function triageStatusLabel(s: TriageStatus): string {
  return LABELS[s];
}

/** The lower-case word of the JSON export. */
export function triageStatusCode(s: TriageStatus): string {
  return s.toLowerCase();
}

/** The status saved under `name`; anything else, from a later plugin or a damaged file, is New. */
export function parseTriageStatus(name: string | undefined): TriageStatus {
  return TRIAGE_STATUSES.find((s) => s === name) ?? "NEW";
}

/** The status of an export's lower-case code, or undefined when it is none. */
export function triageStatusByCode(
  code: string | undefined,
): TriageStatus | undefined {
  return TRIAGE_STATUSES.find((s) => triageStatusCode(s) === code);
}

/**
 * The reviewer's own status and note for a host, kept with the row in the project. It never leaves the plugin: no
 * server call, no finding or request note carries it.
 */
export interface Triage {
  readonly status: TriageStatus;
  readonly note: string;
}

/** The longest note kept. */
export const MAX_NOTE = 500;

function isHighSurrogate(c: string): boolean {
  const code = c.charCodeAt(0);
  return code >= 0xd800 && code <= 0xdbff;
}

/** Line ends become one line feed, other control characters go, the ends are trimmed and the note is cut at the limit. */
function tidy(text: string): string {
  const s = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let b = "";
  for (const c of s) {
    if (c >= " " || c === "\n" || c === "\t") b += c;
  }
  const out = b.trim();
  if (out.length <= MAX_NOTE) return out;
  const end = isHighSurrogate(out.charAt(MAX_NOTE - 1))
    ? MAX_NOTE - 1
    : MAX_NOTE;
  return out.slice(0, end).trimEnd();
}

export function triage(status: TriageStatus, note: string): Triage {
  return { status, note: tidy(note) };
}

/** A host nobody has looked at: New, no note. */
export const TRIAGE_NONE: Triage = triage("NEW", "");

/** New with no note: such a row writes nothing to the project. */
export function isDefaultTriage(t: Triage): boolean {
  return t.status === "NEW" && t.note === "";
}
