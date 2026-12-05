import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve, sep } from "node:path";
import {
  runApp,
  text,
  type Frame,
  type Key,
  type Line,
  type Rect,
  type Styles,
  type Theme,
} from "tui";
import {
  ComposerDraftStore,
  ComposerPromptHistory,
  ComposerStashStore,
  T3Composer,
  detectComposerTrigger,
  renderComposerControlsBar,
  buildProviderAutocompleteSuggestions,
  type T3ComposerAutocompleteSuggestion,
} from "./composer/index.ts";
import {
  DiffView,
  createCachedHighlighter,
  createHighlightedMarkdown,
  createNativeHighlightedMarkdown,
  createNativeMarkdownBackend,
  createRuneHighlightBackend,
  renderRightPanel,
  type CachedHighlighter,
  type HighlightBackend,
  type HighlightedMarkdown,
} from "./diff/index.ts";
import {
  discoverLocalT3Server,
  loadClientSettings,
  parseCliConnectionArgs,
  type CliConnectionArgs,
} from "./platform/index.ts";
import { createLiveTtyOutput, resolveTtyWinsizeLibPath, type LiveTtyOutput } from "./platform/liveTtyOutput.ts";
import { getNodeFfi } from "./platform/nodeFfi.ts";
import { probeTerminalBackgroundOsc11 } from "./platform/terminalTheme.ts";
import { createKeybindingAwareGlobalHandler } from "./platform/keybindings.ts";
import { createOlderSettledShelfController, type OlderSettledShelfSnapshot } from "./state/olderSettledShelf.ts";
import { projectComposerState } from "./state/composerProjection.ts";
import { createProviderSkillsProjectionValue } from "./state/providerSkills.ts";
import { createGhosttyVtTerminalEmulator } from "./terminal/ghosttyBackend.ts";
import {
  createInitialAppState,
  createLiveTerminalController,
  createLiveTuiStore,
  createLocalTuiStore,
  createOfflineTerminalController,
  type CreateLiveTuiStoreOptions,
  type LiveTerminalController,
  type TuiStore,
  buildComposerSubmissionPayload,
  resolveComposerSubmission,
  createDraftThreadStore,
  createRightPanelStore,
  type DraftThreadSession,
  type DraftThreadStore,
} from "./state/index.ts";
import {
  TerminalDrawer,
} from "./terminal/index.ts";
import type {
  EnvironmentId,
  OrchestrationV2SearchThreadsInput,
  OrchestrationV2SearchThreadsResult,
} from "./t3-bridge/index.ts";
import { createT3ElevatedSurfaceInputs } from "./ui/theme.ts";
import {
  createT3Styles,
  createNewThreadDialogController,
  createThreadSearchController,
  renderNewThreadDialog,
  renderSnoozeMenu,
  renderThreadSearchIfOpen,
  renderT3App,
  renderWorkspaceView,
  threadSearchOverlayRect,
  type NewThreadDialogController,
  type ConnectionPhase,
  type RenderMarkdownLineOptions,
  type SyntaxHighlighter,
  type T3AppRenderOptions,
  type TuiAppActions,
  type TuiAppState,
} from "./ui/index.ts";

export interface TuiCliFlags extends CliConnectionArgs {
  readonly offline: boolean;
  readonly probeConnect: boolean;
  readonly probeTimeoutMs: number;
  readonly help: boolean;
  readonly rawArgv: readonly string[];
}

export interface IntegratedRenderOptionsConfig {
  readonly registry?: AtomRegistry.AtomRegistry;
  readonly draftThreadStore?: DraftThreadStore;
  readonly threadSearch?: (
    environmentId: EnvironmentId,
    input: OrchestrationV2SearchThreadsInput,
  ) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, unknown>>;
  readonly rightPanelStore?: ReturnType<typeof createRightPanelStore>;
  readonly readFile?: (relativePath: string, state: TuiAppState) => string | null;
  readonly renderTerminal?: (frame: Frame, rect: Rect, terminalId: string, state: TuiAppState) => void;
  readonly draftStore?: ComposerDraftStore;
  readonly promptHistory?: ComposerPromptHistory;
  readonly stashStore?: ComposerStashStore;
  readonly terminalController?: LiveTerminalController;
  readonly olderSettledShelf?: OlderSettledShelfSnapshot;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly highlightBackend?: HighlightBackend | null;
  readonly highlighter?: CachedHighlighter;
  readonly submitShortcut?: "enter" | "mod+enter";
}

export interface ProbeConnectReport {
  readonly ok: boolean;
  readonly elapsedMs: number;
  readonly phase: ConnectionPhase;
  readonly serverOrigin?: string;
  readonly environmentName?: string;
  readonly projectCount: number;
  readonly threadCount: number;
  readonly availableModelCount: number;
  readonly diffLayout: "unified" | "split";
  readonly nativeHighlighter: boolean;
  readonly nativeMarkdownAst: boolean;
  readonly nativeTerminal: boolean;
  readonly nativeWinsize: boolean;
  readonly errorMessage?: string;
}

