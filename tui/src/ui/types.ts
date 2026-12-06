import type { Frame, Line, Rect, Styles } from "tui";
import type {
  AssistantCitation,
  ChatAttachment,
  ClientSettings,
  ComposerContextRecord,
  ModelSelection,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2ThreadProjection,
  ResolvedKeybindingsConfig,
  ServerConfig,
  T3State,
  T3WorkLog,
} from "../t3-bridge/index.ts";
import type { RightPanelStore } from "../state/rightPanelStore.ts";
import type { OlderSettledShelfSnapshot } from "../state/olderSettledShelf.ts";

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

export type ComposerRuntimeMode =
  | "approval-required"
  | "auto-accept-edits"
  | "auto"
  | "full-access";
export type ComposerInteractionMode = "default" | "plan";

export interface ProviderOptionDescriptor {
  readonly id: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly defaultValue?: string;
  readonly role?: string;
  readonly kind?: "select" | "boolean" | string;
  readonly optionLabels?: Readonly<Record<string, string>>;
  readonly optionDescriptions?: Readonly<Record<string, string>>;
}

export interface ProviderModelOption {
  readonly provider: string;
  readonly providerLabel: string;
  readonly model: string;
  readonly label: string;
  readonly shortName?: string;
  readonly badge?: string;
  readonly isLegacy?: boolean;
  readonly subProvider?: string;
  readonly subProviderLabel?: string;
  readonly instanceBadge?: string;
  readonly instanceId?: string;
  readonly driver?: string;
  readonly accentColor?: string;
  readonly acpRegistryAgentId?: string;
  readonly iconUrl?: string;
  readonly contextWindow?: number | string;
  readonly capabilities?: readonly string[];
  readonly capabilityBadges?: readonly string[];
  readonly reasoningEffortOptions?: readonly string[];
  readonly effortOptions?: readonly string[];
  readonly providerOptions?: readonly ProviderOptionDescriptor[];
  readonly providerOptionValues?: Readonly<Record<string, string | boolean>>;
  readonly supportsReasoningEffort?: boolean;
  readonly authStatus?: string;
  readonly isUnavailable?: boolean;
  readonly unavailableReason?: string;
  readonly isFavorite?: boolean;
  readonly isPinned?: boolean;
  readonly isRecent?: boolean;
}

export interface ProjectIconMetadata {
  readonly kind?: "monogram" | "emoji" | "lucide" | "favicon" | string;
  readonly value?: string;
  readonly color?: string;
}

