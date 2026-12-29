import * as Effect from "effect/Effect";
import { isThreadWoke } from "./state/projections/threadShells.ts";
import packageJson from "../package.json" with { type: "json" };
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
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
  activeTriggerAtCursor,
  composerAutocompleteStatus,
  detectComposerTrigger,
  normalizeComposerRuntimeMode,
  renderComposerControlsBar,
  renderPendingComposerPopover,
  renderT3ComposerCard,
  buildProviderAutocompleteSuggestions,
  type ComposerStashEntry,
  type T3ComposerAutocompleteStatus,
  type T3ComposerAutocompleteSuggestion,
  type T3ComposerProps,
} from "./composer/index.ts";
import { readBoundedTextFile } from "./diff/fileViewer.ts";
import type { ComposerSubmissionIntent } from "./composer/logic.ts";
import { composerSendTitle } from "./state/composerSend.ts";
import { consumePasteAsTextShortcut, isPasteAsTextArmed } from "./state/pastedPaths.ts";
import { fillsSecretRequest } from "./ui/prompts.ts";
import { gateWorktreeSend } from "./state/worktreeLayoutApproval.ts";
import { runStartupLaunch } from "./state/startupLaunch.ts";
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
  resolveT3BaseDir,
  resolveTuiConfigDir,
} from "./platform/index.ts";
import { createLiveTtyOutput, resolveTtyWinsizeLibPath, type LiveTtyOutput } from "./platform/liveTtyOutput.ts";
import { createTerminalAlerts, type TerminalAlerts } from "./platform/terminalNotifications.ts";
import {
  probeKittyGraphicsApc,
  resolveKittyGraphicsCapabilitySync,
} from "./platform/kittyGraphics.ts";
import { getNodeFfi } from "./platform/nodeFfi.ts";
import { loadPersistedTuiIconStyle, probeTerminalBackgroundOsc11 } from "./platform/terminalTheme.ts";
import {
  loadServerLaunchAutoStart,
  saveServerLaunchAutoStart,
  startT3ServerDetached,
} from "./platform/serverLaunch.ts";
import { defaultUpgradeIO, runUpgrade } from "./platform/selfUpdate.ts";
import { resolveUiIconStyle, setActiveUiIconStyle } from "./ui/icons.ts";
import { createKeybindingAwareGlobalHandler } from "./platform/keybindings.ts";
import { liveKeyFocus } from "./platform/keyFocus.ts";
import { answerFieldText, answerShortcutOption, createAnswerComposer } from "./state/composerRequests.ts";
import { createQueuedRunEditComposer } from "./state/queuedRuns.ts";
import { shortcuts, type DrawnFrame } from "./platform/shortcutDispatcher.ts";
import { createOlderSettledShelfController, type OlderSettledShelfSnapshot } from "./state/olderSettledShelf.ts";
import { projectComposerState } from "./state/composerProjection.ts";
import {
  createProviderSkillsProjectionValue,
  resolveActiveWorkspaceCwd,
  resolveEffectiveSkillProvider,
  shouldIncludeLocalSkillFallback,
} from "./state/providerSkills.ts";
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
  forkRunsLocally,
  createDraftThreadStore,
  createRightPanelStore,
  resolveNewDraftDefaults,
  type DraftThreadSession,
  type DraftThreadStore,
} from "./state/index.ts";
import {
  TerminalDrawer,
} from "./terminal/index.ts";
import {
  T3Features,
  T3Shared,
  type EnvironmentId,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2SearchThreadsResult,
} from "./t3-bridge/index.ts";

const ATTACHMENT_ONLY_BOOTSTRAP_PROMPT = T3Shared.ComposerContextReferences.ATTACHMENT_ONLY_BOOTSTRAP_PROMPT;
import { createFileSearchQueryHistory, type SearchQueryHistory } from "./platform/searchQueryHistory.ts";
import { createFileCollapsedGroups, type CollapsedGroups } from "./platform/collapsedGroups.ts";
import type { SidebarDraftsHost } from "./state/sidebarDrafts.ts";
import type { SidebarSearchAtom } from "./ui/sidebarSearch.ts";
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
  type NewThreadProjectDefaults,
  type NewThreadProjectOption,
  type ActiveDraftViewState,
  type ConnectionPhase,
  type RenderMarkdownLineOptions,
  type SyntaxHighlighter,
  type T3AppRenderOptions,
  type TuiAppActions,
  type ComposerRuntimeMode,
  type TuiAppState,
} from "./ui/index.ts";

export interface TuiCliFlags extends CliConnectionArgs {
  readonly offline: boolean;
  readonly probeConnect: boolean;
  readonly noAutoIssueToken: boolean;
  readonly probeTimeoutMs: number;
  /** `t3-tui <dir>`: the folder to open as a project (web's `t3 <dir>` activation). */
  readonly openDirectory: string | null;
  /** `--thread <id>`: the thread to open, as a popped-out TUI is started. */
  readonly openThreadId: string | null;
  readonly help: boolean;
  readonly version: boolean;
  readonly rawArgv: readonly string[];
}

export interface IntegratedRenderOptionsConfig {
  readonly registry?: AtomRegistry.AtomRegistry;
  readonly draftThreadStore?: DraftThreadStore;
  readonly threadSearch?: (
    environmentId: EnvironmentId,
    input: OrchestrationV2SearchThreadsInput,
  ) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, unknown>>;
  /** Where the sidebar search's remembered queries live; kept in memory when omitted (the running app passes its config directory's). */
  readonly searchHistory?: SearchQueryHistory;
  /** Where the sidebar's folded thread groups live; kept in memory when omitted. */
  readonly collapsedGroups?: CollapsedGroups;
  readonly rightPanelStore?: ReturnType<typeof createRightPanelStore>;
  readonly readFile?: (relativePath: string, state: TuiAppState) => string | null;
  readonly renderTerminal?: (frame: Frame, rect: Rect, terminalId: string, state: TuiAppState) => void;
  readonly draftStore?: ComposerDraftStore;
  readonly promptHistory?: ComposerPromptHistory;
  readonly stashStore?: ComposerStashStore;
  readonly terminalController?: LiveTerminalController;
  readonly olderSettledShelf?: OlderSettledShelfSnapshot;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly tuiThemePolarity?: "system" | "light" | "dark";
  readonly highlightBackend?: HighlightBackend | null;
  readonly highlighter?: CachedHighlighter;
  readonly submitShortcut?: "enter" | "mod+enter";
  readonly composerPopovers?: { modelPickerOpen: boolean; permissionsMenuOpen: boolean };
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
  { value: "model", label: "/model", replacement: "/model ", description: "Switch response model for this thread" },
  { value: "side", label: "/side", replacement: "/side ", description: "Send as a side chat" },
  { value: "btw", label: "/btw", replacement: "/btw ", description: "Ask a quick side question" },
  { value: "clear", label: "/clear", replacement: "/clear ", description: "Start a fresh session; earlier messages stay visible" },
  { value: "diff", label: "/diff", replacement: "/diff ", description: "Toggle diff drawer" },
  { value: "settings", label: "/settings", replacement: "/settings ", description: "Open settings" },
  { value: "connect", label: "/connect", replacement: "/connect ", description: "Server connection status" },
  { value: "reconnect", label: "/reconnect", replacement: "/reconnect ", description: "Reconnect to T3 server" },
  { value: "sidebar", label: "/sidebar", replacement: "/sidebar ", description: "Toggle sidebar" },
  { value: "new", label: "/new", replacement: "/new ", description: "Create a new thread" },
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
  let noAutoIssueToken = false;
  let probeTimeoutMs = 8_000;
  let openDirectory: string | null = null;
  let openThreadId: string | null = null;
  let help = false;
  let version = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--url" || arg === "--token" || arg === "--base-dir") index += 1;
    else if (arg === "--thread") openThreadId = argv[++index] ?? null;
    else if (arg !== undefined && !arg.startsWith("-") && openDirectory === null) openDirectory = arg;
    if (arg === "--offline") offline = true;
    else if (arg === "--probe-connect") probeConnect = true;
    else if (arg === "--no-auto-issue-token") noAutoIssueToken = true;
    else if (arg === "-h" || arg === "--help") help = true;
    else if (arg === "-v" || arg === "--version") version = true;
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
    noAutoIssueToken,
    probeTimeoutMs,
    openDirectory,
    openThreadId,
    help,
    version,
    rawArgv: argv,
  };
}

