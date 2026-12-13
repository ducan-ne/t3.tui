/**
 * Settings › Archive rows (web ArchivedThreadsPanel.tsx): the archived threads of the page's scope grouped by
 * project, each with Unarchive (Enter) and Delete (`d`). Web's per-row context menu, project favicon and chunked
 * row mounting have no terminal counterpart: the keys and the `[Delete]` button reach the same two actions.
 */
import {
  archivedThreadGroups,
  archivedThreadsEnvironmentKey,
  type ArchivedThreadGroups,
} from "../../state/archivedThreads.ts";
import { msUntilRelativeTimeChange, relativeTimeLabel } from "../../state/relativeTime.ts";
import { settingsScopeContextOf } from "../../state/settingsScopeContext.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow } from "./catalog.ts";

/** Web's `archive` search item (settingsSearch.ts): the first section answers a search for it. */
const SEARCH_TITLE = "Archived threads";
const SEARCH_TERMS = ["archived threads restore reopen deleted history projects"] as const;

interface ArchivedPage extends ArchivedThreadGroups {
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly pending: ReadonlySet<string>;
}

function archivedPage(state: TuiAppState): ArchivedPage {
  const context = settingsScopeContextOf(state, "scoped");
  const view = state.archivedThreads;
  // A view of another scope is still arriving: the page loads until the runtime follows the scope.
  const current = view !== undefined && view.environmentKey === archivedThreadsEnvironmentKey(context.scope.environmentIds) ? view : undefined;
  return {
    ...archivedThreadGroups({
      snapshots: current?.snapshots ?? [],
      scope: context.scope,
      projectGroups: context.groups,
      environments: context.environments,
    }),
    isLoading: current === undefined || current.isLoading,
    error: current?.error ?? null,
    pending: new Set(current?.pending ?? []),
  };
}

function row(input: Omit<SettingRow, "category" | "kind"> & { readonly kind: SettingRow["kind"] }): SettingRow {
  return { category: "archived", ...input };
}

export function archivedRows(state: TuiAppState, actions: TuiAppActions, nowMs: number = Date.now()): SettingRow[] {
  const page = archivedPage(state);
  if (page.groups.length === 0) {
    return [
      row({
        id: "archived:section:archive",
        kind: "section",
        label: SEARCH_TITLE,
        searchTerms: SEARCH_TERMS,
      }),
      row({
        id: "archived:info:empty",
        kind: "info",
        label: page.isLoading ? "Loading archived threads" : page.error !== null ? "Could not load archived threads" : "No archived threads",
        description: page.isLoading ? "Checking connected environments." : (page.error ?? "Archived threads will appear here."),
        searchable: false,
      }),
    ];
  }
  const rows: SettingRow[] = [];
  for (const [index, group] of page.groups.entries()) {
    rows.push(
      row({
        id: `archived:section:${group.key}`,
        kind: "section",
        label: group.title,
        ...(index === 0 ? { searchTitle: SEARCH_TITLE, searchTerms: SEARCH_TERMS } : { searchable: false }),
      }),
    );
    for (const thread of group.threads) {
      const environmentId = String(thread.environmentId);
      const threadId = String(thread.id);
      const description = [
        page.hasMultipleEnvironments ? `${thread.environmentLabel} · ` : "",
        `Archived ${relativeTimeLabel(thread.archivedAt ?? thread.createdAt, nowMs)} · Created ${relativeTimeLabel(thread.createdAt, nowMs)}`,
      ].join("");
      const common = {
        id: `archived:thread:${environmentId}:${threadId}`,
        kind: "action",
        label: thread.title,
        description,
        searchable: false,
      } as const;
      rows.push(
        page.pending.has(`${environmentId}:${threadId}`)
          ? row({ ...common, valueText: "Working…", readOnly: true })
          : row({
              ...common,
              valueText: "Unarchive",
              run: () => void actions.archivedThreads?.unarchive(environmentId, threadId),
              secondary: {
                key: "d",
                label: "Delete",
                run: () => void actions.archivedThreads?.delete(environmentId, threadId, thread.title),
              },
            }),
      );
    }
  }
  return rows;
}

/** When the page's relative times next change, so the pane redraws as web's live `RelativeTime` does. */
export function archivedClockDelayMs(state: TuiAppState, nowMs: number = Date.now()): number | null {
  let soonest: number | null = null;
  for (const group of archivedPage(state).groups) {
    for (const thread of group.threads) {
      for (const timestamp of [thread.archivedAt ?? thread.createdAt, thread.createdAt]) {
        const delay = msUntilRelativeTimeChange(timestamp, nowMs);
        if (delay !== null && (soonest === null || delay < soonest)) soonest = delay;
      }
    }
  }
  return soonest;
}
