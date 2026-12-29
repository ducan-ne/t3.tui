import type { SidebarOptimisticDrop, SidebarListItem } from "../state/sidebarDrop.ts";
import type { Frame, Line, Rect, Styles } from "tui";
import type {
  AuthSessionState,
  AssistantCitation,
  ChatAttachment,
  ClientSettings,
  ComposerContextRecord,
  ModelSelection,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2ThreadProjection,
  ResolvedKeybindingsConfig,
  ServerConfig,
  T3ProjectFileScript,
  T3State,
  T3WorkLog,
  UploadChatAttachment,
} from "../t3-bridge/index.ts";
import type { ComposerAttachmentActions, ComposerAttachmentView } from "../state/composerAttachments.ts";
import type { ComposerSecretActions, ComposerSecretsView } from "../state/pastedSecrets.ts";
import type { RightPanelStore } from "../state/rightPanelStore.ts";
import type { PendingScopedWrite, ProjectOverrideEntry, ScopedSettingsPatch, SettingsScopeSearch, SettingField } from "../state/scopedSettings.ts";
import type { SettingsScopeMode } from "../state/settingsScopeContext.ts";
import type { SettingsNotice } from "../state/settingsWrites.ts";
import type { OlderSettledShelfSnapshot } from "../state/olderSettledShelf.ts";
import type { ViewHistoryAvailability } from "../state/viewHistory.ts";
import type { PendingThreadFind } from "../state/threadFindStart.ts";
import type { SidebarDraftsHost } from "../state/sidebarDrafts.ts";
import type { SearchQueryHistory } from "../platform/searchQueryHistory.ts";
import type { CollapsedGroups } from "../platform/collapsedGroups.ts";
import type { SidebarSearchHost } from "./sidebarSearch.ts";
import type { ThreadGroupDialogRequest, ThreadGroupDialogSession } from "../state/threadGroupActions.ts";
import type { ThreadGroup, ThreadGroupChange } from "../state/threadGroups.ts";
import type { AcpRegistryActions } from "../state/acpRegistry.ts";
import type { ProviderAuthActions, ProviderAuthAutoStart } from "../state/providerAuth.ts";
import type { AcpSessionsController, AcpSessionsView } from "../state/acpSessions.ts";
import type { ProviderInstanceWrites } from "../state/providerInstanceWrites.ts";
import type { ProviderRefreshStamp } from "../state/providerSettings.ts";
import type { ProviderUpdates, ProviderUpdatesView } from "../state/providerUpdates.ts";
import type { ProviderAuthView } from "../state/providerAuthFlow.ts";
import type { TextGeneratorActions, TextGeneratorModelsState, TextGeneratorTaskKey } from "../state/textGenerators.ts";
import type { ProviderSetupActions, ProviderSetupState } from "../state/providerRuntimeInstall.ts";
import type { KeybindingEditSession, KeybindingsSettings } from "../state/keybindingsSettings.ts";
import type { ArchivedThreadsActions, ArchivedThreadsView, ConfirmRequest } from "../state/archivedThreads.ts";
import type { BranchToolbarActions, BranchToolbarPickerView } from "../state/branchToolbarController.ts";
import type { createProjectWorktreeLayout, ProjectWorktreeLayoutView } from "../state/projectWorktreeLayout.ts";
import type { WorktreeRepositoriesView } from "../state/worktreeRepositories.ts";
import type { WorktreeLayoutApprovalOutcome } from "../state/worktreeLayoutApproval.ts";
import type { ProjectSettingsActions, ProjectSettingsView } from "../state/projectSettings.ts";
import type { ProjectScriptEditorSession } from "../state/projectScripts.ts";
import type { ProjectScriptsActions } from "../state/projectScriptsActions.ts";
import type { PendingSecretRequestView, SecretRequestReply } from "../state/secretRequests.ts";
import type { FeedbackRequests } from "../state/feedbackRequests.ts";
import type { McpSignIn, McpSignInDialogView } from "../state/mcpSignIn.ts";
import type { ThreadRequestCards } from "../state/requestCards.ts";
import type { UserInputAnswers } from "../state/composerRequests.ts";
import type { ThreadRequestsView } from "../state/threadRequests.ts";
import type { QueuedRunEdit } from "../state/queuedRuns.ts";
import type { ComposerDispatchMode } from "../state/composerSend.ts";
import type { ComposerSubmissionIntent } from "../composer/logic.ts";
import type { ThreadUndoNoticeView } from "../state/threadUndoNotice.ts";
import type { ThreadToast } from "../state/threadNotifications.ts";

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
  readonly pickerReady?: boolean;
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

/** One source the clone dialog offers: the Git URL, or a provider whose CLI is set up. */
export interface CloneSourceOption {
  readonly source: string;
  readonly label: string;
  readonly hint: string;
  readonly ready: boolean;
  /** Why a provider cannot be used yet (web's "Setup Required" tooltip). */
  readonly setupHint: string | null;
}

/** The outcome of looking a repository up: the clone URL and the folder it clones into, or why not. */
export type CloneRepositoryLookup =
  | { readonly ok: true; readonly remoteUrl: string; readonly destinationPath: string; readonly repository: string | null }
  | { readonly ok: false; readonly error: string };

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
  /** Any checkout of the project's group is pinned. */
  readonly pinned?: boolean;
  /** Every member's environment grants operate scope and reports `projectOrganization`. */
  readonly canPin?: boolean;
  readonly archived?: boolean;
  readonly threadIds: readonly string[];
}

/** One sidebar line of a project clone (web's clone progress toast): `projectClones.ts` builds it. */
export interface TuiProjectCloneRow {
  readonly environmentId: string;
  readonly environmentLabel?: string;
  readonly projectId: string;
  readonly phase: "running" | "done" | "failed" | "cancelled";
  /** The attempt: a retry starts a new one. */
  readonly startedAt: string;
  readonly title: string;
  readonly description: string;
  readonly destinationPath: string;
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
  /** Shown beside the option, as web's tooltip on the button. */
  readonly warning?: string;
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
  /** False when the session lacks the operate scope on the thread's environment (web disables the buttons). */
  readonly canRespond?: boolean;
  readonly description?: string;
  readonly command?: string;
  /** The provider takes a message with a decline (web's `sendApprovalFeedback`). */
  readonly supportsFeedback?: boolean;
  readonly fullAccessOverride?: T3State.ThreadRequestsState.ThreadPendingApproval["fullAccessOverride"];
  /** T3 Code itself asks to run the repository's push hooks. */
  readonly pushHooks?: T3State.ThreadRequestsState.ThreadPendingApproval["pushHooks"];
  readonly options: readonly PendingApprovalOption[];
}

