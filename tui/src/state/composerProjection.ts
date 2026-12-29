import type { ComposerAttachmentView } from "./composerAttachments.ts";
import { Atom } from "effect/reactivity";
import type { Frame, Key, Rect } from "tui";
import {
  T3Features,
  T3Shared,
  T3State,
  resolveEnvironmentMachineKind,
  type AssistantCitation,
  type ChatAttachment,
  type ComposerContextRecord,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2PromptSuggestion,
  type ServerConfig,
} from "../t3-bridge/index.ts";
import {
  composerRequiresModifier,
  type ComposerTrigger,
} from "../composer/logic.ts";
import {
  activeTriggerAtCursor,
  buildProviderAutocompleteItems,
  composerAutocompleteStatus,
  T3Composer,
  type T3ComposerAutocompleteInput,
  type T3ComposerAutocompleteStatus,
  type T3ComposerAutocompleteSuggestion,
} from "../composer/T3Composer.ts";
import {
  DEFAULT_COMPOSER_RUNTIME_MODE,
  renderComposerControlsBar,
} from "../composer/controlsBar.ts";
import {
  collectProviderSkillsAndCommands,
  resolveActiveWorkspaceCwd,
  resolveEffectiveSkillProvider,
  shouldIncludeLocalSkillFallback,
} from "./providerSkills.ts";
import {
  buildComposerContextChips,
  renderComposerContextStrip,
  type ComposerContextChip,
} from "../ui/composerContext.ts";
import { uiIcons } from "../ui/icons.ts";
import type { ProviderModelOption, TuiAppActions, TuiAppState } from "../ui/types.ts";

/** T3 Code web's default composer placeholder. */
export const DEFAULT_COMPOSER_PLACEHOLDER = "Ask anything. @ files, $ skills, / commands";

export type ComposerModelSelectionSource = "draft" | "thread" | "reported" | "default";
export interface EffectiveComposerModelSelection {
  readonly provider: string;
  readonly model: string;
  /** The selected model's reported or chosen effort, or null when none is known: never an invented `medium`. */
  readonly effort: string | null;
  readonly source: ComposerModelSelectionSource;
  readonly selection: ModelSelection | null;
  readonly reportedSelection: ModelSelection | null;
}

type ComposerThreadItemsInput = Parameters<typeof T3Features.ComposerThreadItems.matchComposerThreadItems>[0];
type ComposerProjectItemsInput = Parameters<typeof T3Features.ComposerThreadItems.matchComposerProjectItems>[0];
type ComposerEnvironmentItemsInput = Parameters<typeof T3Features.ComposerThreadItems.matchComposerEnvironmentItems>[0];
type ComposerModelCandidate = T3Features.ModelSearch.ModelPickerSearchableModel & {
  readonly provider: string;
  readonly model: string;
  readonly instanceId: string;
  readonly label?: string;
};
type ComposerPullRequestEntry = T3Shared.ComposerPullRequestMatches.ComposerPullRequestMatch;
type ComposerPullRequestLinks = Parameters<typeof T3Shared.ComposerPullRequestMatches.composerPullRequestsFromLinks>[0];

type LooseServerConfig = ServerConfig & {
  readonly settings?: {
    readonly defaultModelSelection?: ModelSelection | null;
    readonly fallbackModelSelection?: ModelSelection | null;
  };
};

type ThreadShellLike = {
  readonly id?: string;
  readonly threadId?: string;
  readonly modelSelection?: ModelSelection | null;
  readonly latestRun?: unknown;
  readonly [key: string]: unknown;
};

function shellId(shell: ThreadShellLike): string | null {
  return (shell.id ?? shell.threadId ?? null) as string | null;
}

function selectionFromInput(value: unknown): ModelSelection | null {
  if (!value || typeof value !== "object") return null;
  const selection = value as { instanceId?: unknown; model?: unknown; options?: unknown };
  if (typeof selection.instanceId !== "string" || typeof selection.model !== "string") return null;
  return selection as ModelSelection;
}

