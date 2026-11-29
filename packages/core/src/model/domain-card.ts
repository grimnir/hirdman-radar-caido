import type { DbStats, Done, SubdomainLimit } from "../api/events";

/** The longest risk word kept: the server uses one short word. */
const MAX_RISK = 20;

/**
 * What the last domain scan said about the domain as a whole: emails and URLs in breached databases and the risk word,
 * and how many subdomains were found and checked. Every part is optional: a server that sends less gives a shorter card.
 */
export interface DomainCard {
  readonly emails: number | undefined;
  readonly urls: number | undefined;
  readonly risk: string | undefined;
  readonly found: number | undefined;
  readonly checked: number | undefined;
}

export interface DomainCardInput {
  readonly emails?: number | undefined;
  readonly urls?: number | undefined;
  readonly risk?: string | undefined;
  readonly found?: number | undefined;
  readonly checked?: number | undefined;
}

function atLeastZero(n: number | undefined): number | undefined {
  return n === undefined ? undefined : Math.max(0, n);
}

/** A card with odd numbers held to sense: counts at 0 or more, a short risk word, found never below checked. */
export function domainCard(i: DomainCardInput): DomainCard {
  const word = i.risk?.trim();
  const checked = atLeastZero(i.checked);
  let found = atLeastZero(i.found);
  if (found !== undefined && checked !== undefined && found < checked) {
    found = checked;
  }
  return {
    emails: atLeastZero(i.emails),
    urls: atLeastZero(i.urls),
    risk:
      word === undefined || word === "" ? undefined : word.slice(0, MAX_RISK),
    found,
    checked,
  };
}

/**
 * The card of a scan from its events: `db` is db_stats, `done` the done event and `limit` the subdomain_limit event,
 * each undefined when the server did not send it.
 */
export function domainCardOf(
  db: DbStats | undefined,
  done: Done | undefined,
  limit: SubdomainLimit | undefined,
): DomainCard {
  let total: number | undefined;
  if (done !== undefined && done.totalSubdomains > 0) {
    total = done.totalSubdomains;
  } else if (limit !== undefined) {
    total = limit.count;
  }
  // The server counts hosts whose account check could not run in the total; they are not checked.
  const checked =
    total === undefined
      ? undefined
      : Math.max(
          0,
          total - (done === undefined ? 0 : Math.max(0, done.uncheckedHosts)),
        );
  const found = limit !== undefined ? limit.discovered : total;
  return domainCard({
    emails: db?.emailCount,
    urls: db?.urlCount,
    risk: db?.risk,
    found,
    checked,
  });
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export function domainCardIsEmpty(c: DomainCard): boolean {
  return (
    c.emails === undefined &&
    c.urls === undefined &&
    c.risk === undefined &&
    c.found === undefined &&
    c.checked === undefined
  );
}

export function domainCardsEqual(a: DomainCard, b: DomainCard): boolean {
  return (
    a.emails === b.emails &&
    a.urls === b.urls &&
    a.risk === b.risk &&
    a.found === b.found &&
    a.checked === b.checked
  );
}

/**
 * "example.com: 120 emails and 45 URLs in breached databases, risk High. 612 subdomains found, 400 checked."; parts the
 * server did not send are left out, and an empty card gives "".
 */
export function domainCardLine(c: DomainCard, domain: string): string {
  const parts: string[] = [];
  let counts: string | undefined;
  if (c.emails !== undefined && c.urls !== undefined) {
    counts = `${count(c.emails, "email")} and ${count(c.urls, "URL")}`;
  } else if (c.emails !== undefined) {
    counts = count(c.emails, "email");
  } else if (c.urls !== undefined) {
    counts = count(c.urls, "URL");
  }
  const level =
    c.risk === undefined
      ? undefined
      : `risk ${c.risk.slice(0, 1).toUpperCase()}${c.risk.slice(1)}`;
  if (counts !== undefined) {
    parts.push(
      `${counts} in breached databases${level === undefined ? "" : `, ${level}`}.`,
    );
  } else if (level !== undefined) {
    parts.push(`Breached databases: ${level}.`);
  }
  if (c.found !== undefined && c.checked !== undefined) {
    parts.push(`${count(c.found, "subdomain")} found, ${c.checked} checked.`);
  } else if (c.found !== undefined) {
    parts.push(`${count(c.found, "subdomain")} found.`);
  } else if (c.checked !== undefined) {
    parts.push(`${count(c.checked, "subdomain")} checked.`);
  }
  return parts.length === 0 ? "" : `${domain}: ${parts.join(" ")}`;
}
