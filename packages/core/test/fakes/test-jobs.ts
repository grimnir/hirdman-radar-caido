import {
  type Clock,
  Job,
  type JobKind,
  type JobState,
  realClock,
} from "../../src/index";

/** Jobs in a given state for UI and runner tests, outside any queue. */
export function testJob(
  kind: JobKind,
  domain: string | undefined,
  hosts: readonly string[],
  state: JobState,
  status: string,
  projectId = "p1",
): Job {
  const j = new Job({
    kind,
    projectId,
    domain,
    hosts,
    rescan: false,
    recheck: false,
    onChange: () => undefined,
  });
  j.update(state, status);
  return j;
}

/** A re-check of hosts that failed, as the queue makes one after a run. */
export function recheck(
  hosts: readonly string[],
  projectId = "p1",
  clock: Clock = realClock,
  onChange: (j: Job) => void = () => undefined,
): Job {
  return new Job(
    {
      kind: "CHECK_HOSTS",
      projectId,
      domain: undefined,
      hosts,
      rescan: false,
      recheck: true,
      onChange,
    },
    clock,
  );
}
