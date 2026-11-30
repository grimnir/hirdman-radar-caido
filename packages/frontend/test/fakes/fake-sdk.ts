/* eslint-disable compat/compat -- tests run in Node */
import { DEFAULT_OPTIONS, hostResult } from "core";
import type {
  ProjectDto,
  RadarApi,
  RadarEvents,
  RowDto,
  Snapshot,
} from "shared";

import type { FrontendSDK } from "../../src/types";

/** A backend call as the page made it. */
interface Call {
  readonly method: keyof RadarApi;
  readonly args: readonly unknown[];
}

/** What a backend method answers, or the promise of it. */
type Answer<F> = F extends (...args: never[]) => infer R
  ? R | Awaited<R>
  : never;

type Handlers = {
  [K in keyof RadarApi]?: (
    ...args: Parameters<RadarApi[K]>
  ) => Answer<RadarApi[K]>;
};

export const PROJECT_A = "11111111-1111-4111-8111-111111111111";
export const PROJECT_B = "22222222-2222-4222-8222-222222222222";

export function project(over: Partial<ProjectDto> = {}): ProjectDto {
  return {
    projectId: PROJECT_A,
    projectName: "Alpha",
    private: false,
    loadFailed: false,
    savingFails: false,
    privateSaveFailed: false,
    switchLoadFailed: false,
    ...over,
  };
}

export function row(host: string, stealer = 0): RowDto {
  return {
    result: hostResult({
      host,
      domain: "example.com",
      status: "CHECKED",
      stealer,
      checkedAt: Date.parse("2026-11-29T12:00:00Z"),
    }),
    marks: {},
  };
}

export function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    project: project(),
    rows: [],
    domains: [],
    jobs: { jobs: [], otherProjectJobs: 0 },
    meta: {
      line: { text: "", tryAgain: false, links: [] },
      footer: "Counts only.",
    },
    options: DEFAULT_OPTIONS,
    pending: { projects: [] },
    pluginVersion: "0.3.0",
    settingsLoadFailed: false,
    noticeSeen: false,
    ...over,
  };
}

/**
 * The parts of Caido's frontend SDK the plugin calls. Every backend call is logged in `calls`; `handlers` answer
 * them, and a call without a handler answers undefined. `emit` sends a backend event, `changeProject` fires Caido's
 * project change, and what the plugin registered is kept for the tests to look at.
 */
export class FakeSdk {
  readonly calls: Call[] = [];
  readonly toasts: { message: string; variant?: string }[] = [];
  readonly pages = new Map<string, HTMLElement>();
  readonly sidebar: { name: string; path: string }[] = [];
  readonly settingsSlots: { slot: string; content: unknown }[] = [];
  readonly goTo: unknown[] = [];
  /** What Replay was given. `sent` stays empty: a request is only put into a session, never sent. */
  readonly replay = {
    collections: [] as { id: string; name: string }[],
    sessions: [] as {
      id: string;
      name: string;
      collectionId: string | undefined;
      source: unknown;
    }[],
    sent: [] as unknown[],
  };
  /** The files put into Caido's Files. */
  readonly files: File[] = [];
  handlers: Handlers = {
    snapshot: () => snapshot(),
    getOptions: () => snapshot().options,
  };

  private readonly listeners = new Map<string, ((p: unknown) => void)[]>();
  private readonly projectListeners: ((e: {
    projectId: string | undefined;
  }) => void)[] = [];

  /** Calls of one backend method, as their argument lists. */
  argsOf(method: keyof RadarApi): (readonly unknown[])[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.args);
  }

  emit<K extends keyof RadarEvents>(event: K, payload: RadarEvents[K]): void {
    for (const l of this.listeners.get(event) ?? []) l(payload);
  }

  changeProject(projectId: string | undefined): void {
    for (const l of this.projectListeners) l({ projectId });
  }

  get sdk(): FrontendSDK {
    const backend = new Proxy(
      {
        onEvent: (event: string, cb: (p: unknown) => void) => {
          const list = this.listeners.get(event) ?? [];
          list.push(cb);
          this.listeners.set(event, list);
          return {
            stop: () => {
              list.splice(list.indexOf(cb), 1);
            },
          };
        },
      },
      {
        get: (target, name) => {
          if (name === "onEvent") return target.onEvent;
          const method = name as keyof RadarApi;
          return async (...args: unknown[]) => {
            this.calls.push({ method, args });
            const h = this.handlers[method] as
              ((...a: unknown[]) => unknown) | undefined;
            return h === undefined ? undefined : await h(...args);
          };
        },
      },
    );
    const fake = {
      backend,
      projects: {
        onCurrentProjectChange: (
          cb: (e: { projectId: string | undefined }) => void,
        ) => {
          this.projectListeners.push(cb);
          return {
            stop: () => {
              this.projectListeners.splice(
                this.projectListeners.indexOf(cb),
                1,
              );
            },
          };
        },
      },
      window: {
        showToast: (message: string, o?: { variant?: string }) => {
          this.toasts.push({ message, variant: o?.variant });
        },
      },
      navigation: {
        addPage: (path: string, o: { body: HTMLElement }) => {
          this.pages.set(path, o.body);
        },
        goTo: (route: unknown) => {
          this.goTo.push(route);
        },
      },
      replay: {
        getCollections: () => this.replay.collections,
        createCollection: (name: string) => {
          const c = { id: `c${this.replay.collections.length + 1}`, name };
          this.replay.collections.push(c);
          return Promise.resolve(c);
        },
        createSession: (source: unknown, collectionId?: string) => {
          const id = `s${this.replay.sessions.length + 1}`;
          this.replay.sessions.push({ id, name: "", collectionId, source });
          return Promise.resolve({ id, name: "", collectionId });
        },
        renameSession: (id: string, name: string) => {
          const s = this.replay.sessions.find((x) => x.id === id);
          if (s !== undefined) s.name = name;
          return Promise.resolve({ id, name });
        },
        sendRequest: (...args: unknown[]) => {
          this.replay.sent.push(args);
          return Promise.resolve();
        },
      },
      files: {
        create: (file: File) => {
          this.files.push(file);
          return Promise.resolve({
            id: `f${this.files.length}`,
            name: file.name,
          });
        },
      },
      sidebar: {
        registerItem: (name: string, path: string) => {
          this.sidebar.push({ name, path });
        },
      },
      settings: {
        addToSlot: (slot: string, content: unknown) => {
          this.settingsSlots.push({ slot, content });
          return { remove: () => undefined };
        },
      },
    };
    return fake as unknown as FrontendSDK;
  }
}

/** Lets pending promises and their callbacks run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}
