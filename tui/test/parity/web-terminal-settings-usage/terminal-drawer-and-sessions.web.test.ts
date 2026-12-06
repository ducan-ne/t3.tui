/**
 * @ported-from t3/apps/web/src/state/terminalSessions.test.ts — partial (adapted session metadata/per-thread lifecycle cases; gaps: atom memoization snapshots and environment-scope attach keying)
 * @ported-from t3/apps/web/src/terminalUiStateStore.test.ts — partial (gaps: split panes/groups, durable layout persistence/migration, multi-client reconciliation, and four-pane caps)
 * @ported-from t3/apps/web/src/components/ThreadTerminalDrawer.test.ts — partial (adapted attach/snapshot synchronization cases; browser React viewport selection preservation is not portable)
 * @ported-from t3/apps/web/src/components/ThreadTerminalDrawer.browser.test.tsx — partial (gaps: split drag handles, context menus, DOM selection, browser drag focus, and long-running close confirmation)
 * @ported-from t3/apps/web/src/lib/terminalFocus.test.ts — partial (Ctrl+J close/focus behavior; gaps: panel-vs-drawer parked focus targets and navigation focus arbitration)
 * @ported-from t3/apps/web/src/lib/terminalCloseShortcut.test.ts — partial (gap: browser-window close-repeat suppression is not applicable to the TUI)
 * @ported-from t3/apps/web/src/lib/terminalCloseConfirm.test.ts — partial (gap: asynchronous close confirmation settings/hydration are not implemented by the TUI)
 */
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { Key } from "tui";
import {
  EnvironmentId,
  T3State,
  ThreadId,
  type TerminalAttachStreamEvent,
  type TerminalSessionSnapshot,
  type TerminalSummary,
} from "../../../src/t3-bridge/index.ts";
import {
  createLiveTerminalController,
  createOfflineTerminalController,
  type LiveTerminalAtoms,
} from "../../../src/state/terminalProjection.ts";
import type { TerminalEmulator } from "../../../src/terminal/types.ts";

const environmentId = EnvironmentId.make("env-test");
const threadId = ThreadId.make("thread-test");
const terminalId = "term-1";

function key(partial: Partial<Key> & Pick<Key, "name">): Key {
  return {
    text: "",
    base: partial.name,
    event: "press",
    ctrl: false,
    alt: false,
    shift: false,
    alone: true,
    ...partial,
  };
}

function plain(emulator: TerminalEmulator): string {
  return emulator.snapshot().lines.map((line) => line.map((span) => span.text).join("")).join("\n");
}

function snapshot(history: string, overrides: Partial<TerminalSessionSnapshot> = {}): TerminalSessionSnapshot {
  return {
    threadId,
    terminalId,
    cwd: "/repo",
    worktreePath: null,
    status: "running",
    pid: 4321,
    history,
    exitCode: null,
    exitSignal: null,
    label: "Terminal 1",
    updatedAt: "2026-01-01T00:00:00.000Z",
    cols: 80,
    rows: 24,
    ...overrides,
  };
}

