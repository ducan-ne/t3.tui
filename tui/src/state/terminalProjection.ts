import { randomUUID } from "node:crypto";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { Key } from "tui";
import {
  chunkTerminalWrite,
  T3Shared,
  T3State,
  terminalWritePhase,
  type EnvironmentId,
  type TerminalAttachInput,
  type TerminalClearInput,
  type TerminalCloseInput,
  type TerminalOpenInput,
  type TerminalResizeInput,
  type TerminalSummary,
  type TerminalWriteInput,
  type ThreadId,
} from "../t3-bridge/index.ts";
import { createTerminalEmulator } from "../terminal/emulator.ts";
import { encodeKeyToVt } from "../terminal/keyEncoder.ts";
import type {
  CreateTerminalEmulatorOptions,
  TerminalDrawerState,
  TerminalEmulator,
  TerminalTabState,
} from "../terminal/types.ts";

type TerminalBufferState = T3State.TerminalState.TerminalBufferState;
type TerminalOutputCursor = T3State.TerminalState.TerminalOutputCursor;
type TerminalLifecycleState = T3State.TerminalState.TerminalLifecycleState;

type TerminalTarget<Input> = {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
};

type TerminalCommand<Input> = T3State.RuntimeState.AtomCommand<TerminalTarget<Input>, unknown, unknown>;

export interface LiveTerminalAtoms {
  readonly attach: (target: TerminalTarget<TerminalAttachInput>) => Atom.Atom<
    AsyncResult.AsyncResult<TerminalBufferState, unknown>
  >;
  readonly observe: (target: TerminalTarget<{ readonly threadId: ThreadId; readonly terminalId: string }>) => Atom.Atom<
    AsyncResult.AsyncResult<TerminalBufferState, unknown>
  >;
  readonly metadata: (target: { readonly environmentId: EnvironmentId; readonly input: null }) => Atom.Atom<
    AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>, unknown>
  >;
  readonly open: TerminalCommand<TerminalOpenInput>;
  readonly write: TerminalCommand<TerminalWriteInput>;
  readonly resize: TerminalCommand<TerminalResizeInput>;
  readonly clear: TerminalCommand<TerminalClearInput>;
  readonly close: TerminalCommand<TerminalCloseInput>;
}

type TerminalEnvironmentAtoms = ReturnType<typeof T3State.TerminalState.createTerminalEnvironmentAtoms>;
type AssertLiveTerminalAtoms<T extends LiveTerminalAtoms> = T;
type TerminalEnvironmentAtomsAreLiveCompatible = AssertLiveTerminalAtoms<TerminalEnvironmentAtoms>;

export interface LiveTerminalTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly cwd: string;
  readonly worktreePath?: TerminalOpenInput["worktreePath"];
  readonly env?: TerminalOpenInput["env"];
  readonly providerInstanceId?: TerminalOpenInput["providerInstanceId"];
  readonly stopOnSettle?: boolean;
}

export interface CreateLiveTerminalControllerOptions {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly terminalAtoms: LiveTerminalAtoms;
  readonly target?: LiveTerminalTarget | (() => LiveTerminalTarget | null) | undefined;
  readonly canOperate?: boolean | (() => boolean);
  readonly defaultCols?: number;
  readonly defaultRows?: number;
  readonly scrollbackLines?: number;
  readonly preferNative?: boolean;
  readonly nativeLibraryPath?: string;
  readonly onRedraw?: () => void;
  readonly allocateTerminalId?: (existing: ReadonlyArray<string>) => string;
}

export interface CreateTerminalTabOptions {
  readonly terminalId?: string;
  readonly title?: string;
  readonly target?: LiveTerminalTarget;
}

export interface TerminalSelectionContext {
  readonly terminalId: string;
  readonly terminalLabel: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly text: string;
}

export interface RunScriptOptions {
  readonly target: LiveTerminalTarget;
  /** An idle tab to run in; null opens a new one of `cols` x `rows`. */
  readonly terminalId: string | null;
  readonly cols: number;
  readonly rows: number;
  /** What is typed into the shell: the command and its carriage return. */
  readonly data: string;
}

export type RunScriptResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