export interface ProjectSummary {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot?: string;
  readonly environmentId: string;
  readonly faviconPath?: string | null;
  readonly projectIcon?: ProjectIconMetadata | null;
  readonly iconUrl?: string | null;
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
  readonly parentThreadId?: string | null;
  readonly relationshipToParent?: string | null;
  readonly activeGoal?: boolean;
  readonly linkedOriginLabel?: string | null;
  readonly hasGuestShare?: boolean;
  readonly providerStack?: readonly string[];
  readonly runningTerminalCount?: number;
  readonly pullRequestNumber?: number | string | null;
  readonly pullRequestState?: string | null;
  readonly linkedIssueCount?: number;
  readonly runningSubagentCount?: number;
  readonly workingStartedAt?: string | null;
  readonly completedAt?: string | null;
  readonly latestUserMessageAt?: string | null;
  readonly woke?: boolean;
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

export interface PendingApprovalOption {
  readonly id: string;
  readonly label: string;
  readonly decision?: string;
  readonly description?: string;
}

export interface PendingApprovalItem {
  readonly id: string;
  readonly requestId?: string;
  readonly requestKind?: string;
  readonly title: string;
  readonly detail?: string;
  readonly reason?: string;
  readonly appName?: string;
  readonly warning?: string;
  readonly responseCapability?: string;
  readonly description?: string;
  readonly command?: string;
  readonly options: readonly PendingApprovalOption[];
}

export interface PendingUserInputChoice {
  readonly id: string;
  readonly value?: string;
  readonly label: string;
  readonly description?: string;
  readonly preview?: string;
}

export interface PendingUserInputQuestion {
  readonly id: string;
  readonly header?: string;
  readonly question: string;
  readonly options?: readonly PendingUserInputChoice[];
  readonly multiSelect?: boolean;
  readonly allowCustomAnswer?: boolean;
}

export interface PendingUserInputItem {
  readonly id: string;
  readonly requestId?: string;
  readonly prompt: string;
  readonly choices?: readonly PendingUserInputChoice[];
  readonly multiSelect?: boolean;
  readonly allowCustomAnswer?: boolean;
  readonly questions?: readonly PendingUserInputQuestion[];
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
  | { readonly kind: "diff"; readonly filePath?: string }
  | { readonly kind: "thread-search" }
  | {
      readonly kind: "new-thread";
      /** When set, picking a project retargets this existing draft instead of creating a fresh draft. */
      readonly retargetDraftId?: string;
      readonly initialProjectId?: string;
    }
  | { readonly kind: "snooze"; readonly threadId: string }
  | {
      readonly kind: "confirm-thread-operation";
      readonly operation: "delete" | "archive" | "unpin";
      readonly threadId: string;
      readonly title: string;
      readonly message: string;
    }
  | {
      readonly kind: "revert-confirm";
      readonly threadId: string;
      readonly messageId: string;
      readonly turnCount: number;
      readonly checkpointId?: string;
      readonly scopeId?: string;
      readonly promptText: string;
    }
  | {
      readonly kind: "add-project";
      readonly environmentId?: string;
      readonly draftId?: string;
    };

export interface ActiveDraftViewState {
  readonly draftId: string;
  readonly projectId: string;
  readonly environmentId: string;
  readonly projectTitle: string;
  readonly workspaceRoot?: string | null;
  readonly envMode: "local" | "worktree";
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly startFromOrigin?: boolean;
  readonly runtimeMode?: ComposerRuntimeMode;
  readonly interactionMode?: ComposerInteractionMode;
  readonly modelLabel?: string | null;
}

export interface ComposerExecutionState {
  readonly provider?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly runtimeMode: ComposerRuntimeMode;
  readonly interactionMode: ComposerInteractionMode;
}

export interface TuiEnvironmentSummary {
  readonly environmentId: string;
  readonly label?: string;
  readonly phase: ConnectionPhase;
  readonly serverConfig?: ServerConfig | null;
  readonly errorMessage?: string;
}

export interface CreateThreadOptionsInput {
  readonly projectId: string;
  readonly environmentId?: string;
  readonly title?: string;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: ComposerRuntimeMode;
  readonly interactionMode?: ComposerInteractionMode;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly envMode?: "local" | "worktree";
  readonly startFromOrigin?: boolean;
  readonly initialPrompt?: string;
  readonly providerText?: string;
  readonly attachments?: readonly ChatAttachment[];
  readonly context?: { readonly version: 1; readonly records: readonly ComposerContextRecord[] };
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
  readonly historyLoading?: boolean;
  readonly historyError?: string | null;
  readonly threadDetailsOpen?: boolean;
  /** Whether the inline docked Thread Details card is open when layout width allows it (upstream default: true). */
  readonly threadDetailsInlineOpen?: boolean;
  readonly workspaceFiles?: readonly string[];
  readonly pendingApproval: PendingApprovalItem | null;
  readonly pendingUserInput: PendingUserInputItem | null;
  readonly diffFiles: readonly DiffFileEntry[];
  readonly settings: SettingsSummary;
  /** Raw upstream server config & client settings from `@t3tools/contracts`. */
  readonly serverConfig?: ServerConfig | null;
  readonly clientSettings?: ClientSettings;
  readonly composerControls?: ComposerExecutionState;
  /** Every enabled environment in the live catalog; unlike `connection`, this is not collapsed to the first one. */
  readonly environments?: readonly TuiEnvironmentSummary[];
  /** Exact upstream project rows from `projects.projectsAtom`. */
  readonly rawProjects?: readonly T3State.ModelsState.EnvironmentProject[];
  /** Exact upstream navigation shell rows from `threads.navigationThreadShellsAtom`. */
  readonly rawThreadShells?: readonly T3State.ModelsState.EnvironmentThreadShell[];
  /** Exact raw orchestration projection for the active thread. */
  readonly activeThreadProjection?: OrchestrationV2ThreadProjection | null;
  readonly activeQueueWorkflow?: T3State.ThreadWorkflowsState.ThreadQueueWorkflowState | null;
  readonly activeRunStop?: T3State.ThreadExecutionState.RunStopPresentation | null;
  readonly activeTurnSubagents?: T3State.ThreadSubagentsState.ThreadTurnSubagents | null;
  readonly activeContextWindow?: T3State.ContextWindowState.ContextWindowSnapshot | null;
  readonly resolvedKeybindings?: ResolvedKeybindingsConfig;
  readonly activeVcsStatus?: unknown;
  readonly pullRequestEntries?: readonly unknown[];
  readonly issueEntries?: readonly unknown[];
  readonly usageSummary?: unknown;
  readonly terminalSessions?: readonly unknown[];
  readonly promptSuggestion?: OrchestrationV2PromptSuggestion | string | null;
  readonly pendingContextReferences?: readonly ComposerContextRecord[];
  readonly composerAttachments?: readonly ChatAttachment[];
  readonly composerCitations?: readonly AssistantCitation[];
  readonly workspaceEntries?: readonly { readonly path: string; readonly kind?: "file" | "directory"; readonly parentPath?: string; readonly modifiedAt?: number }[];
  readonly providerSkillsScanning?: boolean;
  readonly composerRunning?: boolean;
  readonly composerCanSteer?: boolean;
  /** Effective environment used by workspace surfaces and the TopBar environment switcher. */
  readonly activeEnvironmentId?: string | null;
  /** Presence marker for the integrated right-panel store/projection. */
  readonly rightPanel?: unknown;
  readonly usageRange?: "1d" | "7d" | "30d" | "90d" | "all";
  readonly usageLoading?: boolean;
  readonly clientSettingsError?: string | null;
  readonly serverSettingsError?: string | null;
  readonly pendingSecretRequest?: {
    readonly id: string;
    readonly requestId?: string;
    readonly title: string;
    readonly description?: string;
    readonly secretName?: string;
  } | null;
  readonly activeDraftThreadId?: string | null;
  readonly activeDraft?: ActiveDraftViewState | null;
  readonly activeProjectScope?: ReadonlySet<string> | null;
  readonly usageModelFilter?: unknown;
  readonly rightPanelStore?: RightPanelStore;
  readonly sidebarVisible: boolean;
  readonly sidebarWidth?: number;
  readonly diffDrawerVisible: boolean;
  readonly diffDrawerWidth?: number;
  readonly terminalDrawerVisible?: boolean;
  readonly terminalHeightRows?: number;
  readonly modal: ActiveModal;
  readonly composerDraft: string;
  readonly statusHint?: string;
  readonly statusMessage?: string;
}

export interface TuiAppActions {
  selectProject(projectId: string): void;
  selectThread(threadId: string): void;
  selectEnvironment?(environmentId: string): void;
  setUsageRange?(range: "1d" | "7d" | "30d" | "90d" | "all"): void;
  clearUsageModelFilter?(): void;
  createThread(projectId: string): void;
  submitComposer(text: string): void;
  updateComposerDraft(text: string): void;
  respondApproval(approvalId: string, optionId: string): void;
  respondUserInput(inputId: string, answer: string | Record<string, string | readonly string[]>): void;
  toggleToolCard(toolId: string): void;
  toggleSidebar(): void;
  toggleDiffDrawer(): void;
  setModal(modal: ActiveModal): void;
  openSettings?(): void;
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
  toggleThreadDetails?(): void;
  openThreadActions?(): void;
  pinThread?(threadId: string, pinned: boolean): void;
  archiveThread?(threadId: string, archived: boolean): void;
  settleThread?(threadId: string, settled: boolean): void;
  deleteThread?(threadId: string): void;
  regenerateThreadTitle?(threadId: string): void;
  selectProviderModel?(provider: string, model: string): void;
  setInteractionMode?(mode: ComposerInteractionMode): void;
  setRuntimeMode?(mode: ComposerRuntimeMode): void;
  setEffort?(effort: string): void;
  snoozeThread?(threadId: string, snoozedUntil: string): void;
  unsnoozeThread?(threadId: string): void;
  renameThread?(threadId: string, title: string): void;
  markThreadUnread?(threadId: string): void;
  reorderPinnedThread?(threadId: string, orderKey: string): void;
  reorderActiveThread?(threadId: string, orderKey: string): void;
  createThreadWithOptions?(input: CreateThreadOptionsInput): void;
  promoteQueuedRun?(runId: string): void;
  cancelQueuedRun?(runId: string): void;
  updateClientSettings?(patch: Record<string, unknown>): void;
  updateServerSettings?(patch: Record<string, unknown>, environmentId?: string): void | Promise<void>;
  upsertProviderInstance?(instanceId: string, instance: Record<string, unknown>, environmentId?: string): void;
  upsertKeybinding?(rule: unknown, environmentId?: string): void;
  removeKeybinding?(
    target: string | { readonly key: string; readonly command: string; readonly when?: string },
    environmentId?: string,
  ): void;
  searchWorkspaceFiles?(query: string): void;
  refreshUsageRates?(environmentId?: string): void;
  stopWorkflow?(input: { readonly threadId: string; readonly subagentId: string }): void;
  stopSubagent?(input: { readonly threadId?: string; readonly itemId: string }): void;
  openRightPanelSurface?(kind: "pull-request" | "issue" | "workflow-run", key: string): void;
  openCheckpointsSurface?(runId?: string): void;
  setTuiThemePolarity?(polarity: "system" | "light" | "dark"): void;
  insertComposerText?(text: string): void;
  reopenRightPanelTab?(): void;
  toggleRightPanelDockMode?(): void;
  openThreadSearch?(): void;
  openNewThreadDialog?(options?: {
    readonly forcePicker?: boolean;
    readonly shiftKey?: boolean;
    readonly retargetDraftId?: string;
    readonly initialProjectId?: string;
  }): void;
  openDraftThread?(projectId?: string, options?: { readonly openPicker?: boolean }): void;
  retargetDraftProject?(draftId: string, projectId: string): void;
  setActiveDraft?(draft: ActiveDraftViewState | null): void;
  refreshProviderCatalogForTyping?(): void;
  revertCheckpoint?(input: {
    readonly threadId: string;
    readonly turnCount: number;
    readonly restoreFiles: boolean;
    readonly checkpointId?: string;
    readonly scopeId?: string;
    readonly restorePromptText?: string;
  }): Promise<void> | void;
  forkFromRun?(input: {
    readonly sourceThreadId: string;
    readonly runId: string;
    readonly title?: string;
  }): Promise<void> | void;
  replyToResponse?(input: {
    readonly threadId: string;
    readonly messageId: string;
    readonly text: string;
  }): void;
  openAddProjectModal?(options?: { readonly environmentId?: string; readonly draftId?: string }): void;
  addProject?(input: {
    readonly environmentId: string;
    readonly rawPath: string;
    readonly draftId?: string;
  }): Promise<{ readonly ok: boolean; readonly projectId?: string; readonly error?: string }> | void;
  createNewProject?(input: {
    readonly environmentId: string;
    readonly name: string;
    readonly draftId?: string;
  }): Promise<{ readonly ok: boolean; readonly projectId?: string; readonly error?: string }> | void;
  browseFilesystem?(input: {
    readonly environmentId: string;
    readonly partialPath: string;
    readonly cwd?: string;
  }): Promise<
    | { readonly parentPath: string; readonly entries: readonly { readonly name: string; readonly fullPath: string }[] }
    | { readonly error: string }
  >;
  setThreadDetailsInlineOpen?(open: boolean): void;
  updateThreadDetailsOrder?(order: readonly string[]): void;
  openSnoozeMenu?(threadId: string): void;
  confirmThreadOperation?(threadId: string, operation: "delete" | "archive" | "unpin"): void;
  cancelThreadOperation?(): void;
  toggleProjectScope?(projectKey: string): void;
  clearProjectScope?(): void;
  submitComposerPayload?(payload: {
    readonly text: string;
    readonly providerText?: string;
    readonly attachments?: readonly ChatAttachment[];
    readonly context?: { readonly version: 1; readonly records: readonly ComposerContextRecord[] };
    readonly dispatchMode?: unknown;
  }): void;
  // Wave 10 Full UI/UX Parity Actions
  setModelOption?(optionId: string, value: string | boolean): void;
  updateActiveDraft?(patch: Partial<ActiveDraftViewState>): void;
  openModelPicker?(): void;
  openPermissionsMenu?(): void;
  openThreadMenu?(threadId?: string): void;
  openProjectSettings?(projectId: string): void;
  pinProject?(projectId: string, pinned: boolean): void;
  dismissThreadError?(): void;
  clearSession?(): void;
  restartSession?(): void;
  openEditor?(path?: string): void;
  runProjectScript?(scriptId: string): void;
  refreshWorkspaceView?(view: WorkspaceViewKind): void;
  setTerminalDrawerHeight?(rows: number): void;
  editQueuedRun?(runId: string, text?: string): void;
  removeProviderInstance?(instanceId: string, environmentId?: string): void;
  respondSecretRequest?(requestId: string, value: string | null): void;
  addComposerAttachmentPath?(path: string): void;
  removeComposerAttachment?(id: string): void;
  removeComposerContextRecord?(id: string): void;
  copyToClipboard?(text: string, label?: string): void;
  runShellCommandInTerminal?(command: string): void;
  dismissWoke?(threadId: string): void;
  openSettingsCategory?(categoryId: string): void;
  setAutoSettleBehavior?(threadId: string, mode: "default" | "never"): void;
  createThreadFromIssue?(issueKey: string, title: string, projectId?: string): void;
  createThreadFromPr?(prNumber: number, title: string, projectId?: string): void;
  answerWorkflowQuestion?(input: {
    readonly runId: string;
    readonly questionId: string;
    readonly choice: string;
    readonly reason?: string;
  }): void;
}

export interface SyntaxHighlighter {
  highlightCodeToLines(code: string, lang: string | undefined, styles: Styles): Line[];
}

export interface ResolvedThreadLinkMetadata {
  readonly title?: string;
  readonly driver?: string;
  readonly providerInstanceId?: string;
  readonly isSubagent?: boolean;
  readonly status?: string;
  readonly projectId?: string;
}

export interface RenderMarkdownLineOptions {
  readonly streaming?: boolean;
  readonly workspaceCwd?: string;
  readonly messageId?: string;
  readonly copyScope?: string;
  readonly detailsOpenState?: Readonly<Record<string, boolean>>;
  readonly skills?: readonly { readonly name: string; readonly displayName?: string }[];
  readonly resolveThreadLink?: (threadId: string, environmentId?: string) => ResolvedThreadLinkMetadata | undefined;
  readonly threadLinkVersion?: string;
}

export type RenderMarkdownLines = (
  source: string,
  columns: number,
  frame: Frame,
  highlighter?: SyntaxHighlighter,
  options?: RenderMarkdownLineOptions,
) => Line[];

export interface T3AppRenderOptions {
  readonly olderSettledShelf?: OlderSettledShelfSnapshot;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onOpenFile?: (path: string, line?: number, endLine?: number) => void;
  readonly tuiThemePolarity?: "system" | "light" | "dark";
  renderComposer?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  composerRows?: number | ((state: TuiAppState) => number);
  renderDiff?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  renderTerminal?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  renderWorkspaceView?: (frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions) => void;
  renderFloatingPopover?: (frame: Frame, state: TuiAppState, actions: TuiAppActions) => void;
  renderOverlays?: (frame: Frame, state: TuiAppState, actions: TuiAppActions) => void;
  highlighter?: SyntaxHighlighter;
  renderMarkdownLines?: RenderMarkdownLines;
}