function summary(overrides: Partial<TerminalSummary> = {}): TerminalSummary {
  return {
    threadId,
    terminalId,
    cwd: "/repo",
    worktreePath: null,
    status: "running",
    pid: 4321,
    exitCode: null,
    exitSignal: null,
    hasRunningSubprocess: false,
    label: "Terminal 1",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

type CommandCall = { readonly name: string; readonly input: unknown };

function harness(options: { readonly canOperate?: boolean } = {}) {
  const scheduled: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      scheduled.push(task);
      return () => {};
    },
  });
  const flushRegistry = () => {
    for (const task of scheduled.splice(0)) task();
  };
  const flushCommands = async () => {
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
  };
  const calls: CommandCall[] = [];
  const failures = new Map<string, string>();
  const command = <Input>(name: string) => ({
    label: `terminal.${name}`,
    run: (_registry: AtomRegistry.AtomRegistry, target: { readonly input: Input }) =>
      Effect.suspend(() => {
        calls.push({ name, input: target.input });
        const failure = failures.get(name);
        return failure === undefined ? Effect.void : Effect.fail(new Error(failure));
      }),
  });

  const attachSource = Atom.make<AsyncResult.AsyncResult<T3State.TerminalState.TerminalBufferState, unknown>>(
    AsyncResult.initial(true),
  );
  const observeSource = Atom.make<AsyncResult.AsyncResult<T3State.TerminalState.TerminalBufferState, unknown>>(
    AsyncResult.initial(true),
  );
  const metadataSource = Atom.make<AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>, unknown>>(
    AsyncResult.initial(true),
  );
  let attachUnsubscribes = 0;
  const subscribe = registry.subscribe.bind(registry);
  (registry as unknown as { subscribe: typeof registry.subscribe }).subscribe = ((
    atom: Parameters<typeof subscribe>[0],
    listener: Parameters<typeof subscribe>[1],
    options: Parameters<typeof subscribe>[2],
  ) => {
    const unsubscribe = subscribe(atom, listener, options);
    return () => {
      if (atom === attachSource) attachUnsubscribes += 1;
      unsubscribe();
    };
  }) as typeof registry.subscribe;
  const attachTargets: unknown[] = [];
  const observeTargets: unknown[] = [];
  const atoms: LiveTerminalAtoms = {
    attach: (target) => {
      attachTargets.push(target);
      return attachSource;
    },
    observe: (target) => {
      observeTargets.push(target);
      return observeSource;
    },
    metadata: () => metadataSource,
    open: command("open"),
    write: command("write"),
    resize: command("resize"),
    clear: command("clear"),
    close: command("close"),
  };
  const controller = createLiveTerminalController({
    registry,
    terminalAtoms: atoms,
    target: { environmentId, threadId, cwd: "/repo" },
    canOperate: options.canOperate ?? true,
  });

  let attachBuffer = T3State.TerminalState.nextTerminalAttachSeedState();
  const emitAttach = (event: TerminalAttachStreamEvent) => {
    attachBuffer = T3State.TerminalState.applyTerminalAttachStreamEvent(attachBuffer, event);
    registry.set(attachSource, AsyncResult.success(attachBuffer));
  };
  const emitSnapshot = (history: string, overrides: Partial<TerminalSessionSnapshot> = {}) =>
    emitAttach({ type: "snapshot", snapshot: snapshot(history, overrides) });
  const named = (name: string) => calls.filter((call) => call.name === name).map((call) => call.input);

  return {
    registry,
    controller,
    calls,
    failures,
    named,
    emitAttach,
    emitSnapshot,
    flushCommands,
    flushRegistry,
    attachTargets,
    observeTargets,
    metadataSource,
    observeSource,
    attachUnsubscribes: () => attachUnsubscribes,
  };
}

async function openAttached(scope: ReturnType<typeof harness>, cols = 80, rows = 24) {
  const tab = scope.controller.createTab(cols, rows, { terminalId });
  await scope.flushCommands();
  scope.emitSnapshot("prompt$ ");
  return tab;
}

