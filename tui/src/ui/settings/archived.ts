/**
 * Settings › Archive rows (web ArchivedThreadsPanel.tsx): the archived threads of the page's scope grouped by
 * project, each with Unarchive (Enter) and Delete (`d`). Web's per-row context menu, project favicon and chunked
 * row mounting have no terminal counterpart: the keys and the `[Delete]` button reach the same two actions.
 */
import {
  archivedThreadGroups,
  archivedThreadsEnvironmentKey,
  filterArchivedThreadGroups,
  type ArchivedThreadGroups,
} from "../../state/archivedThreads.ts";
import { mSource } from "gt-i18n";

import { T3Providers } from "../../t3-bridge/index.ts";
import { settingsScopeContextOf } from "../../state/settingsScopeContext.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow } from "./catalog.ts";

/** Web's `archive` search item (settingsSearch.ts): the first section answers a search for it. */
const SEARCH_TITLE = "Archived threads";
const SEARCH_TERMS = ["archived threads restore reopen deleted history projects"] as const;
export const ARCHIVED_FILTER_ROW_ID = "archived:filter";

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

const ago = (isoDate: string, nowMs: number): string => T3Providers.RelativeTime.formatRelativeTimeLabel(isoDate, mSource, nowMs);

function row(input: Omit<SettingRow, "category" | "kind"> & { readonly kind: SettingRow["kind"] }): SettingRow {
  return { category: "archived", ...input };
}

export function archivedRows(state: TuiAppState, actions: TuiAppActions, query = "", nowMs: number = Date.now()): SettingRow[] {
  const page = archivedPage(state);
  if (page.groups.length === 0) {
    const empty = !page.isLoading && page.error === null;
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
        label: page.isLoading ? "Loading archived threads" : empty ? "No archived threads" : "Could not load archived threads",
        description: page.isLoading ? "Checking connected environments." : (page.error ?? "Threads you archive stay here and can be restored at any time."),
        searchable: false,
      }),
    ];
  }
  const rows: SettingRow[] = [
    row({
      id: ARCHIVED_FILTER_ROW_ID,
      kind: "text",
      label: "Search archived threads",
      valueText: query,
      textValue: query,
      ...(query.length > 0 ? { description: "Esc clears" } : {}),
      searchable: false,
      saveText: () => undefined,
    }),
  ];
  const groups = filterArchivedThreadGroups(page, query);
  if (groups.length === 0) {
    rows.push(row({ id: "archived:info:no-match", kind: "info", label: "No matching archived threads", searchable: false }));
  }
  for (const [index, group] of groups.entries()) {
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
        `Archived ${ago(thread.archivedAt ?? thread.createdAt, nowMs)} · Created ${ago(thread.createdAt, nowMs)}`,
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
        const delay = T3Providers.RelativeTime.msUntilRelativeTimeChange(timestamp, nowMs);
        if (delay !== null && (soonest === null || delay < soonest)) soonest = delay;
      }
    }
  }
  return soonest;
}