export function formatCliHelp(): string {
  return [
    "t3.tui — Native terminal frontend for T3 Code",
    "",
    "Usage: t3-tui [options]",
    "       t3-tui upgrade [--check]   Update to the latest GitHub release (use `brew upgrade` for Homebrew installs)",
    "",
    "Options:",
    "  --url <origin>            Explicit T3 server HTTP origin (e.g. http://127.0.0.1:3773)",
    "  --token <token>           Bearer or one-time pairing token",
    "  --base-dir <path>         Override T3 home directory (default: ~/.t3)",
    "  --thread <id>             Open this thread",
    "  --offline                 Run in local offline UI mode without connecting",
    "  -v, --version             Print the t3-tui version",
    "  -h, --help                Show this help message",
  ].join("\n");
}

function isExactLocalSlashCommand(trigger: ReturnType<typeof activeTriggerAtCursor>): boolean {
  if (!trigger || trigger.kind !== "slash-command") return false;
  const query = trigger.query.trim().toLowerCase();
  // `/fork` is not in the local list (web offers it only with a reply to branch from), but runs the same way.
  return query === "fork" || (query.length > 0 && LOCAL_SLASH_COMMANDS.some((item) => item.value.toLowerCase() === query));
}

/** Web `insertSkillText`: replaces `:name` with the skill's instructions, unless the draft changed during the read. */
async function insertSkillInstructions(input: {
  readonly getState: () => TuiAppState;
  readonly actions: TuiAppActions;
  readonly cwd: string;
  readonly path: string;
  readonly trigger: { readonly rangeStart: number; readonly rangeEnd: number };
  readonly apply: (text: string, cursor: number) => void;
}): Promise<void> {
  const before = input.getState();
  const draft = before.composerDraft;
  const instructions = (await input.actions.readSkillInstructions?.({ cwd: input.cwd, path: input.path })) ?? null;
  const after = input.getState();
  if (after.composerDraft !== draft || after.activeThreadId !== before.activeThreadId || after.activeDraft?.draftId !== before.activeDraft?.draftId) return;
  if (instructions === null) return;
  const inserted = `${instructions}\n`;
  input.apply(
    `${draft.slice(0, input.trigger.rangeStart)}${inserted}${draft.slice(input.trigger.rangeEnd)}`,
    input.trigger.rangeStart + inserted.length,
  );
}

/** The checkout the composer's draft or thread works in. */
function composerWorkspaceCwdOf(state: TuiAppState): string | null {
  const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
  return resolveActiveWorkspaceCwd({
    activeDraft: state.activeDraft,
    activeThread,
    activeProject: state.projects.find(
      (project) => project.id === (state.activeDraft?.projectId ?? activeThread?.projectId ?? state.activeProjectId),
    ),
    serverConfig: state.serverConfig ?? null,
  });
}

/** Web `threadOwesWorkStable`: queued messages, or background work that holds the thread's completion. */
function threadOwesWork(state: TuiAppState): boolean {
  const shell = state.rawThreadShells?.find((thread) => String(thread.id) === state.activeThreadId);
  return (
    (state.activeQueueWorkflow?.queuedRuns.length ?? 0) > 0 ||
    T3Shared.OrchestrationPendingBackgroundWork.backgroundWorkHoldsCompletion(shell?.pendingBackgroundTasks ?? [])
  );
}

function buildComposerSuggestions(
  state: TuiAppState,
  cursor = state.composerDraft.length,
): {
  readonly suggestions: readonly T3ComposerAutocompleteSuggestion[];
  readonly status: T3ComposerAutocompleteStatus | null;
} {
  const trigger = activeTriggerAtCursor(state.composerDraft, cursor);
  if (!trigger) return { suggestions: [], status: null };
  const query = trigger.query.trim().toLowerCase();

  if (trigger.kind === "slash-command" || trigger.kind === "skill") {
    if (isExactLocalSlashCommand(trigger)) {
      return { suggestions: [], status: null };
    }
    const activeThread = state.threads.find((thread) => thread.id === state.activeThreadId);
    const activeProject = state.projects.find(
      (project) => project.id === (state.activeDraft?.projectId ?? activeThread?.projectId ?? state.activeProjectId),
    );
    const cwd = composerWorkspaceCwdOf(state);
    const selectedProvider = resolveEffectiveSkillProvider({
      composerControls: state.composerControls,
      activeThread,
      settings: state.settings,
      serverConfig: state.serverConfig ?? null,
      activeProjectId: state.activeProjectId,
    });
    const providerProjection = createProviderSkillsProjectionValue({
      serverConfig: state.serverConfig ?? null,
      workspaceCwd: cwd,
      activeProjectId: state.activeProjectId,
      activeProjectRoot: activeProject?.workspaceRoot ?? null,
      activeThreadWorktreePath: activeThread?.worktreePath ?? null,
      selectedProvider,
      showSkillsInSlashMenu: state.clientSettings?.showSkillsInSlashMenu,
      includeLocalFallback: shouldIncludeLocalSkillFallback(state.serverConfig ?? null, cwd, state.activeProjectId),
      scanning: state.providerSkillsScanning === true,
    });
    // `:name` offers only the skills that have a file to read (web `providerSkillHasFile`).
    const colon = state.composerDraft[trigger.rangeStart] === ":";
    const skills = colon
      ? providerProjection.skills.filter((skill) => T3Features.ProviderSkills.providerSkillHasFile({ path: skill.path }))
      : providerProjection.skills;
    const suggestions = buildProviderAutocompleteSuggestions({
      trigger,
      skills,
      providerSlashCommands: providerProjection.providerSlashCommands,
      localSlashCommands: LOCAL_SLASH_COMMANDS,
      forkAvailable: state.forkAvailable === true && state.queuedRunEdit == null,
      showSkillsInSlashMenu: state.clientSettings?.showSkillsInSlashMenu,
    });
    const offered = colon
      ? suggestions.map((suggestion) => ({ ...suggestion, skillFile: skills.find((skill) => skill.name === suggestion.value)!.path }))
      : suggestions;
    const status =
      offered.length === 0
        ? composerAutocompleteStatus(trigger, { scanning: providerProjection.scanning })
        : null;
    return { suggestions: offered, status };
  }

  if (trigger.kind === "path" || trigger.kind === "pull-request") {
    const projected = projectComposerState(state, {
      cursor,
      localSlashCommands: LOCAL_SLASH_COMMANDS,
    });
    if (projected.suggestions.length > 0) {
      return { suggestions: projected.suggestions, status: null };
    }
    if (trigger.kind === "pull-request") {
      return {
        suggestions: [],
        status: projected.autocompleteStatus ?? composerAutocompleteStatus(trigger),
      };
    }
  }

  if (trigger.kind === "path") {
    const seen = new Set<string>();
    const results: T3ComposerAutocompleteSuggestion[] = [];
    for (const file of state.diffFiles) {
      if (query.length > 0 && !file.path.toLowerCase().includes(query)) continue;
      seen.add(file.path);
      const slash = file.path.lastIndexOf("/");
      const base = slash >= 0 ? file.path.slice(slash + 1) : file.path;
      const parent = slash >= 0 ? file.path.slice(0, slash) : "";
      results.push({
        value: file.path,
        label: base,
        replacement: `@${file.path} `,
        description: parent || `+${file.additions} -${file.deletions}`,
      });
    }
    for (const filePath of state.workspaceFiles ?? []) {
      if (seen.has(filePath)) continue;
      if (query.length > 0 && !filePath.toLowerCase().includes(query)) continue;
      seen.add(filePath);
      const trimmedPath = filePath.endsWith("/") ? filePath.slice(0, -1) : filePath;
      const slash = trimmedPath.lastIndexOf("/");
      const base = slash >= 0 ? trimmedPath.slice(slash + 1) : trimmedPath;
      const parent = slash >= 0 ? trimmedPath.slice(0, slash) : "";
      results.push({
        value: filePath,
        label: filePath.endsWith("/") ? `${base}/` : base,
        replacement: `@${filePath} `,
        ...(parent ? { description: parent } : {}),
      });
    }
    return {
      suggestions: results,
      status: results.length === 0 ? composerAutocompleteStatus(trigger) : null,
    };
  }

  return { suggestions: [], status: null };
}