export function deriveEffectiveComposerModelSelection(input: {
  readonly activeThreadId?: string | null;
  readonly rawThreadShells?: readonly ThreadShellLike[];
  readonly activeThreadProjection?: unknown;
  readonly serverConfig?: LooseServerConfig | null;
  readonly fallbackProviderModels?: readonly Pick<ProviderModelOption, "provider" | "model" | "pickerReady" | "isUnavailable">[];
  readonly composerControls?: {
    readonly provider?: string;
    readonly model?: string;
    readonly effort?: string;
  } | null;
}): EffectiveComposerModelSelection {
  const projection = input.activeThreadProjection as
    | { thread?: { modelSelection?: unknown }; runs?: readonly unknown[] }
    | null
    | undefined;
  const shell =
    input.rawThreadShells?.find((candidate) => shellId(candidate) === input.activeThreadId) ?? null;
  const threadSelection =
    selectionFromInput(shell?.modelSelection) ?? selectionFromInput(projection?.thread?.modelSelection);
  const reportedSelection = input.activeThreadProjection
    ? selectionFromInput(
        T3State.ThreadExecutionState.deriveReportedModelSelection(input.activeThreadProjection as never),
      )
    : null;
  const liveThreadSelection = reportedSelection ?? threadSelection;
  const source: ComposerModelSelectionSource | null = reportedSelection
    ? "reported"
    : threadSelection
      ? "thread"
      : null;
  const configured =
    liveThreadSelection ??
    selectionFromInput(input.serverConfig?.settings?.defaultModelSelection) ??
    selectionFromInput(input.serverConfig?.settings?.fallbackModelSelection);
  const providerConfig = configured
    ? input.serverConfig?.providers.find((provider) => provider.instanceId === configured.instanceId)
    : undefined;
  const normalizeForProvider = (model: string, provider: { readonly driver?: unknown; readonly instanceId?: unknown } | undefined) =>
    (T3Shared.ModelShared.normalizeModelSlug(
      model,
      (typeof provider?.driver === "string" ? provider.driver : typeof provider?.instanceId === "string" ? provider.instanceId : "") as never,
    ) ?? model);
  const normalize = (model: string) => normalizeForProvider(model, providerConfig);
  const manual = input.composerControls;
  if (configured) {
    const descriptors = providerConfig?.models ?? [];
    const upstreamEffort =
      T3State.ThreadExecutionState.formatModelSelectionEffort(
        configured,
        descriptors as never,
        (reportedSelection ?? undefined) as never,
      ) ?? T3State.ThreadExecutionState.formatSelectedEffort(configured, (descriptors.find((model) => model.slug === configured.model)?.capabilities?.optionDescriptors ?? []) as never);
    const rawOptions = configured.options as Record<string, unknown> | null | undefined;
    const directEffort = rawOptions && typeof rawOptions === "object"
      ? Object.values(rawOptions).find((value): value is string => typeof value === "string" && value.length > 0) ?? null
      : null;
    const effort = upstreamEffort ?? directEffort ?? manual?.effort ?? null;
    return {
      provider: configured.instanceId,
      model: normalize(configured.model),
      effort,
      source: source ?? "default",
      selection: configured,
      reportedSelection,
    };
  }
  if (manual?.provider && manual.model) {
    return {
      provider: manual.provider,
      model: normalize(manual.model),
      effort: manual.effort ?? null,
      source: "draft",
      selection: null,
      reportedSelection,
    };
  }
  if (input.fallbackProviderModels !== undefined) {
    const firstOption = input.fallbackProviderModels.find((option) => option.pickerReady !== false && option.isUnavailable !== true);
    const firstProvider = input.serverConfig?.providers.find((provider) => provider.instanceId === firstOption?.provider);
    return {
      provider: firstOption?.provider ?? "",
      model: firstOption ? normalizeForProvider(firstOption.model, firstProvider) : "",
      effort: manual?.effort ?? null,
      source: "default",
      selection: null,
      reportedSelection,
    };
  }
  const firstProvider = input.serverConfig?.providers.find((provider) => (provider.models ?? []).length > 0);
  const firstModel = firstProvider?.models?.[0];
  return {
    provider: firstProvider?.instanceId ?? "",
    model: firstModel ? normalizeForProvider(firstModel.slug, firstProvider) : "",
    effort: manual?.effort ?? null,
    source: "default",
    selection: null,
    reportedSelection,
  };
}

export type ComposerSendShortcut = "enter" | "mod-enter" | "mod-enter-multiline";
export type ComposerSubmissionAction = "submit" | "newline" | "ignore";
export interface ComposerSubmissionResolution {
  readonly action: ComposerSubmissionAction;
  readonly dispatchMode: ReturnType<typeof T3State.ComposerDispatchState.resolveComposerDispatchMode> | null;
  readonly submissionIntent: "foreground" | "background" | "alternate" | null;
  readonly requiresModifier: boolean;
  readonly blockedByCompaction: boolean;
  readonly runsLocally: boolean;
}

export interface ComposerCompactionInput {
  readonly compactCommandIsActive?: boolean;
  readonly compactionRunning?: boolean;
  readonly steersDuringCompaction?: boolean;
  readonly run?: unknown;
  readonly messages?: readonly unknown[];
}

/** Whether a `/fork` draft is run by the composer (web `composerRunsDraftLocally`'s `fork`). */
export function forkRunsLocally(state: {
  readonly queuedRunEdit?: unknown;
  readonly pendingApproval?: unknown;
  readonly pendingUserInput?: unknown;
  readonly composerAttachments?: readonly unknown[];
  readonly pendingContextReferences?: readonly unknown[];
}): boolean {
  return (
    state.queuedRunEdit == null &&
    state.pendingApproval == null &&
    state.pendingUserInput == null &&
    (state.composerAttachments?.length ?? 0) === 0 &&
    (state.pendingContextReferences?.length ?? 0) === 0
  );
}

