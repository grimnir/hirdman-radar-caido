import type { Radar } from "@/state/radar-state";

/**
 * The scope selected at the top of Caido goes to the backend, at start, whenever it changes and when another project
 * opens ("Unset Scope" is undefined). The backend marks the rows with it and the page shows them with the one scope set
 * it already uses. The plugin only reads Caido's scope: it never creates, changes or selects one.
 */
export function followScope(radar: Radar): { stop(): void } {
  const sdk = radar.sdk;
  const send = (scopeId: string | undefined): void => {
    void radar.attempt("Caido's scope could not be passed on", () =>
      sdk.backend.setScope(scopeId),
    );
  };
  const current = (): string | undefined => sdk.scopes.getCurrentScope()?.id;
  send(current());
  const handles = [
    sdk.scopes.onCurrentScopeChange((e) => {
      send(e.scopeId);
    }),
    sdk.projects.onCurrentProjectChange((e) => {
      // Caido tells first that the old project closed, without an id: only the one that opened counts.
      if (e.projectId !== undefined) send(current());
    }),
  ];
  return {
    stop: () => {
      for (const h of handles) h.stop();
    },
  };
}