const LOCAL_SLASH_COMMANDS: readonly T3ComposerAutocompleteSuggestion[] = [
  { value: "diff", label: "/diff", replacement: "/diff ", description: "Toggle diff drawer" },
  { value: "settings", label: "/settings", replacement: "/settings ", description: "Open settings" },
  { value: "connect", label: "/connect", replacement: "/connect ", description: "Server connection status" },
  { value: "reconnect", label: "/reconnect", replacement: "/reconnect ", description: "Reconnect to T3 server" },
  { value: "sidebar", label: "/sidebar", replacement: "/sidebar ", description: "Toggle sidebar" },
  { value: "new", label: "/new", replacement: "/new ", description: "Create a new thread" },
  { value: "model", label: "/model", replacement: "/model ", description: "Select active model" },
  { value: "clear", label: "/clear", replacement: "/clear ", description: "Clear composer draft" },
  { value: "stash", label: "/stash", replacement: "/stash ", description: "Stash prompt text instead of sending" },
  { value: "pop", label: "/pop", replacement: "/pop ", description: "Restore the newest stashed prompt" },
  { value: "terminal", label: "/terminal", replacement: "/terminal ", description: "Toggle embedded terminal" },
  { value: "stop", label: "/stop", replacement: "/stop ", description: "Stop the active run" },
  { value: "threads", label: "/threads", replacement: "/threads ", description: "Show Threads workspace view" },
  { value: "prs", label: "/prs", replacement: "/prs ", description: "Show Pull Requests workspace view" },
  { value: "issues", label: "/issues", replacement: "/issues ", description: "Show Issues workspace view" },
  { value: "usage", label: "/usage", replacement: "/usage ", description: "Show Usage workspace view" },
  { value: "workflows", label: "/workflows", replacement: "/workflows ", description: "Show Workflows workspace view" },
  { value: "quit", label: "/quit", replacement: "/quit ", description: "Quit t3.tui" },
];

/**
 * Normalizes `process.argv` across Bun/Node (`[runtime, script.ts, ...flags]`)
 * and compiled Porffor native binaries (`[binary, ...flags]`).
 */
export function cliArgvFromProcess(argv: readonly string[] = process.argv): string[] {
  if (argv.length <= 1) return [];
  const second = argv[1];
  if (second !== undefined && /\.(?:[cm]?[jt]s)$/i.test(second)) {
    return argv.slice(2);
  }
  return argv.slice(1);
}

