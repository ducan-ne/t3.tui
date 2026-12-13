/**
 * The thread details panel's project actions as web's `ProjectScriptsControl` and `ProjectScriptEditorDialog` drive them:
 * `[+ Add action]` opens an empty editor, `[Edit]` the editor of an action, a `t3.json` action imports as a new action
 * (and opens the editor with the failure when the save fails), Save creates or updates through `createProjectScriptEditing`,
 * and Delete removes the action after the editor's confirmation. Each write is checked against the scopes web checks:
 * orchestration:operate to change actions (`editScope`), settings:write to change a shortcut.
 */
import * as Cause from "effect/Cause";

import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  T3State,
  type AuthEnvironmentScope,
  type EnvironmentId,
  type ProjectScript,
  type ResolvedKeybindingsConfig,
  type T3ProjectFileScript,
} from "../t3-bridge/index.ts";
import {
  buildEditorSubmission,
  createProjectScriptEditorSession,
  EMPTY_PROJECT_SCRIPT_INPUT,
  importPayload,
  initialInputForScript,
  type ProjectScriptEditing,
  type ProjectScriptEditorSession,
  type ProjectScriptsTarget,
} from "./projectScripts.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

/** The active project's actions, with what the editor needs from its environment. */
export interface ActiveProjectScripts {
  readonly target: ProjectScriptsTarget;
  /** The project's actions as the environment's latest settings resolve them. */
  readonly scripts: readonly ProjectScript[];
  readonly keybindings: ResolvedKeybindingsConfig;
}

export interface ProjectScriptsActionsDependencies {
  readonly editing: ProjectScriptEditing;
  readonly active: () => ActiveProjectScripts | null;
  readonly hasScope: (environmentId: EnvironmentId, scope: AuthEnvironmentScope) => boolean;
  /** Runs an action in the thread's terminal (`runProjectScript`). */
  readonly run: (script: ProjectScript) => Promise<void>;
  readonly openEditor: (session: ProjectScriptEditorSession) => void;
  /** Closes the editor when `session` is the one showing. */
  readonly closeEditor: (session: ProjectScriptEditorSession) => void;
  /** A toast: web's `toastManager`. */
  readonly notify: (message: string) => void;
}

export interface ProjectScriptsActions {
  /** Runs the active project's action `scriptId` in the thread's terminal. */
  run(scriptId: string): void;
  /** `[+ Add action]`: an empty editor. */
  add(): void;
  /** `[Edit]`: the editor of an action. */
  edit(scriptId: string): void;
  /** An action from the project's `t3.json`, added as a new action. */
  importScript(fileScript: T3ProjectFileScript): Promise<void>;
  /** The editor's Save action / Save changes: creates or updates, and closes the editor when it saved. */
  submit(session: ProjectScriptEditorSession): Promise<void>;
  /** The delete confirmation's Delete action. */
  remove(session: ProjectScriptEditorSession): Promise<void>;
}

const CANNOT_CHANGE_ACTIONS = "This connection cannot change project actions.";

function failureMessage(result: Extract<ProviderCommandResult<unknown>, { _tag: "Failure" }>, fallback: string): string | null {
  if (result.interrupted === true || Cause.hasInterruptsOnly(result.cause)) return null;
  return T3State.ClientErrors.thrownErrorMessage(Cause.squash(result.cause)) ?? fallback;
}

