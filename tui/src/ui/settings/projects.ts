import { Listbox, text, type Frame, type Rect } from "tui";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import { T3Shared } from "../../t3-bridge/index.ts";

function closeSettings(actions: TuiAppActions): void {
  actions.setModal({ kind: "none" });
}

export function renderSettingsProjects(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const rawCount = state.rawProjects?.length ?? state.projects.length;
  text(frame, rect.x, rect.y, `Loaded projects: ${state.projects.length} · server project shells: ${rawCount} · default: ${state.activeProjectId ?? "none"}`, styles.text, rect);
  text(frame, rect.x, rect.y + 1, "Enter opens a project. Rows include workspace root, worktrees, and configured scripts.", styles.muted, rect);
  if (state.projects.length === 0) {
    text(frame, rect.x, rect.y + 2, "No projects reported by the server yet.", styles.muted, rect);
    return;
  }
  Listbox.Root(
    frame,
    {
      id: "t3-settings-project-list",
      label: "Projects",
      items: state.projects.map((project) => {
        const threadCount = Math.max(
          project.threadIds.length,
          state.threads.filter((thread) => thread.projectId === project.id).length,
        );
        const raw = state.rawProjects?.find((candidate) => String(candidate.id) === project.id);
        const rawRecord = raw as unknown as Record<string, unknown> | undefined;
        const scripts = raw && state.serverConfig ? T3Shared.ProjectScripts.resolveProjectScripts(state.serverConfig.settings, { id: raw.id, scripts: raw.scripts ?? [] }) : [];
        const workspaces = Array.isArray(rawRecord?.workspaces) ? rawRecord.workspaces : [];
        const tracked = Array.isArray(rawRecord?.trackedFolders) ? rawRecord.trackedFolders : [];
        const worktrees = Math.max(workspaces.length, tracked.length);
        const git = rawRecord?.git !== null && typeof rawRecord?.git === "object" ? rawRecord.git as Record<string, unknown> : null;
        const branch = typeof git?.branch === "string" ? git.branch : "branch unknown";
        return {
          value: project.id,
          label: `${project.title} · ${threadCount} thread${threadCount === 1 ? "" : "s"} · ${worktrees} worktrees · ${scripts.length} scripts · ${branch} · ${project.workspaceRoot ?? project.environmentId}`,
        };
      }),
      defaultValue: state.activeProjectId ?? undefined,
      onValueChange: (value) => {
        actions.selectProject(value);
        actions.setActiveView?.("threads");
        closeSettings(actions);
      },
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: rect.y + 2,
        columns: rect.columns,
        rows: Math.max(0, rect.rows - 2),
      }),
  );
}