export function parseTuiCliFlags(argv: readonly string[]): TuiCliFlags {
  const connection = parseCliConnectionArgs(argv);
  let offline = false;
  let probeConnect = false;
  let probeTimeoutMs = 8_000;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--offline") offline = true;
    else if (arg === "--probe-connect") probeConnect = true;
    else if (arg === "-h" || arg === "--help") help = true;
    else if (arg?.startsWith("--probe-timeout-ms=")) {
      const parsed = Number.parseInt(arg.slice("--probe-timeout-ms=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) probeTimeoutMs = parsed;
    } else if (arg === "--probe-timeout-ms") {
      const parsed = Number.parseInt(argv[index + 1] ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        probeTimeoutMs = parsed;
        index += 1;
      }
    }
  }

  return {
    ...connection,
    offline,
    probeConnect,
    probeTimeoutMs,
    help,
    rawArgv: argv,
  };
}

export function formatCliHelp(): string {
  return [
    "t3.tui — Native terminal frontend for T3 Code",
    "",
    "Usage: t3-tui [options]",
    "",
    "Options:",
    "  --url <origin>            Explicit T3 server HTTP origin (e.g. http://127.0.0.1:3773)",
    "  --token <token>           Bearer or one-time pairing token",
    "  --base-dir <path>         Override T3 home directory (default: ~/.t3)",
    "  --offline                 Run in local offline UI mode without connecting",
    "  --probe-connect           Connect headlessly, print JSON status snapshot, and exit",
    "  --probe-timeout-ms <ms>   Timeout for --probe-connect (default: 8000)",
    "  -h, --help                Show this help message",
  ].join("\n");
}

function buildComposerSuggestions(state: TuiAppState): readonly T3ComposerAutocompleteSuggestion[] {
  const trigger = detectComposerTrigger(state.composerDraft, state.composerDraft.length);
  if (!trigger) return [];
  const query = trigger.query.trim().toLowerCase();

  if (trigger.kind === "slash-command" || trigger.kind === "skill") {
    if (
      trigger.kind === "slash-command" &&
      LOCAL_SLASH_COMMANDS.some((item) => item.value.toLowerCase() === query)
    ) {
      return [];
    }
    const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
    const activeProject = state.projects.find((project) => project.id === (activeThread?.projectId ?? state.activeProjectId));
    const providerProjection = createProviderSkillsProjectionValue({
      serverConfig: state.serverConfig ?? null,
      workspaceCwd: activeThread?.worktreePath ?? activeProject?.workspaceRoot ?? null,
      activeProjectRoot: activeProject?.workspaceRoot ?? null,
      activeThreadWorktreePath: activeThread?.worktreePath ?? null,
      selectedProvider: state.composerControls?.provider ?? null,
      showSkillsInSlashMenu: state.clientSettings?.showSkillsInSlashMenu,
    });
    const modelCommands = state.settings.availableModels.map((model) => ({
      value: `model ${model}`,
      label: `/model ${model}`,
      replacement: `/model ${model} `,
      description: "Switch model",
    }));
    return buildProviderAutocompleteSuggestions({
      trigger,
      skills: providerProjection.skills,
      providerSlashCommands: providerProjection.providerSlashCommands,
      localSlashCommands: [...LOCAL_SLASH_COMMANDS, ...modelCommands],
      showSkillsInSlashMenu: state.clientSettings?.showSkillsInSlashMenu,
    });
  }

  if (trigger.kind === "path" || trigger.kind === "pull-request") {
    const unified = projectComposerState(state, { localSlashCommands: LOCAL_SLASH_COMMANDS }).suggestions;
    if (unified.length > 0) return unified;
  }

  if (trigger.kind === "path") {
    const seen = new Set<string>();
    const results: T3ComposerAutocompleteSuggestion[] = [];
    for (const file of state.diffFiles) {
      if (query.length > 0 && !file.path.toLowerCase().includes(query)) continue;
      seen.add(file.path);
      results.push({
        value: file.path,
        label: `@${file.path}`,
        replacement: `@${file.path} `,
        description: `+${file.additions} -${file.deletions}`,
      });
    }
    for (const filePath of state.workspaceFiles ?? []) {
      if (seen.has(filePath)) continue;
      if (query.length > 0 && !filePath.toLowerCase().includes(query)) continue;
      seen.add(filePath);
      results.push({
        value: filePath,
        label: `@${filePath}`,
        replacement: `@${filePath} `,
        description: "workspace",
      });
    }
    return results.slice(0, 20);
  }

  if (trigger.kind === "pull-request") {
    return state.threads
      .filter(
        (thread) =>
          query.length === 0 ||
          thread.id.toLowerCase().includes(query) ||
          thread.title.toLowerCase().includes(query),
      )
      .slice(0, 12)
      .map((thread) => ({
        value: thread.id,
        label: `#${thread.title}`,
        replacement: `#${thread.id} `,
        description: thread.status,
      }));
  }

  return [];
}

interface LocalSlashCommandContext {
  readonly threadKey: string;
  readonly draftStore: ComposerDraftStore;
  readonly stashStore: ComposerStashStore;
}

function tryHandleLocalSlashCommand(
  rawText: string,
  state: TuiAppState,
  actions: TuiAppActions,
  context: LocalSlashCommandContext,
): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("/")) return false;
  const [command, ...rest] = trimmed.split(/\s+/);
  const argument = rest.join(" ").trim();
  const clearComposer = (): true => {
    context.draftStore.clear(context.threadKey);
    actions.updateComposerDraft("");
    return true;
  };

  switch (command) {
    case "/diff":
      actions.toggleDiffDrawer();
      return clearComposer();
    case "/settings":
      actions.setModal({ kind: "settings" });
      return clearComposer();
    case "/connect":
      actions.setModal({ kind: "connect" });
      return clearComposer();
    case "/reconnect":
      actions.reconnect();
      return clearComposer();
    case "/sidebar":
      actions.toggleSidebar();
      return clearComposer();
    case "/new":
      if (state.activeProjectId) actions.createThread(state.activeProjectId);
      return clearComposer();
    case "/clear":
      return clearComposer();
    case "/quit":
    case "/exit":
      actions.quit();
      return true;
    case "/model":
      if (argument.length > 0) {
        actions.selectModel(argument);
        return clearComposer();
      }
      actions.setModal({ kind: "settings" });
      return clearComposer();
    case "/stash": {
      const fallbackDraft = state.composerDraft.trim() === trimmed ? "" : state.composerDraft;
      const textToStash = argument.length > 0 ? argument : fallbackDraft;
      if (textToStash.trim().length > 0) {
        context.stashStore.stash(context.threadKey, textToStash);
      }
      return clearComposer();
    }
    case "/pop": {
      const entry = context.stashStore.pop(context.threadKey);
      if (!entry) return clearComposer();
      context.draftStore.editCurrent(
        context.threadKey,
        { text: entry.text, cursor: entry.text.length, selectionAnchor: null },
        { cause: "rewrite" },
      );
      actions.updateComposerDraft(entry.text);
      return true;
    }
    case "/terminal":
      actions.toggleTerminalDrawer?.();
      return clearComposer();
    case "/stop":
      actions.stopActiveRun?.();
      return clearComposer();
    case "/threads":
      actions.setActiveView?.("threads");
      return clearComposer();
    case "/prs":
      actions.setActiveView?.("pull-requests");
      return clearComposer();
    case "/issues":
      actions.setActiveView?.("issues");
      return clearComposer();
    case "/usage":
      actions.setActiveView?.("usage");
      return clearComposer();
    case "/workflows":
      actions.setActiveView?.("workflows");
      return clearComposer();
    default:
      return false;
  }
}

function workspaceRootForState(state: TuiAppState): string | null {
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  const project = state.projects.find((candidate) => candidate.id === (thread?.projectId ?? state.activeProjectId));
  return thread?.worktreePath ?? project?.workspaceRoot ?? null;
}

export function readWorkspaceFileSafely(relativePath: string, state: TuiAppState): string | null {
  const root = workspaceRootForState(state);
  if (root === null || relativePath.trim().length === 0) return null;
  const rootPath = resolve(root);
  const filePath = resolve(rootPath, relativePath);
  if (filePath !== rootPath && !filePath.startsWith(`${rootPath}${sep}`)) return null;
  try {
    const content = readFileSync(filePath, "utf8");
    return content.length > 512_000 ? `${content.slice(0, 512_000)}\n… file truncated` : content;
  } catch {
    return null;
  }
}

function renderTerminalTabPlain(
  frame: Frame,
  rect: Rect,
  terminalId: string,
  state: TuiAppState,
  terminal: LiveTerminalController,
): void {
  const tab = terminal.state.tabs.find((candidate) => candidate.id === terminalId) ?? terminal.state.tabs[0];
  if (!tab) {
    text(frame, rect.x, rect.y, "No terminal session", 0, rect);
    return;
  }
  const snapshot = tab.emulator.snapshot();
  for (let row = 0; row < rect.rows && row < snapshot.lines.length; row += 1) {
    const value = (snapshot.lines[row] ?? []).map((span) => span.text).join("");
    text(frame, rect.x, rect.y + row, value, 0, rect);
  }
}

