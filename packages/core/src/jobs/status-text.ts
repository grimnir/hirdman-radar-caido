/**
 * Every status line of the Jobs list. Times of day come from a `formatTime` the caller gives, for the user's zone.
 * Differs from Burp on purpose because the Burp text would be false in Caido:
 * - cannotReach: names the certificate check only with Direct connection on; the default send transport has none.
 */

export const SAVED_SCAN =
  ". Not rescanned: the domain was scanned less than an hour ago, so that scan is shown.";
/** Tail of a done status for a repeat leak check of a domain. */
export const REPEAT =
  ". Only new subdomains and failed checks were sent. Tick Rescan to scan again.";
export const HOURLY_CUT =
  ". Hourly limit reached: the rest are listed as Not checked yet.";
/** How far back the plugin asks for a saved scan; the server's own default. */
export const SAVED_MAX_AGE = "7d";
/** Where Caido lists the plugin's settings; texts that send the user there get an "Open settings" link. */
export const SETTINGS_PATH = "Hirdman Radar > Settings";

/** Hours and minutes of a moment, as "HH:mm", in the user's time zone. */
export type FormatTime = (ms: number) => string;

export function waiting(): string {
  return "Waiting in plugin queue";
}

/** A job waiting for the one its worker runs. */
export function waitingFor(job: string): string {
  return `Waiting for ${job}`;
}

/** A re-check waiting for its delay. */
export function recheckAt(atMs: number, formatTime: FormatTime): string {
  return `Retry at ${formatTime(atMs)}`;
}

export function serverQueue(position: number, etaSec: number): string {
  return `Server queue: #${position}, about ${spanSeconds(etaSec)}`;
}

export function lookingForSaved(): string {
  return "Looking for a saved scan";
}

/** Done status of a saved scan shown without checking anything; `atMs` is when the scan finished, if known. */
export function savedScan(
  atMs: number | undefined,
  hostCount: number,
  withLeaks: number,
  newerKept: number,
): string {
  const from =
    atMs === undefined
      ? "Saved scan"
      : `Saved scan from ${new Date(atMs).toISOString().slice(0, 10)}`;
  const newer =
    newerKept > 0
      ? `. ${hosts(newerKept)} checked more recently ${newerKept === 1 ? "was" : "were"} left as ${newerKept === 1 ? "it was" : "they were"}`
      : "";
  return `${from}, nothing was checked now. ${summary(hostCount, withLeaks, 0, 0)}${newer}.`;
}

/** Done status when the server has no saved scan of the domain: nothing was checked, and a check is one click away. */
export function noSavedScan(domain: string): string {
  return `No saved scan of ${domain} in the last 7 days. Nothing was checked.`;
}

/** Whether a done status is `noSavedScan`. */
export function isNoSavedScan(status: string): boolean {
  return status.startsWith("No saved scan of ");
}

export function finding(): string {
  return "Finding subdomains";
}

/** Time left is the unchecked hosts at the server's check rate, rounded up. */
export function checking(
  checked: number,
  total: number,
  hostsPerSec: number,
): string {
  const s = `Checking ${checked} of ${total}`;
  if (checked >= total || hostsPerSec <= 0) return s;
  return `${s}, about ${spanSeconds(Math.ceil((total - checked) / hostsPerSec))} left`;
}

export function done(
  hostCount: number,
  withLeaks: number,
  failed: number,
  savedScanShown: boolean,
): string {
  return `Done: ${summary(hostCount, withLeaks, 0, failed)}${savedScanShown ? SAVED_SCAN : ""}`;
}

/** A scan the server stopped at the hourly limit: its unchecked hosts are not failures. */
export function doneAtHourlyLimit(
  hostCount: number,
  withLeaks: number,
  notCheckedYet: number,
  failed: number,
  savedScanShown: boolean,
): string {
  return `Done: ${summary(hostCount, withLeaks, notCheckedYet, failed)}${savedScanShown ? SAVED_SCAN : ""}`;
}

