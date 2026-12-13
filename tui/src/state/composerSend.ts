/**
 * What a composer send writes, as pure planning. Ported from web where the logic lives only in `apps/web`:
 * `useComposerSend.ts` (title seed, dispatch mode, fresh-session arm, advance to the next thread),
 * `ChatView.tsx` `persistThreadSettingsForNextTurn` (the writes before a send) and
 * `ChatView.logic.ts` (`planComposerTurn`, `resolveThreadMetadataUpdateForNextTurn`).
 * `ChatView.logic.ts` cannot load under `importWebLogic` (it needs zustand and react), so the tests
 * pin these against web's own `ChatView.logic.test.ts` cases instead of a differential run.
 */
import type { ComposerSubmissionIntent } from "../composer/logic.ts";
import { T3Connection, T3State, type ModelSelection, type ProviderInteractionMode, type RuntimeMode } from "../t3-bridge/index.ts";
import type { TuiAppState } from "../ui/types.ts";
import { deriveSidebarModel } from "./sidebarProjection.ts";

/** Web sends `DEFAULT_INTERACTION_MODE` with every turn; its composer has no plan toggle. */
export const SEND_INTERACTION_MODE: ProviderInteractionMode = "default";

export type ComposerDispatchMode = T3State.ComposerDispatchState.ComposerDispatchMode;

/** Web `deriveComposerSendTitle`: the thread title seed of a message (the TUI has no terminal, review or annotation contexts). */
export function composerSendTitle(input: {
  readonly text: string;
  readonly attachments: ReadonlyArray<{ readonly type: string; readonly name: string }>;
}): string {
  return T3Connection.Operations.deriveThreadTitleSeed({
    text: input.text.trim(),
    attachments: input.attachments as never,
  });
}

/** Web `planComposerTurn`'s dispatch rule: a fresh session never steers or restarts into a running turn. */
export function composerTurnDispatchMode(input: {
  readonly dispatchMode: ComposerDispatchMode | null | undefined;
  readonly freshContext: boolean;
}): ComposerDispatchMode {
  const mode = input.dispatchMode ?? "auto";
  return input.freshContext && (mode === "steer" || mode === "restart") ? "queue" : mode;
}

/** Web `resolveThreadMetadataUpdateForNextTurn`. */
export function resolveThreadMetadataUpdateForNextTurn(input: {
  readonly currentModelSelection: ModelSelection;
  readonly nextModelSelection?: ModelSelection;
  readonly currentBranch: string | null;
  readonly nextBranch?: string;
}): { modelSelection?: ModelSelection; branch?: string; worktreePath?: null } | null {
  const next = input.nextModelSelection;
  const current = input.currentModelSelection;
  const modelSelectionChanged =
    next !== undefined &&
    (next.model !== current.model ||
      next.instanceId !== current.instanceId ||
      JSON.stringify(next.options ?? null) !== JSON.stringify(current.options ?? null));
  const branchChanged = input.nextBranch !== undefined && input.nextBranch !== input.currentBranch;
  if (!modelSelectionChanged && !branchChanged) return null;
  return {
    ...(modelSelectionChanged ? { modelSelection: next } : {}),
    ...(branchChanged ? { branch: input.nextBranch, worktreePath: null } : {}),
  };
}

export type ThreadSettingsWrite =
  | { readonly command: "updateMetadata"; readonly input: { readonly modelSelection?: ModelSelection; readonly branch?: string; readonly worktreePath?: null } }
  | { readonly command: "setRuntimeMode"; readonly input: { readonly runtimeMode: RuntimeMode } }
  | { readonly command: "setInteractionMode"; readonly input: { readonly interactionMode: ProviderInteractionMode } };

/**
 * Web `persistThreadSettingsForNextTurn`, in its order: thread metadata, then the runtime mode, then the
 * interaction mode, each only when it differs from the server thread. Only an existing thread gets these.
 */