/**
 * Wires Track 2 (T3Composer + per-thread drafts), Track 3 (DiffView + cached highlighter +
 * highlighted markdown), and Track 4 (T3AppRenderOptions) into one unified render configuration.
 */
export function createIntegratedRenderOptions(
  config: IntegratedRenderOptionsConfig = {},
): T3AppRenderOptions {
  const draftStore = config.draftStore ?? new ComposerDraftStore();
  const promptHistory = config.promptHistory ?? new ComposerPromptHistory();
  const stashStore = config.stashStore ?? new ComposerStashStore();
  const terminal = config.terminalController ?? createOfflineTerminalController();
  const integrationRegistry = config.registry ?? AtomRegistry.make();
  const configuredRightPanelStore = config.rightPanelStore;
  const draftThreadStore = config.draftThreadStore ?? createDraftThreadStore(integrationRegistry);
  let terminalWasOpen = false;
  let latestState: TuiAppState | null = null;
  let latestActions: TuiAppActions | null = null;
  let activeDraftSession: DraftThreadSession | null = null;
  let draftArmedThreadKey: string | null = null;
  let newThreadController: NewThreadDialogController | null = null;
  let newThreadSignature = "";
  let snoozeApiWasOpen = false;
  let newThreadWasOpenLastFrame = false;

  const emptyThreadSearchAtom = Atom.make(AsyncResult.success({ matches: [] }));
  const searchEnvironmentIds: EnvironmentId[] = [];
  const threadSearchController = createThreadSearchController<unknown>({
    registry: integrationRegistry,
    environmentIds: searchEnvironmentIds,
    getSearchAtom: (environmentId, input) =>
      config.threadSearch?.(environmentId, input) ??
      (emptyThreadSearchAtom as Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, unknown>>),
    onOpenThread: (target) => {
      latestActions?.selectThread(String(target.threadId));
      latestActions?.setModal({ kind: "none" });
    },
  });

  const newThreadProjectsFor = (state: TuiAppState) =>
    state.projects.map((project) => ({
      projectId: project.id,
      environmentId: project.environmentId,
      title: project.title,
    }));
  const newThreadModelsFor = (state: TuiAppState) =>
    (state.settings.providerModels ?? []).map((option) => ({
      label: `${option.provider} · ${option.model}`,
      modelSelection: { instanceId: option.provider, model: option.model } as never,
    }));
  const newThreadControllerFor = (state: TuiAppState): NewThreadDialogController => {
    const signature = JSON.stringify([
      state.projects.map((project) => `${project.environmentId}:${project.id}:${project.title}`),
      (state.settings.providerModels ?? []).map((option) => `${option.provider}:${option.model}`),
    ]);
    if (newThreadController === null || newThreadSignature !== signature) {
      const reopen = newThreadController !== null && integrationRegistry.get(newThreadController.stateAtom).open;
      newThreadSignature = signature;
      newThreadController = createNewThreadDialogController({
        registry: integrationRegistry,
        store: draftThreadStore,
        projects: newThreadProjectsFor(state),
        models: newThreadModelsFor(state),
        initialProjectId: state.activeProjectId ?? undefined,
        onConfirmDraft: (draft) => {
          activeDraftSession = draft;
          draftArmedThreadKey = latestState?.activeThreadId ?? "__default__";
          latestActions?.setModal({ kind: "none" });
        },
      });
      if (reopen) newThreadController.open();
    }
    return newThreadController;
  };
  const highlighter =
    config.highlighter ??
    createCachedHighlighter({
      backend:
        config.highlightBackend === undefined
          ? createRuneHighlightBackend()
          : config.highlightBackend,
    });
  const markdownCache = new WeakMap<
    Styles,
    WeakMap<Theme, WeakMap<SyntaxHighlighter, HighlightedMarkdown>>
  >();
  let lastThreadKey: string | null = null;

  const markdownFor = (
    frame: Frame,
    activeHighlighter: SyntaxHighlighter = highlighter,
  ): HighlightedMarkdown => {
    let byTheme = markdownCache.get(frame.styles);
    if (!byTheme) {
      byTheme = new WeakMap();
      markdownCache.set(frame.styles, byTheme);
    }
    let byHighlighter = byTheme.get(frame.theme);
    if (!byHighlighter) {
      byHighlighter = new WeakMap();
      byTheme.set(frame.theme, byHighlighter);
    }
    let renderer = byHighlighter.get(activeHighlighter);
    if (!renderer) {
      renderer = createNativeHighlightedMarkdown(
        frame.styles,
        frame.theme,
        createHighlightedMarkdown(frame.styles, frame.theme, activeHighlighter),
        { cacheScope: "integrated" },
      );
      byHighlighter.set(activeHighlighter, renderer);
    }
    return renderer;
  };

  return {
    ...(config.olderSettledShelf === undefined ? {} : { olderSettledShelf: config.olderSettledShelf }),
    ...(config.onOpenExternalUrl === undefined ? {} : { onOpenExternalUrl: config.onOpenExternalUrl }),
    highlighter,
    renderMarkdownLines: (source, columns, frame, activeHighlighter, markdownOptions) =>
      (markdownFor(frame, activeHighlighter ?? highlighter) as {
        lines(source: string, columns: number, options?: RenderMarkdownLineOptions): Line[];
      }).lines(source, columns, markdownOptions),
    composerRows: (state) => {
      const threadKey = state.activeThreadId ?? "__default__";
      const textValue =
        lastThreadKey === threadKey
          ? state.composerDraft
          : (draftStore.peek(threadKey)?.text ?? state.composerDraft);
      const lineCount = Math.max(1, textValue.split("\n").length);
      return Math.max(3, Math.min(7, lineCount + 2));
    },
    renderComposer: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      const styles = createT3Styles(frame);
      const threadKey = state.activeThreadId ?? "__default__";
      if (
        activeDraftSession !== null &&
        draftArmedThreadKey !== null &&
        threadKey !== draftArmedThreadKey
      ) {
        activeDraftSession = null;
        draftArmedThreadKey = null;
      }
      if (lastThreadKey !== null && lastThreadKey !== threadKey) {
        const saved = draftStore.peek(threadKey)?.text ?? "";
        if (saved !== state.composerDraft) {
          actions.updateComposerDraft(saved);
        }
      }
      lastThreadKey = threadKey;

      text(frame, rect.x, rect.y, "─".repeat(rect.columns), styles.paneBorder, rect);
      if (rect.rows <= 1) return;

      text(frame, rect.x, rect.y + 1, "❯", styles.accent, rect);
      const hasControlsRow = rect.rows >= 3;
      const fieldRect: Rect = {
        x: rect.x + 2,
        y: rect.y + 1,
        columns: Math.max(1, rect.columns - 3),
        rows: Math.max(1, rect.rows - (hasControlsRow ? 2 : 1)),
      };

      const surfaces = createT3ElevatedSurfaceInputs(styles.polarity);
      T3Composer.Root(
        frame,
        {
          id: "t3-composer",
          label: "Composer",
          value: state.composerDraft,
          placeholder: "Ask T3 Code anything… (/help, @file, #thread)",
          submitShortcut: config.submitShortcut ?? "enter",
          suggestions: buildComposerSuggestions(state),
          maxAutocompleteRows: 5,
          autocompleteStyle: surfaces.popoverSurface,
          autocompleteHighlightStyle: surfaces.popoverSelected,
          onValueChange: (value, details) => {
            const cause =
              details.reason === "paste"
                ? "paste"
                : details.reason === "deletion"
                  ? "delete"
                  : details.reason === "autocomplete"
                    ? "autocomplete"
                    : "typing";
            draftStore.editCurrent(
              threadKey,
              { text: value, cursor: value.length, selectionAnchor: null },
              { cause },
            );
            actions.updateComposerDraft(value);
          },
          onSubmit: (value, key) => {
            if (
              tryHandleLocalSlashCommand(value, state, actions, {
                threadKey,
                draftStore,
                stashStore,
              })
            ) {
              return;
            }
            if (!value.trimStart().startsWith("/")) promptHistory.record(threadKey, value);
            draftStore.clear(threadKey);
            if (activeDraftSession !== null) {
              const session = activeDraftSession;
              activeDraftSession = null;
              draftArmedThreadKey = null;
              Effect.runSync(
                draftThreadStore.promoteDraftToThread(session.draftId, value, (input) =>
                  Effect.sync(() => {
                    actions.createThreadWithOptions?.({
                      projectId: String(input.projectId),
                      environmentId: String(input.environmentId),
                      title: input.title,
                      ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
                      runtimeMode: input.runtimeMode as never,
                      interactionMode: input.interactionMode as never,
                      branch: input.branch,
                      worktreePath: input.worktreePath,
                      initialPrompt: input.initialPrompt,
                    });
                    return true;
                  }),
                ),
              );
              return;
            }
            const resolution = resolveComposerSubmission({
              prompt: value,
              sendShortcut: state.clientSettings?.sendShortcut ?? "enter",
              key,
              running: state.composerRunning ?? state.activeRunActive,
              activeTurnDefault: state.clientSettings?.followUpBehavior ?? "steer",
              canSteer: state.composerCanSteer ?? true,
            });
            const payload = buildComposerSubmissionPayload({
              text: value,
              pendingContextReferences: state.pendingContextReferences,
              attachments: state.composerAttachments,
              resolution,
            });
            if (actions.submitComposerPayload) actions.submitComposerPayload(payload);
            else actions.submitComposer(payload.text);
          },
        },
        (composer) => {
          T3Composer.Field(composer, fieldRect);
        },
      );

      if (hasControlsRow) {
        renderComposerControlsBar(
          frame,
          {
            x: rect.x + 2,
            y: rect.y + rect.rows - 1,
            columns: Math.max(1, rect.columns - 3),
            rows: 1,
          },
          state,
          actions,
          {
            stashStore,
            stashThreadId: threadKey,
            onRestoreStash: (entry) => {
              draftStore.editCurrent(
                threadKey,
                { text: entry.text, cursor: entry.text.length, selectionAnchor: null },
                { cause: "rewrite" },
              );
              actions.updateComposerDraft(entry.text);
            },
          },
        );
      }
    },
    renderDiff: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      if (state.modal.kind !== "diff") {
        renderRightPanel(frame, rect, state, actions, {
          id: "t3",
          highlighter,
          ...(configuredRightPanelStore === undefined ? {} : { rightPanelStore: configuredRightPanelStore }),
          readFile: config.readFile ?? readWorkspaceFileSafely,
          renderTerminal:
            config.renderTerminal ??
            ((panelFrame, panelRect, terminalId, panelState) =>
              renderTerminalTabPlain(panelFrame, panelRect, terminalId, panelState, terminal)),
        });
        return;
      }

      const preferredPath = state.modal.filePath;
      const preferredIndex =
        preferredPath === undefined
          ? 0
          : Math.max(
              0,
              state.diffFiles.findIndex((file) => file.path === preferredPath),
            );
      DiffView.Root(
        frame,
        {
          id: `t3-diff-view:${preferredPath ?? "modal"}`,
          label: "Diff viewer",
          files: state.diffFiles,
          defaultFileIndex: preferredIndex,
          layout: state.settings.diffLayout,
          onLayoutChange: (layout) => actions.updateDiffLayout(layout),
          highlighter,
        },
        (diff) => {
          DiffView.Viewport(diff, rect);
        },
      );
    },
    renderTerminal: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      const open = state.terminalDrawerVisible === true;
      terminal.setDrawerOpen(open, Math.max(1, rect.columns), Math.max(1, rect.rows));
      terminal.setDrawerHeight(Math.max(1, rect.rows));
      const becameOpen = open && !terminalWasOpen;
      terminalWasOpen = open;
      void becameOpen;
      TerminalDrawer.Root(
        frame,
        {
          id: "t3-terminal-drawer",
          label: "Embedded terminal",
          state: terminal.state,
          actions: {
            onInput: (tabId, data) => terminal.inputTab(tabId, data),
            onResize: (tabId, cols, rows) => terminal.resizeTab(tabId, cols, rows),
            onCreateTab: () => {
              terminal.createTab(Math.max(1, rect.columns), Math.max(1, rect.rows - 1));
            },
            onCloseTab: (tabId) => terminal.closeTab(tabId),
            onSelectTab: (tabId) => terminal.selectTab(tabId),
            onClear: (tabId) => terminal.clearTab(tabId),
            onToggleDrawer: () => actions.toggleTerminalDrawer?.(),
          },
        },
        (drawer) => {
          TerminalDrawer.Viewport(drawer, rect);
        },
      );
    },
    renderWorkspaceView: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame));
    },
    renderOverlays: (frame: Frame, state: TuiAppState, actions: TuiAppActions) => {
      latestState = state;
      latestActions = actions;
      const styles = createT3Styles(frame);

      const environmentIds = [
        ...new Set(
          ((state.environments ?? []).length > 0
            ? (state.environments ?? []).map((environment) => environment.environmentId)
            : state.threads.map((thread) => thread.environmentId)
          ).map(String),
        ),
      ];
      searchEnvironmentIds.splice(
        0,
        searchEnvironmentIds.length,
        ...environmentIds.map((id) => id as EnvironmentId),
      );
      threadSearchController.setThreads(
        state.threads.map((thread) => ({
          ...thread,
          projectTitle: state.projects.find((project) => project.id === thread.projectId)?.title ?? null,
        })) as never,
      );
      const searchOpen = integrationRegistry.get(threadSearchController.inputAtom).open;
      if (state.modal.kind === "thread-search" && !searchOpen) threadSearchController.open(frame);
      if (state.modal.kind !== "thread-search" && searchOpen) threadSearchController.close(frame);
      renderThreadSearchIfOpen(
        frame,
        threadSearchOverlayRect(frame.rect),
        threadSearchController,
        integrationRegistry,
        styles,
        { close: () => actions.setModal({ kind: "none" }) },
      );

      renderSnoozeMenu(
        frame,
        frame.rect,
        {
          clientSettings: {
            ...(state.serverConfig?.settings.snoozePresets === undefined
              ? {}
              : { snoozePresets: state.serverConfig.settings.snoozePresets }),
          },
          styles,
          onSnooze: (threadId, untilIso) => {
            actions.snoozeThread?.(threadId, untilIso);
            actions.setModal({ kind: "none" });
          },
          onUnsnooze: (threadId) => {
            actions.unsnoozeThread?.(threadId);
            actions.setModal({ kind: "none" });
          },
        },
        (api) => {
          if (state.modal.kind === "snooze") {
            if (!api.isOpen() && snoozeApiWasOpen) {
              actions.setModal({ kind: "none" });
              return;
            }
            const threadId = state.modal.threadId;
            if (!api.isOpen() || api.thread()?.id !== threadId) {
              const thread = state.threads.find((candidate) => candidate.id === threadId);
              api.open(
                {
                  id: threadId,
                  title: thread?.title ?? threadId,
                  snoozedUntil: thread?.snoozedUntil ?? null,
                },
                null,
                frame,
              );
            }
          } else if (api.isOpen()) {
            api.close(frame);
          }
          snoozeApiWasOpen = api.isOpen();
        },
      );

      const dialogController = newThreadControllerFor(state);
      const dialogOpen = integrationRegistry.get(dialogController.stateAtom).open;
      if (state.modal.kind === "new-thread" && !dialogOpen) dialogController.open(frame);
      if (state.modal.kind !== "new-thread" && dialogOpen) dialogController.close(frame);
      if (state.modal.kind === "new-thread" && !integrationRegistry.get(dialogController.stateAtom).open && newThreadWasOpenLastFrame) {
        actions.setModal({ kind: "none" });
      }
      newThreadWasOpenLastFrame = integrationRegistry.get(dialogController.stateAtom).open;
      renderNewThreadDialog(
        frame,
        frame.rect,
        dialogController,
        integrationRegistry,
        newThreadProjectsFor(state),
        newThreadModelsFor(state),
        styles,
      );
    },
  };
}

