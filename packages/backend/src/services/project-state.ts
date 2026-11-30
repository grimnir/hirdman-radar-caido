import type { Repo } from "../storage/repo";

const LISTENER_FAILED =
  "Hirdman Radar: a listener of the Private switch failed";

/** Removes a listener again. */
type Unsubscribe = () => void;

/**
 * The "Private project" switch of each Caido project, port of Java ProjectSwitch. It is read on every request, so it is
 * kept in memory once loaded; it is saved in the project's row, off by default and per project. A project whose switch
 * is not loaded yet counts as Private: nothing is sent for it until its switch is known.
 */
export class ProjectSwitch {
  private readonly known = new Map<string, boolean>();
  /** Bumped by every set, so a load that read before it never puts back an older value. */
  private readonly sets = new Map<string, number>();
  /** What the listeners last heard of each project, or what its load read. */
  private readonly heard = new Map<string, boolean>();
  /**
   * Projects ticked Private whose save failed: they stay Private in memory, whatever a load reads, until a save of the
   * switch works.
   */
  private readonly unsavedPrivate = new Set<string>();
  private readonly listeners: ((projectId: string, value: boolean) => void)[] =
    [];

  constructor(private readonly repo: Repo) {}

  /**
   * Reads the project's switch from the database and keeps it; call it before the project's first request. A set made
   * while it reads wins, as does a Private tick that could not be saved; then the value in memory is returned.
   */
  async load(projectId: string): Promise<boolean> {
    const before = this.sets.get(projectId) ?? 0;
    const value = (await this.repo.projectState(projectId)).private;
    if (
      (this.sets.get(projectId) ?? 0) !== before ||
      this.unsavedPrivate.has(projectId)
    ) {
      return this.isPrivate(projectId);
    }
    const last = this.heard.get(projectId);
    this.known.set(projectId, value);
    this.heard.set(projectId, value);
    // Listeners that heard another value (a save that failed, say) learn what the database holds.
    if (last !== undefined && last !== value) this.announce(projectId, value);
    return value;
  }

  isPrivate(projectId: string): boolean {
    return this.known.get(projectId) ?? true;
  }

  /**
   * Sets the switch. It takes effect at once, before it is saved, so ticking Private stops requests even when the save
   * fails. Listeners hear a change once the save has settled, in the order the sets were made: compared with what they
   * heard last, or for a project not loaded yet with what it had saved. When the save fails they still hear the change
   * in memory, a tick stays Private until a save works, and the promise rejects with the save's error.
   */
  async setPrivate(projectId: string, value: boolean): Promise<void> {
    this.sets.set(projectId, (this.sets.get(projectId) ?? 0) + 1);
    this.known.set(projectId, value);
    let failed = false;
    let failure: unknown;
    let saved: boolean | undefined;
    try {
      saved = (await this.repo.setProjectState(projectId, { private: value }))
        .private;
      this.unsavedPrivate.delete(projectId);
    } catch (e) {
      failed = true;
      failure = e;
      if (value) this.unsavedPrivate.add(projectId);
      else this.unsavedPrivate.delete(projectId);
    }
    const last = this.heard.get(projectId) ?? saved;
    this.heard.set(projectId, value);
    if (last !== value) this.announce(projectId, value);
    if (failed) throw failure;
  }

  private announce(projectId: string, value: boolean): void {
    for (const l of [...this.listeners]) {
      try {
        l(projectId, value);
      } catch (e) {
        this.repo.log(LISTENER_FAILED, e);
      }
    }
  }

  /** Hears each change of any project's switch, whoever makes it. */
  addListener(
    onChange: (projectId: string, value: boolean) => void,
  ): Unsubscribe {
    this.listeners.push(onChange);
    return () => {
      const i = this.listeners.indexOf(onChange);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }
}