describe("createLiveTerminalController", () => {
  test("opening a tab calls terminal.open with exact target and attaches", async () => {
    const scope = harness();
    scope.controller.createTab(80, 24, { terminalId });
    await scope.flushCommands();

    expect(scope.named("open")).toEqual([
      { threadId, terminalId, cwd: "/repo", cols: 80, rows: 24 },
    ]);
    expect(scope.attachTargets).toHaveLength(1);
    expect(scope.observeTargets).toHaveLength(0);
    scope.controller.dispose();
  });

  test("typing sends exact VT bytes without locally echoing before server output", async () => {
    const scope = harness();
    const tab = await openAttached(scope);
    const before = plain(tab.emulator);

    scope.controller.inputTab(tab.id, "a\r");
    expect(scope.controller.keyInputTab(tab.id, key({ name: "up" }))).toBe(true);
    await scope.flushCommands();

    expect(scope.named("write")).toEqual([
      { threadId, terminalId, data: "a\r" },
      { threadId, terminalId, data: "\x1b[A" },
    ]);
    expect(plain(tab.emulator)).toBe(before);

    scope.emitAttach({ type: "output", threadId, terminalId, data: "a\r\nserver$ " });
    expect(plain(tab.emulator)).toContain("server$");
    expect(plain(tab.emulator)).not.toBe(before);
    scope.controller.dispose();
  });

  test("server snapshots and incremental output frames update the emulator once", async () => {
    const scope = harness();
    const tab = await openAttached(scope);
    expect(plain(tab.emulator)).toContain("prompt$");

    scope.emitAttach({ type: "output", threadId, terminalId, data: "first\n" });
    scope.emitAttach({ type: "output", threadId, terminalId, data: "second\n" });
    const rendered = plain(tab.emulator);
    expect(rendered).toContain("first");
    expect(rendered).toContain("second");
    expect(rendered.indexOf("first")).toBeLessThan(rendered.indexOf("second"));
    scope.controller.dispose();
  });

  test("measured resize calls terminal.resize exactly once and resizes the emulator", async () => {
    const scope = harness();
    const tab = await openAttached(scope);

    scope.controller.resizeTab(tab.id, 101, 31);
    scope.controller.resizeTab(tab.id, 101, 31);
    await scope.flushCommands();

    expect(scope.named("resize")).toEqual([
      { threadId, terminalId, cols: 101, rows: 31 },
    ]);
    expect(tab.emulator.cols).toBe(101);
    expect(tab.emulator.rows).toBe(31);
    scope.controller.dispose();
  });

  test("closing a tab calls close and cancels the output subscription", async () => {
    const scope = harness();
    const tab = await openAttached(scope);

    scope.controller.closeTab(tab.id);
    await scope.flushCommands();
    scope.flushRegistry();

    expect(scope.named("close")).toEqual([{ threadId, terminalId, deleteHistory: true }]);
    expect(scope.controller.state.tabs).toEqual([]);
    expect(scope.attachUnsubscribes()).toBe(1);
    scope.controller.dispose();
  });

  test("exited shells expose restart and restart reopens the PTY", async () => {
    const scope = harness();
    const tab = await openAttached(scope);

    scope.emitAttach({ type: "exited", threadId, terminalId, exitCode: 0, exitSignal: null });
    let current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(current?.status).toBe("exited");
    expect(current?.canRestart).toBe(true);

    scope.controller.restartTab(tab.id);
    await scope.flushCommands();
    expect(scope.named("open")).toEqual([
      { threadId, terminalId, cwd: "/repo", cols: 80, rows: 24 },
      { threadId, terminalId, cwd: "/repo", cols: 80, rows: 24 },
    ]);

    scope.emitAttach({ type: "restarted", threadId, terminalId, snapshot: snapshot("fresh$ ") });
    current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(current?.status).toBe("running");
    expect(current?.canRestart).toBe(false);
    expect(plain(tab.emulator)).toContain("fresh$");
    scope.controller.dispose();
  });

  test("observe mode renders server output but blocks open, write, resize, clear, and close RPCs", async () => {
    const scope = harness({ canOperate: false });
    const tab = scope.controller.createTab(80, 24, { terminalId });
    await scope.flushCommands();

    expect(scope.observeTargets).toHaveLength(1);
    expect(scope.named("open")).toEqual([]);

    scope.controller.inputTab(tab.id, "echo nope\r");
    scope.controller.resizeTab(tab.id, 90, 20);
    scope.controller.clearTab(tab.id);
    scope.controller.closeTab(tab.id);
    await scope.flushCommands();

    expect(scope.named("write")).toEqual([]);
    expect(scope.named("resize")).toEqual([]);
    expect(scope.named("clear")).toEqual([]);
    expect(scope.named("close")).toEqual([]);
    scope.controller.dispose();
  });

  test("observe mode still consumes observe output frames", async () => {
    const scope = harness({ canOperate: false });
    const tab = scope.controller.createTab(80, 24, { terminalId });
    await scope.flushCommands();

    let observeBuffer = T3State.TerminalState.nextTerminalAttachSeedState();
    observeBuffer = T3State.TerminalState.applyTerminalAttachStreamEvent(observeBuffer, {
      type: "snapshot",
      snapshot: snapshot("readonly$ "),
    });
    scope.registry.set(scope.observeSource, AsyncResult.success(observeBuffer));

    expect(plain(tab.emulator)).toContain("readonly$");
    expect(scope.controller.state.tabs[0]?.mode).toBe("observe");
    scope.controller.dispose();
  });

  test("metadata drives tab title and running state; selection context exposes terminal text", async () => {
    const scope = harness();
    const tab = await openAttached(scope);
    scope.registry.set(scope.metadataSource, AsyncResult.success([
      summary({ label: "npm run dev", hasRunningSubprocess: true }),
    ]));

    const current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(current?.title).toBe("npm run dev");
    expect(current?.hasRunningSubprocess).toBe(true);

    const context = scope.controller.extractTerminalSelectionContext(tab.id);
    expect(context?.terminalId).toBe(terminalId);
    expect(context?.terminalLabel).toBe("npm run dev");
    expect(context?.text).toContain("prompt$");
    scope.controller.dispose();
  });


  test("clear calls terminal.clear and resets the emulator without touching output history cursor", async () => {
    const scope = harness();
    const tab = await openAttached(scope);
    expect(plain(tab.emulator)).toContain("prompt$");

    scope.controller.clearTab(tab.id);
    await scope.flushCommands();

    expect(scope.named("clear")).toEqual([{ threadId, terminalId }]);
    expect(plain(tab.emulator)).not.toContain("prompt$");

    scope.emitAttach({ type: "output", threadId, terminalId, data: "after-clear$ " });
    expect(plain(tab.emulator)).toContain("after-clear$");
    scope.controller.dispose();
  });

  test("a reattach snapshot resets instead of appending stale output", async () => {
    const scope = harness();
    const tab = await openAttached(scope);
    scope.emitAttach({ type: "output", threadId, terminalId, data: "stale output\n" });

    scope.emitSnapshot("reattached$ ");
    const rendered = plain(tab.emulator);
    expect(rendered).toContain("reattached$");
    expect(rendered).not.toContain("stale output");
    scope.controller.dispose();
  });

  test("an open RPC failure surfaces and leaves restart available for retry", async () => {
    const scope = harness();
    scope.failures.set("open", "pty spawn failed");
    const tab = scope.controller.createTab(80, 24, { terminalId });
    await scope.flushCommands();

    let current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(current?.status).toBe("error");
    expect(current?.error).toContain("open failed");
    expect(current?.error).toContain("pty spawn failed");
    expect(current?.canRestart).toBe(true);

    scope.failures.delete("open");
    scope.controller.restartTab(tab.id);
    await scope.flushCommands();
    scope.emitSnapshot("retried$ ");
    current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(scope.named("open")).toHaveLength(2);
    expect(current?.status).toBe("running");
    expect(current?.error).toBeNull();
    expect(plain(tab.emulator)).toContain("retried$");
    scope.controller.dispose();
  });

  test("oversized input is chunked with plain-write phase framing in order", async () => {
    const scope = harness();
    const tab = await openAttached(scope);
    const data = "x".repeat(65_536) + "y".repeat(20);

    scope.controller.inputTab(tab.id, data);
    await scope.flushCommands();

    const writes = scope.named("write") as ReadonlyArray<{
      readonly data: string;
      readonly plainWrite?: string;
    }>;
    expect(writes).toHaveLength(2);
    expect(writes[0]?.data).toHaveLength(65_536);
    expect(writes[0]?.plainWrite).toBe("start");
    expect(writes[1]?.data).toBe("y".repeat(20));
    expect(writes[1]?.plainWrite).toBe("end");
    scope.controller.dispose();
  });

  test("RPC failures surface on the tab error state instead of disappearing", async () => {
    const scope = harness();
    const tab = await openAttached(scope);
    scope.failures.set("write", "socket exploded");

    scope.controller.inputTab(tab.id, "x");
    await scope.flushCommands();

    const current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(current?.status).toBe("running");
    expect(current?.error).toContain("write failed");
    expect(current?.error).toContain("socket exploded");
    scope.controller.dispose();
  });

  test("offline controller is explicitly labeled and never echoes input", () => {
    const offline = createOfflineTerminalController({ preferNative: false });
    const tab = offline.createTab(40, 10);
    const before = plain(tab.emulator);

    expect(tab.title).toContain("offline (no server)");
    expect(tab.mode).toBe("offline");
    expect(before).toContain("offline (no server)");
    offline.inputTab(tab.id, "echo fake\r");
    expect(plain(tab.emulator)).toBe(before);
    offline.dispose();
  });
});

