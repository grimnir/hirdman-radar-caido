import type { Limits } from "../api/meta";
import { count } from "../jobs/status-text";

/** The limits line under the results table; undefined when the server sets no hourly limit. */
export function limitsLine(l: Limits | undefined): string | undefined {
  if (l === undefined || l.hostsPerHour <= 0) return undefined;
  if (l.hostsLeft !== undefined) {
    return `Free limits: ${l.maxHosts} per check, ${l.hostsPerHour} per hour; ${l.hostsLeft} left now, +${perMinute(l.hostsPerHour)} a minute`;
  }
  return `Free limits: up to ${l.maxHosts} hosts per check and ${l.hostsPerHour} per hour from your address.`;
}

function hostsText(n: number): string {
  return n === 1 ? "1 host" : `${n} hosts`;
}

/** What a check of `hosts` may cost this hour; undefined unless the server says how many hosts are left. */
export function limitsEstimate(
  hosts: number,
  l: Limits | undefined,
): string | undefined {
  if (
    hosts <= 0 ||
    l === undefined ||
    l.hostsPerHour <= 0 ||
    l.hostsLeft === undefined
  ) {
    return undefined;
  }
  const left = l.hostsLeft;
  const n = hostsText(hosts);
  return hosts <= left
    ? `Estimate: up to ${n} of the ${left} left this hour.`
    : `Estimate: up to ${n}, but only ${left} are left this hour; the rest stay Not checked yet.`;
}

/** The question before a check of hosts whose last check is more than 7 days old. */
export function limitsAgain(hosts: number, l: Limits | undefined): string {
  return `Check ${hostsText(hosts)} again? Their last check is more than 7 days old.${limitsAllowance(hosts, l)}`;
}

/**
 * " Your address can check 120 more hosts this hour." and, when `hosts` is more, how long the rest takes; empty unless the
 * server says how many hosts are left.
 */
export function limitsAllowance(hosts: number, l: Limits | undefined): string {
  if (l === undefined || l.hostsPerHour <= 0 || l.hostsLeft === undefined) {
    return "";
  }
  const left = l.hostsLeft;
  const q = ` Your address can check ${count(left, "more host")} this hour`;
  if (hosts <= left) return `${q}.`;
  const hours = Math.ceil((hosts - left) / l.hostsPerHour);
  return `${q} and ${l.hostsPerHour} an hour after that, so this takes about ${hours} h; keep Caido open.`;
}

/** The hourly limit refills evenly: 5 a minute for 300, one decimal when it does not divide. */
function perMinute(perHour: number): string {
  return perHour % 60 === 0 ? String(perHour / 60) : (perHour / 60).toFixed(1);
}
