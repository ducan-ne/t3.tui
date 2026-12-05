import type { Frame, Line, Rect, Styles } from "tui";
import type {
  ClientSettings,
  ServerConfig,
  T3State,
  T3WorkLog,
} from "../t3-bridge/index.ts";

export type ConnectionPhase =
  | "disconnected"
  | "discovering"
  | "connecting"
  | "authenticating"
  | "connected"
  | "reconnecting"
  | "error";

/** Direct T3 Code thread list status from `@t3tools/client-runtime/state/thread-status`. */
export type T3ThreadListStatus = T3State.ThreadStatusState.ThreadListStatus;

/** Direct T3 Code thread feed entry from `@t3tools/client-runtime/work-log/thread-feed`. */
export type T3ThreadFeedEntry = T3WorkLog.ThreadFeed.ThreadFeedEntry;

/** Direct T3 Code checkpoint summary from `@t3tools/client-runtime/state/thread-checkpoints`. */
export type T3ThreadCheckpointSummary = T3State.ThreadCheckpointsState.ThreadCheckpointSummary;

export type WorkspaceViewKind =
  | "threads"
  | "pull-requests"
  | "issues"
  | "usage"
  | "workflows";

export type ComposerRuntimeMode = "sandbox" | "full-access" | "approval-required";
export type ComposerInteractionMode = "default" | "plan";

export interface ProviderModelOption {
  readonly provider: string;
  readonly providerLabel: string;
  readonly model: string;
  readonly label: string;
}

export interface ProjectSummary {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot?: string;
  readonly environmentId: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly threadIds: readonly string[];
}

export type ThreadActivityStatus =
  | "idle"
  | "working"
  | "waiting_approval"
  | "waiting_input"
  | "error"
  | "settled";

export interface ThreadSummary {
  readonly id: string;
  readonly projectId: string;
  readonly environmentId: string;
  readonly title: string;
  readonly branch?: string;
  readonly worktreePath?: string;
  readonly provider?: string;
  readonly modelLabel?: string;
  readonly status: ThreadActivityStatus;
  /** Exact upstream status from `T3State.ThreadStatusState.resolveThreadListRowStatus`. */
  readonly listStatus?: T3ThreadListStatus;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly snoozedUntil?: string | null;
  readonly unseenCompletion?: boolean;
  readonly updatedAt: string;
  readonly unreadCount: number;
}

export interface ToolActivityEntry {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly target?: string;
  readonly status: "running" | "completed" | "failed";
  readonly summary?: string;
  readonly detail?: string;
  readonly filePaths?: readonly string[];
  readonly collapsed?: boolean;
}

export interface ThreadFeedMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly timestamp?: string;
  readonly streaming?: boolean;
  readonly tools?: readonly ToolActivityEntry[];
}

export interface PendingApprovalItem {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly command?: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
}

export interface PendingUserInputItem {
  readonly id: string;
  readonly prompt: string;
  readonly choices?: readonly { readonly id: string; readonly label: string; readonly description?: string }[];
  readonly multiSelect?: boolean;
}

export interface DiffFileEntry {
  readonly path: string;
  readonly oldPath?: string;
  readonly additions: number;
  readonly deletions: number;
  readonly patch: string;
}

export interface SettingsSummary {
  readonly serverOrigin?: string;
  readonly environmentName?: string;
  readonly defaultProvider?: string;
  readonly defaultModel?: string;
  readonly availableModels: readonly string[];
  readonly providerModels?: readonly ProviderModelOption[];
  readonly themeName: string;
  readonly diffLayout: "unified" | "split";
  readonly autoSyncEnabled: boolean;
}

export type ActiveModal =
  | { readonly kind: "none" }
  | { readonly kind: "command-palette" }
  | { readonly kind: "settings" }
  | { readonly kind: "connect" }
  | { readonly kind: "diff"; readonly filePath?: string };

export interface ComposerExecutionState {
  readonly provider?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly runtimeMode: ComposerRuntimeMode;
  readonly interactionMode: ComposerInteractionMode;
}

