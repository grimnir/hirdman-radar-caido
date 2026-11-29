import { type HostResult, MAX_PRIORITY } from "./host-result";
import { isRemoteAccess } from "./login-page";

/** A breach date that is missing or not YYYY, YYYY-MM or YYYY-MM-DD. */
export const BREACH_UNKNOWN = Number.NEGATIVE_INFINITY;
/** A breach this recent adds a point. */
export const RECENT_MONTHS = 12;
const P1 = 7;
const P2 = 4;
const BANDS = ["P1", "P2", "P3", "P4"] as const;

export type AttackBand = (typeof BANDS)[number];

/**
 * Login page 3 (VPN, sign-on, remote access or federated sign-in), 2 (other known product or HTTP auth) or 1 (password
 * form); Infostealer 3; Work 2; Host logins 1; a recent breach 1; the server's top priority 2.
 */
export function attackPoints(r: HostResult, recentBreach: boolean): number {
  let p = 0;
  const login = r.login;
  if (login !== undefined) {
    switch (login.kind) {
      case "FEDERATED":
        p += 3;
        break;
      case "KNOWN_PATH":
        // Any other known product is worth less.
        p += isRemoteAccess(login) ? 3 : 2;
        break;
      case "HTTP_AUTH":
        p += 2;
        break;
      case "PASSWORD_FORM":
        p += 1;
        break;
    }
  }
  p += r.stealer > 0 ? 3 : 0;
  p += r.work > 0 ? 2 : 0;
  p += r.personal > 0 ? 1 : 0;
  p += recentBreach ? 1 : 0;
  return topPriority(r) ? p + 2 : p;
}

/** 0 for P1 (7 points and more), 1 for P2 (from 4), 2 for P3 (from 1), 3 for P4: the smaller, the earlier. */
export function attackRank(points: number): number {
  return points >= P1 ? 0 : points >= P2 ? 1 : points > 0 ? 2 : 3;
}

export function attackBand(points: number): AttackBand {
  return BANDS[attackRank(points)]!;
}

/** The reasons behind the score, in the order of the weights; empty when there are none. */
export function attackReasons(r: HostResult, recentBreach: boolean): string {
  const out: string[] = [];
  const login = r.login;
  if (login !== undefined) {
    switch (login.kind) {
      case "KNOWN_PATH":
      case "FEDERATED":
        out.push(`login page seen: ${login.label}`);
        break;
      case "HTTP_AUTH":
        out.push(`HTTP auth seen: ${login.label}`);
        break;
      case "PASSWORD_FORM":
        out.push("password form seen");
        break;
    }
  }
  if (r.stealer > 0) {
    out.push(
      `${r.stealer}${r.stealer === 1 ? " infostealer record" : " infostealer records"}`,
    );
  }
  if (r.work > 0) {
    out.push(
      `${r.work}${r.work === 1 ? " work email record" : " work email records"}`,
    );
  }
  if (r.personal > 0) {
    out.push(
      `${r.personal}${r.personal === 1 ? " host login record" : " host login records"}`,
    );
  }
  if (recentBreach) out.push(`breach in the last ${RECENT_MONTHS} months`);
  if (topPriority(r)) out.push("remote access host");
  return out.join(", ");
}

/** The server's top priority: a remote access host. */
export function topPriority(r: HostResult): boolean {
  return r.priority !== undefined && r.priority === MAX_PRIORITY;
}

function digits(s: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    const c = s.charAt(i);
    if (c < "0" || c > "9") return false;
  }
  return true;
}

const DAY_MS = 86_400_000;

/** The epoch day of a date, or undefined when it does not exist (month 13, February 30). */
function epochDay(
  year: number,
  month: number,
  day: number,
): number | undefined {
  if (month < 1 || month > 12 || day < 1) return undefined;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return undefined;
  }
  return d.getTime() / DAY_MS;
}

function lastDayOfMonth(year: number, month: number): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month, 0);
  return d.getUTCDate();
}

/** The last day a breach date may mean (a year means its December 31), as an epoch day, or BREACH_UNKNOWN. */
export function breachDay(date: string | undefined): number {
  if (date === undefined) return BREACH_UNKNOWN;
  const n = date.length;
  if (
    (n !== 4 && n !== 7 && n !== 10) ||
    !digits(date, 0, 4) ||
    (n > 4 && (date.charAt(4) !== "-" || !digits(date, 5, 7))) ||
    (n > 7 && (date.charAt(7) !== "-" || !digits(date, 8, 10)))
  ) {
    return BREACH_UNKNOWN;
  }
  const year = Number(date.slice(0, 4));
  if (n === 4) return epochDay(year, 12, 31) ?? BREACH_UNKNOWN;
  const month = Number(date.slice(5, 7));
  if (month < 1 || month > 12) return BREACH_UNKNOWN;
  const day = n === 7 ? lastDayOfMonth(year, month) : Number(date.slice(8, 10));
  return epochDay(year, month, day) ?? BREACH_UNKNOWN;
}

/**
 * The epoch day `months` before the UTC day of `todayMs`, the day clamped to the month's length as Java's minusMonths
 * does: a breach on that day or later is recent.
 */
export function cutoffDay(todayMs: number, months: number): number {
  const t = new Date(todayMs);
  const total = t.getUTCFullYear() * 12 + t.getUTCMonth() - months;
  const year = Math.floor(total / 12);
  const month = (((total % 12) + 12) % 12) + 1;
  const day = Math.min(t.getUTCDate(), lastDayOfMonth(year, month));
  return epochDay(year, month, day) ?? BREACH_UNKNOWN;
}

export function isRecentBreach(day: number, cutoff: number): boolean {
  return day !== BREACH_UNKNOWN && day >= cutoff;
}