export function resolveComposerSubmission(input: {
  readonly prompt: string;
  readonly sendShortcut?: ComposerSendShortcut;
  readonly key?: Pick<Key, "ctrl" | "alt" | "shift"> | null;
  readonly running?: boolean;
  readonly alternateModifier?: boolean;
  readonly activeTurnDefault?: "steer" | "queue";
  readonly canSteer?: boolean;
  readonly compaction?: ComposerCompactionInput;
  readonly localCommand?: boolean;
  readonly sideChat?: boolean;
  readonly usageLimits?: boolean;
  readonly codexFeedback?: boolean;
  readonly freshSession?: boolean;
  readonly fork: boolean;
  readonly holdsOnlyText?: boolean;
}): ComposerSubmissionResolution {
  const sendShortcut = input.sendShortcut ?? "enter";
  const requiresModifier = composerRequiresModifier(sendShortcut, input.prompt);
  const key = input.key ?? null;
  const hasModifier = key?.ctrl === true;
  const wantsNewline = key?.shift === true || key?.alt === true;
  const blockedByCompaction = T3State.ComposerDispatchState.compactionBlocksSteering({
    compactCommandIsActive: input.compaction?.compactCommandIsActive ?? false,
    compactionRunning: input.compaction?.compactionRunning ?? false,
    steersDuringCompaction: input.compaction?.steersDuringCompaction ?? false,
    run: input.compaction?.run as never,
    messages: (input.compaction?.messages ?? []) as never,
  });
  const canSteer = input.canSteer ?? !blockedByCompaction;
  const alternate = input.alternateModifier === true;
  const dispatchMode = T3State.ComposerDispatchState.resolveComposerDispatchMode({
    running: input.running === true,
    alternateModifier: alternate,
    activeTurnDefault: input.activeTurnDefault ?? "steer",
    canSteer,
  });
  const runsLocally = T3State.ComposerDispatchState.composerRunsDraftLocally({
    sideChat: input.sideChat === true,
    usageLimits: input.usageLimits === true,
    codexFeedback: input.codexFeedback === true,
    freshSession: input.freshSession === true,
    fork: input.fork,
    holdsOnlyText: input.holdsOnlyText ?? true,
    text: input.prompt,
  });
  if (wantsNewline || (requiresModifier && !hasModifier)) {
    return {
      action: input.key === null ? "submit" : "newline",
      dispatchMode: null,
      submissionIntent: null,
      requiresModifier,
      blockedByCompaction,
      runsLocally,
    };
  }
  return {
    action: "submit",
    dispatchMode,
    submissionIntent: alternate ? "alternate" : "foreground",
    requiresModifier,
    blockedByCompaction,
    runsLocally,
  };
}

export interface ComposerWorkspacePathEntry {
  readonly path: string;
  readonly kind?: "file" | "directory";
  readonly parentPath?: string;
  readonly modifiedAt?: number;
}

export interface UnifiedComposerSuggestion extends T3ComposerAutocompleteSuggestion {
  readonly id: string;
  readonly type:
    | "path"
    | "thread"
    | "environment"
    | "model"
    | "project"
    | "slash-command"
    | "provider-slash-command"
    | "skill"
    | "pull-request";
  readonly payload?: unknown;
}

function includesQuery(values: readonly string[], query: string): boolean {
  const normalized = query.trim().toLowerCase();
  return normalized.length === 0 || values.some((value) => value.toLowerCase().includes(normalized));
}

function fileReplacement(path: string): string {
  return `${/\s|[()[\]@]/.test(path) ? T3Shared.ComposerTrigger.serializeComposerFileLink(path) : `@${path}`} `;
}