/** An approval a child (subagent or side) thread raised, answered on its parent (web's `ChildThreadApprovals`). */
export interface ChildThreadApprovalItem {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly approval: PendingApprovalItem;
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
  readonly minSelections?: number;
  readonly required?: boolean;
  /** Seeds the answer box, shown until the user edits it. */
  readonly initialAnswer?: string;
}

export interface PendingUserInputItem {
  readonly id: string;
  readonly requestId?: string;
  readonly prompt: string;
  readonly choices?: readonly PendingUserInputChoice[];
  readonly multiSelect?: boolean;
  readonly allowCustomAnswer?: boolean;
  readonly questions?: readonly PendingUserInputQuestion[];
  /** The provider can no longer resume this request (`not_resumable`): shown, not answerable. */
  readonly responseCapability?: string;
  /** False when the session lacks the operate scope on the thread's environment. */
  readonly canRespond?: boolean;
  /** The question can be dismissed without answering. */
  readonly dismissible?: boolean;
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
  /** First-run local server onboarding: start once, always auto-start, or the user runs `npx t3 serve`. */
  | {
      readonly kind: "server-launch";
      readonly status?: "idle" | "starting" | "error";
      readonly errorMessage?: string;
    }
  | { readonly kind: "diff"; readonly filePath?: string }
  | { readonly kind: "thread-search" }
  /** The attach dialog (path with completion on this machine): web's file and folder pickers. */
  | { readonly kind: "attach"; readonly mode: "file" | "folder" }
  /** Web's file preview dialog of a draft attachment, with Remove and Close. */
  | { readonly kind: "attachment-preview"; readonly attachmentId: string }
  | { readonly kind: "pasted-secret"; readonly secretId: number }
  /** A file named in the chat, shown over the conversation (`fileLinkOpenTarget: "dialog"`). */
  | { readonly kind: "file-preview"; readonly workspaceRoot: string; readonly relativePath: string; readonly line: number | null }
  | {
      readonly kind: "new-thread";
      /** When set, picking a project retargets this existing draft instead of creating a fresh draft. */
      readonly retargetDraftId?: string;
      readonly initialProjectId?: string;
    }
  /** `threadIds` snoozes several threads together (a group, or the sidebar's selection); `threadId` is the first. */
  | {
      readonly kind: "snooze";
      readonly threadId: string;
      readonly threadIds?: readonly string[];
      /** Runs when a time was picked (web clears the selection as `snoozeThreads` starts). */
      readonly onSnoozed?: () => void;
    }
  /** Web's `ThreadGroupDialog`: Add to group / New group and Rename group. */
  | { readonly kind: "thread-group-dialog"; readonly session: ThreadGroupDialogSession }
  | {
      readonly kind: "confirm-thread-operation";
      readonly operation: "delete" | "archive" | "unpin";
      readonly threadId: string;
      readonly title: string;
      readonly message: string;
    }
  | ({
      /** Web's `localApi.dialogs.confirm`: `actions.confirm` awaits the answer `actions.resolveConfirm` gives. */
      readonly kind: "confirm";
      readonly confirmId: string;
      /** The modal that asked, shown again after the answer (the Settings pages). */
      readonly returnTo?: "settings";
    } & ConfirmRequest)
  | {
      /** Web's `WorktreeLayoutApprovalDialogHost`: `actions.resolveWorktreeLayoutApproval` answers `requestId`. */
      readonly kind: "worktree-layout-approval";
      readonly requestId: number;
      readonly projectTitle: string;
      readonly commands: readonly { readonly kind: "create" | "remove"; readonly command: string; readonly approved: boolean }[];
    }
  /** Web's `WorktreeRepositoriesControl` menu: the repositories a new worktree takes (`state.worktreeRepositories`). */
  | { readonly kind: "worktree-repositories" }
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
    }
  | {
      /** Web's palette clone flow: pick a source, name a repository, choose the destination. */
      readonly kind: "clone-project";
      readonly environmentId?: string;
      readonly draftId?: string;
    }
  | {
      /** The composer's branch toolbar picker (Branch, Workspace or Run on); its list is `state.branchToolbarPicker`. */
      readonly kind: "branch-toolbar";
    }
  | {
      /** Web's `McpSignInDialog`: its state is `state.mcpSignIn`. */
      readonly kind: "mcp-sign-in";
    }
  | {
      readonly kind: "provider-auth";
      readonly environmentId: string;
      readonly instanceId: string;
      /** The modal that opened it, shown again when it closes (the Providers settings page). */
      readonly returnTo?: "settings";
      /** Opens on managed Codex's ChatGPT account picker (web's ChatGptAccountPicker over the card). */
      readonly accountPicker?: boolean;
    }
  | { readonly kind: "add-provider"; readonly environmentId: string; readonly returnTo?: "settings" }
  | {
      /** Web's ChatGptWelcomeCoordinator dialog: a connected ChatGPT plan, shown once per account. */
      readonly kind: "chatgpt-welcome";
      readonly key: string;
      readonly providerName: string;
      readonly environmentLabel: string;
    }
  | {
      readonly kind: "custom-model-editor";
      readonly environmentId: string;
      readonly instanceId: string;
      readonly slug: string;
      readonly returnTo?: "settings";
    }
  | {
      /** Web's TextGeneratorModelsDialog (a saved generator's models) and the task model pickers of its wizard. */
      readonly kind: "text-generator-models";
      readonly environmentId: string;
      readonly target:
        | { readonly kind: "generator"; readonly id: string }
        | { readonly kind: "task"; readonly settingKey: TextGeneratorTaskKey };
      readonly returnTo?: "settings";
    }
  | {
      /** Web's keybinding row editor and new-keybinding row (Settings › Keybindings): the draft of one rule. */
      readonly kind: "keybinding-editor";
      readonly session: KeybindingEditSession;
      readonly returnTo?: "settings";
    }
  | {
      /** Web's project action editor (`ProjectScriptEditorDialog`): the form of one action, or a new one. */
      readonly kind: "project-script-editor";
      readonly session: ProjectScriptEditorSession;
    }
  | {
      /** Web's when-clause popover (WhenExpressionBuilder) of the editor's draft. */
      readonly kind: "keybinding-when";
      readonly session: KeybindingEditSession;
      readonly returnTo?: "settings";
    }
  | {
      /** Web's recent-thread switcher (`thread.recent.next` / `previous`). */
      readonly kind: "recent-threads";
      readonly backwards: boolean;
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
  /** The group this draft joins when sent ("New thread in group"). */
  readonly group?: ThreadGroup;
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
  /** This client's session on the environment grants settings:write. */
  readonly settingsWriteAllowed?: boolean;
  /** This client's session on the environment grants providers:manage. */
  readonly providersManageAllowed?: boolean;
  /** Whether the session may manage the environment's providers, or is still loading (web `resolveRemoteOperateAccess`). */
  readonly providerOperateAccess?: "granted" | "denied" | "pending";
  /** The session's grants, which some project overrides need. */
  readonly sessionState?: AuthSessionState | null;
  /** The session grants orchestration:read, which refreshing providers needs. */
  readonly orchestrationReadAllowed?: boolean;
  /** The session grants orchestration:operate, which importing and deleting ACP native sessions needs. */
  readonly orchestrationOperateAllowed?: boolean;
  /** The environment is pinned in the catalog: Run on lists it first. */
  readonly pinned?: boolean;
}