/** "120 hosts, 9 with leaks, 40 not checked yet, 3 failed"; zero parts after the leaks are left out. */
export function summary(
  hostCount: number,
  withLeaks: number,
  notCheckedYet: number,
  failed: number,
): string {
  return `${count(hostCount, "host")}, ${withLeaks} with leaks${
    notCheckedYet > 0 ? `, ${notCheckedYet} not checked yet` : ""
  }${failed > 0 ? `, ${failed} failed` : ""}`;
}

export function namesSettings(text: string): boolean {
  return text.includes(SETTINGS_PATH);
}

/**
 * No answer from the server: network or proxy. Caido exception to Burp's text, which always sent the user to "Verify
 * TLS": the certificate sentence is true only with Direct connection on (`directTls`); the send transport otherwise has
 * no certificate check to turn off.
 */
export function cannotReach(host: string, directTls = false): string {
  const base = `Cannot reach ${host}. The plugin needs internet access, directly or through Caido's upstream proxy.`;
  return directTls
    ? `${base} Behind a proxy that re-signs HTTPS, turn off Direct connection with certificate check in ${SETTINGS_PATH}.`
    : base;
}

/** What a domain scan that hit the server's subdomain limit checked; `listed`: the rest are in the table. */
export function largePerimeter(
  checked: number,
  discovered: number,
  listed: boolean,
): string {
  return `the ${checked} most important of ${discovered} subdomains were checked${
    listed ? "; the rest are listed as Not checked yet." : "."
  }`;
}

/** Tail of a done status: hosts a plain check left out because they were checked in the last 24 h. */
export function skipped(n: number): string {
  if (n === 0) return "";
  return `. ${hosts(n)} checked in the last 24 h ${n === 1 ? "was" : "were"} skipped.`;
}

/** Status of a host check that sent nothing because every host was checked in the last 24 h. */
export function allFresh(n: number): string {
  return n === 1
    ? "Nothing sent: the host was checked in the last 24 h. Use Check again to check it anyway."
    : `Nothing sent: all ${hosts(n)} were checked in the last 24 h. Use Check again to check them anyway.`;
}

/** Status of a repeat leak check of a domain that found nothing to send. */
export function nothingNew(domain: string): string {
  return (
    `Nothing new for ${domain}: no new subdomains, and every host was checked in the last 24 h.` +
    " Tick Rescan to scan again."
  );
}

export function doneFound(hostCount: number): string {
  return `Done: ${hosts(hostCount)}`;
}

export function retrying(
  reason: string,
  afterMs: number,
  attempt: number,
  maxAttempts: number,
): string {
  return `${reason}. Retrying in ${span(afterMs)}, attempt ${attempt} of ${maxAttempts}.`;
}

export function rateLimited(afterMs: number): string {
  return `Rate limited by the server. Waiting ${span(afterMs)}.`;
}

/** The moment, not the time left: the line is set once and stays right however long the job waits. */
export function hourlyLimit(atMs: number, formatTime: FormatTime): string {
  return `Hourly limit reached. Continues at ${formatTime(atMs)}.`;
}

export function busy(afterMs: number): string {
  return `Busy with other jobs from your address. Waiting ${span(afterMs)}.`;
}

/** HTTP 401: the server takes no keyless checks at the moment. */
export function notTakingChecks(): string {
  return "The radar server is not taking checks right now. Try again later.";
}

export function failed(reason: string | undefined): string {
  return `Failed: ${reason}`;
}

export function cancelled(): string {
  return "Cancelled";
}

export function hosts(n: number): string {
  return count(n, "host");
}

export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function span(ms: number): string {
  return spanSeconds(Math.ceil(ms / 1000));
}

/** Seconds under two minutes, whole minutes rounded up from there. */
function spanSeconds(seconds: number): string {
  return seconds < 120 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`;
}
