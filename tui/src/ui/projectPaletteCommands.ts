/**
 * The palette entries for projects that web's `CommandPalette` has: `New thread without a project` (only where an
 * environment offers a scratch folder), the clone sources of `Add project`, and a command per unfinished clone for what
 * the sidebar line's buttons do (Cancel, Retry, Remove), so the keyboard reaches them too.
 */
import { visibleCloneRows } from "../state/projectClones.ts";
import type { CommandPaletteAction } from "./modals.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

export function projectPaletteCommands(
  state: TuiAppState,
  actions: TuiAppActions,
  chordDetail: (detail?: string) => string,
): CommandPaletteAction[] {
  const commands: CommandPaletteAction[] = [];
  const scratchEnvironmentId = actions.startScratchThread === undefined ? null : (actions.scratchEnvironmentId?.() ?? null);
  if (scratchEnvironmentId !== null) {
    commands.push({
      value: "command:new-thread-without-project",
      command: "chat.newWithoutProject",
      label: "New thread without a project",
      detail: chordDetail(),
      keywords: ["new thread no project without project none chat scratch"],
      run: () => void actions.startScratchThread?.(scratchEnvironmentId),
    });
  }
  if (actions.openCloneProjectModal) {
    commands.push({
      value: "command:clone-project",
      label: "Clone repository",
      detail: "from a Git URL or a source-control provider",
      keywords: ["clone repository repo git url github gitlab remote add project"],
      closeModal: false,
      run: () => actions.openCloneProjectModal?.(),
    });
  }
  for (const row of visibleCloneRows(state.projectClones ?? [])) {
    const target = { environmentId: row.environmentId, projectId: row.projectId };
    const name = row.title.replace(/^(Cloning|Failed to clone|Cancelled cloning) /, "");
    if (row.phase === "running" && actions.cancelProjectClone) {
      commands.push({
        value: `command:cancel-clone:${row.environmentId}:${row.projectId}`,
        label: `Cancel cloning ${name}`,
        keywords: ["cancel clone stop"],
        run: () => actions.cancelProjectClone?.(target),
      });
    }
    if (row.phase !== "running" && actions.retryProjectClone) {
      commands.push({
        value: `command:retry-clone:${row.environmentId}:${row.projectId}`,
        label: `Retry cloning ${name}`,
        keywords: ["retry clone again"],
        run: () => actions.retryProjectClone?.(target),
      });
    }
    if (row.phase !== "running" && actions.removeClonedProject) {
      commands.push({
        value: `command:remove-clone:${row.environmentId}:${row.projectId}`,
        label: `Remove project ${name}`,
        keywords: ["remove delete clone project"],
        run: () => void actions.removeClonedProject?.(target),
      });
    }
  }
  return commands;
}
