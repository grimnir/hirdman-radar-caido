/** Caido's wrapper around what a backend function threw. */
const RPC_WRAPPER = /^RPC function '[^']*' threw an error: /;
/** The stack location Caido appends: one or more " at fn (plugin:line:col)" at the very end. */
const STACK_LOCATION =
  /(?:(?:^|\s+)at (?:[^\n(]+? \((?:plugin:\d+:\d+|native)\)|plugin:\d+:\d+))+\s*$/;

/**
 * The text of an error to show the user. An error from a backend call comes back in Caido's wrapper and with a stack
 * location; only the plugin's own sentence is kept. Anything else is left as it is.
 */
export function messageOf(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (!RPC_WRAPPER.test(text)) return text;
  const own = text.replace(RPC_WRAPPER, "").replace(STACK_LOCATION, "");
  return own === "" ? text : own;
}