interface LocalSlashCommandContext {
  readonly threadKey: string;
  readonly draftStore: ComposerDraftStore;
  readonly stashStore: ComposerStashStore;
  readonly openModelPicker?: () => void;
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
      // Web arms a fresh session only for the whole draft `/clear`; otherwise it goes out as a message.
      if (argument.length > 0 || actions.clearSession?.() !== true) return false;
      return clearComposer();
    case "/fork":
      // Web forks only for the whole draft `/fork`; with attachments or an edit open it goes out as a message.
      if (argument.length > 0 || !forkRunsLocally(state) || actions.forkLatest === undefined) return false;
      void actions.forkLatest(() => {
        clearComposer();
        return true;
      });
      return true;
    case "/quit":
    case "/exit":
      actions.quit();
      return true;
    case "/model":
      if (argument.length > 0) {
        actions.selectModel(argument);
        return clearComposer();
      }
      if (context.openModelPicker) {
        context.openModelPicker();
      } else if (actions.openModelPicker) {
        actions.openModelPicker();
      } else {
        actions.setModal({ kind: "settings" });
      }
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
  try {
    const realRoot = realpathSync(root);
    const realFile = realpathSync(resolve(realRoot, relativePath));
    if (!isInsideDirectory(realRoot, realFile)) return null;
    const loaded = readBoundedTextFile(realFile);
    if (loaded.kind !== "text") return null;
    return loaded.truncated ? `${loaded.text}\n… file truncated` : loaded.text;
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
  let terminalSync: { open: boolean; columns: number; rows: number; heightRows: number; targetKey: string } | null = null;
  /** Drafts written while their thread's turn ran (web `followUpDraftKeys`); emptying one drops it. */
  const followUpDrafts = new Set<string>();
  let composerCursorByThread = new Map<string, number>();
  let latestState: TuiAppState | null = null;
  let latestActions: TuiAppActions | null = null;
  let activeDraftSession: DraftThreadSession | null = null;
  /** The session is known to the store (`state.activeDraft` carried it at least once), so its absence means the draft was left. */
  let draftSeenInState = false;
  let draftArmedThreadKey: string | null = null;
  let lastDraftViewId: string | null = null;
  let pendingFocusComposer = false;
  let composerHadFocus = false;
  const popovers = config.composerPopovers ?? { modelPickerOpen: false, permissionsMenuOpen: false };
  const draftViewOf = (session: DraftThreadSession, state: TuiAppState | null): ActiveDraftViewState => {
    const projectTitle = state?.projects.find(
      (project) => project.id === String(session.projectId) && project.environmentId === String(session.environmentId),
    )?.title;
    return {
      draftId: String(session.draftId),
      projectId: String(session.projectId),
      environmentId: String(session.environmentId),
      projectTitle: projectTitle ?? String(session.projectId),
      envMode: session.envMode,
      branch: session.branch,
      worktreePath: session.worktreePath,
      startFromOrigin: session.startFromOrigin,
      runtimeMode: session.runtimeMode,
      interactionMode: session.interactionMode === "plan" ? "plan" : "default",
      modelLabel:
        session.modelSelection === undefined
          ? null
          : `${session.modelSelection.instanceId} · ${session.modelSelection.model}`,
      ...(session.group === undefined ? {} : { group: session.group }),
    };
  };
  /** A draft the user just confirmed in the new-thread dialog becomes the active draft view. */
  const activateDraftSession = (session: DraftThreadSession) => {
    if (activeDraftSession !== null && String(activeDraftSession.draftId) !== String(session.draftId)) {
      discardIfEmptyDraft(activeDraftSession);
    }
    activeDraftSession = session;
    draftSeenInState = false;
    draftArmedThreadKey = latestState?.activeThreadId ?? "__default__";
    lastDraftViewId = String(session.draftId);
    pendingFocusComposer = true;
    latestActions?.setActiveDraft?.(draftViewOf(session, latestState));
  };
  const discardIfEmptyDraft = (session: DraftThreadSession) => {
    const key = `draft:${session.draftId}`;
    const text = draftStore.peek(key)?.text ?? "";
    // A draft holding a pasted key has content (web `hasPendingKeys`).
    if (text.trim().length === 0 && session.initialPrompt.trim().length === 0 && latestActions?.composerSecrets?.has(key) !== true) {
      Effect.runSync(draftThreadStore.discardDraft(session.draftId).pipe(Effect.orElseSucceed(() => false)));
      draftStore.clear(key);
    }
  };
  const clearActiveDraftSession = (discardEmpty = true) => {
    if (discardEmpty && activeDraftSession !== null) {
      discardIfEmptyDraft(activeDraftSession);
    }
    activeDraftSession = null;
    draftSeenInState = false;
    draftArmedThreadKey = null;
  };
  /** Keeps the store-side draft session and the composer's scope in step with `state.activeDraft`. */
  const syncActiveDraftSession = (state: TuiAppState) => {
    const view = state.activeDraft ?? null;
    if (view === null) {
      if (activeDraftSession === null) return;
      const threadKey = state.activeThreadId ?? "__default__";
      if (draftSeenInState || (draftArmedThreadKey !== null && threadKey !== draftArmedThreadKey)) {
        clearActiveDraftSession();
      }
      return;
    }
    draftSeenInState = true;
    if (lastDraftViewId !== view.draftId) {
      lastDraftViewId = view.draftId;
      pendingFocusComposer = true;
    }
    if (activeDraftSession !== null && String(activeDraftSession.draftId) === view.draftId) {
      const targetChanged =
        String(activeDraftSession.projectId) !== view.projectId ||
        String(activeDraftSession.environmentId) !== view.environmentId ||
        activeDraftSession.envMode !== view.envMode ||
        activeDraftSession.branch !== view.branch ||
        activeDraftSession.worktreePath !== view.worktreePath;
      if (targetChanged) {
        const reconfigured = Effect.runSync(
          draftThreadStore.configureDraft(activeDraftSession.draftId, {
            projectId: view.projectId,
            environmentId: view.environmentId,
            envMode: view.envMode,
            branch: view.branch,
            worktreePath: view.worktreePath,
            ...(view.startFromOrigin === undefined ? {} : { startFromOrigin: view.startFromOrigin }),
          }).pipe(Effect.orElseSucceed(() => null)),
        );
        if (reconfigured !== null) activeDraftSession = reconfigured;
      }
      return;
    }
    if (activeDraftSession !== null) {
      discardIfEmptyDraft(activeDraftSession);
    }
    const modelSelection = (
      view.modelLabel == null
        ? undefined
        : newThreadModelsFor(state).find((model) => model.label === view.modelLabel)?.modelSelection
    ) as DraftThreadSession["modelSelection"];
    activeDraftSession = Effect.runSync(
      draftThreadStore.openDraft({
        draftId: view.draftId as never,
        ...(view.group === undefined ? {} : { group: view.group }),
        projectId: view.projectId,
        environmentId: view.environmentId,
        branch: view.branch,
        worktreePath: view.worktreePath,
        envMode: view.envMode,
        ...(view.startFromOrigin === undefined ? {} : { startFromOrigin: view.startFromOrigin }),
        ...(modelSelection === undefined ? {} : { modelSelection }),
        ...(view.runtimeMode === undefined ? {} : { runtimeMode: normalizeComposerRuntimeMode(view.runtimeMode) }),
        ...(view.interactionMode === undefined ? {} : { interactionMode: view.interactionMode }),
      }).pipe(Effect.orElseSucceed(() => null)),
    );
  };
  /** Composer text, history and cursor are keyed per draft so a draft never shows another thread's text. */
  const queuedEditComposer = createQueuedRunEditComposer(draftStore);
  const answerComposer = createAnswerComposer(draftStore);
  const composerKeyOf = (state: TuiAppState): string => {
    if (queuedEditComposer.seed(state)) pendingFocusComposer = true;
    // A question open in the composer wins over everything else, as in web.
    return answerComposer.key(
      state,
      queuedEditComposer.key(
        state,
        state.activeDraft?.draftId != null ? `draft:${state.activeDraft.draftId}` : (state.activeThreadId ?? "__default__"),
      ),
    );
  };
  let newThreadController: NewThreadDialogController | null = null;
  let newThreadSignature = "";
  let snoozeApiWasOpen = false;
  let newThreadWasOpenLastFrame = false;
  let modalOpenLastFrame = false;

  const emptyThreadSearchAtom = Atom.make(AsyncResult.success({ matches: [] }));
  const searchEnvironmentIds: EnvironmentId[] = [];
  const getSearchAtom: SidebarSearchAtom = (environmentId, input) =>
    config.threadSearch?.(environmentId, input) ??
    (emptyThreadSearchAtom as Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, unknown>>);
  const threadSearchController = createThreadSearchController<unknown>({
    registry: integrationRegistry,
    environmentIds: searchEnvironmentIds,
    getSearchAtom,
    onOpenThread: (target) => {
      latestActions?.selectThread(String(target.threadId));
      latestActions?.setModal({ kind: "none" });
    },
  });

  /** The sidebar's unsent drafts (web's `SidebarDraftBlock`): the store's sessions and what their composers hold. */
  const sidebarDrafts: SidebarDraftsHost = {
    source: (state) => {
      const sessions = integrationRegistry.get(draftThreadStore.sessionsAtom);
      return {
        sessions,
        textOf: (draftId) => {
          const text = draftStore.peek(`draft:${draftId}`)?.text ?? "";
          if (text.trim().length > 0) return text;
          const prompt = sessions.find((session) => String(session.draftId) === draftId)?.initialPrompt ?? "";
          // Web's label for a draft that holds only a pasted key.
          const keyOnly = prompt === "" && (state.draftAttachmentCounts?.[draftId] ?? 0) === 0 && latestActions?.composerSecrets?.has(`draft:${draftId}`) === true;
          return keyOnly ? "API key" : prompt;
        },
        attachmentCountOf: (draftId) => state.draftAttachmentCounts?.[draftId] ?? 0,
        viewOf: (session) => draftViewOf(session, state),
        projects: state.projects,
      };
    },
    // Web's `discardComposerDraft`: the draft and what it holds go, with an Undo until the notice commits.
    discard: (draftId) => {
      const key = `draft:${draftId}`;
      const session = integrationRegistry.get(draftThreadStore.sessionsAtom).find((candidate) => String(candidate.draftId) === draftId);
      const composer = draftStore.peek(key);
      Effect.runSync(draftThreadStore.discardDraft(draftId));
      draftStore.delete(key);
      latestActions?.forgetDraft?.(
        draftId,
        session === undefined
          ? undefined
          : () => {
              if ((draftStore.peek(key)?.text ?? "").trim().length > 0) return { ok: false, message: "The draft has new content." };
              Effect.runSync(draftThreadStore.restoreDraft(session));
              if (composer !== null) draftStore.restore(key, composer);
              return { ok: true };
            },
      );
    },
  };

  const newThreadProjectsFor = (state: TuiAppState) =>
    state.projects
      .filter((project) => project.archived !== true)
      .map((project) => ({
        projectId: project.id,
        environmentId: project.environmentId,
        title: project.title,
        ...(project.workspaceRoot === undefined ? {} : { workspaceRoot: project.workspaceRoot }),
        ...(project.faviconPath === undefined ? {} : { faviconPath: project.faviconPath }),
        ...(project.projectIcon === undefined ? {} : { projectIcon: project.projectIcon }),
        ...(project.iconUrl === undefined ? {} : { iconUrl: project.iconUrl }),
      }));
  const newThreadModelsFor = (state: TuiAppState) =>
    (state.settings.providerModels ?? []).map((option) => ({
      label: `${option.provider} · ${option.model}`,
      modelSelection: { instanceId: option.provider, model: option.model } as never,
      ...(option.driver === undefined ? {} : { driver: option.driver }),
      ...(option.accentColor === undefined ? {} : { accentColor: option.accentColor }),
    }));
  /** The upstream `useHandleNewThread` defaults for one dialog project: model, modes and env mode. */
  const newThreadDefaultsFor = (project: NewThreadProjectOption): NewThreadProjectDefaults => {
    const state = latestState;
    if (state === null) return {};
    const models = newThreadModelsFor(state);
    const hasContext = state.activeThreadId !== null || state.activeDraft != null;
    const controls = state.composerControls;
    const carryModelSelection =
      hasContext && controls?.provider !== undefined && controls.model !== undefined
        ? ({ instanceId: controls.provider, model: controls.model } as never)
        : null;
    const envConfig =
      state.environments?.find((env) => env.environmentId === String(project.environmentId))?.serverConfig ??
      state.serverConfig;
    const projectHasThreads =
      (state.rawThreadShells ?? []).some(
        (thread) => thread.projectId === String(project.projectId) && thread.environmentId === String(project.environmentId),
      ) ||
      state.threads.some(
        (thread) => thread.projectId === String(project.projectId) && thread.environmentId === String(project.environmentId),
      );
    const defaults = resolveNewDraftDefaults({
      serverSettings: envConfig?.settings ?? null,
      project:
        state.rawProjects?.find(
          (candidate) =>
            candidate.id === String(project.projectId) && candidate.environmentId === String(project.environmentId),
        ) ?? null,
      workspaceRoot: project.workspaceRoot ?? null,
      newProjectsRoot: envConfig?.newProjectsRoot ?? null,
      projectHasThreads,
      carryModelSelection,
      carryInteractionMode: hasContext ? (controls?.interactionMode ?? null) : null,
      providerDefaultModelSelection: models[0]?.modelSelection ?? null,
    });
    const selection = defaults.modelSelection;
    const modelIndex =
      selection === undefined
        ? -1
        : models.findIndex(
            (model) =>
              String((model.modelSelection as { instanceId: unknown }).instanceId) === String(selection.instanceId) &&
              (model.modelSelection as { model: string }).model === selection.model,
          );
    return {
      ...(modelIndex < 0 ? {} : { modelIndex }),
      envMode: defaults.envMode,
      runtimeMode: defaults.runtimeMode,
      interactionMode: defaults.interactionMode,
      newWorktreesStartFromOrigin: defaults.newWorktreesStartFromOrigin,
    };
  };
  const newThreadControllerFor = (state: TuiAppState): NewThreadDialogController => {
    const projects = newThreadProjectsFor(state);
    const models = newThreadModelsFor(state);
    const signature = JSON.stringify([projects, models, state.activeProjectId ?? null]);
    if (newThreadController === null) {
      newThreadSignature = signature;
      newThreadController = createNewThreadDialogController({
        registry: integrationRegistry,
        store: draftThreadStore,
        projects,
        models,
        initialProjectId: state.activeProjectId ?? undefined,
        resolveDefaults: newThreadDefaultsFor,
        keepDraft: (draftId) => activeDraftSession !== null && String(activeDraftSession.draftId) === draftId,
        onAddProject: () => latestActions?.openAddProjectModal?.(),
        onConfirmDraft: (draft) => {
          activateDraftSession(draft);
          latestActions?.setModal({ kind: "none" });
        },
        onClose: () => {
          if (latestState?.modal.kind === "new-thread") latestActions?.setModal({ kind: "none" });
        },
      });
    } else if (newThreadSignature !== signature) {
      newThreadSignature = signature;
      newThreadController.updateOptions({
        projects,
        models,
        initialProjectId: state.activeProjectId ?? undefined,
      });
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
  let lastSecretInsertion = 0;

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
    sidebarDrafts,
    sidebarSearch: { registry: integrationRegistry, getSearchAtom },
    ...(config.searchHistory === undefined ? {} : { searchHistory: config.searchHistory }),
    ...(config.collapsedGroups === undefined ? {} : { collapsedGroups: config.collapsedGroups }),
    ...(config.onOpenExternalUrl === undefined ? {} : { onOpenExternalUrl: config.onOpenExternalUrl }),
    // Web's `storeEnsureTerminal` + `focusTerminal`: the drawer opens on the terminal that runs the worktree setup script.
    openTerminalTab: (terminalId) => {
      const columns = Math.max(1, terminalSync?.columns ?? 80);
      const rows = Math.max(1, (terminalSync?.heightRows ?? 12) - 1);
      try {
        if (terminal.state.tabs.some((tab) => tab.id === terminalId)) terminal.selectTab(terminalId);
        else terminal.createTab(columns, rows, { terminalId });
      } catch {
        // No terminal target: nothing to attach the tab to.
      }
      if (latestState?.terminalDrawerVisible !== true) latestActions?.toggleTerminalDrawer?.();
    },
    onOpenFile: (path, line) => {
      const resolved = latestState ? resolveWorkspaceFilePath(latestState, path) : path;
      openHostFileOrMedia(resolved, latestState ? workspaceRootForState(latestState) : null, line);
    },
    tuiThemePolarity: config.tuiThemePolarity ?? readPersistedTuiThemePolarity(),
    highlighter,
    renderMarkdownLines: (source, columns, frame, activeHighlighter, markdownOptions) =>
      (markdownFor(frame, activeHighlighter ?? highlighter) as {
        lines(source: string, columns: number, options?: RenderMarkdownLineOptions): Line[];
      }).lines(source, columns, markdownOptions),
    composerRows: (state) => {
      const threadKey = composerKeyOf(state);
      const textValue =
        lastThreadKey === threadKey
          ? state.composerDraft
          : (draftStore.peek(threadKey)?.text ?? state.composerDraft);
      const lineCount = Math.max(1, textValue.split("\n").length);
      return Math.max(5, Math.min(7, lineCount + 4));
    },
    renderComposer: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      const styles = createT3Styles(frame);
      syncActiveDraftSession(state);
      const threadKey = composerKeyOf(state);
      if (lastThreadKey !== null && lastThreadKey !== threadKey) {
        const saved = draftStore.peek(threadKey)?.text ?? "";
        if (saved !== state.composerDraft) {
          actions.updateComposerDraft(saved);
        }
      }
      lastThreadKey = threadKey;
      // Text the runtime wrote into the composer (a secured key's reference) joins this draft.
      const insertion = state.composerSecrets?.insertion ?? 0;
      if (insertion !== lastSecretInsertion) {
        lastSecretInsertion = insertion;
        const text = state.composerDraft;
        composerCursorByThread.set(threadKey, text.length);
        draftStore.editCurrent(threadKey, { text, cursor: text.length, selectionAnchor: null }, { cause: "paste" });
      }

      // Web's typing guard hears the composer's focus.
      const composerFocused = frame.focused === "t3-composer/field";
      if (composerFocused !== composerHadFocus) {
        composerHadFocus = composerFocused;
        if (composerFocused) actions.composerTypingGuard?.focus();
        else actions.composerTypingGuard?.blur();
      }

      // Web's answer-box shortcut: Alt+digit picks an option of the open question while the composer has focus.
      // A capture scope, so it comes before the composer and before the view chords on the same keys, and only here.
      const answerOption = (key: Key) =>
        answerShortcutOption({
          input: state.pendingUserInput ?? null,
          answers: state.userInputAnswers ?? {},
          responding: state.pendingUserInput == null ? false : (state.threadRequests?.responding.includes(state.pendingUserInput.requestId ?? state.pendingUserInput.id) ?? false),
          composerFocused,
          key,
        });
      shortcuts.registerDrawn(frame, {}, {
        capture: true,
        when: (key) => answerOption(key) !== null,
        onKeyDown: (key) => {
          const option = answerOption(key);
          if (option === null) return false;
          actions.userInputAnswers?.choose(option);
          return true;
        },
      });

      const surfaces = createT3ElevatedSurfaceInputs(styles.polarity);
      const restoreStash = (entry: ComposerStashEntry) => {
        draftStore.editCurrent(
          threadKey,
          { text: entry.text, cursor: entry.text.length, selectionAnchor: null },
          { cause: "rewrite" },
        );
        actions.updateComposerDraft(entry.text);
      };
      const submitComposerValue = (value: string, key: Key | null, intent?: ComposerSubmissionIntent | null) => {
        // Nothing is sent, saved or answered while a pasted key waits to be secured.
        if (actions.composerSecrets?.holdSend() === true) return;
        // While a question is open the composer is its answer field: Enter moves on or submits (web's `answeringQuestion`).
        if (answerFieldText(state) !== null) {
          actions.userInputAnswers?.advance();
          return;
        }
        // A queued message open in the composer is saved (`queued-run.edit`), not sent.
        if (state.queuedRunEdit != null) {
          actions.saveQueuedRunEdit?.(value, { alternate: intent === "alternate" });
          return;
        }
        if (
          tryHandleLocalSlashCommand(value, state, actions, {
            threadKey,
            draftStore,
            stashStore,
            openModelPicker: () => {
              popovers.modelPickerOpen = true;
              popovers.permissionsMenuOpen = false;
            },
          })
        ) {
          return;
        }
        const hasAttachments = (state.composerAttachments?.length ?? 0) > 0;
        if (value.trim().length === 0 && !hasAttachments) return;
        // Web's held send: a send made while pasted images prepare waits for them, unless the draft is edited or Esc cancels it.
        const held = actions.composerAttachments?.holdSend();
        if (held != null) {
          void held.then((result) => {
            if (result === "ready" && latestState !== null && composerKeyOf(latestState) === threadKey) {
              submitComposerValue(latestState.composerDraft, key, intent);
            }
          });
          return;
        }
        if (!value.trimStart().startsWith("/")) promptHistory.record(threadKey, value);
        const resolution = resolveComposerSubmission({
          prompt: value,
          sendShortcut: state.clientSettings?.sendShortcut ?? "enter",
          key,
          alternateModifier: intent === "alternate",
          running: state.composerRunning ?? state.activeRunActive,
          // A send over a shown approval declines it to redirect the agent, so it steers the waiting turn (web's
          // `followUpBehavior`: any approval the typing guard does not hold).
          activeTurnDefault: state.pendingApprovalShown === true || state.pendingApproval
            ? "steer"
            : (state.clientSettings?.followUpBehavior ?? "steer"),
          canSteer: state.composerCanSteer ?? true,
          fork: forkRunsLocally(state),
        });
        const payload = buildComposerSubmissionPayload({
          text: value,
          pendingContextReferences: state.pendingContextReferences,
          resolution,
        });
        // The draft's attachments are not part of the payload: the runtime takes them from the draft, uploaded, when it sends.
        const textless = value.trim().length === 0;
        let sendAttachments: NonNullable<Parameters<NonNullable<TuiAppActions["createThreadWithOptions"]>>[0]["attachments"]> = [];
        let commitAttachments = () => {};
        if (activeDraftSession !== null) {
          const session = activeDraftSession;
          // Web `planComposerTurn`: a New worktree send in a Git project needs a picked base branch.
          if (actions.branchToolbar?.checkDraftSendReady() === false) return;
          const promote = () => {
          // A key pasted while the uploads or the approval were pending holds this send too.
          if (actions.composerSecrets?.holdSend() === true) return;
          const exit = Effect.runSyncExit(
            draftThreadStore.promoteDraftToThread(session.draftId, textless ? ATTACHMENT_ONLY_BOOTSTRAP_PROMPT : value, (input) =>
              Effect.sync(() => {
                // The store resolves model/effort/modes from the draft's own controls while the draft is
                // still active, so the first turn keeps effort; these are only explicit fallbacks.
                const controls = latestState?.composerControls;
                actions.createThreadWithOptions?.({
                  projectId: String(input.projectId),
                  environmentId: String(input.environmentId),
                  title: input.title,
                  titleSeed: composerSendTitle({ text: value, attachments: sendAttachments }),
                  ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
                  runtimeMode: controls?.runtimeMode ?? input.runtimeMode,
                  interactionMode: controls?.interactionMode ?? (input.interactionMode === "plan" ? "plan" : "default"),
                  branch: input.branch,
                  worktreePath: input.worktreePath,
                  envMode: input.envMode,
                  startFromOrigin: input.startFromOrigin,
                  // Web's `worktreeRepositories` and `plainProjectBaseBranch`, which the draft's control holds.
                  ...(latestState?.worktreeRepositories?.strategyRepositories === undefined ? {} : { repositories: latestState.worktreeRepositories.strategyRepositories }),
                  ...(latestState?.worktreeRepositories?.offersBaseBranch === true ? { plainProjectBaseBranch: latestState.worktreeRepositories.baseBranch } : {}),
                  initialPrompt: input.initialPrompt,
                  ...(payload.providerText === undefined || textless ? {} : { providerText: payload.providerText }),
                  attachments: sendAttachments,
                  ...(payload.context === undefined ? {} : { context: payload.context }),
                });
                return true;
              }),
            ),
          );
          if (exit._tag === "Success") {
            commitAttachments();
            draftStore.clear(threadKey);
            clearActiveDraftSession(false);
          }
          };
          const start = () => {
          // Web's gate before a send that creates a worktree: the project's layout commands are approved first.
          if (session.envMode === "worktree" && session.worktreePath === null && actions.ensureWorktreeLayoutApproved !== undefined) {
            void gateWorktreeSend(
              () =>
                actions.ensureWorktreeLayoutApproved!({
                  environmentId: String(session.environmentId),
                  projectId: String(session.projectId),
                  projectTitle: state.projects.find((project) => project.id === String(session.projectId))?.title ?? "This project",
                  draftUnchanged: () => latestState?.composerDraft === value,
                }),
              promote,
            );
            return;
          }
          promote();
          };
          // A new thread's first message waits for the draft's uploads before the thread is created (web: prepareTurnAttachments).
          const preparing = actions.composerAttachments?.prepareDraftSend(value);
          if (preparing == null) {
            start();
            return;
          }
          void preparing.then((prepared) => {
            if (!prepared.ok) return;
            sendAttachments = prepared.attachments;
            commitAttachments = prepared.commit;
            start();
          });
          return;
        }
        draftStore.clear(threadKey);
        if (actions.submitComposerPayload) {
          void Promise.resolve(actions.submitComposerPayload(payload, { intent: intent ?? "foreground" })).then((sent) => {
            // A send that stopped (an approval not declined, a failed upload) leaves the draft in the composer: keep its history in step.
            const live = latestState;
            if (sent === false && live !== null && composerKeyOf(live) === threadKey && live.composerDraft.length > 0 && (draftStore.peek(threadKey)?.text ?? "") === "") {
              draftStore.setText(threadKey, live.composerDraft);
            }
          });
        } else actions.submitComposer(payload.text);
      };
      const activeCursor = composerCursorByThread.get(threadKey) ?? draftStore.peek(threadKey)?.cursor ?? state.composerDraft.length;
      liveKeyFocus.composerCaretAtStart = activeCursor === 0;
      const composerAutocomplete = buildComposerSuggestions(state, activeCursor);
      const composerWorkspaceCwd = composerWorkspaceCwdOf(state);
      if (state.composerDraft.length === 0) followUpDrafts.delete(threadKey);
      else if (state.activeRunActive === true) followUpDrafts.add(threadKey);
      const fallbackShortcut = config.submitShortcut === "mod+enter" ? "mod-enter" : config.submitShortcut;
      const composerProps: T3ComposerProps = {
        id: "t3-composer",
        label: "Composer",
        value: state.composerDraft,
        sendShortcut: state.clientSettings?.sendShortcut ?? fallbackShortcut ?? "enter",
        promptHistory,
        promptHistoryThreadId: threadKey,
        suggestions: composerAutocomplete.suggestions,
        autocompleteStatus: composerAutocomplete.status,
        autocompleteStyle: surfaces.popoverSurface,
        autocompleteHighlightStyle: surfaces.popoverSelected,
        onCursorChange: (cursor) => {
          composerCursorByThread.set(threadKey, cursor);
        },
        onValueChange: (value, details) => {
          const cause =
            details.reason === "paste"
              ? "paste"
              : details.reason === "deletion"
                ? "delete"
                : details.reason === "autocomplete"
                  ? "autocomplete"
                  : "typing";
          actions.composerTypingGuard?.type();
          const previousText = state.composerDraft;
          let prefix = 0;
          while (prefix < Math.min(previousText.length, value.length) && previousText[prefix] === value[prefix]) prefix += 1;
          const inserted = Math.max(0, value.length - previousText.length);
          const cursor = Math.max(0, Math.min(value.length, prefix + inserted));
          composerCursorByThread.set(threadKey, cursor);
          draftStore.editCurrent(
            threadKey,
            { text: value, cursor, selectionAnchor: null },
            { cause },
          );
          const nextTrigger = activeTriggerAtCursor(value, cursor);
          if (nextTrigger?.kind === "path") {
            actions.searchWorkspaceFiles?.(nextTrigger.query);
          } else if (nextTrigger?.kind === "slash-command" || nextTrigger?.kind === "skill") {
            actions.refreshProviderCatalogForTyping?.();
          }
          actions.updateComposerDraft(value);
        },
        threadAwaitsFollowUp: followUpDrafts.has(threadKey) || threadOwesWork(state),
        onSubmit: submitComposerValue,
        onAutocompleteAccept: (suggestion, { trigger }) => {
          if (suggestion.skillFile === undefined || composerWorkspaceCwd === null) return;
          void insertSkillInstructions({
            getState: () => latestState ?? state,
            actions,
            cwd: composerWorkspaceCwd,
            path: suggestion.skillFile,
            trigger,
            apply: (text, cursor) => {
              composerCursorByThread.set(threadKey, cursor);
              draftStore.editCurrent(threadKey, { text, cursor, selectionAnchor: null }, { cause: "autocomplete" });
              actions.updateComposerDraft(text);
            },
          });
        },
        // A terminal's drag-and-drop arrives as a pasted path: a paste of nothing but paths attaches them.
        // Then API keys are taken out (web `routeComposerPaste`); the paste-as-text shortcut skips that too.
        onPasteIntercept: (pasted) => {
          const literal = isPasteAsTextArmed();
          if (actions.composerAttachments?.pasteText(pasted) === true) return true;
          if (literal) {
            consumePasteAsTextShortcut();
            return false;
          }
          return fillsSecretRequest(state, pasted) || (actions.composerSecrets?.paste(pasted) ?? false);
        },
      };
      liveKeyFocus.modelPickerOpen = popovers.modelPickerOpen;
      const controlOptions = {
        webComposer: true,
        deferPopover: true,
        modelPickerOpen: popovers.modelPickerOpen,
        onModelPickerOpenChange: (open: boolean) => {
          popovers.modelPickerOpen = open;
          liveKeyFocus.modelPickerOpen = open;
          if (open) popovers.permissionsMenuOpen = false;
        },
        permissionsMenuOpen: popovers.permissionsMenuOpen,
        onPermissionsMenuOpenChange: (open: boolean) => {
          popovers.permissionsMenuOpen = open;
          if (open) popovers.modelPickerOpen = false;
        },
        stashStore,
        stashThreadId: threadKey,
        onRestoreStash: restoreStash,
        onSend: (sendOptions?: { readonly alternate?: boolean }) => {
          const hasAttachments = (state.composerAttachments?.length ?? 0) > 0;
          // An open question's pill advances or submits even when its answer is a selected option, not text.
          if (answerFieldText(state) !== null || state.composerDraft.trim().length > 0 || hasAttachments) {
            submitComposerValue(state.composerDraft, null, sendOptions?.alternate === true ? "alternate" : undefined);
          }
        },
      };

      if (rect.rows >= 5 && rect.columns >= 12) {
        renderT3ComposerCard(frame, rect, {
          state,
          actions,
          composerId: "t3-composer",
          controlsId: "t3-composer-controls",
          composerProps,
          controls: controlOptions,
        });
        return;
      }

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
      T3Composer.Root(
        frame,
        composerProps,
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
          controlOptions,
        );
      }
    },
    renderDiff: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      if (state.modal.kind !== "diff") {
        renderRightPanel(frame, rect, state, actions, {
          id: "t3",
          highlighter,
          renderMarkdownLines: (source, columns, panelFrame, activeHighlighter, markdownOptions) =>
            (markdownFor(panelFrame, activeHighlighter ?? highlighter) as {
              lines(source: string, columns: number, options?: RenderMarkdownLineOptions): Line[];
            }).lines(source, columns, markdownOptions),
          ...(configuredRightPanelStore === undefined ? {} : { rightPanelStore: configuredRightPanelStore }),
          ...(config.readFile === undefined ? {} : { readFile: config.readFile }),
          onOpenFile: (path, line) =>
            openHostFileOrMedia(resolveWorkspaceFilePath(state, path), workspaceRootForState(state), line),
          ...(config.onOpenExternalUrl === undefined ? {} : { onOpenExternalUrl: config.onOpenExternalUrl }),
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
      const columns = Math.max(1, rect.columns);
      const heightRows = Math.max(1, rect.rows);
      const targetKey = open && terminal.state.tabs.length === 0
        ? `${state.activeThreadId ?? ""}:${state.activeProjectId ?? ""}`
        : (terminalSync?.targetKey ?? "");
      const nextSync = { open, columns, rows: heightRows, heightRows, targetKey };
      if (
        terminalSync === null ||
        terminalSync.open !== open ||
        terminalSync.columns !== columns ||
        terminalSync.rows !== heightRows ||
        terminalSync.heightRows !== heightRows ||
        terminalSync.targetKey !== targetKey
      ) {
        // Record the sync first so a failing controller can never re-throw on every frame.
        terminalSync = nextSync;
        try {
          terminal.setDrawerOpen(open, columns, heightRows);
          terminal.setDrawerHeight(heightRows);
        } catch {
          // No terminal target (no active thread/project): the drawer renders its empty state.
        }
      }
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
              try {
                terminal.createTab(Math.max(1, rect.columns), Math.max(1, rect.rows - 1));
              } catch {
                // No terminal target: nothing to create a tab for.
              }
            },
            onCloseTab: (tabId) => terminal.closeTab(tabId),
            onSelectTab: (tabId) => terminal.selectTab(tabId),
            onClear: (tabId) => terminal.clearTab(tabId),
            onToggleDrawer: () => actions.toggleTerminalDrawer?.(),
            onSetHeight: (rows) => actions.setTerminalDrawerHeight?.(rows),
          },
        },
        (drawer) => {
          TerminalDrawer.Viewport(drawer, rect);
        },
      );
    },
    renderWorkspaceView: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      renderWorkspaceView(
        frame,
        rect,
        state,
        actions,
        createT3Styles(frame),
        config.onOpenExternalUrl === undefined ? undefined : { onOpenExternalUrl: config.onOpenExternalUrl },
      );
    },
    renderFloatingPopover: (frame: Frame) => renderPendingComposerPopover(frame),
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
          ...(state.clientSettings?.timestampFormat === undefined
            ? {}
            : { timestampFormat: state.clientSettings.timestampFormat }),
          styles,
          onSnooze: (threadId, untilIso) => {
            const together = state.modal.kind === "snooze" ? state.modal : null;
            if (together?.threadIds !== undefined) {
              together.onSnoozed?.();
              void actions.snoozeThreads?.(together.threadIds, untilIso);
            } else {
              actions.snoozeThread?.(threadId, untilIso);
            }
            actions.setModal({ kind: "none" });
          },
          onDismissWoke: (threadId) => {
            actions.dismissWoke?.(threadId);
            actions.setModal({ kind: "none" });
          },
          onEditSnoozeOptions: () => {
            actions.setModal({ kind: "none" });
            actions.openSettingsCategory?.("threads");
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
                  woke: (state.rawThreadShells ?? []).some((shell) => String(shell.id) === threadId && isThreadWoke(shell, new Date().toISOString())),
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
      if (state.modal.kind === "new-thread" && !dialogOpen && newThreadWasOpenLastFrame) {
        // The dialog closed itself (`[×]`, `[Cancel]`, backdrop, Escape, confirm): sync the modal BEFORE any re-open.
        newThreadWasOpenLastFrame = false;
        actions.setModal({ kind: "none" });
      } else if (state.modal.kind === "new-thread" && !dialogOpen) {
        const retargetDraftId = state.modal.retargetDraftId;
        const initialProjectId = state.modal.initialProjectId ?? state.activeProjectId ?? undefined;
        dialogController.open(frame, {
          ...(retargetDraftId === undefined ? {} : { retargetDraftId }),
          ...(initialProjectId === undefined ? {} : { initialProjectId }),
          ...(retargetDraftId === undefined
            ? {}
            : {
                onSelectProject: (projectId) => {
                  actions.retargetDraftProject?.(retargetDraftId, projectId);
                  actions.setModal({ kind: "none" });
                  pendingFocusComposer = true;
                },
              }),
        });
      } else if (state.modal.kind !== "new-thread" && dialogOpen) {
        dialogController.close(frame);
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

      // Entering a draft thread hands focus to its composer. In the frame that closes a dialog, the focus goes back to
      // where the dialog was opened from, so the composer takes it in the next one.
      if (pendingFocusComposer && state.modal.kind === "none") {
        if (modalOpenLastFrame) {
          frame.redraw();
        } else {
          pendingFocusComposer = false;
          frame.focused = "t3-composer/field";
        }
      }
      modalOpenLastFrame = state.modal.kind !== "none";
    },
  };
}

