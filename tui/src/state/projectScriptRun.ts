/**
 * Running a project action, as web's `useChatTerminalActions.runProjectScript` does: the action's command is typed
 * into a terminal of the thread's workspace (an idle drawer terminal is reused, else a new 120x30 one opens
 * with the action's environment and `stopOnSettle`), after `terminal.open` and as one `terminal.write` of
 * ` <command>\r` (the leading space keeps it out of shell history). The terminal's RPCs run in the drawer's
 * terminal controller (`LiveTerminalController.runScript`); this module decides which terminal and what to type.
 *
 * Not ported: web's remembered last-invoked action (`preferredScriptId`, which only picks the split button's
 * primary action; the TUI lists every action as a row) and the preview (`autoOpenPreview`; a terminal has no
 * in-app preview surface, so running an action never opens one).
 */
import {
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  T3Shared,
  type AuthEnvironmentScope,
  type EnvironmentId,
  type ProjectScript,
  type ThreadId,
} from "../t3-bridge/index.ts";
import { findReusableProjectScriptTerminal } from "./projectScripts.ts";
import type { LiveTerminalTarget, RunScriptOptions, RunScriptResult } from "./terminalProjection.ts";

const { projectScriptRuntimeEnv, projectScriptTerminalInput } = T3Shared.ProjectScripts;

/** Web's `SCRIPT_TERMINAL_COLS` / `SCRIPT_TERMINAL_ROWS`. */
export const SCRIPT_TERMINAL_COLS = 120;
export const SCRIPT_TERMINAL_ROWS = 30;

export interface ProjectScriptRunOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly worktreePath?: string | null;
  readonly preferNewTerminal?: boolean;
  /** `preserve` keeps the command in shell history (web's chat code blocks). */
  readonly shellHistory?: "preserve" | "suppress";
}

/** The thread the action runs for. */
export interface ProjectScriptRunTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly worktreePath: string | null;
  readonly projectWorkspaceRoot: string;
}

export interface ProjectScriptRunDependencies {
  /** The active server thread with its project; null for a draft or no thread (web returns without a message). */
  readonly target: () => ProjectScriptRunTarget | null;
  readonly hasScope: (environmentId: EnvironmentId, scope: AuthEnvironmentScope) => boolean;
  /** The drawer's terminal tabs. */
  readonly terminals: () => {
    readonly tabs: ReadonlyArray<{ readonly id: string; readonly hasRunningSubprocess?: boolean }>;
    readonly activeTabId: string;
    readonly runScript: (options: RunScriptOptions) => Promise<RunScriptResult>;
  };
  /** The thread's terminal sessions the server lists, or null while they are not known (web's `useKnownTerminalSessions`). */
  readonly sessions: (target: ProjectScriptRunTarget) => ReadonlyArray<{ readonly terminalId: string; readonly hasRunningSubprocess: boolean }> | null;
  readonly showDrawer: () => void;
  readonly notify: (message: string) => void;
}

/** Web's `useChatTerminalActions.runProjectScript`. */
export async function runProjectScript(
  deps: ProjectScriptRunDependencies,
  script: ProjectScript,
  options: ProjectScriptRunOptions = {},
): Promise<void> {
  const target = deps.target();
  if (target === null) return;
  if (!deps.hasScope(target.environmentId, AuthTerminalOperateScope)) {
    deps.notify("Pair this client again with permission to run terminal commands.");
    return;
  }
  const targetCwd = options.cwd ?? target.worktreePath ?? target.projectWorkspaceRoot;
  const targetWorktreePath = options.worktreePath ?? target.worktreePath;
  const terminals = deps.terminals();
  const sessions = deps.sessions(target);
  const reusableTerminalId =
    script.stopOnSettle || options.preferNewTerminal || sessions === null || !deps.hasScope(target.environmentId, AuthTerminalReadScope)
      ? null
      : findReusableProjectScriptTerminal({
          // Server sessions cover terminals this client has not opened yet, such as one another window started.
          drawerTerminalIds: [...new Set([...terminals.tabs.map((tab) => tab.id), ...sessions.map((session) => session.terminalId)])],
          activeTerminalId: terminals.activeTabId,
          panelTerminalIds: new Set(),
          runningTerminalIds: [
            ...terminals.tabs.filter((tab) => tab.hasRunningSubprocess === true).map((tab) => tab.id),
            ...sessions.filter((session) => session.hasRunningSubprocess).map((session) => session.terminalId),
          ],
          closingTerminalIds: [],
        });
  const launchTarget: LiveTerminalTarget = {
    environmentId: target.environmentId,
    threadId: target.threadId,
    cwd: targetCwd,
    ...(targetWorktreePath === null ? {} : { worktreePath: targetWorktreePath }),
    env: projectScriptRuntimeEnv({
      project: { cwd: target.projectWorkspaceRoot },
      worktreePath: targetWorktreePath,
      ...(options.env === undefined ? {} : { extraEnv: options.env }),
    }),
    stopOnSettle: script.stopOnSettle ?? false,
  };
  deps.showDrawer();
  const result = await terminals.runScript({
    target: launchTarget,
    terminalId: reusableTerminalId,
    cols: SCRIPT_TERMINAL_COLS,
    rows: SCRIPT_TERMINAL_ROWS,
    data: options.shellHistory === "preserve" ? `${script.command}\r` : projectScriptTerminalInput(script.command),
  });
  if (!result.ok) deps.notify(result.message || `Failed to run script "${script.name}".`);
}