function basenameOf(path: string): string {
  const normalized = path.replace(/\/+$/u, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || normalized;
}

function parentDirectoryOf(path: string): string {
  const normalized = path.replace(/\/+$/u, "");
  const index = normalized.lastIndexOf("/");
  return index <= 0 ? "" : normalized.slice(0, index);
}

type PullRequestRowSource = {
  readonly number: number;
  readonly repository: string;
  readonly title?: string;
  readonly state?: string;
  readonly isDraft?: boolean;
};

function pullRequestIcon(entry: PullRequestRowSource): Pick<T3ComposerAutocompleteSuggestion, "icon" | "iconTone"> {
  const icon = uiIcons().pullRequest;
  if (entry.isDraft === true) return { icon, iconTone: "muted" };
  switch (entry.state?.toLowerCase()) {
    case "merged":
      return { icon, iconTone: "accent" };
    case "closed":
      return { icon, iconTone: "danger" };
    default:
      return { icon, iconTone: "success" };
  }
}

export interface UnifiedComposerSuggestionInput {
  readonly trigger: ComposerTrigger | null;
  readonly environmentId?: EnvironmentId | null;
  readonly activeThreadId?: string | null;
  readonly threadShells?: ComposerThreadItemsInput["shells"];
  readonly projects?: ComposerProjectItemsInput["projects"];
  readonly environments?: ComposerEnvironmentItemsInput["environments"];
  readonly linkedEnvironments?: ReadonlyMap<EnvironmentId, string> | readonly (readonly [EnvironmentId, string])[];
  readonly workspaceEntries?: readonly ComposerWorkspacePathEntry[];
  readonly workspaceFiles?: readonly string[];
  readonly diffFiles?: readonly { path: string; additions?: number; deletions?: number }[];
  readonly serverConfig?: ServerConfig | null;
  /** Picker-visible catalog rows; when supplied, raw server providers outside it never become model mentions. */
  readonly providerModelOptions?: readonly Pick<ProviderModelOption, "provider" | "model" | "pickerReady" | "isUnavailable" | "isLegacy">[];
  readonly activeProjectId?: string | null;
  readonly selectedProvider?: string | null;
  /** Provider used to resolve `/` and `$` skills; defaults to `selectedProvider`. Unmatched values fall back to all usable providers. */
  readonly skillProvider?: string | null;
  readonly workspaceCwd?: string | null;
  readonly showSkillsInSlashMenu?: boolean;
  /** Merge local skill folders into the server catalog (see `shouldIncludeLocalSkillFallback`). */
  readonly includeLocalFallback?: boolean;
  /** Forces the provider-skills `scanning` state while a workspace snapshot request is in flight. */
  readonly providerSkillsScanning?: boolean;
  readonly pullRequestEntries?: readonly ComposerPullRequestEntry[];
  readonly threadPullRequests?: ComposerPullRequestLinks;
  readonly pullRequestProjectId?: string | null;
  readonly pullRequestRepository?: string | null;
  readonly localSlashCommands?: readonly T3ComposerAutocompleteSuggestion[];
  readonly now?: number;
}

export function buildUnifiedComposerSuggestions(
  input: UnifiedComposerSuggestionInput,
): UnifiedComposerSuggestion[] {
  const trigger = input.trigger;
  if (!trigger) return [];
  const query = trigger.query;
  const now = input.now ?? Date.now();

  if (trigger.kind === "path") {
    const out: UnifiedComposerSuggestion[] = [];
    const linked = new Map<EnvironmentId, string>(input.linkedEnvironments ?? []);
    if (input.environmentId != null) {
      const environmentId = input.environmentId;
      for (const item of T3Features.ComposerThreadItems.matchComposerThreadItems({
        shells: input.threadShells ?? [],
        environmentId,
        linkedEnvironments: linked,
        excludeThreadId: (input.activeThreadId ?? null) as ComposerThreadItemsInput["excludeThreadId"],
        query,
        now,
        threadOpens: T3State.ThreadSearchState.appThreadOpens,
      })) {
        out.push({
          id: item.id,
          type: "thread",
          value: item.label,
          label: `@${item.label}`,
          replacement: `[${item.label}](t3-context://v1/thread/${item.thread.threadId}) `,
          description: item.description,
          payload: item,
        });
      }
      for (const item of T3Features.ComposerThreadItems.matchComposerEnvironmentItems({
        environments: input.environments ?? [],
        query,
        linkedEnvironments: linked,
        environmentId,
      })) {
        out.push({
          id: item.id,
          type: "environment",
          value: item.label,
          label: `@${item.label}`,
          replacement: `[${item.label}](t3-context://v1/environment/${item.environmentId}) `,
          description: item.description,
          payload: item,
        });
      }
    }
    const mentionable = input.providerModelOptions === undefined
      ? null
      : new Set(
          input.providerModelOptions
            .filter((option) => option.pickerReady !== false && option.isUnavailable !== true && option.isLegacy !== true)
            .map((option) => `${option.provider}\u0000${option.model}`),
        );
    const providers = (input.serverConfig?.providers ?? [])
      .filter((provider) => input.selectedProvider == null || provider.instanceId === input.selectedProvider)
      .map((provider) => mentionable === null
        ? provider
        : {
            ...provider,
            models: (provider.models ?? []).filter((model) => mentionable.has(`${provider.instanceId}\u0000${model.slug}`)),
          });
    for (const provider of providers) {
      const candidates: ComposerModelCandidate[] = provider.models.flatMap((model) =>
        model.isLegacy
          ? []
          : [
              {
                provider: provider.driver,
                model: (T3Shared.ModelShared.normalizeModelSlug(model.slug, provider.driver) ?? model.slug),
                instanceId: provider.instanceId,
                name: model.name,
                shortName: model.shortName ?? model.name,
                ...(model.subProvider == null ? {} : { subProvider: model.subProvider }),
                driverKind: provider.driver,
                providerDisplayName: provider.displayName ?? provider.instanceId,
              },
            ],
      );
      for (const { candidate: mention } of T3Features.ComposerModelMentions.rankComposerModelMentions(
        candidates,
        query,
        (candidate) => candidate,
      )) {
        out.push({
          id: `model:${mention.instanceId}/${mention.model}`,
          type: "model",
          value: mention.model,
          label: `@${mention.label ?? mention.model}`,
          replacement: `${T3Features.ComposerModelMentions.formatComposerModelMention(mention.instanceId, mention.model)} `,
          description: provider.displayName ?? provider.instanceId,
          payload: mention,
        });
      }
    }
    if (input.environmentId != null) {
      for (const item of T3Features.ComposerThreadItems.matchComposerProjectItems({
        projects: input.projects ?? [],
        query,
        environmentId: input.environmentId,
      })) {
      out.push({
        id: item.id,
        type: "project",
        value: item.label,
        label: `@${item.label}`,
        replacement: `@${item.label} `,
        description: "project",
        payload: item,
      });
      }
    }
    const seenPaths = new Set<string>();
    const pushPath = (entry: ComposerWorkspacePathEntry) => {
      if (seenPaths.has(entry.path) || !includesQuery([entry.path], query)) return;
      seenPaths.add(entry.path);
      const directory = entry.kind === "directory";
      const icons = uiIcons();
      out.push({
        id: `path:${entry.path}`,
        type: "path",
        value: entry.path,
        // Web: the basename is the label and the parent directory is the description.
        label: basenameOf(entry.path).normalize("NFC"),
        replacement: fileReplacement(entry.path),
        description: parentDirectoryOf(entry.path).normalize("NFC"),
        icon: directory ? icons.folder : icons.file,
        iconTone: directory ? "accent" : "muted",
        payload: entry,
      });
    };
    for (const file of input.diffFiles ?? []) pushPath({ path: file.path, kind: "file" });
    for (const entry of input.workspaceEntries ?? []) pushPath(entry);
    for (const path of input.workspaceFiles ?? []) pushPath({ path, kind: "file" });
    return out.slice(0, 20);
  }

  if (trigger.kind === "slash-command" || trigger.kind === "skill") {
    const providerProjection = collectProviderSkillsAndCommands({
      serverConfig: input.serverConfig ?? null,
      workspaceCwd: input.workspaceCwd ?? null,
      activeProjectId: input.activeProjectId ?? null,
      selectedProvider: input.skillProvider ?? input.selectedProvider ?? null,
      showSkillsInSlashMenu: input.showSkillsInSlashMenu,
      ...(input.includeLocalFallback === undefined ? {} : { includeLocalFallback: input.includeLocalFallback }),
      ...(input.providerSkillsScanning === undefined ? {} : { scanning: input.providerSkillsScanning }),
    });
    return buildProviderAutocompleteItems({
      trigger,
      skills: providerProjection.skills,
      providerSlashCommands: providerProjection.providerSlashCommands,
      localSlashCommands: input.localSlashCommands,
      showSkillsInSlashMenu: input.showSkillsInSlashMenu,
    });
  }

  const entries = input.pullRequestEntries ?? [];
  const linked = T3Shared.ComposerPullRequestMatches.composerPullRequestsFromLinks(
    input.threadPullRequests ?? [], input.pullRequestProjectId ?? "",
  );
  const keyOf = (entry: ComposerPullRequestEntry) => `${entry.repository}#${entry.number}`;
  const filtered = T3Shared.ComposerPullRequestMatches.filterComposerPullRequestMatches({
    entries,
    linked,
    projectId: input.pullRequestProjectId ?? "",
    repository: input.pullRequestRepository ?? "",
    query,
    limit: 12,
    keyOf,
  });
  const ranked = T3Shared.ComposerPullRequestMatches.withLinkedComposerPullRequestsFirst({
    matches: filtered,
    linked,
    query,
    limit: 12,
    keyOf,
  });
  const currentRepository = (input.pullRequestRepository ?? "").trim().toLowerCase();
  return ranked.map((entry) => {
    const source = entry as PullRequestRowSource;
    const title = source.title ?? `#${entry.number}`;
    return {
      id: `pull-request:${entry.repository}#${entry.number}`,
      type: "pull-request" as const,
      value: String(entry.number),
      // Web: `#N` is the label; the description is the title, prefixed by the repository when it is not this project's.
      label: `#${entry.number}`,
      replacement: `#${entry.number} `,
      description: entry.repository.trim().toLowerCase() === currentRepository ? title : `${entry.repository} · ${title}`,
      ...pullRequestIcon(source),
      payload: entry,
    };
  });
}

export interface ComposerPromptSuggestionState {
  readonly text: string;
  readonly runId?: string;
  readonly visible: boolean;
}

export function projectPromptSuggestion(input: {
  readonly suggestion?: OrchestrationV2PromptSuggestion | string | null;
  readonly draft: string;
  readonly dismissedRunId?: string | null;
}): ComposerPromptSuggestionState | null {
  const raw = input.suggestion;
  const suggestion = typeof raw === "string" ? { text: raw } : raw;
  const text = suggestion?.text?.trimEnd() ?? "";
  if (text.length === 0) return null;
  if (suggestion && "runId" in suggestion && input.dismissedRunId === suggestion.runId) return null;
  return {
    text,
    ...(suggestion && "runId" in suggestion ? { runId: suggestion.runId } : {}),
    visible: input.draft.length === 0,
  };
}

export interface ComposerProjectionState extends Omit<TuiAppState, "clientSettings"> {
  readonly clientSettings?: {
    readonly sendShortcut?: ComposerSendShortcut;
    readonly followUpBehavior?: "steer" | "queue";
    readonly showSkillsInSlashMenu?: boolean;
  } | null;
  readonly promptSuggestion?: OrchestrationV2PromptSuggestion | string | null;
  readonly pendingContextReferences?: readonly ComposerContextRecord[];
  readonly composerAttachments?: readonly ComposerAttachmentView[];
  readonly composerCitations?: readonly AssistantCitation[];
  readonly workspaceEntries?: readonly ComposerWorkspacePathEntry[];
  readonly composerRunning?: boolean;
  readonly composerCanSteer?: boolean;
  readonly composerCompaction?: ComposerCompactionInput;
}

export interface ComposerProjection {
  readonly modelSelection: EffectiveComposerModelSelection;
  readonly trigger: ComposerTrigger | null;
  readonly suggestions: UnifiedComposerSuggestion[];
  /** Status row for the active trigger when it has no suggestions (`null` otherwise). */
  readonly autocompleteStatus: T3ComposerAutocompleteStatus | null;
  readonly promptSuggestion: ComposerPromptSuggestionState | null;
  readonly contextChips: ComposerContextChip[];
  readonly submission: ComposerSubmissionResolution;
}

export function projectComposerState(
  state: ComposerProjectionState,
  options: {
    readonly key?: Pick<Key, "ctrl" | "alt" | "shift"> | null;
    readonly now?: number;
    readonly localSlashCommands?: readonly T3ComposerAutocompleteSuggestion[];
    /** Real caret offset; defaults to end-of-draft. Drives `@`, `#`, `/`, `$` trigger detection. */
    readonly cursor?: number | null;
  } = {},
): ComposerProjection {
  const trigger = activeTriggerAtCursor(state.composerDraft, options.cursor);
  const modelSelection = deriveEffectiveComposerModelSelection({
    activeThreadId: state.activeThreadId,
    rawThreadShells: (state.rawThreadShells ?? []) as never,
    activeThreadProjection: state.activeThreadProjection,
    serverConfig: state.serverConfig,
    fallbackProviderModels: state.settings.providerModels ?? [],
    composerControls: state.composerControls,
  });
  const pullRequestEntries = (state.pullRequestEntries ?? []) as readonly ComposerPullRequestEntry[];
  const threadPullRequests = state.activeThreadProjection?.thread.pullRequests ?? [];
  const pullRequestRepository =
    threadPullRequests.find((link) => typeof link.repository === "string" && link.repository.length > 0)?.repository ??
    pullRequestEntries.find((entry) => entry.projectId === state.activeProjectId && entry.repository.length > 0)?.repository ??
    pullRequestEntries[0]?.repository ??
    null;
  const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
  const activeProject = state.projects.find((project) => project.id === (activeThread?.projectId ?? state.activeProjectId));
  const workspaceCwd = resolveActiveWorkspaceCwd({
    activeDraft: state.activeDraft,
    activeThread,
    activeProject,
    serverConfig: state.serverConfig,
  });
  const skillProvider =
    resolveEffectiveSkillProvider({
      composerControls: state.composerControls,
      activeThread,
      activeDraft: state.activeDraft as { readonly provider?: string | null } | null | undefined,
      settings: state.settings,
      serverConfig: state.serverConfig,
      activeProjectId: state.activeProjectId,
    }) ?? modelSelection.provider;
  const suggestions = buildUnifiedComposerSuggestions({
    trigger,
    environmentId: state.environments?.[0]?.environmentId as EnvironmentId | undefined,
    activeThreadId: state.activeThreadId,
    threadShells: state.rawThreadShells ?? [],
    projects: state.rawProjects ?? [],
    environments: (state.environments ?? []).map((environment) => ({ environmentId: environment.environmentId as EnvironmentId, label: environment.label ?? environment.environmentId, machine: resolveEnvironmentMachineKind(environment.serverConfig ?? null) })),
    workspaceEntries: state.workspaceEntries,
    workspaceFiles: state.workspaceFiles,
    diffFiles: state.diffFiles,
    serverConfig: state.serverConfig,
    activeProjectId: state.activeProjectId,
    providerModelOptions: state.settings.providerModels ?? [],
    selectedProvider: modelSelection.provider,
    skillProvider,
    workspaceCwd,
    showSkillsInSlashMenu: state.clientSettings?.showSkillsInSlashMenu,
    includeLocalFallback: shouldIncludeLocalSkillFallback(state.serverConfig, workspaceCwd, state.activeProjectId),
    providerSkillsScanning: state.providerSkillsScanning === true,
    pullRequestEntries,
    threadPullRequests,
    pullRequestProjectId: state.activeProjectId,
    pullRequestRepository,
    localSlashCommands: options.localSlashCommands,
    now: options.now,
  });
  const promptSuggestion = projectPromptSuggestion({
    suggestion: state.promptSuggestion,
    draft: state.composerDraft,
  });
  return {
    modelSelection,
    trigger,
    suggestions,
    autocompleteStatus:
      suggestions.length === 0
        ? composerAutocompleteStatus(trigger, {
            scanning: state.providerSkillsScanning === true,
            pullRequestsAvailable: pullRequestRepository !== null,
          })
        : null,
    promptSuggestion,
    contextChips: buildComposerContextChips({
      pendingContextReferences: state.pendingContextReferences,
      attachments: state.composerAttachments,
      citations: state.composerCitations,
    }),
    submission: resolveComposerSubmission({
      prompt: state.composerDraft,
      sendShortcut: state.clientSettings?.sendShortcut ?? "enter",
      key: options.key,
      running: state.composerRunning ?? state.canStopRun === true,
      activeTurnDefault: state.clientSettings?.followUpBehavior ?? "steer",
      canSteer: state.composerCanSteer,
      compaction: state.composerCompaction,
      fork: forkRunsLocally(state),
    }),
  };
}

export function createComposerProjectionAtom(
  stateAtom: Atom.Atom<ComposerProjectionState>,
  options: Parameters<typeof projectComposerState>[1] = {},
): Atom.Atom<ComposerProjection> {
  return Atom.make((get) => projectComposerState(get(stateAtom), options));
}

export interface ComposerWorkspacePathSearchTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly query: string;
}