/**
 * Shared global shortcut dispatcher for both live `runApp` and headless `createTestApp`.
 */
export function createGlobalKeyHandler(
  getState: () => TuiAppState,
  getActions: () => TuiAppActions,
): (key: Key, frame?: DrawnFrame) => boolean {
  return createKeybindingAwareGlobalHandler(getState, getActions, {}, () => liveKeyFocus);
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

/** Positive allowlist: only plain documents, source, data, images and media are ever handed to the OS opener. */
const OPEN_SAFE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".txt", ".md", ".mdx", ".markdown", ".rst", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".csv", ".tsv",
  ".log", ".diff", ".patch", ".sql", ".graphql", ".gql", ".lock", ".xml", ".html", ".css", ".scss",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go", ".java", ".kt", ".swift", ".rb", ".c", ".cpp", ".h", ".hpp",
  ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico", ".pdf",
  ".mp3", ".wav", ".ogg", ".flac", ".m4a", ".mp4", ".mov", ".webm", ".mkv",
]);

function hasOpenSafeExtension(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  return name.endsWith(".env.example") || OPEN_SAFE_EXTENSIONS.has(extname(name));
}

function isInsideDirectory(directory: string, target: string): boolean {
  const rel = relative(directory, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Resolves a path to the real file the OS may open, or null. Symlinks are resolved first, so a link can
 * neither escape the allowed roots nor disguise a disallowed file; the target must be a non-executable
 * regular file with an open-safe extension inside the workspace (or TUI config / temp dir for TUI-owned files).
 */
export function resolveSafeOpenPath(path: string, workspaceRoot: string | null, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isAbsolute(path) || path.includes("\0") || !hasOpenSafeExtension(path)) return null;
  try {
    const real = realpathSync(path);
    const stat = statSync(real);
    if (!stat.isFile() || (stat.mode & 0o111) !== 0 || !hasOpenSafeExtension(real)) return null;
    const roots = [workspaceRoot, resolveTuiConfigDir(env), tmpdir()].flatMap((root) => {
      if (root === null) return [];
      try {
        return [realpathSync(root)];
      } catch {
        return [];
      }
    });
    return roots.some((root) => isInsideDirectory(root, real)) ? real : null;
  } catch {
    return null;
  }
}

function openHostFileOrMedia(path: string, workspaceRoot: string | null, line?: number): void {
  void line;
  if (process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1" || process.stdout.isTTY !== true) return;
  if (/^https?:\/\//i.test(path)) {
    openExternalUrl(path);
    return;
  }
  const safePath = resolveSafeOpenPath(path, workspaceRoot);
  if (safePath === null) return;
  // No shell on any platform: explorer.exe takes the path as one argument, so cmd metacharacters never apply.
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
  try {
    spawn(command, [safePath], { detached: true, stdio: "ignore" }).unref();
  } catch {}
}

function resolveWorkspaceFilePath(state: TuiAppState, path: string): string {
  if (/^https?:\/\//i.test(path) || isAbsolute(path)) return path;
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  const project = state.projects.find((candidate) => candidate.id === (thread?.projectId ?? state.activeProjectId));
  const rawCwd = thread?.worktreePath ?? project?.workspaceRoot;
  if (rawCwd === undefined) return path;
  const cwd = resolve(rawCwd);
  const resolved = resolve(cwd, path);
  return resolved === cwd || resolved.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep) ? resolved : path;
}

export type TuiThemePolarity = "system" | "light" | "dark";

function tuiThemePolarityPath(): string {
  return join(resolveTuiConfigDir(process.env), "theme-polarity.json");
}

export function readPersistedTuiThemePolarity(): TuiThemePolarity {
  try {
    const parsed = JSON.parse(readFileSync(tuiThemePolarityPath(), "utf8")) as { readonly polarity?: unknown };
    return parsed.polarity === "light" || parsed.polarity === "dark" ? parsed.polarity : "system";
  } catch {
    return "system";
  }
}

function saveTuiThemePolarity(polarity: TuiThemePolarity): void {
  try {
    const path = tuiThemePolarityPath();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify({ polarity }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {}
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

/** Local server onboarding applies only to ordinary local discovery, never offline mode or an explicit remote target. */
export function shouldOfferLocalServerOnboarding(input: {
  readonly offline: boolean;
  readonly url?: string;
  readonly env?: NodeJS.ProcessEnv;
}): boolean {
  if (input.offline || input.url !== undefined) return false;
  const env = input.env ?? process.env;
  return (env.T3_SERVER_URL?.trim() ?? "").length === 0 && (env.T3_ORIGIN?.trim() ?? "").length === 0;
}

export function startT3Tui(argv: readonly string[] = cliArgvFromProcess()): void {
  const flags = parseTuiCliFlags(argv);
  if (flags.help) {
    console.log(formatCliHelp());
    process.exit(0);
  }
  if (flags.version) {
    console.log(packageJson.version);
    process.exit(0);
  }
  if (flags.rawArgv[0] === "upgrade") {
    process.exit(
      runUpgrade({
        version: packageJson.version,
        execPath: process.execPath,
        platform: process.platform,
        arch: process.arch,
        checkOnly: flags.rawArgv.includes("--check"),
        io: defaultUpgradeIO(),
      }),
    );
  }

  if (flags.probeConnect) {
    void runProbeConnect({
      argv: flags.rawArgv,
      probeTimeoutMs: flags.probeTimeoutMs,
      autoIssueLocalToken: flags.noAutoIssueToken ? false : undefined,
    }).then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok ? 0 : 1);
    });
    return;
  }

  // Live TTY boot: Nerd Font icons unless the persisted setting or T3_TUI_ICONS says otherwise.
  const persistedIconStyle = loadPersistedTuiIconStyle(process.env);
  const iconEnvSet = (process.env.T3_TUI_ICONS?.trim() ?? "") !== "";
  setActiveUiIconStyle(
    persistedIconStyle === null && !iconEnvSet
      ? "nerd"
      : resolveUiIconStyle({ setting: persistedIconStyle ?? undefined }),
  );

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
    terminalAlerts?.dispose();
    liveTtyOutput.dispose();
    process.exit(0);
  };

  // Frame 1 boots immediately with fast local state; live T3 client-runtime connects lazily on next tick.
  activeStore = createFastBootStore(flags, shutdown);
  unsubscribeActive = activeStore.subscribe(() => {
    scheduleRedraw?.();
  });

  let terminalController: LiveTerminalController = createOfflineTerminalController();
  let terminalAlerts: TerminalAlerts | undefined;
  let olderSettledShelf: OlderSettledShelfSnapshot | null = null;
  const composerPopovers = { modelPickerOpen: false, permissionsMenuOpen: false };
  const searchHistory = createFileSearchQueryHistory();
  const collapsedGroups = createFileCollapsedGroups();
  let renderOptions = createIntegratedRenderOptions({
    terminalController,
    searchHistory,
    collapsedGroups,
    onOpenExternalUrl: openExternalUrl,
    tuiThemePolarity: readPersistedTuiThemePolarity(),
    composerPopovers,
  });

  const serverLaunchBaseDir = flags.baseDir ?? resolveT3BaseDir(process.env);
  let serverLaunchStarting = false;
  let serverLaunchSilent = false;
  let serverLaunchTimeout: ReturnType<typeof setTimeout> | null = null;
  const finishServerLaunchAttempt = () => {
    serverLaunchStarting = false;
    if (serverLaunchTimeout !== null) {
      clearTimeout(serverLaunchTimeout);
      serverLaunchTimeout = null;
    }
  };
  const installServerLaunchAction = (store: TuiStore) => {
    store.actions.startLocalServer = (options = {}) => {
      if (serverLaunchStarting) return;
      const remember = options.remember === true;
      if (remember) saveServerLaunchAutoStart(true, process.env);
      const modalOpen = store.getState().modal.kind === "server-launch";
      serverLaunchSilent = options.silent === true && !modalOpen;
      if (!serverLaunchSilent) {
        store.actions.setModal({ kind: "server-launch", status: "starting" });
      }
      serverLaunchStarting = true;
      const showError = (message: string) => {
        finishServerLaunchAttempt();
        if (serverLaunchSilent || store.getState().modal.kind === "server-launch") {
          store.actions.setModal({ kind: "server-launch", status: "error", errorMessage: message });
          scheduleRedraw?.();
        }
      };
      const result = startT3ServerDetached({
        baseDir: serverLaunchBaseDir,
        onError: showError,
        onExit: (code, signal) => {
          if (!serverLaunchStarting) return;
          const detail = typeof code === "number" ? `exit code ${code}` : `signal ${signal ?? "unknown"}`;
          showError(`The server launcher stopped before T3 became ready (${detail}).`);
        },
      });
      if (!result.ok) {
        showError(result.errorMessage);
      } else {
        serverLaunchTimeout = setTimeout(() => {
          if (!serverLaunchStarting) return;
          showError("The server did not become ready within 60 seconds. Try again, or run `npx t3 serve` yourself to see the error.");
        }, 60_000);
      }
      scheduleRedraw?.();
    };
  };
  const closeServerLaunchWhenConnected = (store: TuiStore) => {
    const state = store.getState();
    if (state.connection.phase !== "connected") return;
    finishServerLaunchAttempt();
    if (state.modal.kind === "server-launch") {
      store.actions.setModal({ kind: "none" });
    }
  };
  const scheduleServerLaunchOnboarding = (store: TuiStore) => {
    if (!shouldOfferLocalServerOnboarding({ offline: flags.offline, ...(flags.url === undefined ? {} : { url: flags.url }) })) return;
    if (discoverLocalT3Server({ argv: flags.rawArgv }) !== null) return;
    setTimeout(() => {
      if (disposed) return;
      if (discoverLocalT3Server({ argv: flags.rawArgv }) !== null) return;
      const state = store.getState();
      if (state.connection.phase === "connected") return;
      if (loadServerLaunchAutoStart(process.env)) {
        store.actions.startLocalServer?.({ silent: true });
        return;
      }
      if (state.modal.kind !== "none") return;
      store.actions.setModal({ kind: "server-launch", status: "idle" });
      scheduleRedraw?.();
    }, 900);
  };

  const installThemePolarityAction = (store: TuiStore) => {
    const upstream = store.actions.setTuiThemePolarity;
    store.actions.setTuiThemePolarity = (polarity) => {
      saveTuiThemePolarity(polarity);
      upstream?.(polarity);
      renderOptions = { ...renderOptions, tuiThemePolarity: polarity };
      scheduleRedraw?.();
    };
    store.actions.openModelPicker = () => {
      composerPopovers.modelPickerOpen = !composerPopovers.modelPickerOpen;
      if (composerPopovers.modelPickerOpen) composerPopovers.permissionsMenuOpen = false;
      scheduleRedraw?.();
    };
    store.actions.openPermissionsMenu = () => {
      composerPopovers.permissionsMenuOpen = !composerPopovers.permissionsMenuOpen;
      if (composerPopovers.permissionsMenuOpen) composerPopovers.modelPickerOpen = false;
      scheduleRedraw?.();
    };
  };
  installThemePolarityAction(activeStore);
  void probeTerminalBackgroundOsc11({ timeoutMs: 60, redraw: () => scheduleRedraw?.() });
  const handleKey = createGlobalKeyHandler(
    () => activeStore.getState(),
    () => activeStore.actions,
  );

  const liveTtyOutput: LiveTtyOutput = createLiveTtyOutput({ anyEventMouse: true });
  // Silence third-party console output while the alternate-screen TUI owns the terminal so libraries
  // (e.g. @pierre/diffs on truncated patches) can never write raw text over the rendered UI.
  const savedConsole = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  const noopConsole = () => {};
  console.log = noopConsole;
  console.info = noopConsole;
  console.warn = noopConsole;
  console.error = noopConsole;
  console.debug = noopConsole;
  const restoreConsole = () => {
    console.log = savedConsole.log;
    console.info = savedConsole.info;
    console.warn = savedConsole.warn;
    console.error = savedConsole.error;
    console.debug = savedConsole.debug;
  };
  const initialKitty = resolveKittyGraphicsCapabilitySync(process.env);
  // runApp paints Frame 1 synchronously before returning, so graphics must be set inside the view.
  let kittyGraphicsActive = initialKitty.kittyGraphics && liveTtyOutput.isTTY === true;
  const colorTty = liveTtyOutput.isTTY === true &&
    process.env.NO_COLOR === undefined &&
    (process.env.TERM ?? "") !== "dumb";
  const handle = runApp({
    output: liveTtyOutput,
    mouse: true,
    // Holding the jump chord's modifier shows the sidebar's jump labels (web's `useThreadJumpHintsVisible`).
    heldKeys: true,
    wheelRows: 3,
    // A late APC reply can enable Kitty graphics after Frame 1, which needs a truecolor renderer.
    colors: colorTty ? "truecolor" : undefined,
    view: (frame) => {
      frame.graphics = kittyGraphicsActive;
      scheduleRedraw = frame.redraw;
      renderT3App(frame, activeStore.getState(), activeStore.actions, renderOptions);
    },
    keys: (key, drawn) => {
      // A modifier on its own is no chord, but its press and release show and hide the jump labels.
      if (key.name === "ctrl" || key.name === "alt" || key.name === "shift") scheduleRedraw?.();
      return handleKey(key, drawn);
    },
    onSignal: () => {
      restoreConsole();
      shutdown();
    },
  });
  // Listens from the first frame, so a focus change before the live store connects is not missed.
  terminalAlerts = createTerminalAlerts({ input: process.stdin, output: liveTtyOutput, env: process.env });
  void probeKittyGraphicsApc({
    output: liveTtyOutput,
    timeoutMs: 80,
    onCapability: (cap) => {
      const next = cap.kittyGraphics && liveTtyOutput.isTTY === true;
      const changed = next !== kittyGraphicsActive;
      kittyGraphicsActive = next;
      handle.frame.graphics = next;
      if (changed) handle.redraw();
    },
  });

  if (!flags.offline) {
    setTimeout(() => {
      if (disposed) return;
      const previous = activeStore;
      const prevDraft = previous.getState().composerDraft;
      const liveStore = createLiveTuiStore({
        argv: flags.rawArgv,
        onQuit: shutdown,
        onOpenExternalUrl: openExternalUrl,
        terminalAlerts,
      });
      installThemePolarityAction(liveStore);
      installServerLaunchAction(liveStore);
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
      liveStore.liveServices!.setTerminalController(terminalController);
      olderSettledShelf = createOlderSettledShelfController({
        registry: liveStore.registry,
        threadsService: liveStore.liveServices!.threads,
        upstream: liveStore.liveServices!.olderSettledUpstream,
        environmentIds: [],
      });
      renderOptions = createIntegratedRenderOptions({
        terminalController,
        searchHistory,
        collapsedGroups,
        olderSettledShelf,
        onOpenExternalUrl: openExternalUrl,
        composerPopovers,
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
        closeServerLaunchWhenConnected(liveStore);
        scheduleRedraw?.();
      });
      // What opening the app does: `t3-tui <dir>` opens that folder, otherwise a draft opens in the most recent project.
      runStartupLaunch(liveStore, { directory: flags.openDirectory, threadId: flags.openThreadId, cwd: process.cwd() });
      scheduleServerLaunchOnboarding(liveStore);
      scheduleRedraw?.();
    }, 0);
  }

  void handle;
  process.once("exit", () => {
    restoreConsole();
    if (disposed) return;
    disposed = true;
    unsubscribeActive();
    olderSettledShelf?.dispose();
    terminalController.dispose();
    activeStore.dispose();
    liveTtyOutput.dispose();
  });
}
