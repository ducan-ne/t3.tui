import { Listbox, text, type Frame, type Rect } from "tui";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";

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
  text(frame, rect.x, rect.y, `Loaded projects: ${state.projects.length}`, styles.text, rect);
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
        return {
          value: project.id,
          label: `${project.title} · ${threadCount} thread${threadCount === 1 ? "" : "s"} · ${project.workspaceRoot ?? project.environmentId}`,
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
