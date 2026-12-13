/**
 * Project actions (scripts) as web edits them. Ported from `projectScripts.ts` (ids, `buildProjectScript`,
 * `releaseClaimedRoles`), `lib/projectScriptKeybindings.ts`, `lib/projectScriptTerminal.ts` and
 * `components/projectScriptEditor.tsx` (`editorRequestForScript`, the form's validation); the writes follow
 * `components/chat/useProjectScriptEditing.ts` (`saveProjectScript`, `updateProjectScript`,
 * `deleteProjectScript`, `persistProjectScripts`): one `server.updateSettings` patch with the next script list,
 * then `server.upsertKeybinding` / `server.removeKeybinding` for the action's `script.<id>.run` chord.
 * `tui/test/differential/projectScripts.test.ts` runs the pure helpers and web's on the same inputs.
 */
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import {
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
  KeybindingRule as KeybindingRuleSchema,
  MAX_SCRIPT_ID_LENGTH,
  SCRIPT_RUN_COMMAND_PATTERN,
  T3Shared,
  T3State,
  type AuthEnvironmentScope,
  type EnvironmentId,
  type KeybindingCommand,
  type KeybindingRule,
  type ProjectId,
  type ProjectScript,
  type ProjectScriptIcon,
  type ResolvedKeybindingsConfig,
  type ServerRemoveKeybindingInput,
  type ServerSettings,
  type ServerSettingsPatch,
  type ServerUpsertKeybindingInput,
  type T3ProjectFileScript,
} from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

const { resolveProjectScripts } = T3Shared.ProjectScripts;

// ── Ids and script building (projectScripts.ts) ─────────────────────────────

export interface ProjectScriptInput {
  readonly name: ProjectScript["name"];
  readonly command: ProjectScript["command"];
  readonly icon: ProjectScript["icon"];
  readonly runOnWorktreeCreate: ProjectScript["runOnWorktreeCreate"];
  readonly waitForSetup: boolean;
  readonly runOnSettle: boolean;
  readonly stopOnSettle?: boolean;
  readonly previewUrl: Exclude<ProjectScript["previewUrl"], undefined> | null;
  readonly autoOpenPreview: boolean;
}

export function buildProjectScript(id: string, input: ProjectScriptInput): ProjectScript {
  return {
    id,
    name: input.name,
    command: input.command,
    icon: input.icon,
    runOnWorktreeCreate: input.runOnWorktreeCreate,
    ...(input.runOnWorktreeCreate && input.waitForSetup ? { async: false } : {}),
    ...(input.runOnSettle ? { runOnSettle: true } : {}),
    ...(input.stopOnSettle ? { stopOnSettle: true } : {}),
    ...(input.previewUrl === null ? {} : { previewUrl: input.previewUrl, autoOpenPreview: input.autoOpenPreview }),
  };
}

/** The setup and settle roles belong to one action each: saving one that claims a role releases the old holder. */
export function releaseClaimedRoles(script: ProjectScript, saved: ProjectScriptInput): ProjectScript {
  const releaseSetup = saved.runOnWorktreeCreate && script.runOnWorktreeCreate;
  const releaseSettle = saved.runOnSettle && script.runOnSettle === true;
  if (!releaseSetup && !releaseSettle) return script;
  return {
    ...script,
    ...(releaseSetup ? { runOnWorktreeCreate: false } : {}),
    ...(releaseSettle ? { runOnSettle: false } : {}),
  };
}

function normalizeScriptId(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (cleaned.length === 0) return "script";
  if (cleaned.length <= MAX_SCRIPT_ID_LENGTH) return cleaned;
  return cleaned.slice(0, MAX_SCRIPT_ID_LENGTH).replace(/-+$/g, "") || "script";
}

const isScriptRunCommand = Schema.is(SCRIPT_RUN_COMMAND_PATTERN);

export function commandForProjectScript(scriptId: string): KeybindingCommand | null {
  const command = `script.${scriptId}.run`;
  return isScriptRunCommand(command) ? command : null;
}

