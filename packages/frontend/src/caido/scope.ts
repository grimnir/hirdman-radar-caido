import { PAGE_PATH, type Radar } from "@/state/radar-state";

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
  // A scope edited in Caido sends no event: the page asks the backend for its state again each time the user comes
  // back to it, which clears the backend's scope answers. Nothing goes to the radar server for this.
  let onPage = false;
  const handles = [
    sdk.navigation.onPageChange((e) => {
      const entered = e.path === PAGE_PATH || e.path.endsWith(PAGE_PATH);
      if (entered && !onPage) void radar.reload();
      onPage = entered;
    }),
    sdk.scopes.onCurrentScopeChange((e) => {
      // Caido reports its scope again: the note about a scope that may not arrive is no longer needed.
      radar.state.scopeNote = false;
      send(e.scopeId);
    }),
    sdk.projects.onCurrentProjectChange((e) => {
      // Caido tells first that the old project closed, without an id: only the one that opened counts.
      if (e.projectId === undefined) return;
      const scope = current();
      // After a project switch Caido (0.60) may not report a scope picked later until its page is reloaded.
      radar.state.scopeNote = scope === undefined;
      send(scope);
    }),
  ];
  return {
    stop: () => {
      for (const h of handles) h.stop();
    },
  };
}
