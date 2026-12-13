/**
 * `LiveTerminalController.runScript` against web's `useChatTerminalActions.runProjectScript` (the part that reaches the server):
 * `terminal.open` with the action's cwd, worktree, environment, `stopOnSettle` and, for a new terminal, a 120x30 size; then
 * `terminal.write` of the command, only once the open was accepted; an idle terminal is reopened without a size.
 */
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { createLiveTerminalController, createOfflineTerminalController, type LiveTerminalAtoms } from "../../src/state/terminalProjection.ts";
import { EnvironmentId, ThreadId } from "../../src/t3-bridge/index.ts";

const environmentId = EnvironmentId.make("env-test");
const threadId = ThreadId.make("thread-test");

function harness() {
  const registry = AtomRegistry.make();
  const calls: Array<{ readonly name: string; readonly input: unknown }> = [];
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
  const idle = Atom.make<AsyncResult.AsyncResult<never, unknown>>(AsyncResult.initial(true));
  const atoms = {
    attach: () => idle,
    observe: () => idle,
    metadata: () => idle,
    open: command("open"),
    write: command("write"),
    resize: command("resize"),
    clear: command("clear"),
    close: command("close"),
  } as unknown as LiveTerminalAtoms;
  let allocated = 0;
  const controller = createLiveTerminalController({
    registry,
    terminalAtoms: atoms,
    target: { environmentId, threadId, cwd: "/repo" },
    allocateTerminalId: () => `term-${++allocated}`,
  });
  return { controller, calls, failures, named: (name: string) => calls.filter((call) => call.name === name).map((call) => call.input) };
}

const target = {
  environmentId,
  threadId,
  cwd: "/repo/wt",
  worktreePath: "/repo/wt",
  env: { T3CODE_PROJECT_ROOT: "/repo", T3CODE_WORKTREE_PATH: "/repo/wt" },
  stopOnSettle: false,
};
const data = " bun test\r";

describe("runScript", () => {
  test("a new terminal opens 120x30 with the action's location and environment, then the command is written", async () => {
    const { controller, calls, named } = harness();
    const result = await controller.runScript({ target, terminalId: null, cols: 120, rows: 30, data });
    expect(result).toEqual({ ok: true });
    expect(named("open")).toEqual([
      {
        threadId,
        terminalId: "term-1",
        cwd: "/repo/wt",
        worktreePath: "/repo/wt",
        env: { T3CODE_PROJECT_ROOT: "/repo", T3CODE_WORKTREE_PATH: "/repo/wt" },
        stopOnSettle: false,
        cols: 120,
        rows: 30,
      },
    ]);
    expect(named("write")).toEqual([{ threadId, terminalId: "term-1", data }]);
    expect(calls.map((call) => call.name)).toEqual(["open", "write"]);
    expect(controller.state.activeTabId).toBe("term-1");
    expect(controller.state.tabs.map((tab) => tab.id)).toEqual(["term-1"]);
    controller.dispose();
  });

  test("the tab is placed before the first await, so the drawer shows it at once", () => {
    const { controller } = harness();
    void controller.runScript({ target, terminalId: null, cols: 120, rows: 30, data });
    expect(controller.state.tabs.map((tab) => tab.id)).toEqual(["term-1"]);
    controller.dispose();
  });

  test("an idle terminal is opened again without a size, selected, and written to", async () => {
    const { controller, calls, named } = harness();
    controller.createTab(80, 24, { terminalId: "term-1" });
    controller.createTab(80, 24, { terminalId: "term-2" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    calls.length = 0;
    const result = await controller.runScript({ target: { ...target, stopOnSettle: true }, terminalId: "term-1", cols: 120, rows: 30, data });
    expect(result).toEqual({ ok: true });
    expect(named("open")).toEqual([
      {
        threadId,
        terminalId: "term-1",
        cwd: "/repo/wt",
        worktreePath: "/repo/wt",
        env: { T3CODE_PROJECT_ROOT: "/repo", T3CODE_WORKTREE_PATH: "/repo/wt" },
        stopOnSettle: true,
      },
    ]);
    expect(named("write")).toEqual([{ threadId, terminalId: "term-1", data }]);
    expect(controller.state.tabs.map((tab) => tab.id)).toEqual(["term-1", "term-2"]);
    expect(controller.state.activeTabId).toBe("term-1");
    controller.dispose();
  });

  test("a refused open reports the failure and writes nothing", async () => {
    const { controller, failures, named } = harness();
    failures.set("open", "no shell");
    const result = await controller.runScript({ target, terminalId: null, cols: 120, rows: 30, data });
    expect(result).toEqual({ ok: false, message: "open failed: no shell" });
    expect(named("write")).toEqual([]);
    controller.dispose();
  });

  test("a refused write reports the failure", async () => {
    const { controller, failures } = harness();
    failures.set("write", "pty closed");
    const result = await controller.runScript({ target, terminalId: null, cols: 120, rows: 30, data });
    expect(result).toEqual({ ok: false, message: "write failed: pty closed" });
    controller.dispose();
  });

  test("the offline controller cannot run an action", async () => {
    const controller = createOfflineTerminalController();
    const result = await controller.runScript({ target, terminalId: null, cols: 120, rows: 30, data });
    expect(result.ok).toBe(false);
    controller.dispose();
  });
});