/**
 * Shared global shortcut dispatcher for both live `runApp` and headless `createTestApp`.
 */
export function createGlobalKeyHandler(
  getState: () => TuiAppState,
  getActions: () => TuiAppActions,
): (key: Key) => boolean {
  return createKeybindingAwareGlobalHandler(getState, getActions);
}

function createFastBootStore(flags: TuiCliFlags, onQuit: () => void): TuiStore {
  const base = createLocalTuiStore(onQuit);
  const discovery = flags.offline ? null : discoverLocalT3Server({ argv: flags.rawArgv });
  const loadedSettings = loadClientSettings();
  const initialDiffLayout: "unified" | "split" =
    loadedSettings.settings.diffLayout === "split" ? "split" : "unified";
  const initialBase = createInitialAppState();
  const initialState: TuiAppState = {
    ...initialBase,
    connection: {
      phase: flags.offline ? "disconnected" : "discovering",
      ...(discovery?.origin ? { serverOrigin: discovery.origin } : {}),
    },
    settings: {
      ...initialBase.settings,
      ...(discovery?.origin ? { serverOrigin: discovery.origin } : {}),
      diffLayout: initialDiffLayout,
    },
  };

  let state = initialState;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const stopBase = base.subscribe(() => {
    const next = base.getState();
    state = {
      ...next,
      connection: {
        ...next.connection,
        phase: flags.offline ? "disconnected" : state.connection.phase,
        ...(discovery?.origin && !next.connection.serverOrigin
          ? { serverOrigin: discovery.origin }
          : {}),
      },
    };
    emit();
  });

  return {
    registry: base.registry,
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actions: base.actions,
    dispose: () => {
      stopBase();
      listeners.clear();
      base.dispose();
    },
  };
}

