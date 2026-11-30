import { domainInput, isPublic } from "../model/host-names";

/** Under the domain field when the text is no domain name. */
export const NOT_A_DOMAIN =
  "Enter a domain name like example.com. IP addresses cannot be checked.";

/** Under the domain field in a Private project: a job would fail at once, so nothing is queued. */
export const PRIVATE_HINT =
  'This project is private: nothing is sent to the radar server. Untick "Private project" at the bottom of this page ' +
  "to check a domain.";

/** Under the domain field for a name the server cannot reach. */
export function internalName(name: string): string {
  return `${name} is an internal name; the server cannot check it.`;
}

/** What the domain field's text asks for: the domain to queue, or why nothing is queued ("" for an empty field). */
export type DomainAsk =
  | { readonly kind: "domain"; readonly domain: string }
  | { readonly kind: "problem"; readonly text: string };

/**
 * Port of Java RadarTab.inputProblem with the domain it checks: a pasted URL gives its host; no domain name, an
 * internal name and a Private project each say why nothing is queued, in that order.
 */
export function domainAsk(raw: string, privateProject: boolean): DomainAsk {
  const text = raw.trim();
  const d = domainInput(text);
  if (d === undefined) {
    return { kind: "problem", text: text === "" ? "" : NOT_A_DOMAIN };
  }
  if (!isPublic(d)) return { kind: "problem", text: internalName(d) };
  if (privateProject) return { kind: "problem", text: PRIVATE_HINT };
  return { kind: "domain", domain: d };
}
