import {
  runApp,
  text,
  type Frame,
  type Key,
  type Rect,
  type Styles,
  type Theme,
} from "tui";
import {
  ComposerDraftStore,
  T3Composer,
  detectComposerTrigger,
  type T3ComposerAutocompleteSuggestion,
} from "./composer/index.ts";
import {
  DiffView,
  createCachedHighlighter,
  createHighlightedMarkdown,
  createRuneHighlightBackend,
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
import {
  createInitialAppState,
  createLiveTuiStore,
  createLocalTuiStore,
  type CreateLiveTuiStoreOptions,
  type TuiStore,
} from "./state/index.ts";
import {
  createT3Styles,
  renderT3App,
  type ConnectionPhase,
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
  readonly draftStore?: ComposerDraftStore;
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

  if (trigger.kind === "slash-command") {
    const all: T3ComposerAutocompleteSuggestion[] = [
      ...LOCAL_SLASH_COMMANDS,
      ...state.settings.availableModels.map((model) => ({
        value: `model ${model}`,
        label: `/model ${model}`,
        replacement: `/model ${model} `,
        description: "Switch model",
      })),
    ];
    const matches = all.filter(
      (item) =>
        query.length === 0 ||
        item.value.toLowerCase().includes(query) ||
        (item.label?.toLowerCase().includes(query) ?? false),
    );
    // If the user already typed an exact local slash command (e.g. "/diff" or "/connect"),
    // suppress autocomplete so Enter executes it immediately even when another command contains it.
    if (LOCAL_SLASH_COMMANDS.some((item) => item.value.toLowerCase() === query)) {
      return [];
    }
    return matches;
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

function tryHandleLocalSlashCommand(
  rawText: string,
  state: TuiAppState,
  actions: TuiAppActions,
): boolean {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("/")) return false;
  const [command, ...rest] = trimmed.split(/\s+/);
  const argument = rest.join(" ").trim();

  switch (command) {
    case "/diff":
      actions.toggleDiffDrawer();
      actions.updateComposerDraft("");
      return true;
    case "/settings":
      actions.setModal({ kind: "settings" });
      actions.updateComposerDraft("");
      return true;
    case "/connect":
      actions.setModal({ kind: "connect" });
      actions.updateComposerDraft("");
      return true;
    case "/reconnect":
      actions.reconnect();
      actions.updateComposerDraft("");
      return true;
    case "/sidebar":
      actions.toggleSidebar();
      actions.updateComposerDraft("");
      return true;
    case "/new":
      if (state.activeProjectId) actions.createThread(state.activeProjectId);
      actions.updateComposerDraft("");
      return true;
    case "/clear":
      actions.updateComposerDraft("");
      return true;
    case "/quit":
    case "/exit":
      actions.quit();
      return true;
    case "/model":
      if (argument.length > 0) {
        actions.selectModel(argument);
        actions.updateComposerDraft("");
        return true;
      }
      actions.setModal({ kind: "settings" });
      actions.updateComposerDraft("");
      return true;
    default:
      return false;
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
  const highlighter =
    config.highlighter ??
    createCachedHighlighter({
      backend:
        config.highlightBackend === undefined
          ? createRuneHighlightBackend()
          : config.highlightBackend,
    });
  const markdownCache = new WeakMap<Styles, WeakMap<Theme, HighlightedMarkdown>>();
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
    let renderer = byTheme.get(frame.theme);
    if (!renderer) {
      renderer = createHighlightedMarkdown(frame.styles, frame.theme, activeHighlighter);
      byTheme.set(frame.theme, renderer);
    }
    return renderer;
  };

  return {
    highlighter,
    renderMarkdownLines: (source, columns, frame, activeHighlighter) =>
      markdownFor(frame, activeHighlighter ?? highlighter).lines(source, columns),
    composerRows: (state) => {
      const threadKey = state.activeThreadId ?? "__default__";
      const textValue =
        lastThreadKey === threadKey
          ? state.composerDraft
          : (draftStore.peek(threadKey)?.text ?? state.composerDraft);
      const lineCount = Math.max(1, textValue.split("\n").length);
      return Math.max(2, Math.min(6, lineCount + 1));
    },
    renderComposer: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      const styles = createT3Styles(frame);
      const threadKey = state.activeThreadId ?? "__default__";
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
      const fieldRect: Rect = {
        x: rect.x + 2,
        y: rect.y + 1,
        columns: Math.max(1, rect.columns - 3),
        rows: Math.max(1, rect.rows - 1),
      };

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
          onSubmit: (value) => {
            if (tryHandleLocalSlashCommand(value, state, actions)) {
              draftStore.clear(threadKey);
              return;
            }
            draftStore.clear(threadKey);
            actions.submitComposer(value);
          },
        },
        (composer) => {
          T3Composer.Field(composer, fieldRect);
        },
      );
    },
    renderDiff: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => {
      const preferredPath = state.modal.kind === "diff" ? state.modal.filePath : undefined;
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
          id: preferredPath ? `t3-diff-view:${preferredPath}` : "t3-diff-view",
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
  };
}