const [SCRIPT_RUN_PREFIX, , SCRIPT_RUN_SUFFIX] = SCRIPT_RUN_COMMAND_PATTERN.parts;

export function projectScriptIdFromCommand(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed.startsWith(SCRIPT_RUN_PREFIX.literal) || !isScriptRunCommand(trimmed)) return null;
  return trimmed.slice(SCRIPT_RUN_PREFIX.literal.length, -SCRIPT_RUN_SUFFIX.literal.length);
}

/** Shortcuts are keyed by script id per environment, so new ids must avoid every project's. */
export function projectScriptIdsInEnvironment(
  settings: ServerSettings,
  environmentProjects: ReadonlyArray<{ readonly id: ProjectId; readonly scripts: readonly ProjectScript[] }>,
): string[] {
  return [
    ...settings.defaultProjectScripts,
    ...Object.values(settings.projectSettingsOverrides).flatMap((entry) => entry.defaultProjectScripts ?? []),
    ...environmentProjects.flatMap((project) => resolveProjectScripts(settings, project)),
  ].map((script) => script.id);
}

export function nextProjectScriptId(name: string, existingIds: Iterable<string>): string {
  const taken = new Set(Array.from(existingIds));
  const baseId = normalizeScriptId(name);
  if (!taken.has(baseId)) return baseId;

  let suffix = 2;
  while (suffix < 10_000) {
    const candidate = `${baseId}-${suffix}`;
    const safeCandidate =
      candidate.length <= MAX_SCRIPT_ID_LENGTH
        ? candidate
        : `${baseId.slice(0, Math.max(1, MAX_SCRIPT_ID_LENGTH - String(suffix).length - 1))}-${suffix}`;
    if (!taken.has(safeCandidate)) return safeCandidate;
    suffix += 1;
  }
  return `${baseId}-${Date.now()}`.slice(0, MAX_SCRIPT_ID_LENGTH);
}

// ── Keybindings (lib/projectScriptKeybindings.ts) ───────────────────────────

const INVALID_KEYBINDING_MESSAGE = "Invalid keybinding.";
const decodeKeybindingRule = Schema.decodeUnknownOption(KeybindingRuleSchema);

function normalizeKeybindingInput(keybinding: string | null | undefined): string | null {
  const trimmed = keybinding?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

export function decodeProjectScriptKeybindingRule(input: {
  readonly keybinding: string | null | undefined;
  readonly command: KeybindingCommand | null;
}): KeybindingRule | null {
  const normalizedKey = normalizeKeybindingInput(input.keybinding);
  if (!normalizedKey) return null;
  if (input.command === null) throw new Error(INVALID_KEYBINDING_MESSAGE);
  const decoded = decodeKeybindingRule({ key: normalizedKey, command: input.command });
  if (decoded._tag === "None") throw new Error(INVALID_KEYBINDING_MESSAGE);
  return decoded.value;
}

export function keybindingValueForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand | null,
): string | null {
  if (command === null) return null;
  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];
    if (!binding || binding.command !== command || binding.whenAst) continue;
    const parts: string[] = [];
    if (binding.shortcut.modKey) parts.push("mod");
    if (binding.shortcut.ctrlKey) parts.push("ctrl");
    if (binding.shortcut.metaKey) parts.push("meta");
    if (binding.shortcut.altKey) parts.push("alt");
    if (binding.shortcut.shiftKey) parts.push("shift");
    parts.push(binding.shortcut.key === " " ? "space" : binding.shortcut.key === "escape" ? "esc" : binding.shortcut.key);
    return parts.join("+");
  }
  return null;
}

// ── The action list (projectScripts.ts, ProjectScriptsControl.tsx) ──────────

export function primaryProjectScript(scripts: ReadonlyArray<ProjectScript>): ProjectScript | null {
  const regular = scripts.find((script) => !script.runOnWorktreeCreate && !script.runOnSettle);
  return regular ?? scripts.find((script) => !script.runOnSettle) ?? null;
}