function probeNativeCapabilities(): Pick<ProbeConnectReport, "nativeHighlighter" | "nativeMarkdownAst" | "nativeTerminal" | "nativeWinsize"> {
  const highlight = createRuneHighlightBackend();
  const nativeHighlighter = highlight?.tokenizeToLines("const value: number = 1;", "typescript") != null;
  const markdown = createNativeHighlightedMarkdownProbe();
  let nativeTerminal = false;
  try {
    const emulator = createGhosttyVtTerminalEmulator({ cols: 1, rows: 1 });
    nativeTerminal = emulator !== null;
    emulator?.dispose();
  } catch {
    nativeTerminal = false;
  }
  return {
    nativeHighlighter,
    nativeMarkdownAst: markdown,
    nativeTerminal,
    nativeWinsize: nativeWinsizeSymbolLoaded(),
  };
}

function createNativeHighlightedMarkdownProbe(): boolean {
  try {
    const backend = createNativeMarkdownBackendProbe();
    return backend?.renderAst?.("# probe", 40) !== null;
  } catch {
    return false;
  }
}

function createNativeMarkdownBackendProbe() {
  return createNativeMarkdownBackend({ cacheScope: `probe-${process.pid}` });
}

function nativeWinsizeSymbolLoaded(): boolean {
  const libraryPath = resolveTtyWinsizeLibPath();
  if (!libraryPath) return false;
  const bunFfi = (globalThis as { readonly Bun?: { readonly FFI?: unknown } }).Bun?.FFI;
  if (typeof bunFfi === "object" && bunFfi !== null && "dlopen" in bunFfi) {
    try {
      const dlopen = bunFfi.dlopen as (path: string, definitions: Record<string, { args: readonly string[]; returns: string }>) => unknown;
      dlopen(libraryPath, { t3_tty_winsize: { args: ["i32", "ptr", "ptr"], returns: "i32" } });
      return true;
    } catch {}
  }
  const nodeFfi = getNodeFfi();
  if (nodeFfi) {
    try {
      nodeFfi.dlopen(libraryPath, { t3_tty_winsize: { arguments: ["int32", "buffer", "buffer"], return: "int32" } });
      return true;
    } catch {}
  }
  return false;
}