/**
 * Shared global shortcut dispatcher for both live `runApp` and headless `createTestApp`.
 */
export function createGlobalKeyHandler(
  getState: () => TuiAppState,
  getActions: () => TuiAppActions,
): (key: Key) => boolean {
  return (key: Key) => {
    const state = getState();
    const actions = getActions();

    if (key.name === "escape" && state.modal.kind !== "none") {
      actions.setModal({ kind: "none" });
      return true;
    }
    if (key.ctrl && key.name === "char" && key.text === "k") {
      actions.setModal(
        state.modal.kind === "command-palette" ? { kind: "none" } : { kind: "command-palette" },
      );
      return true;
    }
    if (key.ctrl && key.name === "char" && key.text === "b") {
      actions.toggleSidebar();
      return true;
    }
    if (key.ctrl && key.name === "char" && key.text === "d") {
      actions.toggleDiffDrawer();
      return true;
    }
    if ((key.ctrl || key.alt) && key.name === "char" && key.text === ",") {
      actions.setModal(state.modal.kind === "settings" ? { kind: "none" } : { kind: "settings" });
      return true;
    }
    if (key.ctrl && key.name === "char" && key.text === "r") {
      actions.reconnect();
      return true;
    }
    if (key.ctrl && key.name === "char" && key.text === "j") {
      actions.toggleTerminalDrawer?.();
      return true;
    }
    if (key.ctrl && key.name === "char" && key.text === ".") {
      actions.stopActiveRun?.();
      return true;
    }
    if (key.alt && !key.ctrl && !key.shift && (key.name === "left" || key.name === "right")) {
      const current = state.sidebarWidth ?? 28;
      actions.resizeSidebar?.(current + (key.name === "right" ? 3 : -3));
      return true;
    }
    if (key.alt && key.shift && !key.ctrl && (key.name === "left" || key.name === "right")) {
      const current = state.diffDrawerWidth ?? 48;
      actions.resizeDiffDrawer?.(current + (key.name === "left" ? 4 : -4));
      return true;
    }
    if (key.ctrl && key.name === "char" && key.text === "n" && state.activeProjectId) {
      actions.createThread(state.activeProjectId);
      return true;
    }
    return false;
  };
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
    activeStore.dispose();
    process.exit(0);
  };

  // Frame 1 boots immediately with fast local state; live T3 client-runtime connects lazily on next tick.
  activeStore = createFastBootStore(flags, shutdown);
  unsubscribeActive = activeStore.subscribe(() => {
    scheduleRedraw?.();
  });

  const renderOptions = createIntegratedRenderOptions();
  const handleKey = createGlobalKeyHandler(
    () => activeStore.getState(),
    () => activeStore.actions,
  );

  const handle = runApp({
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
    activeStore.dispose();
  });
}