export interface CreateThreadOptionsInput {
  readonly projectId: string;
  readonly environmentId?: string;
  readonly title?: string;
  /** Web's `deriveComposerSendTitle` of the first message: the thread's title and `launchThread`'s `titleSeed`. */
  readonly titleSeed?: string;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: ComposerRuntimeMode;
  readonly interactionMode?: ComposerInteractionMode;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly envMode?: "local" | "worktree";
  readonly startFromOrigin?: boolean;
  /** `bootstrap.prepareWorktree.repositories`: the tracked repositories a new worktree takes; absent leaves it to the server. */
  readonly repositories?: ReadonlyArray<{ readonly path: string }>;
  /** For a plain project folder: the branch its repositories start from where they have it (web `plainProjectBaseBranch`). */
  readonly plainProjectBaseBranch?: string;
  readonly initialPrompt: string;
  readonly providerText?: string;
  readonly attachments?: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
  readonly context?: { readonly version: 1; readonly records: readonly ComposerContextRecord[] };
}

export interface WorktreeSetupViewState {
  readonly snapshot: import("../t3-bridge/index.ts").WorktreeSetupSnapshot;
  /** This client holds the message the setup was started for: Work locally can send it again in local mode. */
  readonly canWorkLocally: boolean;
  /** The thread's latest run has started (web's `latestRun.startedAt != null`): the setup may hand over to the background. */
  readonly latestRunStarted: boolean;
}

/** Web's `localCheckoutBranchMismatch` with what Restore branch needs (`ThreadActivityBanners.tsx`, `useThreadLifecycle.tsx`). */
export interface BranchMismatchViewState {
  readonly threadId: string;
  readonly mismatch: { readonly threadBranch: string; readonly currentBranch: string };
  readonly hasWorkingTreeChanges: boolean;
  readonly canWriteSourceControl: boolean;
  readonly restoring: boolean;
}

/** The permission, capability and thread facts web's `buildThreadActionMenuItems` reads (`ThreadActionMenuState`). */
/**
 * A mouse drop of a thread (`Sidebar.tsx` `handleThreadDragEnd`): the list the drag ran over, as web's `sidebarListItems`,
 * the thread groups its headings name, the dragged row's key and the place it was released on.
 */
export interface ThreadDropRequest {
  readonly items: readonly SidebarListItem[];
  /** The thread groups of the list's headings, by group id. */
  readonly groups: ReadonlyMap<string, NonNullable<T3State.ModelsState.EnvironmentThreadShell["group"]>>;
  readonly activeKey: string;
  readonly overId: string;
}

/** The row buttons web lets the pointer sweep over other rows (`SidebarSweepAction`). */
export type ThreadSweepAction = "settle" | "unsettle" | "unsnooze";