function openExternalUrl(url: string): void {
  if (process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1" || process.stdout.isTTY !== true) return;
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(command, args, { detached: true, stdio: "ignore" }).unref();
  } catch {}
}

/**
 * Headless live-connection probe used to verify discovery, local token auto-issue,
 * WebSocket RPC handshake, and shell snapshot loading in both Bun and Porffor native binaries.
 */
export async function runProbeConnect(
  options: CreateLiveTuiStoreOptions & { readonly probeTimeoutMs?: number } = {},
): Promise<ProbeConnectReport> {
  const startedAt = Date.now();
  const timeoutMs = options.probeTimeoutMs ?? 8_000;
  const store = createLiveTuiStore({
    ...options,
    watchSettings: false,
    discoveryPollMs: 2_000,
  });

  const snapshotReport = (ok: boolean): ProbeConnectReport => {
    const state = store.getState();
    return {
      ok,
      elapsedMs: Date.now() - startedAt,
      phase: state.connection.phase,
      ...(state.connection.serverOrigin === undefined
        ? {}
        : { serverOrigin: state.connection.serverOrigin }),
      ...(state.connection.environmentName === undefined
        ? {}
        : { environmentName: state.connection.environmentName }),
      projectCount: state.projects.length,
      threadCount: state.threads.length,
      availableModelCount: state.settings.availableModels.length,
      diffLayout: state.settings.diffLayout,
      ...probeNativeCapabilities(),
      ...(state.connection.errorMessage === undefined
        ? {}
        : { errorMessage: state.connection.errorMessage }),
    };
  };

  return await new Promise<ProbeConnectReport>((resolve) => {
    let settled = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (settleTimer !== null) clearTimeout(settleTimer);
      stop();
      const report = snapshotReport(ok);
      store.dispose();
      resolve(report);
    };

    const checkState = () => {
      const state = store.getState();
      if (state.connection.phase === "connected") {
        const hasProjectsAndThreads = state.projects.length > 0 && state.threads.length > 0;
        if (hasProjectsAndThreads) {
          finish(true);
        } else if (settleTimer === null) {
          settleTimer = setTimeout(() => finish(true), 2_500);
        }
      }
    };

    const stop = store.subscribe(checkState);
    const deadline = setTimeout(() => {
      finish(store.getState().connection.phase === "connected");
    }, timeoutMs);

    checkState();
  });
}

