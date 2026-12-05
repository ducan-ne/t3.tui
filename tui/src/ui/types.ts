import type { Frame, Line, Rect, Styles } from "tui";

export type ConnectionPhase =
  | "disconnected"
  | "discovering"
  | "connecting"
  | "authenticating"
  | "connected"
  | "reconnecting"
  | "error";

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
  readonly modelLabel?: string;
  readonly status: ThreadActivityStatus;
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
  readonly defaultModel?: string;
  readonly availableModels: readonly string[];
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
  readonly messages: readonly ThreadFeedMessage[];
  readonly pendingApproval: PendingApprovalItem | null;
  readonly pendingUserInput: PendingUserInputItem | null;
  readonly diffFiles: readonly DiffFileEntry[];
  readonly settings: SettingsSummary;
  readonly sidebarVisible: boolean;
  readonly diffDrawerVisible: boolean;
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
}

export interface SyntaxHighlighter {
  highlightCodeToLines(code: string, lang: string | undefined, styles: Styles): Line[];
}

export type RenderMarkdownLines = (
  source: string,
  columns: number,
  frame: Frame,
  highlighter?: SyntaxHighlighter,
) => Line[];

export interface T3AppRenderOptions {
  renderComposer?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  composerRows?: number | ((state: TuiAppState) => number);
  renderDiff?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  highlighter?: SyntaxHighlighter;
  renderMarkdownLines?: RenderMarkdownLines;
}