/** The `t3.json` actions the project does not already have (same command, or same name ignoring case). */
export function importableFileScripts(
  scripts: ReadonlyArray<ProjectScript>,
  fileScripts: ReadonlyArray<T3ProjectFileScript>,
): T3ProjectFileScript[] {
  return fileScripts.filter(
    (fileScript) =>
      !scripts.some(
        (script) => script.command === fileScript.command || script.name.toLowerCase() === fileScript.name.toLowerCase(),
      ),
  );
}

// ── Terminal reuse (lib/projectScriptTerminal.ts) ───────────────────────────

/**
 * Project actions reuse only an idle drawer terminal (the active one first). Right-panel ids are
 * excluded: one PTY would render in both surfaces. Setup and settle script shells are excluded:
 * their environment differs, so reopening one restarts it and clears the script's output.
 */
export function findReusableProjectScriptTerminal(input: {
  readonly drawerTerminalIds: ReadonlyArray<string>;
  readonly activeTerminalId: string;
  readonly panelTerminalIds: ReadonlySet<string>;
  readonly runningTerminalIds: ReadonlyArray<string>;
  readonly closingTerminalIds: ReadonlyArray<string>;
}): string | null {
  const idleDrawerTerminalIds = input.drawerTerminalIds.filter(
    (terminalId) =>
      T3Shared.TerminalLabels.terminalNumber(terminalId) !== undefined &&
      !input.panelTerminalIds.has(terminalId) &&
      !input.runningTerminalIds.includes(terminalId) &&
      !input.closingTerminalIds.includes(terminalId),
  );
  if (idleDrawerTerminalIds.includes(input.activeTerminalId)) return input.activeTerminalId;
  return idleDrawerTerminalIds[0] ?? null;
}

// ── The editor's form (projectScriptEditor.tsx) ─────────────────────────────

/** Web's `ProjectScriptIcon`s in the picker's order, with a glyph each. */
export const PROJECT_SCRIPT_ICONS: ReadonlyArray<{ readonly id: ProjectScriptIcon; readonly label: string }> = [
  { id: "play", label: "Play" },
  { id: "test", label: "Test" },
  { id: "lint", label: "Lint" },
  { id: "configure", label: "Configure" },
  { id: "build", label: "Build" },
  { id: "debug", label: "Debug" },
];

/** What the editor submits (web's `NewProjectScriptInput`). A missing `keybinding` keeps the current shortcut. */
export interface NewProjectScriptInput extends ProjectScriptInput {
  readonly keybinding?: string | null;
}

export const EMPTY_PROJECT_SCRIPT_INPUT: NewProjectScriptInput = {
  name: "",
  command: "",
  icon: "play",
  runOnWorktreeCreate: false,
  waitForSetup: false,
  runOnSettle: false,
  stopOnSettle: false,
  keybinding: null,
  previewUrl: null,
  autoOpenPreview: false,
};

/** Web's `editorRequestForScript`: the form's starting values for an existing action. */
export function initialInputForScript(script: ProjectScript, keybindings: ResolvedKeybindingsConfig): NewProjectScriptInput {
  return {
    name: script.name,
    command: script.command,
    icon: script.icon,
    runOnWorktreeCreate: script.runOnWorktreeCreate,
    waitForSetup: script.runOnWorktreeCreate && script.async === false,
    runOnSettle: script.runOnSettle ?? false,
    stopOnSettle: script.stopOnSettle ?? false,
    keybinding: keybindingValueForCommand(keybindings, commandForProjectScript(script.id)),
    previewUrl: script.previewUrl ?? null,
    autoOpenPreview: script.autoOpenPreview ?? false,
  };
}

/** Web's `importFileScript` payload: a `t3.json` action as a new action, with no shortcut unless settings can be written. */
export function importPayload(fileScript: T3ProjectFileScript, canWriteSettings: boolean): NewProjectScriptInput {
  return {
    name: fileScript.name,
    command: fileScript.command,
    icon: fileScript.icon ?? "play",
    runOnWorktreeCreate: fileScript.runOnWorktreeCreate ?? false,
    waitForSetup: fileScript.runOnWorktreeCreate === true && fileScript.async === false,
    runOnSettle: fileScript.runOnSettle ?? false,
    stopOnSettle: fileScript.stopOnSettle ?? false,
    ...(canWriteSettings ? { keybinding: null } : {}),
    previewUrl: fileScript.previewUrl ?? null,
    autoOpenPreview: fileScript.previewUrl ? (fileScript.autoOpenPreview ?? false) : false,
  };
}

