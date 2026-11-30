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
  private readonly listeners: ((projectId: string, value: boolean) => void)[] =
    [];

  constructor(private readonly repo: Repo) {}

  /**
   * Reads the project's switch from the database and keeps it; call it before the project's first request. A set made
   * while it reads wins, and the value in memory is returned.
   */
  async load(projectId: string): Promise<boolean> {
    const before = this.sets.get(projectId) ?? 0;
    const value = (await this.repo.projectState(projectId)).private;
    if ((this.sets.get(projectId) ?? 0) === before) {
      this.known.set(projectId, value);
      return value;
    }
    return this.isPrivate(projectId);
  }

  isPrivate(projectId: string): boolean {
    return this.known.get(projectId) ?? true;
  }

  /**
   * Sets the switch. It takes effect at once, before it is saved, so ticking Private stops requests even when the save
   * fails; the promise rejects with the save's error. Listeners hear a change of the saved switch once it is saved, in
   * the order the sets were made, so a project not loaded yet is compared with what it had saved.
   */
  async setPrivate(projectId: string, value: boolean): Promise<void> {
    this.sets.set(projectId, (this.sets.get(projectId) ?? 0) + 1);
    this.known.set(projectId, value);
    const before = await this.repo.setProjectState(projectId, {
      private: value,
    });
    if (before.private === value) return;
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
