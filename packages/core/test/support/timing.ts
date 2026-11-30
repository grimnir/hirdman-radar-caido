import { performance } from "node:perf_hooks";

/** The median of the milliseconds each of `runs` calls of `fn` took. */
export function medianMs(runs: number, fn: (run: number) => void): number {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    fn(i);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)] ?? Infinity;
}

let sink = 0;

/** The median time of one plain pass over the bytes: the machine's own speed, to compare a scan with. */
export function byteLoopMs(bytes: Uint8Array): number {
  const ms = medianMs(30, () => {
    let sum = 0;
    for (let i = 0; i < bytes.length; i++) sum += bytes[i] ?? 0;
    sink += sum;
  });
  // Keeps the loop from being optimised away.
  if (sink < 0) throw new Error("unreachable");
  return Math.max(ms, 0.01);
}