/** What the form holds while it is open: web's `ProjectScriptEditorForm` state. */
export interface ProjectScriptDraft {
  name: string;
  command: string;
  icon: ProjectScriptIcon;
  runOnWorktreeCreate: boolean;
  waitForSetup: boolean;
  runOnSettle: boolean;
  stopOnSettle: boolean;
  keybinding: string;
  previewUrl: string;
  autoOpenPreview: boolean;
}

export function draftFromInput(input: NewProjectScriptInput): ProjectScriptDraft {
  return {
    name: input.name,
    command: input.command,
    icon: input.icon,
    runOnWorktreeCreate: input.runOnWorktreeCreate,
    waitForSetup: input.waitForSetup,
    runOnSettle: input.runOnSettle,
    stopOnSettle: input.stopOnSettle ?? false,
    keybinding: input.keybinding ?? "",
    previewUrl: input.previewUrl ?? "",
    autoOpenPreview: input.autoOpenPreview,
  };
}

/** One open editor (web's `ProjectScriptEditorRequest` and the form's state): the modal holds it. */
export interface ProjectScriptEditorSession {
  readonly id: number;
  readonly environmentId: string;
  readonly projectId: string;
  /** The action being edited; null for a new one. */
  readonly scriptId: string | null;
  readonly initial: NewProjectScriptInput;
  draft: ProjectScriptDraft;
  /** The id of an action created by a save whose shortcut write then failed: a retry updates it instead of creating another. */
  createdScriptId: string | null;
  /** The next key pressed is the shortcut. */
  recording: boolean;
  /** A save is in flight. */
  saving: boolean;
  error: string | null;
  /** The delete confirmation is showing. */
  confirmingDelete: boolean;
  /** The action was deleted elsewhere while the editor was open; it stays gone, so Save never overwrites a replacement. */
  removed: boolean;
}

let nextEditorSessionId = 1;

export function createProjectScriptEditorSession(input: {
  readonly environmentId: string;
  readonly projectId: string;
  readonly scriptId: string | null;
  readonly initial: NewProjectScriptInput;
  readonly error?: string;
}): ProjectScriptEditorSession {
  return {
    id: nextEditorSessionId++,
    environmentId: input.environmentId,
    projectId: input.projectId,
    scriptId: input.scriptId,
    initial: input.initial,
    draft: draftFromInput(input.initial),
    createdScriptId: null,
    recording: false,
    saving: false,
    error: input.error ?? null,
    confirmingDelete: false,
    removed: false,
  };
}

/**
 * Web's form `submit` after the scope checks: validates name, command and the shortcut, and builds the payload.
 * `scriptIds` are the project's current action ids; the shortcut's command is validated against the id the action will have.
 */
