/**
 * Project clones in the sidebar: web's `ProjectCloneToastCoordinator`, one line per clone instead of one toast.
 *
 * `projectCloneRows` is what a toast would say (title, description, buttons) for every clone the server lists. A running clone
 * offers Cancel; a failed or cancelled one offers Retry and Remove; a finished one has no row, and its success
 * message goes to the status line once (`createCloneAnnouncer`), as web's eight-second success toast does.
 */
import { projectCloneDisplayName, T3State, type ProjectCloneSnapshot } from "../t3-bridge/index.ts";
import type { TuiProjectCloneRow } from "../ui/types.ts";

/** What the sidebar and the runtime keep for one environment's clone. */
export interface EnvironmentProjectClone {
  readonly environmentId: string;
  readonly environmentLabel?: string | null;
  readonly snapshot: ProjectCloneSnapshot;
}

function describe(snapshot: ProjectCloneSnapshot): Pick<TuiProjectCloneRow, "title" | "description"> {
  const name = projectCloneDisplayName(snapshot);
  switch (snapshot.phase) {
    case "running":
      return {
        title: `Cloning ${name}`,
        description: T3State.ContractLabels.projectCloneProgressSummary(snapshot),
      };
    case "done":
      return { title: `Cloned ${name}`, description: snapshot.destinationPath };
    case "cancelled":
      return { title: `Cancelled cloning ${name}`, description: snapshot.destinationPath };
    case "failed":
      return { title: `Failed to clone ${name}`, description: snapshot.error ?? "The clone failed." };
  }
}

/** Every clone the servers list, in order: the state keeps them all so a finished one can be announced. */
export function projectCloneRows(clones: readonly EnvironmentProjectClone[]): readonly TuiProjectCloneRow[] {
  return clones.map(({ environmentId, environmentLabel, snapshot }) => ({
    environmentId,
    ...(environmentLabel == null ? {} : { environmentLabel }),
    projectId: snapshot.projectId,
    phase: snapshot.phase,
    startedAt: snapshot.startedAt,
    destinationPath: snapshot.destinationPath,
    ...describe(snapshot),
  }));
}

/** The sidebar lines: the clones that are not finished. */
export function visibleCloneRows(rows: readonly TuiProjectCloneRow[]): readonly TuiProjectCloneRow[] {
  return rows.filter((row) => row.phase !== "done");
}

/**
 * Remembers which finished clones were announced. The returned function gives the success message (web's
 * "Cloned <name>" and its destination) for each clone that finished since the last call; a retried clone is a new
 * attempt (`startedAt`).
 */
export function createCloneAnnouncer() {
  const announced = new Set<string>();
  return (rows: readonly TuiProjectCloneRow[]): readonly string[] => {
    const messages: string[] = [];
    for (const row of rows) {
      if (row.phase !== "done") continue;
      const key = `${row.environmentId}\u0000${row.projectId}\u0000${row.startedAt}`;
      if (announced.has(key)) continue;
      announced.add(key);
      messages.push(`${row.title} · ${row.description}`);
    }
    return messages;
  };
}