export function startT3Tui(argv: readonly string[] = cliArgvFromProcess()): void {
  const flags = parseTuiCliFlags(argv);
  if (flags.help) {
    console.log(formatCliHelp());
    process.exit(0);
  }

  if (flags.probeConnect) {
    void runProbeConnect({
      argv: flags.rawArgv,
      probeTimeoutMs: flags.probeTimeoutMs,
    }).then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok ? 0 : 1);
    });
    return;
  }

  let disposed = false;
  let scheduleRedraw: (() => void) | null = null;
  let activeStore: TuiStore;
  let unsubscribeActive = () => {};

  const shutdown = () => {
    if (disposed) return;
    disposed = true;
    unsubscribeActive();
    olderSettledShelf?.dispose();
    terminalController.dispose();
    activeStore.dispose();
    liveTtyOutput.dispose();
    process.exit(0);
  };

  // Frame 1 boots immediately with fast local state; live T3 client-runtime connects lazily on next tick.
  activeStore = createFastBootStore(flags, shutdown);
  unsubscribeActive = activeStore.subscribe(() => {
    scheduleRedraw?.();
  });

  let terminalController: LiveTerminalController = createOfflineTerminalController();
  let olderSettledShelf: OlderSettledShelfSnapshot | null = null;
  let renderOptions = createIntegratedRenderOptions({ terminalController, onOpenExternalUrl: openExternalUrl });
  void probeTerminalBackgroundOsc11({ timeoutMs: 60, redraw: () => scheduleRedraw?.() });
  const handleKey = createGlobalKeyHandler(
    () => activeStore.getState(),
    () => activeStore.actions,
  );

  const liveTtyOutput: LiveTtyOutput = createLiveTtyOutput();
  const handle = runApp({
    output: liveTtyOutput,
    mouse: true,
    view: (frame) => {
      scheduleRedraw = frame.redraw;
      renderT3App(frame, activeStore.getState(), activeStore.actions, renderOptions);
    },
    keys: handleKey,
  });

  if (!flags.offline) {
    setTimeout(() => {
      if (disposed) return;
      const previous = activeStore;
      const prevDraft = previous.getState().composerDraft;
      const liveStore = createLiveTuiStore({
        argv: flags.rawArgv,
        onQuit: shutdown,
      });
      if (prevDraft.length > 0) {
        liveStore.actions.updateComposerDraft(prevDraft);
      }
      const liveTarget = () => {
        const current = liveStore.getState();
        const thread = current.threads.find((candidate) => candidate.id === current.activeThreadId);
        const project = current.projects.find((candidate) => candidate.id === (thread?.projectId ?? current.activeProjectId));
        if (thread === undefined || project === undefined) return null;
        return {
          environmentId: thread.environmentId as never,
          threadId: thread.id as never,
          cwd: thread.worktreePath ?? project.workspaceRoot ?? ".",
          ...(thread.worktreePath === undefined ? {} : { worktreePath: thread.worktreePath }),
        };
      };
      terminalController.dispose();
      terminalController = createLiveTerminalController({
        registry: liveStore.registry,
        terminalAtoms: liveStore.liveServices!.terminal,
        target: liveTarget,
        canOperate: () => liveStore.getState().connection.phase === "connected",
        onRedraw: () => scheduleRedraw?.(),
      });
      olderSettledShelf = createOlderSettledShelfController({
        registry: liveStore.registry,
        threadsService: liveStore.liveServices!.threads,
        upstream: liveStore.liveServices!.olderSettledUpstream,
        environmentIds: [],
      });
      renderOptions = createIntegratedRenderOptions({
        terminalController,
        olderSettledShelf,
        onOpenExternalUrl: openExternalUrl,
        registry: liveStore.registry,
        threadSearch:
          liveStore.liveServices?.orchestration?.threadSearch === undefined
            ? undefined
            : (environmentId, input) =>
                (liveStore.liveServices!.orchestration!.threadSearch as never as (target: {
                  readonly environmentId: EnvironmentId;
                  readonly input: OrchestrationV2SearchThreadsInput;
                }) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, unknown>>)({
                  environmentId,
                  input,
                }),
      });
      unsubscribeActive();
      previous.dispose();
      activeStore = liveStore;
      unsubscribeActive = activeStore.subscribe(() => {
        scheduleRedraw?.();
      });
      scheduleRedraw?.();
    }, 0);
  }

  void handle;
  process.once("exit", () => {
    if (disposed) return;
    disposed = true;
    unsubscribeActive();
    olderSettledShelf?.dispose();
    terminalController.dispose();
    activeStore.dispose();
    liveTtyOutput.dispose();
  });
}
