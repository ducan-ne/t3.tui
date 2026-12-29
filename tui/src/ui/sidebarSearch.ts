/**
 * The sidebar's thread search, as web's `Sidebar.tsx` runs it: the field's text ranks the threads' titles
 * locally and asks every connected environment for message matches (`useThreadSearch`), then lists
 * the title matches followed by the threads listed only for their messages. The palette's
 * `createThreadSearchController` is that same pipeline; this wraps one controller for the sidebar's field,
 * scoped to the projects the sidebar is.
 */
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  T3State,
  type EnvironmentId,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2SearchThreadsResult,
  type ProjectId,
} from "../t3-bridge/index.ts";
import {
  createThreadSearchController,
  type ThreadSearchController,
  type ThreadSearchResultEntry,
  type ThreadSearchRow,
  type ThreadSearchView,
} from "./threadSearch.ts";

export type SidebarSearchAtom = (
  environmentId: EnvironmentId,
  input: OrchestrationV2SearchThreadsInput,
) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, unknown>>;

/** What the host gives the sidebar to search with; without it the sidebar ranks titles only. */
export interface SidebarSearchHost {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly getSearchAtom: SidebarSearchAtom;
}

const NO_MATCHES = Atom.make(AsyncResult.success({ matches: [] } as unknown as OrchestrationV2SearchThreadsResult));

/** The wait before a typed query goes to the server (web's `THREAD_SEARCH_DEBOUNCE_MS`). */
const SEARCH_DEBOUNCE_MS = 120;

export interface SidebarSearchInput {
  readonly query: string;
  readonly threads: readonly ThreadSearchRow[];
  readonly environmentIds: readonly string[];
  /** The open thread's `environmentId:threadId`, if one is open. */
  readonly openThreadKey: string | null;
  /** `environmentId:projectId` of every project the sidebar is scoped to; null for all. */
  readonly scopedProjectKeys: ReadonlySet<string> | null;
}

export interface SidebarSearch {
  /** Brings the search up to date with what the sidebar shows; cheap when nothing changed. */
  sync(input: SidebarSearchInput): void;
  view(): ThreadSearchView;
  /** ArrowUp / ArrowDown over the results, wrapping as web's `moveSearchHighlight`. */
  move(delta: 1 | -1): boolean;
  /** The result Enter opens, if there is one. */
  highlighted(): ThreadSearchResultEntry | null;
  dispose(): void;
}

export function createSidebarSearch(options: { readonly host?: SidebarSearchHost; readonly onChange: () => void }): SidebarSearch {
  const registry = options.host?.registry ?? AtomRegistry.make();
  const environmentIds: EnvironmentId[] = [];
  const scopeAtom = Atom.make<T3State.ThreadSearchState.ThreadSearchScope>({}).pipe(Atom.keepAlive);
  const controller: ThreadSearchController = createThreadSearchController<unknown>({
    registry,
    environmentIds,
    getSearchAtom: options.host?.getSearchAtom ?? (() => NO_MATCHES),
    scopeAtom,
    debounceMs: SEARCH_DEBOUNCE_MS,
    openThreadKey: () => openThreadKey,
    onChange: options.onChange,
  });
  let openThreadKey: string | null = null;
  let query = "";
  let threads: readonly ThreadSearchRow[] | null = null;
  let environmentKey = "";
  let scopeKey = "";
  return {
    sync(input) {
      openThreadKey = input.openThreadKey;
      const nextEnvironmentKey = input.environmentIds.join("\u0000");
      if (nextEnvironmentKey !== environmentKey) {
        environmentKey = nextEnvironmentKey;
        environmentIds.splice(0, environmentIds.length, ...input.environmentIds.map((id) => id as EnvironmentId));
      }
      const nextScopeKey = input.scopedProjectKeys === null ? "" : [...input.scopedProjectKeys].sort().join("\u0000");
      if (nextScopeKey !== scopeKey) {
        scopeKey = nextScopeKey;
        // Web's `groupProjectIdsByEnvironment(scopedProjectRefs)`: environments without a scoped project are skipped.
        registry.set(
          scopeAtom,
          input.scopedProjectKeys === null
            ? {}
            : {
                projectIdsByEnvironment: T3State.ThreadSearchState.groupProjectIdsByEnvironment(
                  [...input.scopedProjectKeys].flatMap((key) => {
                    const at = key.indexOf(":");
                    return at < 0 ? [] : [{ environmentId: key.slice(0, at) as EnvironmentId, projectId: key.slice(at + 1) as ProjectId }];
                  }),
                ),
              },
        );
      }
      if (input.threads !== threads) {
        threads = input.threads;
        controller.setThreads(input.threads);
      }
      if (input.query !== query) {
        query = input.query;
        controller.setQuery(input.query);
      }
    },
    view: () => controller.results(),
    move: (delta) => controller.move(delta),
    highlighted() {
      const view = controller.results();
      return view.entries[view.highlightedIndex] ?? null;
    },
    dispose: () => controller.dispose(),
  };
}
