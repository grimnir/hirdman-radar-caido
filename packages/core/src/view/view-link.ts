/**
 * What a link in a view text does. The frontend maps each to a backend call; a link only does what its button elsewhere
 * does, with the same questions, and nothing is sent from the link itself.
 */
export const LINK_ACTIONS = [
  /** Show the domain's hosts with a login page and leaks. */
  "show-login-leaks",
  /** Check the most important hosts not checked yet, as the Rest panel's button does. */
  "check-top",
  /** Check all the hosts not checked yet. */
  "check-not-checked",
  /** Show the domain and tick Rescan; sends nothing. */
  "rescan-domain",
  /** Check the domain of a saved scan now. */
  "fresh-check",
  /** Open the plugin's settings page. */
  "open-settings",
  /** Ask the server again. */
  "try-again",
] as const;

export type LinkAction = (typeof LINK_ACTIONS)[number];

/** A link after a line of text. `domain` and `count` are the arguments of the action, when it takes them. */
export interface ViewLink {
  readonly label: string;
  readonly action: LinkAction;
  /** The hover text. */
  readonly tip?: string;
  readonly domain?: string;
  readonly count?: number;
}