export function planThreadSettingsWrites(input: {
  readonly thread: {
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
    readonly modelSelection: ModelSelection;
    readonly branch: string | null;
  };
  readonly runtimeMode: RuntimeMode;
  readonly branch?: string;
}): ThreadSettingsWrite[] {
  const writes: ThreadSettingsWrite[] = [];
  const metadata = resolveThreadMetadataUpdateForNextTurn({
    currentModelSelection: input.thread.modelSelection,
    currentBranch: input.thread.branch,
    ...(input.branch === undefined ? {} : { nextBranch: input.branch }),
  });
  if (metadata !== null) writes.push({ command: "updateMetadata", input: metadata });
  if (input.runtimeMode !== input.thread.runtimeMode) {
    writes.push({ command: "setRuntimeMode", input: { runtimeMode: input.runtimeMode } });
  }
  if (SEND_INTERACTION_MODE !== input.thread.interactionMode) {
    writes.push({ command: "setInteractionMode", input: { interactionMode: SEND_INTERACTION_MODE } });
  }
  return writes;
}

export interface FreshSessionArms {
  readonly arm: (threadKey: string) => void;
  /** With `arm`, clears only that arm, so a send never consumes one made while it was in flight. */
  readonly disarm: (threadKey: string, arm?: number) => void;
  readonly read: (threadKey: string) => number | undefined;
}

/** Web `freshSessionArms.ts`: threads whose next message starts a fresh provider session, valued by when armed. */
export function createFreshSessionArms(now: () => number = Date.now): FreshSessionArms {
  const arms = new Map<string, number>();
  return {
    arm: (threadKey) => {
      arms.set(threadKey, now());
    },
    disarm: (threadKey, arm) => {
      const current = arms.get(threadKey);
      if (current === undefined || (arm !== undefined && current !== arm)) return;
      arms.delete(threadKey);
    },
    read: (threadKey) => arms.get(threadKey),
  };
}

/** Web `ChatView` `freshSessionAvailable`: needs a started conversation and the server's `freshContext` capability. */
export function freshSessionAvailable(input: {
  readonly messageCount: number;
  readonly serverSupportsFreshContext: boolean;
}): boolean {
  return input.messageCount > 0 && input.serverSupportsFreshContext;
}

/**
 * The model the composer shows and a send uses: the explicit controls, else the first available model
 * (the chip of a fresh launch). Never a made-up "default" model.
 */
export function resolveComposerModel(state: TuiAppState): { readonly provider: string; readonly model: string } | undefined {
  const options = state.settings.providerModels ?? [];
  const controls = state.composerControls;
  const model = controls?.model ?? state.settings.defaultModel;
  if (model !== undefined) {
    const provider =
      controls?.provider ??
      state.settings.defaultProvider ??
      options.find((option) => option.model === model)?.provider;
    return provider === undefined ? undefined : { provider, model };
  }
  const first = options.find((option) => option.isUnavailable !== true) ?? options[0];
  return first === undefined ? undefined : { provider: first.provider, model: first.model };
}

export type SendAdvance =
  | { readonly kind: "thread"; readonly threadId: string; readonly projectId: string }
  | { readonly kind: "draft"; readonly projectId: string };

/**
 * Web `planAdvanceToNextThread` (send-and-next) and `handleNewThreadInActiveProject` (send-and-new-thread):
 * `next` goes to the thread after the sent one in the sidebar order, skipping settled and snoozed threads and
 * not wrapping, else opens a new thread in the project; `background` opens a new thread. Null otherwise.
 */
export function planAdvanceAfterSend(
  state: TuiAppState,
  intent: ComposerSubmissionIntent,
  sentThreadId: string,
): SendAdvance | null {
  if (intent !== "next" && intent !== "background") return null;
  const sent = state.threads.find((thread) => thread.id === sentThreadId) ??
    state.rawThreadShells?.find((thread) => String(thread.id) === sentThreadId);
  const projectId = sent === undefined ? state.activeProjectId : String(sent.projectId);
  if (projectId === null || projectId === undefined) return null;
  const fresh: SendAdvance = { kind: "draft", projectId };
  if (intent === "background") return fresh;
  const model = deriveSidebarModel(state);
  const rows = model.mode === "inbox" ? model.inbox.orderedRows : model.projectGroups.flatMap((group) => group.rows);
  const index = rows.findIndex((row) => row.id === sentThreadId);
  if (index === -1) return fresh;
  const next = rows.slice(index + 1).find((row) => row.section !== "settled" && row.section !== "snoozed");
  return next === undefined ? fresh : { kind: "thread", threadId: next.id, projectId: next.projectId };
}