export function createProjectScriptsActions(deps: ProjectScriptsActionsDependencies): ProjectScriptsActions {
  // A later editor request makes an earlier import's failure a toast instead of an editor (web's `editorRequestIdRef`).
  let editorRequestId = 0;

  const canEdit = (environmentId: EnvironmentId) => deps.hasScope(environmentId, AuthOrchestrationOperateScope);

  return {
    run(scriptId) {
      const script = deps.active()?.scripts.find((candidate) => candidate.id === scriptId);
      if (script !== undefined) void deps.run(script);
    },

    add() {
      const active = deps.active();
      if (active === null) return;
      editorRequestId += 1;
      deps.openEditor(
        createProjectScriptEditorSession({
          environmentId: active.target.environmentId,
          projectId: active.target.project.id,
          scriptId: null,
          initial: EMPTY_PROJECT_SCRIPT_INPUT,
        }),
      );
    },

    edit(scriptId) {
      const active = deps.active();
      const script = active?.scripts.find((candidate) => candidate.id === scriptId);
      if (active === null || script === undefined) return;
      editorRequestId += 1;
      deps.openEditor(
        createProjectScriptEditorSession({
          environmentId: active.target.environmentId,
          projectId: active.target.project.id,
          scriptId: script.id,
          initial: initialInputForScript(script, active.keybindings),
        }),
      );
    },

    async importScript(fileScript) {
      const active = deps.active();
      if (active === null) return;
      const requestId = ++editorRequestId;
      const payload = importPayload(fileScript, deps.hasScope(active.target.environmentId, AuthSettingsWriteScope));
      const result = await deps.editing.save(active.target, payload);
      if (result._tag !== "Failure") return;
      const message = failureMessage(result, "Failed to import action.");
      if (message === null) return;
      if (requestId !== editorRequestId) {
        deps.notify(`Failed to import ${fileScript.name}. ${message}`);
        return;
      }
      deps.openEditor(
        createProjectScriptEditorSession({
          environmentId: active.target.environmentId,
          projectId: active.target.project.id,
          scriptId: null,
          initial: payload,
          error: message,
        }),
      );
    },

    async submit(session) {
      const active = deps.active();
      if (session.saving || active === null) return;
      const environmentId = active.target.environmentId;
      if (!canEdit(environmentId)) {
        session.error = CANNOT_CHANGE_ACTIONS;
        return;
      }
      // Another window can delete the action and add one with the same name, so the same id. Once
      // gone it stays gone, so Save never overwrites the replacement.
      if (!session.removed && session.scriptId !== null && !active.scripts.some((script) => script.id === session.scriptId)) {
        session.removed = true;
      }
      const built = buildEditorSubmission({
        session,
        scriptIds: active.scripts.map((script) => script.id),
        canChangeKeybinding: deps.hasScope(environmentId, AuthSettingsWriteScope),
      });
      if (!built.ok) {
        session.error = built.error;
        return;
      }
      if (session.removed) {
        session.error = "Script not found.";
        return;
      }
      session.error = null;
      session.saving = true;
      const createdScriptId = session.createdScriptId;
      try {
        const result =
          built.scriptId === null
            ? await deps.editing.save(active.target, built.payload, (id) => {
                session.createdScriptId = id;
              })
            : await deps.editing.update(active.target, built.scriptId, built.payload, createdScriptId !== null);
        if (result._tag === "Failure") {
          const message = failureMessage(result, "Failed to save action.");
          if (message !== null) session.error = message;
        } else {
          deps.closeEditor(session);
        }
      } catch (error) {
        session.error = T3State.ClientErrors.thrownErrorMessage(error) ?? "Failed to save action.";
      } finally {
        session.saving = false;
      }
    },

    async remove(session) {
      const active = deps.active();
      if (active === null || session.scriptId === null) return;
      if (!canEdit(active.target.environmentId)) {
        session.error = CANNOT_CHANGE_ACTIONS;
        session.confirmingDelete = false;
        return;
      }
      const scriptId = session.scriptId;
      const name = active.scripts.find((script) => script.id === scriptId)?.name ?? "Unknown";
      deps.closeEditor(session);
      const result = await deps.editing.remove(active.target, scriptId);
      if (result._tag === "Success") {
        deps.notify(`Deleted action "${name}"`);
        return;
      }
      const message = failureMessage(result, "An unexpected error occurred.");
      if (message !== null) deps.notify(`Could not delete action: ${message}`);
    },
  };
}
