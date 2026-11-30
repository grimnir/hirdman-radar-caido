/**
 * A log for a note that would come back on every request while its cause lasts: the first note of each kind goes to
 * `log`, later notes of that kind are dropped. Port of the once-only warnings around Java's BurpTransport; the timed
 * repeat of Java's RepeatedFailure lives in the save scheduler, which has a clock and knows when saving works again.
 */
export function repeatedFailureLog(
  log: (s: string) => void,
): (key: string, text: string) => void {
  const logged = new Set<string>();
  return (key, text) => {
    if (logged.has(key)) return;
    logged.add(key);
    log(text);
  };
}