export interface ThreadMenuContext {
  readonly canOperate: boolean;
  /** Settle, snooze and their undo stay available until the host denies the operate scope. */
  readonly canTriage: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly isSettled: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  readonly isRunning: boolean;
  readonly hasCompletedRun: boolean;
  readonly autoSettleEnabled: boolean;
  readonly canTurnIntoProject: boolean;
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
  /** Settings › Projects › Worktree layout: each checkout's `t3.json` commands by `<environmentId>:<projectId>`. */
  readonly projectWorktreeLayout?: ProjectWorktreeLayoutView;
  /** The new worktree draft's repositories control; null while hidden (`WorktreeRepositoriesControl.tsx`). */
  readonly worktreeRepositories?: WorktreeRepositoriesView | null;
  /** The active local thread's checkout has moved off the branch it last ran on. */
  readonly branchMismatch?: BranchMismatchViewState | null;
  /** The active thread's worktree setup, while its card shows (`useWorktreeSetup.ts`). */
  readonly worktreeSetup?: WorktreeSetupViewState | null;
  readonly canStopRun?: boolean;
  readonly hasEarlierHistory?: boolean;
  /** Stretches left out of the newest turn, each drawn as a "Load skipped items" row. */
  readonly historyGaps?: ReadonlyArray<T3State.ThreadHistoryMergeState.ThreadHistoryGapSeam>;
  readonly historyLoading?: boolean;
  readonly historyError?: string | null;
  readonly threadDetailsOpen?: boolean;
  /** Whether the inline docked Thread Details card is open when layout width allows it (upstream default: true). */
  readonly threadDetailsInlineOpen?: boolean;
  readonly workspaceFiles?: readonly string[];
  readonly pendingApproval: PendingApprovalItem | null;
  /**
   * At least one pending approval of the active thread is shown, i.e. not held by the typing guard. Web's
   * `followUpBehavior` steers a send then; `pendingApproval` is null when only the first one is held.
   */
  readonly pendingApprovalShown?: boolean;
  /** The thread has a reply `/fork` can branch from (web `latestForkTargetAtom`). */
  readonly forkAvailable?: boolean;
  readonly pendingUserInput: PendingUserInputItem | null;
  readonly diffFiles: readonly DiffFileEntry[];
  readonly settings: SettingsSummary;
  /** Raw upstream server config & client settings from `@t3tools/contracts`. */
  readonly serverConfig?: ServerConfig | null;
  readonly clientSettings?: ClientSettings;
  readonly composerControls?: ComposerExecutionState;
  /** Every enabled environment in the live catalog; unlike `connection`, this is not collapsed to the first one. */
  readonly environments?: readonly TuiEnvironmentSummary[];
  /** This run's thread and draft visits, most recent first (web's `recentThreadVisitsStore`). */
  readonly threadVisits?: readonly string[];
  /** Every project clone the environments list, finished ones too (`subscribeProjectClones`); the sidebar shows the unfinished. */
  readonly projectClones?: readonly TuiProjectCloneRow[];
  /** Exact upstream project rows from `projects.projectsAtom`. */
  readonly rawProjects?: readonly T3State.ModelsState.EnvironmentProject[];
  /** Exact upstream navigation shell rows from `threads.navigationThreadShellsAtom`. */
  readonly rawThreadShells?: readonly T3State.ModelsState.EnvironmentThreadShell[];
  /** A moved row's new place while its key writes run (`createPendingThreadOrderHold`); the sidebar lists it there. */
  readonly pendingThreadOrder?: T3State.ThreadOrderState.PendingThreadOrder | null;
  /** A mouse drop shown at once while its writes run (web's `optimisticDrop`). */
  readonly optimisticThreadDrop?: SidebarOptimisticDrop | null;
  /** Counts navigations web runs through the sidebar's `navigateToThread` / `navigateToDraft`; each one ends the selection. */
  readonly sidebarNavigations?: number;
  /** Exact raw orchestration projection for the active thread. */
  readonly activeThreadProjection?: OrchestrationV2ThreadProjection | null;
  readonly activeQueueWorkflow?: T3State.ThreadWorkflowsState.ThreadQueueWorkflowState | null;
  /** The active thread's queued message open in the composer, and whether its save is in flight. */
  readonly queuedRunEdit?: QueuedRunEdit | null;
  readonly queuedRunSaving?: boolean;
  /** The queued run whose Send now or Remove is in flight; the tray's buttons are off meanwhile. */
  readonly queuedRunBusyId?: string | null;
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
  /** The active draft's attachments with their upload state, in the order they were added (`state/composerAttachments.ts`). */
  readonly composerAttachments?: readonly ComposerAttachmentView[];
  /** A send is waiting for the draft's images to finish preparing (web's held send banner). */
  readonly composerHeldSend?: boolean;
  /** Keys pasted into the composer on screen that wait to be secured (`state/pastedSecrets.ts`). */
  readonly composerSecrets?: ComposerSecretsView;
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
  /** The latest settings save problem (web shows it as a toast). */
  readonly settingsNotice?: SettingsNotice | null;
  /** Settings › Keybindings: the command whose save or remove is in flight (web's `savingCommand`). */
  readonly keybindingsSaving?: string | null;
  /** The open provider sign-in dialog: live auth and install state of one provider instance. */
  readonly providerAuth?: ProviderAuthView | null;
  /** The Providers page's Setup sections: each watched instance's install and auth state, keyed by `providerSetupKey`. */
  readonly providerSetup?: ProviderSetupState;
  /** The ChatGPT account whose sign-in the Add provider dialog shows: the runtime keeps its session open. */
  readonly addProviderSignIn?: { readonly environmentId: string; readonly instanceId: string } | null;
  /** The instance the Add provider wizard created last; Settings › Providers selects it once (web's `onCreated`). */
  readonly providerCreated?: { readonly environmentId: string; readonly instanceId: string; readonly token: number } | null;
  /** The Providers page's text generators' model lists, keyed by `textGeneratorModelsKey`. */
  readonly textGeneratorModels?: TextGeneratorModelsState;
  /** Per environment: whether a providers refresh runs, and the last manual refresh the "Checked" label shows. */
  readonly providerRefresh?: Readonly<Record<string, { readonly refreshing: boolean; readonly stamp: ProviderRefreshStamp | null }>>;
  /** Provider update runs in flight and the sidebar pill (web ProviderUpdatesAction, SidebarProviderUpdatePill). */
  readonly providerUpdates?: ProviderUpdatesView;
  /** The ACP agent editor's native sessions and agent providers (web AcpSessionManagementSection state). */
  readonly acpSessions?: AcpSessionsView | null;
  /** The settings page's project / environment / checkout selection (web: the settings route search). */
  readonly settingsScope?: SettingsScopeSearch;
  /** The Settings page that is open, or was last (web: the settings route's category). */
  readonly settingsCategory?: string;
  /** A find a search result asked for: the thread view opens find on it once it shows that thread. */
  readonly pendingThreadFind?: { readonly threadId: string; readonly find: PendingThreadFind };
  /** Whether Back and Forward have a place to go (`state/viewHistory.ts`). */
  readonly viewHistory?: ViewHistoryAvailability;
  /** Attachments each unsent draft holds, by draft id: a draft with files is listed in the sidebar even without text. */
  readonly draftAttachmentCounts?: Readonly<Record<string, number>>;
  /** Settings › Archive: the archived threads of the page's scope, while that page is shown. */
  readonly archivedThreads?: ArchivedThreadsView;
  /** The open branch toolbar picker's list (modal kind `branch-toolbar`). */
  readonly branchToolbarPicker?: BranchToolbarPickerView | null;
  /** The locks Settings › Projects keeps while a write runs. */
  readonly projectSettings?: ProjectSettingsView;
  /** The active project's `t3.json` actions (web's `useT3ProjectFileState`), read while the Project scripts block shows. */
  readonly projectFileScripts?: readonly T3ProjectFileScript[];
  /** Server saves shown before their environments push the new settings back. */
  readonly pendingScopedWrites?: readonly PendingScopedWrite[];
  readonly pendingSecretRequest?: PendingSecretRequestView | null;
  /** The agent's feedback requests and MCP sign-in notices the thread feed draws as cards, by turn item id. */
  readonly requestCards?: ThreadRequestCards | null;
  /** The open MCP sign-in dialog (`modal.kind === "mcp-sign-in"`). */
  readonly mcpSignIn?: McpSignInDialogView | null;
  /** Approvals raised by this thread's child threads, answered here. */
  readonly childThreadApprovals?: readonly ChildThreadApprovalItem[];
  /** Answers in flight to blocked requests, and the failures of the ones that did not land. */
  readonly threadRequests?: ThreadRequestsView;
  /** The open question's answers and position, by request id. */
  readonly userInputAnswers?: UserInputAnswers;
  /** The thread's own draft while the composer is a question's answer field (`composerDraft` is then the answer). */
  readonly stashedComposerDraft?: string;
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
  /** Web's toast for another thread that finished, failed or waits on the user; null when none shows. */
  readonly threadToast?: ThreadToast | null;
  /** Web's sidebar undo notice (`SidebarThreadUndoNotice`): null when no thread action can be undone. */
  readonly threadUndoNotice?: ThreadUndoNoticeView | null;
}