export interface LiveTerminalController {
  readonly kind: "live" | "offline";
  readonly state: TerminalDrawerState;
  readonly stateAtom: Atom.Atom<TerminalDrawerState>;
  setDrawerOpen(open: boolean, cols?: number, rows?: number): void;
  setDrawerHeight(rows: number): void;
  createTab(cols?: number, rows?: number, options?: CreateTerminalTabOptions): TerminalTabState;
  closeTab(tabId: string): void;
  selectTab(tabId: string): void;
  clearTab(tabId: string): void;
  inputTab(tabId: string, data: string): void;
  /**
   * Runs a project action in a tab, as web's `runProjectScript` does: opens a new sized tab (or reopens the idle
   * one `terminalId` names) with the action's location and environment, then writes `data` to it. The tab is
   * placed before the first await, so the drawer shows it at once.
   */
  runScript(options: RunScriptOptions): Promise<RunScriptResult>;
  keyInputTab(tabId: string, key: Key): boolean;
  resizeTab(tabId: string, cols: number, rows: number): void;
  restartTab(tabId: string): void;
  extractTerminalSelectionContext(tabId: string): TerminalSelectionContext | null;
  dispose(): void;
}

interface LiveTabRecord {
  readonly id: string;
  target: LiveTerminalTarget;
  readonly customTitle: string | undefined;
  readonly emulator: TerminalEmulator;
  readonly scope: Scope.Closeable;
  readonly readOnly: boolean;
  cols: number;
  rows: number;
  epoch: number;
  outputCursor: TerminalOutputCursor;
  lifecycle: TerminalLifecycleState;
  outputScope: Scope.Closeable | undefined;
  outputMode: "attach" | "observe" | undefined;
  writeQueue: Promise<void>;
  metadata: TerminalSummary | null;
  streamStatus: TerminalBufferState["status"] | null;
  bufferError: string | null;
  streamError: string | null;
  metadataError: string | null;
  commandError: { readonly operation: string; readonly message: string } | null;
  openFailed: boolean;
  opened: boolean;
  /** Settles when the open the tab started has: true when the server accepted it. */
  opening: Promise<boolean>;
  resizeDeferred: boolean;
  pendingStart: boolean;
  canRestart: boolean;
  outputVersion: number;
  lastBuffer: TerminalBufferState | null;
  lastResizeKey: string | null;
  disposed: boolean;
}

interface MetadataSubscription {
  readonly scope: Scope.Closeable;
  users: number;
}

const RESET_EMULATOR = "\x1bc";

function clampGrid(value: number, fallback: number): number {
  return Math.max(1, Math.round(Number.isFinite(value) ? value : fallback));
}