export function buildEditorSubmission(input: {
  readonly session: Pick<ProjectScriptEditorSession, "scriptId" | "initial" | "draft" | "createdScriptId">;
  readonly scriptIds: ReadonlyArray<string>;
  readonly canChangeKeybinding: boolean;
}): { readonly ok: true; readonly scriptId: string | null; readonly payload: NewProjectScriptInput } | { readonly ok: false; readonly error: string } {
  const { session, canChangeKeybinding } = input;
  const { draft } = session;
  const changesKeybinding = (draft.keybinding.trim() || null) !== (session.initial.keybinding?.trim() || null);
  if (changesKeybinding && !canChangeKeybinding) return { ok: false, error: "This connection cannot change keyboard shortcuts." };
  const name = draft.name.trim();
  const command = draft.command.trim();
  if (name.length === 0) return { ok: false, error: "Name is required." };
  if (command.length === 0) return { ok: false, error: "Command is required." };
  const scriptId = session.scriptId ?? session.createdScriptId;
  try {
    const scriptIdForValidation = scriptId ?? nextProjectScriptId(name, input.scriptIds);
    const keybindingRule = decodeProjectScriptKeybindingRule({
      keybinding: draft.keybinding,
      command: commandForProjectScript(scriptIdForValidation),
    });
    const previewUrl = draft.previewUrl.trim();
    return {
      ok: true,
      scriptId,
      payload: {
        name,
        command,
        icon: draft.icon,
        runOnWorktreeCreate: draft.runOnWorktreeCreate,
        waitForSetup: draft.runOnWorktreeCreate && draft.waitForSetup,
        runOnSettle: draft.runOnSettle,
        stopOnSettle: draft.stopOnSettle,
        ...((session.scriptId === null && canChangeKeybinding) || changesKeybinding ? { keybinding: keybindingRule?.key ?? null } : {}),
        previewUrl: previewUrl.length > 0 ? previewUrl : null,
        autoOpenPreview: previewUrl.length > 0 ? draft.autoOpenPreview : false,
      },
    };
  } catch (error) {
    return { ok: false, error: T3State.ClientErrors.thrownErrorMessage(error) ?? "Failed to save action." };
  }
}

// ── Writes (useProjectScriptEditing.ts) ─────────────────────────────────────

type EnvironmentProject = T3State.ModelsState.EnvironmentProject;

export interface ProjectScriptEditingDependencies {
  /** The environment's server settings from its config stream (web's `serverEnvironment.settingsValueAtom`). */
  readonly readSettings: (environmentId: EnvironmentId) => ServerSettings | null;
  /** The environment's server config: its resolved keybindings and whether it reads `projectSettingsOverrides`. */
  readonly readConfig: (
    environmentId: EnvironmentId,
  ) => { readonly keybindings: ResolvedKeybindingsConfig; readonly projectSettingsOverrides: boolean } | null;
  /** Every project of the environment (web's `useProjects()` filtered to it). */
  readonly readProjects: (environmentId: EnvironmentId) => readonly EnvironmentProject[];
  readonly hasScope: (environmentId: EnvironmentId, scope: AuthEnvironmentScope) => boolean;
  /** `server.updateSettings`; resolves with the saved settings. */
  readonly updateSettings: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly patch: ServerSettingsPatch };
  }) => Promise<ProviderCommandResult<ServerSettings>>;
  /** `server.upsertKeybinding`. */
  readonly upsertKeybinding: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: ServerUpsertKeybindingInput;
  }) => Promise<ProviderCommandResult<unknown>>;
  /** `server.removeKeybinding`. */
  readonly removeKeybinding: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: ServerRemoveKeybindingInput;
  }) => Promise<ProviderCommandResult<unknown>>;
}

export interface ProjectScriptsTarget {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
}

function failure(error: Error): ProviderCommandResult<never> {
  return { _tag: "Failure", cause: Cause.fail(error) };
}

function authorizationFailure(message: string): ProviderCommandResult<never> {
  return { _tag: "Failure", cause: Cause.fail(new EnvironmentAuthorizationError({ requiredScope: AuthSettingsWriteScope, message })) };
}

const done: ProviderCommandResult<void> = { _tag: "Success", value: undefined };

function voided(result: ProviderCommandResult<unknown>): ProviderCommandResult<void> {
  return result._tag === "Success" ? done : result;
}

export interface ProjectScriptEditing {
  /** Web's `saveProjectScript`: a new action. `onActionCreated` reports its id once the settings are saved. */
  readonly save: (
    target: ProjectScriptsTarget,
    input: NewProjectScriptInput,
    onActionCreated?: (scriptId: string) => void,
  ) => Promise<ProviderCommandResult<void>>;
  /** Web's `updateProjectScript`. */
  readonly update: (
    target: ProjectScriptsTarget,
    scriptId: string,
    input: NewProjectScriptInput,
    retryingCreation?: boolean,
  ) => Promise<ProviderCommandResult<void>>;
  /** Web's `deleteProjectScript`. */
  readonly remove: (target: ProjectScriptsTarget, scriptId: string) => Promise<ProviderCommandResult<void>>;
}