export interface TuiAppActions {
  selectProject(projectId: string): void;
  selectThread(threadId: string): void;
  /** The toast's "Open thread". */
  openThreadToast?(): void;
  selectEnvironment?(environmentId: string): void;
  setUsageRange?(range: "1d" | "7d" | "30d" | "90d" | "all"): void;
  clearUsageModelFilter?(): void;
  createThread(projectId: string): void;
  submitComposer(text: string): void;
  updateComposerDraft(text: string): void;
  respondApproval(approvalId: string, optionId: string): void;
  /** An approval raised by a child thread, answered on the parent. */
  respondChildThreadApproval?(childThreadId: string, approvalId: string, optionId: string): void;
  respondUserInput(inputId: string, answers: Record<string, string | readonly string[]>): void;
  dismissUserInput?(inputId: string): void;
  /**
   * The open question's answers, as web's `usePendingThreadRequests` has them. The custom answer is the composer's
   * text while a question is open, so it is written through `updateComposerDraft`.
   */
  /**
   * Web's composer typing guard events: a request that arrives while the user types in the focused composer stays
   * unseen until typing has been idle. `type` is every edit of the draft, `focus` and `blur` follow the composer.
   */
  composerTypingGuard?: {
    type(): void;
    focus(): void;
    blur(): void;
  };
  userInputAnswers?: {
    /** An option of the active question; the typed answer it replaces goes back to the thread draft. */
    select(optionIndex: number): void;
    /** A click or shortcut on an option: `select`, and a single choice then answers at once. */
    choose(optionIndex: number): void;
    /** The next question, or every answer on the last. */
    advance(): void;
    previous(): void;
  };
  toggleToolCard(toolId: string): void;
  toggleSidebar(): void;
  toggleDiffDrawer(): void;
  setModal(modal: ActiveModal): void;
  openSettings?(): void;
  updateDiffLayout(layout: "unified" | "split"): void;
  selectModel(model: string): void;
  reconnect(): void;
  /** Starts the local T3 server for onboarding; `remember` persists the auto-start choice. */
  startLocalServer?(options?: { readonly remember?: boolean; readonly silent?: boolean }): void;
  quit(): void;
  // Wave 2 T3 Desktop Parity Actions (optional for backwards compatibility with existing fixtures)
  resizeSidebar?(columns: number): void;
  resizeDiffDrawer?(columns: number): void;
  toggleTerminalDrawer?(): void;
  setActiveView?(view: WorkspaceViewKind): void;
  stopActiveRun?(): void;
  /** Loads the turns before the loaded history, or with a seam the gap drawn before that row. */
  loadEarlierHistory?(gapSeamItemId?: string): void;
  /** Loads the work of the open thread that the server left out of its history; false when any of it failed. */
  loadDeferredWork?(anchorIds: readonly string[]): Promise<boolean>;
  toggleThreadDetails?(): void;
  openThreadActions?(): void;
  pinThread?(threadId: string, pinned: boolean): void;
  /** Web `turnThreadIntoProject`: promotes a No project thread's folder (`projects.createFromThread`). */
  turnThreadIntoProject?(threadId: string): void;
  /** Web `undoLatestThreadAction`: false when no notice is showing. */
  undoThreadAction?(): boolean;
  /** Web `releaseThreadUndoShortcut`: another key or a text edit hands the undo chord back to text fields. */
  releaseThreadUndoShortcut?(): void;
  /** What the thread menu needs to decide its items (web `useThreadActionMenu.readMenu`); null until the thread loads. */
  threadMenuContext?(threadId: string): ThreadMenuContext | null;
  /** Whether the environment's Thread groups setting is on: the menus offer group items only then. */
  threadGroupsEnabled?(environmentId: string): boolean;
  /** Web's `canOperateThreads`: whether the connection may change every one of the threads (`triage`: settle and snooze). */
  canOperateThreads?(threadIds: readonly string[], triage?: boolean): boolean;
  /** Web's `checkThreadOperations`: false, with a notice, when the connection cannot change one of the threads. */
  checkThreadOperations?(threadIds: readonly string[], triage?: boolean): boolean;
  /** Web's `useSetThreadGroups`: `thread.group.set` for each change, on each thread's environment. */
  setThreadGroups?(changes: readonly ThreadGroupChange[]): Promise<void>;
  /** Web's `openThreadGroupDialog`: Add to group / New group for threads, or Rename group. */
  openThreadGroupDialog?(request: ThreadGroupDialogRequest): void;
  /** The group dialog's Save: moves the threads into `target`, or renames the group. */
  submitThreadGroupDialog?(session: ThreadGroupDialogSession, target: ThreadGroup | null): Promise<void>;
  /** Web's Ungroup threads: asks, then clears the group of every member. */
  dissolveThreadGroup?(group: ThreadGroup): Promise<void>;
  /** Web's `pinThreadGroup`: pins the threads, or unpins them after one question for the group. */
  pinThreadGroup?(threadIds: readonly string[], pinned: boolean, groupName: string): Promise<void>;
  /** Web's group heading `onSettle`: settles every member, or un-settles them when `reopen`. */
  settleThreadGroup?(threadIds: readonly string[], reopen: boolean): void;
  /** Web's group heading `onWake` and the sidebar's wake. */
  wakeThreads?(threadIds: readonly string[]): void;
  /** Web's `settleThreads`: the threads settle together, so the open one moves on past all of them. */
  settleThreads?(threadIds: readonly string[]): void;
  /** Web's `snoozeThreads`: one failure notice for the lot. */
  snoozeThreads?(threadIds: readonly string[], snoozedUntil: string): Promise<void>;
  /** The bulk menu's Unpin: each pinned thread asks for its own confirmation, as web's `attemptUnpin`. */
  unpinThreads?(threadIds: readonly string[]): Promise<void>;
  /** The bulk menu's Regenerate titles. */
  regenerateThreadTitles?(threadIds: readonly string[]): Promise<void>;
  markThreadsUnread?(threadIds: readonly string[]): void;
  /** The bulk menu's Delete: one confirmation, then each thread in turn. Resolves to the scoped keys deleted. */
  deleteThreads?(threadIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** Web's group menu "New thread in group": a draft in the project that joins `group` when sent. */
  startThreadInGroup?(projectRef: { readonly environmentId: string; readonly projectId: string }, group: ThreadGroup): void;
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
  /** Web's `thread.toggleRead`. False when the thread has no result of its own to mark. */
  toggleThreadRead?(threadId: string): boolean;
  reorderPinnedThread?(threadId: string, orderKey: string): void;
  reorderActiveThread?(threadId: string, orderKey: string): void;
  /** Web's thread drag and drop (`Sidebar.tsx` `handleThreadDragEnd`): plans the drop as web does and writes it. Reports its failures. */
  dropThread?(drop: ThreadDropRequest): void;
  /** Whether the row may be dragged: the environment is connected with its config loaded and no drop is pending. */
  isThreadDraggable?(threadId: string): boolean;
  /** One place up or down in Pinned or Active (alt+up / alt+down), planned with client-runtime's move planner. */
  moveThread?(threadId: string, direction: "up" | "down"): void;
  /**
   * Web's action sweep (`Sidebar.tsx` `startActionSweep`): the quick action applied to every thread the pointer passed.
   * `section` is the pressed row's: a row that has left it by the release is skipped.
   */
  sweepThreads?(action: ThreadSweepAction, threadIds: readonly string[], section: string): void;
  createThreadWithOptions?(input: CreateThreadOptionsInput): void;
  /** The tray's Send now: resumes the queue when idle, promotes to steer the active run otherwise. */
  sendQueuedRun?(runId: string): void;
  /** The steer chord: true when a queued message exists (the chord is then taken). */
  steerNextQueuedRun?(repeat: boolean): boolean;
  cancelQueuedRun?(runId: string): void;
  moveQueuedRun?(runId: string, beforeRunId: string | null): void;
  /** Opens the queued message in the composer; Save writes `queued-run.edit`. */
  editQueuedRun?(runId: string): void;
  /** The edit chord: false leaves the key to the composer. */
  editLatestQueuedRun?(repeat: boolean): boolean;
  saveQueuedRunEdit?(text: string, options?: { readonly alternate?: boolean }): void;
  cancelQueuedRunEdit?(): void;
  updateClientSettings?(patch: Record<string, unknown>): void;
  selectSettingsScope?(search: SettingsScopeSearch): void;
  /** Web `useUpdateScopedSettings`: the settings page's scope decides which environments and projects are written. */
  updateScopedSettings?(
    patch: ScopedSettingsPatch,
    options?: { readonly mode?: SettingsScopeMode; readonly onFailed?: () => void },
  ): Promise<void>;
  /** Web `useClearScopedSettings`: resets the selected project's or checkout's overrides of `keys`. */
  clearScopedSettings?(keys: readonly string[], field?: SettingField, options?: { readonly mode?: SettingsScopeMode }): Promise<void>;
  /** Web `useClearProjectOverrides`. */
  clearProjectOverrides?(entries: readonly ProjectOverrideEntry[], keys: readonly string[], field?: SettingField): Promise<void>;
  /** Web `useUpdateEnvironmentSettings`: client keys save on this device, server keys on one environment. */
  updateEnvironmentSettings?(
    patch: ScopedSettingsPatch,
    environmentId?: string | null,
    options?: { readonly onFailed?: () => void; readonly onSaved?: () => void },
  ): Promise<void>;
  /** Web `useUpdateEnvironmentModelPreferences`: favourites, hidden models and model order. */
  updateModelPreferences?(patch: Record<string, unknown>, environmentId?: string): Promise<void>;
  /** Web `useToggleEnvironmentModelFavorite`. */
  toggleModelFavorite?(provider: string, model: string, environmentId?: string): Promise<void>;
  /** Asks a yes/no question in the confirm dialog (web `localApi.dialogs.confirm`); resolves false when the dialog is replaced. */
  confirm?(request: ConfirmRequest): Promise<boolean>;
  resolveConfirm?(confirmId: string, confirmed: boolean): void;
  /**
   * Web's worktree send gate (`useComposerSend.ts`): asks the user to approve the project's layout commands.
   * `proceed` sends; `cancelled` and `blocked` leave the draft untouched, `blocked` and a draft that changed
   * meanwhile (`draftUnchanged` false) saying why in the status line.
   */
  ensureWorktreeLayoutApproved?(input: {
    readonly environmentId: string;
    readonly projectId: string;
    readonly projectTitle: string;
    readonly draftUnchanged?: () => boolean;
  }): Promise<WorktreeLayoutApprovalOutcome>;
  /** Settings › Projects › Worktree layout (`ProjectWorktreeLayoutSettings.tsx`). */
  readonly projectWorktreeLayout?: ReturnType<typeof createProjectWorktreeLayout>;
  /** Web's `WorktreeRepositoriesControl` writes for the active draft; each is stored in the draft and remembered per project. */
  readonly worktreeRepositories?: {
    /** Opens the menu, reading the tracked repositories again. */
    open(): void;
    choose(repositoryPaths: readonly string[]): void;
    setBaseBranch(baseBranch: string): void;
  };
  /** The banner's Restore branch: switches the checkout back to the thread's branch (a dirty tree asks first). */
  restoreThreadBranch?(): Promise<void>;
  /** Web's `useWorktreeSetup` `cancel` (`worktreeSetup.cancel`); resolves whether the server stopped the setup. */
  cancelWorktreeSetup?(threadId: string): Promise<boolean>;
  /** Web's `onWorktreeSetupWorkLocally`: cancels the setup and, when it stopped, sends the same message again as a local thread. */
  worktreeSetupWorkLocally?(threadId: string): Promise<void>;
  /** Answers the open layout approval dialog; an answer to a request that was replaced is dropped. */
  resolveWorktreeLayoutApproval?(requestId: number, approved: boolean): void;
  /** Settings › Archive: unarchive or delete one archived thread. */
  readonly archivedThreads?: ArchivedThreadsActions;
  readonly branchToolbar?: BranchToolbarActions;
  readonly projectSettings?: ProjectSettingsActions;
  /** Add, edit, import and delete the active project's actions (the thread details panel's Project scripts block). */
  readonly projectScripts?: ProjectScriptsActions;
  /**
   * Opens the provider sign-in dialog (web: ProviderAuthenticationSection / CodexSetupSection) for an instance.
   * `autoStart` runs managed Codex's setup as the dialog opens (the Settings card's Continue with ChatGPT and Use
   * a different account); `accountPicker` opens it on the ChatGPT account picker (Reconnect account, Change account).
   */
  openProviderAuth?(
    instanceId: string,
    environmentId?: string,
    options?: { readonly returnTo?: "settings"; readonly autoStart?: ProviderAuthAutoStart; readonly accountPicker?: boolean },
  ): void;
  /** Opens the Add provider wizard (web AddProviderInstanceDialog) for an environment. */
  openAddProvider?(environmentId: string, options?: { readonly returnTo?: "settings" }): void;
  /** Opens web's custom model editor (CustomModelEditor) for one custom model of a provider instance. */
  openCustomModelEditor?(environmentId: string, instanceId: string, slug: string, options?: { readonly returnTo?: "settings" }): void;
  /** What the sign-in dialog's buttons run; they act on the instance `openProviderAuth` opened. */
  readonly providerAuth?: ProviderAuthActions;
  /** The Providers page's Setup section: install, cancel, remove and URL authentication. */
  readonly providerSetup?: ProviderSetupActions;
  /** The Add provider dialog's hooks into the runtime: its created instance and its ChatGPT account's sign-in. */
  readonly addProviderWizard?: {
    /** An instance was created (web's `onCreated`): Settings › Providers selects it. */
    created(environmentId: string, instanceId: string): void;
    /**
     * The dialog shows `instanceId`'s sign-in (opens its session); null ends it.
     * `autoStart`: the new account's setup starts on its own.
     */
    watchSignIn(environmentId: string, instanceId: string | null, options?: { readonly autoStart?: ProviderAuthAutoStart }): void;
  };
  /** Remembers that the welcome for this connection (`key`) was seen, and closes it. */
  dismissChatGptWelcome?(key: string): void;
  /** The Add provider wizard's ACP Registry search and prepare. */
  readonly acpRegistry?: AcpRegistryActions;
  /** The Providers page's text generators: connect, test and model lists (web TextGeneratorsSettings). */
  readonly textGenerators?: TextGeneratorActions;
  /** Opens a text generator's model list, or the model picker of one text task. */
  openTextGeneratorModels?(
    environmentId: string,
    target: Extract<TuiAppState["modal"], { readonly kind: "text-generator-models" }>["target"],
    options?: { readonly returnTo?: "settings" },
  ): void;
  /** The Providers page's instance writes (web EnvironmentProviderSettings / AddProviderInstanceDialog). */
  readonly providerInstances?: ProviderInstanceWrites;
  /** Check for updates, Update all, one instance's update and the sidebar pill's dismiss. */
  readonly providerUpdates?: Pick<ProviderUpdates, "check" | "runUpdateAll" | "runProviderUpdate" | "copyUpdateCommand" | "copyInstallCommand" | "dismissPill">;
  /** The ACP agent editor's native session and agent provider commands. */
  readonly acpSessions?: AcpSessionsController;
  /** Settings › Keybindings: the server keybinding writes (web KeybindingsSettings panel), on every connected environment of the scope. */
  readonly keybindings?: KeybindingsSettings;
  searchWorkspaceFiles?(query: string): void;
  refreshUsageRates?(environmentId?: string): void;
  stopWorkflow?(input: { readonly threadId: string; readonly subagentId: string }): void;
  stopSubagent?(input: { readonly threadId?: string; readonly itemId: string }): void;
  openRightPanelSurface?(kind: "pull-request" | "issue" | "workflow-run", key: string): void;
  openCheckpointsSurface?(runId?: string): void;
  setTuiThemePolarity?(polarity: "system" | "light" | "dark"): void;
  /** Web's `openThreadFindOnQuery`: find opens on `find.query` when the thread shows, starting at its message. */
  openThreadFindOnQuery?(threadId: string, find: PendingThreadFind): void;
  clearPendingThreadFind?(): void;
  /** Web's `navigation.back` / `navigation.forward`: one step through the view history. */
  navigateBack?(): void;
  navigateForward?(): void;
  /** A discarded draft: its history entry resolves to the index, the index opens when it was open, and Undo (`restore`) can bring it back until the notice commits. */
  forgetDraft?(draftId: string, restore?: () => { readonly ok: true } | { readonly ok: false; readonly message: string }): void;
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
  /** Web's `navigate({ to: "/" })`: a draft in the most recent project that is not archived, or the no-projects hero. */
  openIndex?(): void;
  /** A navigation web runs through the sidebar's own `navigateToThread` / `navigateToDraft`: the selection ends. */
  endSidebarSelection?(): void;
  retargetDraftProject?(draftId: string, projectId: string): void;
  setActiveDraft?(draft: ActiveDraftViewState | null): void;
  refreshProviderCatalogForTyping?(): void;
  /** `:name` (web's colon expansion): the skill file's text; null, with the reason shown, when it cannot be used. */
  readSkillInstructions?(input: { readonly cwd: string; readonly path: string }): Promise<string | null>;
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
    /** Web's "Create private repository on <host>": the provider kind to publish the new project to. */
    readonly publishTo?: string;
  }): Promise<{ readonly ok: boolean; readonly projectId?: string; readonly error?: string }> | void;
  /** Opens the clone dialog (web's palette `Git URL` and provider sources). */
  openCloneProjectModal?(options?: { readonly environmentId?: string; readonly draftId?: string }): void;
  /** The sources the clone dialog offers for an environment, ready ones first (web's `buildAddProjectSourceGroups`). */
  loadCloneSources?(environmentId: string): Promise<readonly CloneSourceOption[]>;
  /** The hosts a new project can be published to (web's `getNewProjectPublishTargets`). */
  loadPublishTargets?(environmentId: string): Promise<readonly { readonly kind: string; readonly label: string }[]>;
  /** Web's repository lookup (`sourceControl.lookupRepository`) and the default clone URL and folder it implies. */
  lookupCloneRepository?(input: {
    readonly environmentId: string;
    readonly source: string;
    readonly repository: string;
  }): Promise<CloneRepositoryLookup>;
  /** Starts the clone (`projectClone.start`) and opens the project once it is listed. */
  startProjectClone?(input: {
    readonly environmentId: string;
    readonly remoteUrl: string;
    readonly destinationPath: string;
    readonly draftId?: string;
  }): Promise<{ readonly ok: boolean; readonly projectId?: string; readonly error?: string }>;
  cancelProjectClone?(row: Pick<TuiProjectCloneRow, "environmentId" | "projectId">): void;
  retryProjectClone?(row: Pick<TuiProjectCloneRow, "environmentId" | "projectId">): void;
  /** Web's `useRemoveClonedProject`: an unforced `project.delete`, then the project's draft goes. */
  removeClonedProject?(row: Pick<TuiProjectCloneRow, "environmentId" | "projectId">): Promise<boolean>;
  /** `t3-tui <dir>` (web's `useOpenLocalWorkspace`): opens the folder's project, adding or unarchiving it first. */
  openLocalWorkspace?(path: string): Promise<{ readonly ok: boolean; readonly projectId?: string; readonly error?: string }>;
  /** Web's `useScratchProject().startScratchThread` on the environment that offers a scratch folder. */
  startScratchThread?(environmentId?: string): Promise<void>;
  /** The environment `startScratchThread` would use, or null when none offers a scratch folder (web `scratchEnvironmentId`). */
  scratchEnvironmentId?(fallback?: string | null): string | null;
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
  /** The snooze presets for several threads at once (a group, or the sidebar's selection). */
  openSnoozeThreadsMenu?(threadIds: readonly string[], onSnoozed?: () => void): void;
  confirmThreadOperation?(threadId: string, operation: "delete" | "archive" | "unpin"): void;
  cancelThreadOperation?(): void;
  toggleProjectScope?(projectKey: string): void;
  clearProjectScope?(): void;
  submitComposerPayload?(payload: {
    readonly text: string;
    readonly providerText?: string;
    readonly attachments?: ReadonlyArray<ChatAttachment | UploadChatAttachment>;
    readonly context?: { readonly version: 1; readonly records: readonly ComposerContextRecord[] };
    readonly dispatchMode?: ComposerDispatchMode | null;
  }, options?: { readonly intent?: ComposerSubmissionIntent }): Promise<boolean> | void;
  // Wave 10 Full UI/UX Parity Actions
  setModelOption?(optionId: string, value: string | boolean): void;
  updateActiveDraft?(patch: Partial<ActiveDraftViewState>): void;
  openModelPicker?(): void;
  openPermissionsMenu?(): void;
  openThreadMenu?(threadId?: string): void;
  openProjectSettings?(projectId: string): void;
  pinProject?(projectId: string, pinned: boolean): void;
  dismissThreadError?(): void;
  /** `/clear`: arms a fresh provider session for the next send. False when web would send `/clear` as text. */
  clearSession?(): boolean;
  /** `/fork`: branches off the latest reply; `consumeCommand` takes the command out of the composer first. */
  forkLatest?(consumeCommand: () => boolean): Promise<void>;
  restartSession?(): void;
  openEditor?(path?: string): void;
  /** Opens the thread in a second TUI through `tui.threads.popoutCommand`. */
  popOutThread?(threadId: string): void;
  runProjectScript?(scriptId: string): void;
  refreshWorkspaceView?(view: WorkspaceViewKind): void;
  setTerminalDrawerHeight?(rows: number): void;
  /** Resolves `true` when the server took the answer; the prompt restores what the user typed otherwise. */
  answerSecretRequest?(reply: SecretRequestReply): Promise<boolean>;
  /** The feedback card's Send, Don't send and conversation switch. */
  readonly feedbackRequest?: Pick<FeedbackRequests, "answer" | "toggleConversation">;
  /** The sign-in card's and notice's buttons, and the sign-in dialog's. */
  readonly mcpSignIn?: Pick<McpSignIn, "begin" | "retry" | "cancel" | "setCallbackUrl" | "finish" | "openPage" | "copyLink" | "dismiss" | "turnOff">;
  readonly composerAttachments?: ComposerAttachmentActions;
  readonly composerSecrets?: ComposerSecretActions;
  removeComposerContextRecord?(id: string): void;
  copyToClipboard?(text: string, label?: string): void;
  runShellCommandInTerminal?(command: string): void;
  dismissWoke?(threadId: string): void;
  /** Opens Settings on a page; the pane's own navigation reports through it too. */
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
  /** The server's home folder, which `~/` file links are read under. */
  readonly homeDirectory?: string;
  /** False when the server's machine cannot open `C:\` paths, so code naming one is no link. */
  readonly windowsDrivePaths?: boolean;
  /** Web origins whose thread addresses open in the app. */
  readonly appOrigins?: readonly string[];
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
  /** The unsent drafts the sidebar lists, opens and discards. */
  readonly sidebarDrafts?: SidebarDraftsHost;
  /** What serves the sidebar search's message matches. */
  readonly sidebarSearch?: SidebarSearchHost;
  /** Where the sidebar search's remembered queries live. */
  readonly searchHistory?: SearchQueryHistory;
  /** Where the sidebar's folded thread groups live. */
  readonly collapsedGroups?: CollapsedGroups;
  readonly onOpenExternalUrl?: (url: string) => void;
  /** Opens the drawer on the server terminal `terminalId` (the worktree setup script's), as web's `focusTerminal`. */
  readonly openTerminalTab?: (terminalId: string) => void;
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