export interface WorkspacePathSearchState {
  readonly target: ComposerWorkspacePathSearchTarget;
  readonly entries: readonly ComposerWorkspacePathEntry[];
  readonly pending: boolean;
  readonly error: string | null;
  readonly generation: number;
}

function targetKey(target: ComposerWorkspacePathSearchTarget): string {
  return `${target.environmentId}\0${target.cwd}\0${target.query}`;
}

export function createRecursiveWorkspacePathSearchCoordinator(options: {
  readonly search: (
    target: ComposerWorkspacePathSearchTarget,
  ) => readonly ComposerWorkspacePathEntry[] | Promise<readonly ComposerWorkspacePathEntry[]>;
}) {
  const initial = (target: ComposerWorkspacePathSearchTarget): WorkspacePathSearchState => ({
    target,
    entries: [],
    pending: false,
    error: null,
    generation: 0,
  });
  const family = Atom.family((key: string) => {
    const [environmentId = "", cwd = "", query = ""] = key.split("\0");
    return Atom.make(initial({ environmentId: environmentId as EnvironmentId, cwd, query }));
  });
  const atomFor = (target: ComposerWorkspacePathSearchTarget) => family(targetKey(target));
  return {
    atom: atomFor,
    request: async (
      registry: {
        get: (atom: Atom.Atom<WorkspacePathSearchState>) => WorkspacePathSearchState;
        set: (atom: Atom.Atom<WorkspacePathSearchState>, value: WorkspacePathSearchState) => void;
      },
      target: ComposerWorkspacePathSearchTarget,
    ) => {
      const atom = atomFor(target);
      const generation = registry.get(atom).generation + 1;
      registry.set(atom, { ...registry.get(atom), target, pending: true, error: null, generation });
      try {
        const entries = await options.search(target);
        if (registry.get(atom).generation !== generation) return false;
        registry.set(atom, { target, entries, pending: false, error: null, generation });
        return true;
      } catch (error) {
        if (registry.get(atom).generation !== generation) return false;
        registry.set(atom, {
          ...registry.get(atom),
          pending: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
  };
}

export interface ComposerSubmissionPayload {
  readonly text: string;
  readonly providerText: string;
  readonly attachments: readonly ChatAttachment[];
  readonly context: { readonly version: 1; readonly records: readonly ComposerContextRecord[] };
  readonly dispatchMode: ComposerSubmissionResolution["dispatchMode"];
}

export function buildComposerSubmissionPayload(input: {
  readonly text: string;
  readonly pendingContextReferences?: readonly ComposerContextRecord[];
  readonly attachments?: readonly ChatAttachment[];
  readonly resolution?: ComposerSubmissionResolution;
}): ComposerSubmissionPayload {
  const records = input.pendingContextReferences ?? [];
  return {
    text: input.text,
    providerText: T3Shared.ComposerContextReferences.projectComposerContextForProvider({
      text: input.text,
      records,
    }),
    attachments: input.attachments ?? [],
    context: { version: 1, records },
    dispatchMode: input.resolution?.dispatchMode ?? null,
  };
}

export interface ComposerSurfaceOptions {
  readonly state: ComposerProjectionState | (() => ComposerProjectionState);
  readonly actions: Partial<TuiAppActions>;
  readonly placeholder?: string;
  readonly id?: string;
  readonly composerId?: string;
  readonly onSubmitPayload?: (payload: ComposerSubmissionPayload) => void;
  readonly onAcceptSuggestion?: (suggestion: UnifiedComposerSuggestion) => void;
  readonly onRemoveContextChip?: (chip: ComposerContextChip) => void;
  readonly providerModels?: readonly ProviderModelOption[];
  readonly localSlashCommands?: readonly T3ComposerAutocompleteSuggestion[];
}

function readSurfaceState(input: ComposerSurfaceOptions["state"]): ComposerProjectionState {
  return typeof input === "function" ? input() : input;
}

export function createComposerSurface(options: ComposerSurfaceOptions) {
  const read = () => readSurfaceState(options.state);
  const projection = () => projectComposerState(read(), { localSlashCommands: options.localSlashCommands });
  const updateDraft = (text: string) => options.actions.updateComposerDraft?.(text);
  const submit = () => {
    const current = projection();
    const payload = buildComposerSubmissionPayload({
      text: read().composerDraft,
      pendingContextReferences: read().pendingContextReferences,
      attachments: read().composerAttachments,
      resolution: current.submission,
    });
    options.onSubmitPayload?.(payload);
    options.actions.submitComposer?.(payload.text);
    return payload;
  };
  const acceptPromptSuggestion = () => {
    const state = read();
    const suggestion = projectPromptSuggestion({
      suggestion: state.promptSuggestion,
      draft: state.composerDraft,
    });
    if (!suggestion?.visible) return false;
    updateDraft(suggestion.text);
    return true;
  };
  const keyHandler = (key: Key): boolean => {
    if (key.event === "release") return false;
    if (key.name === "tab" && !key.ctrl && !key.alt) return acceptPromptSuggestion();
    if (key.name === "enter") {
      const state = read();
      const resolution = resolveComposerSubmission({
        prompt: state.composerDraft,
        sendShortcut: state.clientSettings?.sendShortcut ?? "enter",
        key,
        running: state.composerRunning ?? state.canStopRun === true,
        alternateModifier: key.ctrl && key.shift,
        activeTurnDefault: state.clientSettings?.followUpBehavior ?? "steer",
        canSteer: state.composerCanSteer,
        compaction: state.composerCompaction,
        fork: forkRunsLocally(state),
      });
      if (resolution.action === "submit") {
        submit();
        return true;
      }
    }
    return false;
  };
  const render = (frame: Frame, rect: Rect) => {
    const state = read();
    const projected = projection();
    if (rect.rows >= 3 && projected.contextChips.length > 0) {
      renderComposerContextStrip(frame, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 }, {
        chips: projected.contextChips,
        ...(options.onRemoveContextChip === undefined ? {} : { onRemove: options.onRemoveContextChip }),
      });
    }
    const controlsY = rect.y + (projected.contextChips.length > 0 ? 1 : 0);
    const controlsState = {
      ...state,
      composerControls: {
        provider: projected.modelSelection.provider,
        model: projected.modelSelection.model,
        ...(projected.modelSelection.effort === null ? {} : { effort: projected.modelSelection.effort }),
        runtimeMode: state.composerControls?.runtimeMode ?? DEFAULT_COMPOSER_RUNTIME_MODE,
        interactionMode: state.composerControls?.interactionMode ?? "default",
      },
    } as TuiAppState;
    renderComposerControlsBar(
      frame,
      { x: rect.x, y: controlsY, columns: rect.columns, rows: 1 },
      controlsState,
      options.actions as TuiAppActions,
      { providerModels: options.providerModels },
    );
    const fieldY = controlsY + 1;
    const ghost = projected.promptSuggestion?.visible ? projected.promptSuggestion.text : undefined;
    T3Composer.Root(
      frame,
      {
        id: options.composerId ?? "t3-composer-surface",
        label: "Composer",
        value: state.composerDraft,
        onValueChange: updateDraft,
        placeholder: options.placeholder ?? DEFAULT_COMPOSER_PLACEHOLDER,
        ...(ghost === undefined ? {} : { promptSuggestion: ghost }),
        onSubmit: () => submit(),
        sendShortcut: state.clientSettings?.sendShortcut ?? "enter",
        isRunning: state.composerRunning ?? state.canStopRun === true,
      },
      (composer) => {
        T3Composer.Field(composer, {
          x: rect.x,
          y: fieldY,
          columns: rect.columns,
          rows: Math.max(1, rect.y + rect.rows - fieldY),
        });
      },
    );
  };
  return {
    projection,
    render,
    controlsBar: render,
    contextStrip: render,
    keyHandler,
    submit,
    acceptPromptSuggestion,
    buildSubmissionPayload: () =>
      buildComposerSubmissionPayload({
        text: read().composerDraft,
        pendingContextReferences: read().pendingContextReferences,
        attachments: read().composerAttachments,
        resolution: projection().submission,
      }),
    suggestions: () => projection().suggestions,
  };
}

export type { T3ComposerAutocompleteInput };