export interface TuiAppState {
  readonly connection: {
    readonly phase: ConnectionPhase;
    readonly serverOrigin?: string;
    readonly environmentName?: string;
    readonly errorMessage?: string;
  };
  readonly projects: readonly ProjectSummary[];
  readonly threads: readonly ThreadSummary[];
  readonly activeProjectId: string | null;
  readonly activeThreadId: string | null;
  readonly activeView?: WorkspaceViewKind;
  readonly messages: readonly ThreadFeedMessage[];
  /** Raw upstream feed entries from `@t3tools/client-runtime/work-log/thread-feed`. */
  readonly feedEntries?: readonly T3ThreadFeedEntry[];
  readonly checkpoints?: readonly T3ThreadCheckpointSummary[];
  readonly activeRunActive?: boolean;
  readonly canStopRun?: boolean;
  readonly hasEarlierHistory?: boolean;
  readonly workspaceFiles?: readonly string[];
  readonly pendingApproval: PendingApprovalItem | null;
  readonly pendingUserInput: PendingUserInputItem | null;
  readonly diffFiles: readonly DiffFileEntry[];
  readonly settings: SettingsSummary;
  /** Raw upstream server config & client settings from `@t3tools/contracts`. */
  readonly serverConfig?: ServerConfig | null;
  readonly clientSettings?: ClientSettings;
  readonly composerControls?: ComposerExecutionState;
  readonly sidebarVisible: boolean;
  readonly sidebarWidth?: number;
  readonly diffDrawerVisible: boolean;
  readonly diffDrawerWidth?: number;
  readonly terminalDrawerVisible?: boolean;
  readonly terminalHeightRows?: number;
  readonly modal: ActiveModal;
  readonly composerDraft: string;
  readonly statusHint?: string;
}

export interface TuiAppActions {
  selectProject(projectId: string): void;
  selectThread(threadId: string): void;
  createThread(projectId: string): void;
  submitComposer(text: string): void;
  updateComposerDraft(text: string): void;
  respondApproval(approvalId: string, optionId: string): void;
  respondUserInput(inputId: string, answer: string): void;
  toggleToolCard(toolId: string): void;
  toggleSidebar(): void;
  toggleDiffDrawer(): void;
  setModal(modal: ActiveModal): void;
  updateDiffLayout(layout: "unified" | "split"): void;
  selectModel(model: string): void;
  reconnect(): void;
  quit(): void;
  // Wave 2 T3 Desktop Parity Actions (optional for backwards compatibility with existing fixtures)
  resizeSidebar?(columns: number): void;
  resizeDiffDrawer?(columns: number): void;
  toggleTerminalDrawer?(): void;
  setActiveView?(view: WorkspaceViewKind): void;
  stopActiveRun?(): void;
  loadEarlierHistory?(): void;
  pinThread?(threadId: string, pinned: boolean): void;
  archiveThread?(threadId: string, archived: boolean): void;
  settleThread?(threadId: string, settled: boolean): void;
  deleteThread?(threadId: string): void;
  regenerateThreadTitle?(threadId: string): void;
  selectProviderModel?(provider: string, model: string): void;
  setInteractionMode?(mode: ComposerInteractionMode): void;
  setRuntimeMode?(mode: ComposerRuntimeMode): void;
  setEffort?(effort: string): void;
  searchWorkspaceFiles?(query: string): void;
}

export interface SyntaxHighlighter {
  highlightCodeToLines(code: string, lang: string | undefined, styles: Styles): Line[];
}

export interface RenderMarkdownLineOptions {
  readonly streaming?: boolean;
}

export type RenderMarkdownLines = (
  source: string,
  columns: number,
  frame: Frame,
  highlighter?: SyntaxHighlighter,
  options?: RenderMarkdownLineOptions,
) => Line[];

export interface T3AppRenderOptions {
  renderComposer?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  composerRows?: number | ((state: TuiAppState) => number);
  renderDiff?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  renderTerminal?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  renderWorkspaceView?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  highlighter?: SyntaxHighlighter;
  renderMarkdownLines?: RenderMarkdownLines;
}