/** Writes script settings before reconciling shortcuts in environment keybindings. */
export function createProjectScriptEditing(deps: ProjectScriptEditingDependencies): ProjectScriptEditing {
  let queue: Promise<unknown> = Promise.resolve();
  let acknowledged: {
    readonly environmentId: EnvironmentId;
    readonly streamed: ServerSettings | null;
    readonly settings: ServerSettings;
  } | null = null;
  // Each change starts from the last one's saved list, so quick imports do not overwrite each other.
  const enqueue = <A>(run: () => Promise<A>): Promise<A> => {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  };
  const latestSettings = (environmentId: EnvironmentId): ServerSettings | null => {
    const streamed = deps.readSettings(environmentId);
    // Keep the acknowledged write until the config stream catches up with the RPC reply.
    if (acknowledged?.environmentId === environmentId && acknowledged.streamed === streamed) return acknowledged.settings;
    return streamed;
  };

  const persist = async (input: {
    readonly environmentId: EnvironmentId;
    readonly settings: ServerSettings;
    readonly projectId: ProjectId;
    readonly previousScripts: ReadonlyArray<ProjectScript>;
    readonly nextScripts: ReadonlyArray<ProjectScript>;
    readonly keybinding: NewProjectScriptInput["keybinding"];
    readonly keybindingCommand: KeybindingCommand | null;
    readonly onSettingsSaved?: () => void;
  }): Promise<ProviderCommandResult<void>> => {
    const { environmentId, settings } = input;
    const config = deps.readConfig(environmentId);
    const previousKeybinding = keybindingValueForCommand(config?.keybindings ?? [], input.keybindingCommand);
    const isDeletingScript = !input.nextScripts.some((script) => commandForProjectScript(script.id) === input.keybindingCommand);
    const changesKeybinding =
      input.keybinding !== undefined &&
      (input.keybinding?.trim() || null) !== previousKeybinding &&
      (!isDeletingScript || deps.hasScope(environmentId, AuthSettingsWriteScope));
    if (changesKeybinding && !deps.hasScope(environmentId, AuthSettingsWriteScope)) {
      return authorizationFailure("This connection cannot change keyboard shortcuts.");
    }
    let keybindingRule: KeybindingRule | null;
    try {
      keybindingRule = changesKeybinding
        ? decodeProjectScriptKeybindingRule({ keybinding: input.keybinding, command: input.keybindingCommand })
        : null;
    } catch (error) {
      return failure(error instanceof Error ? error : new Error(String(error)));
    }
    const settingsResult = await deps.updateSettings({
      environmentId,
      input: {
        patch:
          config?.projectSettingsOverrides === true
            ? {
                projectSettingsOverrides: {
                  [input.projectId]: { ...settings.projectSettingsOverrides[input.projectId], defaultProjectScripts: input.nextScripts },
                },
              }
            : { projectScriptOverrides: { [input.projectId]: input.nextScripts } },
      },
    });
    if (settingsResult._tag === "Success") {
      acknowledged = { environmentId, streamed: deps.readSettings(environmentId), settings: settingsResult.value };
    }
    const updateResult = voided(settingsResult);
    if (updateResult._tag === "Failure") return updateResult;

    input.onSettingsSaved?.();
    if (!changesKeybinding) return updateResult;
    if (!deps.hasScope(environmentId, AuthSettingsWriteScope)) {
      return authorizationFailure(
        isDeletingScript
          ? "The script was deleted, but its keyboard shortcut could not be removed because permission changed."
          : "The script was saved, but this connection can no longer change keyboard shortcuts.",
      );
    }

    const scriptId = input.keybindingCommand ? projectScriptIdFromCommand(input.keybindingCommand) : null;
    if (!keybindingRule && !input.previousScripts.some((script) => script.id === scriptId)) return updateResult;
    const retainedElsewhere =
      !input.nextScripts.some((script) => script.id === scriptId) &&
      (settings.defaultProjectScripts.some((script) => script.id === scriptId) ||
        Object.entries(settings.projectSettingsOverrides).some(
          ([projectId, entry]) => projectId !== input.projectId && entry.defaultProjectScripts?.some((script) => script.id === scriptId),
        ) ||
        deps
          .readProjects(environmentId)
          .some((other) => other.id !== input.projectId && resolveProjectScripts(settings, other).some((script) => script.id === scriptId)));
    if (!keybindingRule && retainedElsewhere) return updateResult;

    const previousRules = (config?.keybindings ?? []).flatMap((binding) => {
      if (binding.command !== input.keybindingCommand || binding.whenAst) return [];
      const previous = decodeProjectScriptKeybindingRule({
        keybinding: keybindingValueForCommand([binding], input.keybindingCommand),
        command: input.keybindingCommand,
      });
      return previous ? [previous] : [];
    });
    const previous = previousRules.at(-1);
    for (const rule of keybindingRule ? previousRules.slice(0, -1) : previousRules) {
      const result = await deps.removeKeybinding({ environmentId, input: rule });
      if (result._tag === "Failure") return voided(result);
    }
    return keybindingRule
      ? voided(
          await deps.upsertKeybinding({
            environmentId,
            input: previous && previous.key !== keybindingRule.key ? { ...keybindingRule, replace: previous } : keybindingRule,
          }),
        )
      : updateResult;
  };

  const notReady = () => failure(new Error("Connect the environment and try again."));

  const save: ProjectScriptEditing["save"] = (target, input, onActionCreated) =>
    enqueue(async () => {
      const { environmentId, project } = target;
      const settings = latestSettings(environmentId);
      if (settings === null) return notReady();
      const scripts = resolveProjectScripts(settings, project);
      const nextId = nextProjectScriptId(input.name, [
        ...scripts.map((script) => script.id),
        ...projectScriptIdsInEnvironment(settings, deps.readProjects(environmentId)),
      ]);
      const nextScript = buildProjectScript(nextId, input);
      return persist({
        environmentId,
        settings,
        projectId: project.id,
        previousScripts: scripts,
        nextScripts: [...scripts.map((script) => releaseClaimedRoles(script, input)), nextScript],
        keybinding: input.keybinding,
        keybindingCommand: commandForProjectScript(nextId),
        // The editor needs the id even if writing the shortcut fails.
        onSettingsSaved: () => onActionCreated?.(nextId),
      });
    });

  const update: ProjectScriptEditing["update"] = (target, scriptId, input, retryingCreation = false) =>
    enqueue(async () => {
      const { environmentId, project } = target;
      const settings = latestSettings(environmentId);
      if (settings === null) return notReady();
      const scripts = resolveProjectScripts(settings, project);
      const hasScript = scripts.some((script) => script.id === scriptId);
      if (!hasScript && !retryingCreation) return failure(new Error("Script not found."));
      const updatedScript = buildProjectScript(scriptId, input);
      // A retry has a confirmed id even if the settings subscription is still behind.
      const currentScripts = hasScript ? scripts : [...scripts, updatedScript];
      return persist({
        environmentId,
        settings,
        projectId: project.id,
        previousScripts: currentScripts,
        nextScripts: currentScripts.map((script) => (script.id === scriptId ? updatedScript : releaseClaimedRoles(script, input))),
        keybinding: input.keybinding,
        keybindingCommand: commandForProjectScript(scriptId),
      });
    });

  const remove: ProjectScriptEditing["remove"] = (target, scriptId) =>
    enqueue(async () => {
      const { environmentId, project } = target;
      const settings = latestSettings(environmentId);
      if (settings === null) return notReady();
      const scripts = resolveProjectScripts(settings, project);
      return persist({
        environmentId,
        settings,
        projectId: project.id,
        previousScripts: scripts,
        nextScripts: scripts.filter((script) => script.id !== scriptId),
        keybinding: null,
        keybindingCommand: commandForProjectScript(scriptId),
      });
    });

  return { save, update, remove };
}