function snapshotDrawerState(state: TerminalDrawerState): TerminalDrawerState {
  return {
    tabs: [...state.tabs],
    activeTabId: state.activeTabId,
    open: state.open,
    heightRows: state.heightRows,
    error: state.error ?? null,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { readonly message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
}

function causeMessage(cause: Cause.Cause<unknown>): string {
  const first = Cause.prettyErrors(cause)[0];
  return first?.message ?? Cause.pretty(cause);
}

function selectionFromTab(tab: TerminalTabState | undefined): TerminalSelectionContext | null {
  if (!tab) return null;
  const lines = tab.emulator
    .snapshot()
    .lines.map((line) => line.map((span) => span.text).join("").replace(/\s+$/u, ""));
  const first = lines.findIndex((line) => line.length > 0);
  if (first < 0) return null;
  let last = lines.length - 1;
  while (last >= first && lines[last]!.length === 0) last -= 1;
  if (last < first) return null;
  const text = lines.slice(first, last + 1).join("\n").replace(/^\n+|\n+$/gu, "");
  if (text.length === 0) return null;
  return {
    terminalId: tab.id,
    terminalLabel: tab.title,
    lineStart: first + 1,
    lineEnd: last + 1,
    text,
  };
}

function closeScope(scope: Scope.Closeable): void {
  if (scope.state._tag !== "Closed") Effect.runSync(Scope.close(scope, Exit.void));
}

function addScopeFinalizer(scope: Scope.Closeable, finalizer: () => void): void {
  Effect.runSync(Scope.addFinalizer(scope, Effect.sync(finalizer)));
}

/** Creates the server-backed terminal controller. It never writes keystrokes into the emulator locally. */
export function createLiveTerminalController(
  options: CreateLiveTerminalControllerOptions,
): LiveTerminalController {
  const { registry, terminalAtoms } = options;
  const state: TerminalDrawerState = {
    tabs: [],
    activeTabId: "",
    open: false,
    heightRows: 8,
    error: null,
  };
  const stateAtom = Atom.make(snapshotDrawerState(state)).pipe(Atom.keepAlive, Atom.withLabel("tui-live-terminal-drawer"));
  const rootScope = Scope.makeUnsafe("sequential");
  const records = new Map<string, LiveTabRecord>();
  const metadataSubscriptions = new Map<string, MetadataSubscription>();
  let disposed = false;
  let redrawQueued = false;

  const requestRedraw = () => {
    if (options.onRedraw === undefined || redrawQueued) return;
    redrawQueued = true;
    queueMicrotask(() => {
      redrawQueued = false;
      if (!disposed) options.onRedraw?.();
    });
  };

  const emitState = () => {
    registry.set(stateAtom, snapshotDrawerState(state));
    requestRedraw();
  };

  const resolveTarget = (): LiveTerminalTarget | null => {
    if (options.target === undefined) return null;
    return typeof options.target === "function" ? options.target() : options.target;
  };

  const canOperateNow = () =>
    typeof options.canOperate === "function" ? options.canOperate() : options.canOperate !== false;

  const mountInScope = <A>(atom: Atom.Atom<A>, scope: Scope.Scope): void => {
    Effect.runSync(AtomRegistry.mount(registry, atom).pipe(Scope.provide(scope)));
  };

  const tabPatch = (record: LiveTabRecord, patch: Partial<TerminalTabState>) => {
    const index = state.tabs.findIndex((tab) => tab.id === record.id);
    if (index < 0) return;
    const current = state.tabs[index]!;
    let changed = false;
    for (const key of Object.keys(patch) as ReadonlyArray<keyof TerminalTabState>) {
      if (!Object.is(current[key], patch[key])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    const next = { ...current, ...patch };
    state.tabs = state.tabs.map((tab, candidate) => (candidate === index ? next : tab));
    emitState();
  };

  const shownError = (record: LiveTabRecord): string | null =>
    record.commandError?.message ??
    record.streamError ??
    record.bufferError ??
    record.metadataError;

  const syncRecord = (record: LiveTabRecord) => {
    const metadata = record.metadata;
    const status = record.openFailed
      ? "error"
      : record.pendingStart
        ? "starting"
        : (record.streamStatus ?? metadata?.status ?? "starting");
    const label = metadata?.label.trim() ||
      record.customTitle ||
      T3Shared.TerminalLabels.getTerminalLabel(record.id);
    const canRestart = !record.readOnly &&
      (status === "exited" || status === "closed" || status === "error");
    record.canRestart = canRestart;
    tabPatch(record, {
      title: label,
      mode: record.readOnly ? "observe" : "attached",
      status,
      error: shownError(record),
      canRestart,
      hasRunningSubprocess: metadata?.hasRunningSubprocess ?? false,
      pid: metadata?.pid ?? null,
      outputVersion: record.outputVersion,
    });
  };

  const recordCurrent = (record: LiveTabRecord, epoch: number) =>
    !disposed && !record.disposed && record.epoch === epoch && records.get(record.id) === record;

  const surfaceCommandFailure = (
    record: LiveTabRecord,
    operation: string,
    message: string,
    epoch = record.epoch,
  ) => {
    if (!recordCurrent(record, epoch)) return;
    record.commandError = { operation, message };
    record.outputVersion += 1;
    syncRecord(record);
  };

  const executeCommand = async <Input>(
    record: LiveTabRecord,
    command: TerminalCommand<Input>,
    input: Input,
    operation: string,
    epoch: number,
  ): Promise<boolean> => {
    if (!recordCurrent(record, epoch)) return false;
    let result;
    try {
      result = await T3State.RuntimeState.runAtomCommand(registry, command, {
        environmentId: record.target.environmentId,
        input,
      }, { reportFailure: false });
    } catch (defect) {
      surfaceCommandFailure(record, operation, `${operation} failed: ${errorMessage(defect)}`, epoch);
      return false;
    }
    if (!recordCurrent(record, epoch)) return false;
    if (result._tag === "Failure") {
      if (!T3State.RuntimeState.isAtomCommandInterrupted(result)) {
        if (operation === "open") {
          record.openFailed = true;
          record.pendingStart = false;
        }
        surfaceCommandFailure(
          record,
          operation,
          `${operation} failed: ${errorMessage(T3State.RuntimeState.squashAtomCommandFailure(result))}`,
          epoch,
        );
      }
      return false;
    }
    if (record.commandError?.operation === operation) record.commandError = null;
    if (operation === "open") record.openFailed = false;
    return true;
  };

  const runCommand = <Input>(
    record: LiveTabRecord,
    command: TerminalCommand<Input>,
    input: Input,
    operation: string,
    onSuccess?: () => void,
  ): Promise<boolean> => {
    const epoch = record.epoch;
    return executeCommand(record, command, input, operation, epoch).then(
      (success) => {
        if (!success || !recordCurrent(record, epoch)) return false;
        onSuccess?.();
        record.outputVersion += 1;
        syncRecord(record);
        return true;
      },
      (defect) => {
        surfaceCommandFailure(record, operation, `${operation} failed: ${errorMessage(defect)}`, epoch);
        return false;
      },
    );
  };

  const closeOutputScope = (record: LiveTabRecord) => {
    const scope = record.outputScope;
    record.outputScope = undefined;
    record.outputMode = undefined;
    if (scope) closeScope(scope);
  };

  const preserveScrollbackForRestart = (record: LiveTabRecord) => {
    record.canRestart = !record.readOnly;
  };

  const handleOutputResult = (
    record: LiveTabRecord,
    result: AsyncResult.AsyncResult<TerminalBufferState, unknown>,
  ) => {
    if (!records.has(record.id) || record.disposed) return;
    if (result._tag === "Initial") return;
    if (result._tag === "Failure") {
      record.streamError = causeMessage(result.cause);
      record.streamStatus = "error";
      record.pendingStart = false;
      record.outputVersion += 1;
      syncRecord(record);
      return;
    }

    const buffer = result.value;
    if (record.lastBuffer === buffer) return;
    record.lastBuffer = buffer;
    record.streamError = null;
    record.bufferError = buffer.error;
    record.streamStatus = buffer.status;
    if (buffer.version > 0) record.pendingStart = false;

    if (buffer.grid && (record.emulator.cols !== buffer.grid.cols || record.emulator.rows !== buffer.grid.rows)) {
      record.emulator.resize(buffer.grid.cols, buffer.grid.rows);
    }

    const update = T3State.TerminalState.readTerminalOutputUpdate(buffer.output, record.outputCursor);
    if (update.type === "reset") {
      record.emulator.write(RESET_EMULATOR);
      if (update.data.length > 0) record.emulator.write(update.data);
    } else if (update.type === "append" && update.data.length > 0) {
      record.emulator.write(update.data);
    }
    record.outputCursor = update.cursor;

    const lifecycle = T3State.TerminalState.transitionTerminalLifecycle(record.lifecycle, {
      type: "status",
      status: buffer.status,
      version: buffer.version,
    });
    record.lifecycle = lifecycle.state;
    if (lifecycle.command === "exit" || lifecycle.command === "reopen") {
      preserveScrollbackForRestart(record);
    }
    record.outputVersion += 1;
    syncRecord(record);
  };

  const subscribeOutput = (record: LiveTabRecord, mode: "attach" | "observe") => {
    if (record.outputScope !== undefined && record.outputMode === mode) return;
    closeOutputScope(record);
    const scope = Scope.forkUnsafe(record.scope, "sequential");
    record.outputScope = scope;
    record.outputMode = mode;
    const attachInput: TerminalAttachInput = {
      threadId: record.target.threadId,
      terminalId: record.id,
      cwd: record.target.cwd,
      cols: record.cols,
      rows: record.rows,
      ...(record.target.worktreePath !== undefined ? { worktreePath: record.target.worktreePath } : {}),
      ...(record.target.env !== undefined ? { env: record.target.env } : {}),
      ...(record.target.providerInstanceId !== undefined
        ? { providerInstanceId: record.target.providerInstanceId }
        : {}),
      ...(record.target.stopOnSettle !== undefined ? { stopOnSettle: record.target.stopOnSettle } : {}),
    };
    const source = mode === "attach"
      ? terminalAtoms.attach({ environmentId: record.target.environmentId, input: attachInput })
      : terminalAtoms.observe({
          environmentId: record.target.environmentId,
          input: { threadId: record.target.threadId, terminalId: record.id },
        });
    const driver = Atom.make((get) => {
      get.subscribe(source, (result) => handleOutputResult(record, result), { immediate: true });
    }).pipe(Atom.withLabel(`tui-live-terminal:${mode}:${record.id}`));
    mountInScope(driver, scope);
  };

  const openInput = (record: LiveTabRecord): TerminalOpenInput => ({
    threadId: record.target.threadId,
    terminalId: record.id,
    cwd: record.target.cwd,
    cols: record.cols,
    rows: record.rows,
    ...(record.target.worktreePath !== undefined ? { worktreePath: record.target.worktreePath } : {}),
    ...(record.target.env !== undefined ? { env: record.target.env } : {}),
    ...(record.target.providerInstanceId !== undefined
      ? { providerInstanceId: record.target.providerInstanceId }
      : {}),
    ...(record.target.stopOnSettle !== undefined ? { stopOnSettle: record.target.stopOnSettle } : {}),
  });

  const openRecord = (record: LiveTabRecord): Promise<boolean> => {
    if (record.readOnly) {
      record.lifecycle = T3State.TerminalState.transitionTerminalLifecycle(record.lifecycle, { type: "observed" }).state;
      subscribeOutput(record, "observe");
      syncRecord(record);
      return Promise.resolve(false);
    }
    record.pendingStart = true;
    record.openFailed = false;
    syncRecord(record);
    return runCommand(record, terminalAtoms.open, openInput(record), "open", () => {
      record.opened = true;
      subscribeOutput(record, "attach");
      if (record.resizeDeferred) {
        record.resizeDeferred = false;
        void runCommand(record, terminalAtoms.resize, {
          threadId: record.target.threadId,
          terminalId: record.id,
          cols: record.cols,
          rows: record.rows,
        }, "resize");
      }
    });
  };

  const handleMetadata = (
    environmentId: EnvironmentId,
    result: AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>, unknown>,
  ) => {
    if (result._tag === "Initial") return;
    for (const record of records.values()) {
      if (record.target.environmentId !== environmentId || record.disposed) continue;
      if (result._tag === "Failure") {
        record.metadataError = `metadata failed: ${causeMessage(result.cause)}`;
      } else {
        record.metadataError = null;
        record.metadata = result.value.find(
          (terminal) => terminal.threadId === record.target.threadId && terminal.terminalId === record.id,
        ) ?? null;
      }
      record.outputVersion += 1;
      syncRecord(record);
    }
  };

  const acquireMetadata = (environmentId: EnvironmentId): (() => void) => {
    const key = String(environmentId);
    let subscription = metadataSubscriptions.get(key);
    if (!subscription) {
      const scope = Scope.forkUnsafe(rootScope, "sequential");
      const driver = Atom.make((get) => {
        get.subscribe(
          terminalAtoms.metadata({ environmentId, input: null }),
          (result) => handleMetadata(environmentId, result),
          { immediate: true },
        );
      }).pipe(Atom.withLabel(`tui-live-terminal-metadata:${key}`));
      mountInScope(driver, scope);
      subscription = { scope, users: 0 };
      metadataSubscriptions.set(key, subscription);
    }
    subscription.users += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      subscription.users -= 1;
      if (subscription.users === 0) {
        metadataSubscriptions.delete(key);
        closeScope(subscription.scope);
      }
    };
  };

  const disposeRecord = (record: LiveTabRecord) => {
    if (record.disposed) return;
    record.disposed = true;
    records.delete(record.id);
    closeScope(record.scope);
  };

  const inputChunks = (record: LiveTabRecord, data: string) => {
    const chunks = chunkTerminalWrite(data);
    const bracketed = chunks.length > 1 && data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~");
    return chunks.map((chunk, index) => {
      const phase: TerminalWriteInput["bracketedPaste"] = terminalWritePhase(index, chunks.length);
      const input: TerminalWriteInput = {
        threadId: record.target.threadId,
        terminalId: record.id,
        data: chunk,
      };
      if (phase === undefined) return input;
      return bracketed ? { ...input, bracketedPaste: phase } : { ...input, plainWrite: phase };
    });
  };

  /** Writes `data` after what is already queued for the tab; true when every chunk was accepted. */
  const queueInput = (record: LiveTabRecord, data: string): Promise<boolean> => {
    const epoch = record.epoch;
    const chunks = inputChunks(record, data);
    let written = chunks.length > 0;
    const send = async () => {
      for (const input of chunks) {
        if (!(await executeCommand(record, terminalAtoms.write, input, "write", epoch))) {
          written = false;
          return;
        }
      }
    };
    record.writeQueue = record.writeQueue.then(send, send);
    return record.writeQueue.then(() => written);
  };

  const controller: LiveTerminalController = {
    kind: "live",
    state,
    stateAtom,

    setDrawerOpen(open, cols = options.defaultCols ?? 80, rows = options.defaultRows ?? 24) {
      const width = clampGrid(cols, 80);
      const height = clampGrid(rows, 24);
      if (state.open === open && (!open || state.tabs.length > 0)) return;
      // With no active thread or project there is nothing to attach a terminal to: keep the drawer
      // open and empty instead of throwing, and stay quiet on repeat calls so frames never loop.
      const noTarget = open && state.tabs.length === 0 && resolveTarget() === null;
      if (noTarget && state.open) return;
      state.open = open;
      if (open && state.tabs.length === 0 && !noTarget) {
        this.createTab(width, height);
        return;
      }
      emitState();
    },

    setDrawerHeight(rows) {
      const height = clampGrid(rows, state.heightRows);
      if (state.heightRows === height) return;
      state.heightRows = height;
      emitState();
    },

    createTab(cols = options.defaultCols ?? 80, rows = options.defaultRows ?? 24, createOptions = {}) {
      const target = createOptions.target ?? resolveTarget();
      if (target === null) {
        throw new Error("Cannot create a live terminal without an active T3 thread");
      }
      const existing = state.tabs.map((tab) => tab.id);
      const terminalId = createOptions.terminalId ??
        options.allocateTerminalId?.(existing) ??
        T3Shared.TerminalLabels.nextTerminalId(existing, randomUUID());
      const width = clampGrid(cols, 80);
      const height = clampGrid(rows, 24);
      const emulatorOptions: CreateTerminalEmulatorOptions = {
        cols: width,
        rows: height,
        scrollbackLines: options.scrollbackLines ?? 1_000,
        ...(options.preferNative === undefined ? {} : { preferNative: options.preferNative }),
        ...(options.nativeLibraryPath === undefined ? {} : { nativeLibraryPath: options.nativeLibraryPath }),
      };
      const emulator = createTerminalEmulator(emulatorOptions);
      const scope = Scope.forkUnsafe(rootScope, "sequential");
      const readOnly = !canOperateNow();
      const record: LiveTabRecord = {
        id: terminalId,
        target,
        customTitle: createOptions.title,
        emulator,
        scope,
        readOnly,
        cols: width,
        rows: height,
        epoch: 0,
        outputCursor: T3State.TerminalState.INITIAL_TERMINAL_OUTPUT_CURSOR,
        lifecycle: { ...T3State.TerminalState.INITIAL_TERMINAL_LIFECYCLE },
        outputScope: undefined,
        outputMode: undefined,
        writeQueue: Promise.resolve(),
        metadata: null,
        streamStatus: null,
        bufferError: null,
        streamError: null,
        metadataError: null,
        commandError: null,
        openFailed: false,
        opened: false,
        opening: Promise.resolve(false),
        resizeDeferred: false,
        pendingStart: !readOnly,
        canRestart: false,
        outputVersion: 0,
        lastBuffer: null,
        lastResizeKey: null,
        disposed: false,
      };
      records.set(terminalId, record);
      const releaseMetadata = acquireMetadata(target.environmentId);
      addScopeFinalizer(scope, releaseMetadata);
      addScopeFinalizer(scope, () => closeOutputScope(record));
      addScopeFinalizer(scope, () => emulator.dispose());

      const tab: TerminalTabState = {
        id: terminalId,
        title: createOptions.title ?? T3Shared.TerminalLabels.getTerminalLabel(terminalId),
        emulator,
        mode: readOnly ? "observe" : "attached",
        status: "starting",
        error: null,
        canRestart: false,
        hasRunningSubprocess: false,
        pid: null,
        outputVersion: 0,
      };
      state.error = null;
      state.tabs = [...state.tabs, tab];
      state.activeTabId = terminalId;
      emitState();
      syncRecord(record);
      record.opening = openRecord(record);
      return tab;
    },

    closeTab(tabId) {
      const record = records.get(tabId);
      if (!record) return;
      const index = state.tabs.findIndex((tab) => tab.id === tabId);
      state.error = null;
      if (!record.readOnly && canOperateNow()) {
        const input: TerminalCloseInput = {
          threadId: record.target.threadId,
          terminalId: record.id,
          deleteHistory: true,
        };
        void T3State.RuntimeState.runAtomCommand(registry, terminalAtoms.close, {
          environmentId: record.target.environmentId,
          input,
        }, { reportFailure: false }).then(
          (result) => {
            if (disposed) return;
            if (result._tag !== "Failure" || T3State.RuntimeState.isAtomCommandInterrupted(result)) return;
            state.error = `close failed: ${errorMessage(T3State.RuntimeState.squashAtomCommandFailure(result))}`;
            emitState();
          },
          (defect) => {
            if (disposed) return;
            state.error = `close failed: ${errorMessage(defect)}`;
            emitState();
          },
        );
      }
      disposeRecord(record);
      state.tabs = state.tabs.filter((tab) => tab.id !== tabId);
      if (state.activeTabId === tabId) {
        state.activeTabId = state.tabs[Math.min(Math.max(index, 0), state.tabs.length - 1)]?.id ?? "";
      }
      emitState();
    },

    selectTab(tabId) {
      if (!records.has(tabId)) return;
      state.activeTabId = tabId;
      emitState();
    },

    clearTab(tabId) {
      const record = records.get(tabId);
      if (!record || record.readOnly || !canOperateNow()) return;
      void runCommand(record, terminalAtoms.clear, {
        threadId: record.target.threadId,
        terminalId: record.id,
      }, "clear", () => {
        record.emulator.write(RESET_EMULATOR);
      });
    },

    inputTab(tabId, data) {
      const record = records.get(tabId);
      if (!record || record.readOnly || !canOperateNow() || data.length === 0) return;
      void queueInput(record, data);
    },

    async runScript({ target, terminalId, cols, rows, data }) {
      if (!canOperateNow()) return { ok: false, message: "This connection cannot run terminal commands." };
      const reused = terminalId === null ? undefined : records.get(terminalId);
      let record: LiveTabRecord;
      let opened: Promise<boolean>;
      if (reused !== undefined && !reused.readOnly) {
        // The idle tab is opened again with the action's location, without a size: it already has one.
        record = reused;
        record.target = target;
        state.activeTabId = record.id;
        emitState();
        const input: TerminalOpenInput = {
          threadId: target.threadId,
          terminalId: record.id,
          cwd: target.cwd,
          ...(target.worktreePath !== undefined ? { worktreePath: target.worktreePath } : {}),
          ...(target.env !== undefined ? { env: target.env } : {}),
          ...(target.stopOnSettle !== undefined ? { stopOnSettle: target.stopOnSettle } : {}),
        };
        opened = runCommand(record, terminalAtoms.open, input, "open", () => {
          record.opened = true;
        });
      } else {
        const tab = controller.createTab(cols, rows, { target, ...(terminalId === null ? {} : { terminalId }) });
        record = records.get(tab.id)!;
        opened = record.opening;
      }
      if (!(await opened)) {
        return { ok: false, message: record.commandError?.message ?? record.streamError ?? "open failed" };
      }
      if (!(await queueInput(record, data))) {
        return { ok: false, message: record.commandError?.message ?? "write failed" };
      }
      return { ok: true };
    },

    keyInputTab(tabId, key) {
      const sequence = encodeKeyToVt(key);
      if (sequence === null) return false;
      if (sequence.length > 0) this.inputTab(tabId, sequence);
      return true;
    },

    resizeTab(tabId, cols, rows) {
      const record = records.get(tabId);
      if (!record) return;
      const width = clampGrid(cols, record.cols);
      const height = clampGrid(rows, record.rows);
      const key = `${width}x${height}`;
      const firstReport = record.lastResizeKey === null;
      record.cols = width;
      record.rows = height;
      if (record.emulator.cols !== width || record.emulator.rows !== height) {
        record.emulator.resize(width, height);
      }
      if (!firstReport && record.lastResizeKey === key) return;
      record.lastResizeKey = key;
      emitState();
      if (record.readOnly || !canOperateNow()) return;
      if (!record.opened) {
        record.resizeDeferred = true;
        return;
      }
      void runCommand(record, terminalAtoms.resize, {
        threadId: record.target.threadId,
        terminalId: record.id,
        cols: width,
        rows: height,
      }, "resize");
    },

    restartTab(tabId) {
      const record = records.get(tabId);
      if (!record || record.readOnly || !canOperateNow() || !record.canRestart) return;
      record.epoch += 1;
      record.lifecycle = { ...T3State.TerminalState.INITIAL_TERMINAL_LIFECYCLE };
      record.outputCursor = T3State.TerminalState.INITIAL_TERMINAL_OUTPUT_CURSOR;
      closeOutputScope(record);
      record.streamStatus = null;
      record.bufferError = null;
      record.streamError = null;
      record.openFailed = false;
      record.opened = false;
      record.resizeDeferred = false;
      record.pendingStart = true;
      record.canRestart = false;
      record.emulator.write(RESET_EMULATOR);
      record.outputVersion += 1;
      syncRecord(record);
      record.opening = openRecord(record);
    },

    extractTerminalSelectionContext(tabId) {
      return selectionFromTab(state.tabs.find((tab) => tab.id === tabId));
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      closeScope(rootScope);
      records.clear();
      state.tabs = [];
      state.activeTabId = "";
      emitState();
    },
  };

  return controller;
}

export interface CreateOfflineTerminalControllerOptions {
  readonly defaultCols?: number;
  readonly defaultRows?: number;
  readonly scrollbackLines?: number;
  readonly preferNative?: boolean;
  readonly nativeLibraryPath?: string;
  readonly onRedraw?: () => void;
}

export function createOfflineTerminalController(
  options: CreateOfflineTerminalControllerOptions = {},
): LiveTerminalController {
  const registry = AtomRegistry.make();
  const state: TerminalDrawerState = {
    tabs: [],
    activeTabId: "",
    open: false,
    heightRows: 8,
    error: null,
  };
  const stateAtom = Atom.make(snapshotDrawerState(state)).pipe(Atom.keepAlive, Atom.withLabel("tui-offline-terminal-drawer"));
  const emulators = new Map<string, TerminalEmulator>();
  let nextTerminal = 1;
  let disposed = false;
  let redrawQueued = false;
  const requestRedraw = () => {
    if (options.onRedraw === undefined || redrawQueued) return;
    redrawQueued = true;
    queueMicrotask(() => {
      redrawQueued = false;
      if (!disposed) options.onRedraw?.();
    });
  };
  const emit = () => {
    if (disposed) return;
    registry.set(stateAtom, snapshotDrawerState(state));
    requestRedraw();
  };

  return {
    kind: "offline",
    state,
    stateAtom,
    setDrawerOpen(open, cols = options.defaultCols ?? 80, rows = options.defaultRows ?? 24) {
      const width = clampGrid(cols, 80);
      const height = clampGrid(rows, 24);
      if (state.open === open && (!open || state.tabs.length > 0)) return;
      state.open = open;
      if (open && state.tabs.length === 0) this.createTab(width, height);
      else emit();
    },
    setDrawerHeight(rows) {
      const height = clampGrid(rows, state.heightRows);
      if (state.heightRows === height) return;
      state.heightRows = height;
      emit();
    },
    createTab(cols = options.defaultCols ?? 80, rows = options.defaultRows ?? 24, createOptions = {}) {
      const id = createOptions.terminalId ?? `term-${nextTerminal}-offline`;
      const number = nextTerminal;
      nextTerminal += 1;
      const emulator = createTerminalEmulator({
        cols: clampGrid(cols, 80),
        rows: clampGrid(rows, 24),
        scrollbackLines: options.scrollbackLines ?? 1_000,
        ...(options.preferNative === undefined ? {} : { preferNative: options.preferNative }),
        ...(options.nativeLibraryPath === undefined ? {} : { nativeLibraryPath: options.nativeLibraryPath }),
      });
      emulator.write("\x1b[2moffline (no server): terminal sessions are unavailable.\x1b[0m\r\n");
      const tab: TerminalTabState = {
        id,
        title: createOptions.title ?? `Terminal ${number} offline (no server)`,
        emulator,
        mode: "offline",
        status: "closed",
        error: null,
        canRestart: false,
        hasRunningSubprocess: false,
        pid: null,
        outputVersion: 0,
      };
      emulators.set(id, emulator);
      state.tabs = [...state.tabs, tab];
      state.activeTabId = id;
      emit();
      return tab;
    },
    closeTab(tabId) {
      const index = state.tabs.findIndex((tab) => tab.id === tabId);
      const emulator = emulators.get(tabId);
      if (!emulator) return;
      emulator.dispose();
      emulators.delete(tabId);
      state.tabs = state.tabs.filter((tab) => tab.id !== tabId);
      if (state.activeTabId === tabId) {
        state.activeTabId = state.tabs[Math.min(Math.max(index, 0), state.tabs.length - 1)]?.id ?? "";
      }
      emit();
    },
    selectTab(tabId) {
      if (!emulators.has(tabId)) return;
      state.activeTabId = tabId;
      emit();
    },
    clearTab(tabId) {
      const emulator = emulators.get(tabId);
      if (!emulator) return;
      emulator.write(RESET_EMULATOR);
      emulator.write("\x1b[2moffline (no server): terminal sessions are unavailable.\x1b[0m\r\n");
      emit();
    },
    inputTab() {
    },
    async runScript() {
      return { ok: false, message: "offline (no server): terminal sessions are unavailable." };
    },
    keyInputTab(tabId, key) {
      void tabId;
      return encodeKeyToVt(key) !== null;
    },
    resizeTab(tabId, cols, rows) {
      emulators.get(tabId)?.resize(clampGrid(cols, 80), clampGrid(rows, 24));
      emit();
    },
    restartTab() {
    },
    extractTerminalSelectionContext(tabId) {
      return selectionFromTab(state.tabs.find((tab) => tab.id === tabId));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const emulator of emulators.values()) emulator.dispose();
      emulators.clear();
      state.tabs = [];
      state.activeTabId = "";
      registry.dispose();
    },
  };
}