describe("web terminal session metadata scoping parity", () => {
  test("metadata for another thread does not cross-apply to a colliding terminal id", async () => {
    const scope = harness();
    const tab = await openAttached(scope);
    scope.registry.set(scope.metadataSource, AsyncResult.success([
      summary({ threadId: ThreadId.make("other-thread"), label: "other thread", hasRunningSubprocess: true }),
    ]));
    let current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(current?.title).not.toBe("other thread");

    scope.registry.set(scope.metadataSource, AsyncResult.success([
      summary({ label: "npm run dev", hasRunningSubprocess: true }),
    ]));
    current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(current).toMatchObject({ title: "npm run dev", hasRunningSubprocess: true });
    scope.controller.dispose();
  });

  test("offline multi-tab sessions activate the surviving neighbor and never echo input", () => {
    const offline = createOfflineTerminalController({ preferNative: false });
    const first = offline.createTab(40, 10);
    const second = offline.createTab(40, 10);
    const before = plain(second.emulator);
    offline.inputTab(second.id, "echo fake\r");
    expect(plain(second.emulator)).toBe(before);
    offline.closeTab(second.id);
    expect(offline.state.activeTabId).toBe(first.id);
    offline.dispose();
  });
});

describe("web terminal drawer Ctrl+J parity", () => {
  test("Ctrl+J closes the drawer while printable input remains terminal bytes", async () => {
    const { createTestApp } = await import("tui");
    const { TerminalDrawer } = await import("../../../src/terminal/drawer.ts");
    const { createAnsiFallbackTerminalEmulator } = await import("../../../src/terminal/ansiFallback.ts");
    const emulator = createAnsiFallbackTerminalEmulator({ cols: 30, rows: 5 });
    const state = { tabs: [{ id: "one", title: "one", emulator }], activeTabId: "one", open: true, heightRows: 7 };
    const calls: Array<readonly [string, ...unknown[]]> = [];
    const app = createTestApp({
      columns: 60,
      rows: 10,
      view: (frame) => TerminalDrawer.Root(frame, {
        state,
        actions: {
          onInput: (tabId, data) => calls.push(["input", tabId, data]),
          onResize: () => {},
          onCreateTab: () => {},
          onCloseTab: () => {},
          onSelectTab: () => {},
          onClear: () => {},
          onToggleDrawer: () => { calls.push(["toggle"]); state.open = false; },
          onRestart: () => {},
        },
      }),
    });
    app.press("ctrl+j");
    expect(calls).toContainEqual(["toggle"]);
    expect(state.open).toBe(false);
    app.type("abc");
    expect(calls.filter((call) => call[0] === "input").map((call) => call[2]).join("")).toContain("abc");
    emulator.dispose();
  });
});
