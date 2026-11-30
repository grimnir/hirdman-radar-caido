import { baseDomain } from "core";

import type { FrontendSDK } from "@/types";

/** The name of the hosts file: the domain the hosts belong to, or the first host's registrable domain. */
export function hostsFileName(
  hosts: readonly string[],
  domain?: string,
): string {
  const first = hosts[0];
  const name = domain ?? (first === undefined ? "all" : baseDomain(first));
  return `hirdman-radar-hosts-${name}.txt`;
}

/**
 * Replaces Burp's Intruder payload sets: the host names, one per line, in a text file in Caido's Files, where Automate
 * takes it as a payload list. Nothing is sent, so this works in a Private project too.
 */
export async function sendHostsToFiles(
  sdk: FrontendSDK,
  hosts: readonly string[],
  domain?: string,
): Promise<void> {
  const text = hosts.join("\n");
  await sdk.files.create(
    new File([text], hostsFileName(hosts, domain), { type: "text/plain" }),
  );
}
