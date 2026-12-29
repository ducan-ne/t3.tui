/**
 * Thread alerts (web `ThreadNotificationCoordinator`): what fires, when, and what reaches the terminal. The gate
 * cases are web's `ThreadNotificationCoordinator.logic.test.ts`.
 */
import { describe, expect, test } from "bun:test";

import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";

import {
  createTerminalAlerts,
  desktopNotificationSequence,
  resolveNotificationProtocol,
  sanitizeNotificationText,
  type TerminalAlerts,
} from "../../src/platform/terminalNotifications.ts";
import { createThreadNotificationGate, type ThreadNotificationObservation } from "../../src/state/threadNotificationGate.ts";
import {
  createThreadNotifications,
  THREAD_TOAST_MS,
  type ThreadNotificationSettings,
  type ThreadToast,
} from "../../src/state/threadNotifications.ts";

const AT = "2026-01-01T00:00:00.000Z";
const BEL = "\x07";
const DONE = "\x1b]9;Thread completed: Fix login\x1b\\";

function wireThread(id: string, overrides: Record<string, unknown> = {}) {
  const at = DateTime.makeUnsafe(AT);
  return {
    id, projectId: "p-a", title: "Fix login", providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null,
    activeProviderThreadId: null, latestRunId: null, activeRunId: null, status: "idle", pendingRuntimeRequest: null,
    hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [], goal: null,
    itemCount: 0, visibleItemCount: 0, pullRequests: [], issues: [], latestUserMessageAt: null,
    createdAt: at, updatedAt: at, archivedAt: null,
    settledOverride: null, settledAt: null, unsettledAt: null, snoozedUntil: null, snoozedAt: null, pinnedAt: null, deletedAt: null,
    ...overrides,
  };
}
const working = (id = "t1", run = 1) => wireThread(id, { status: "running", latestRunId: `run-${run}`, activeRunId: `run-${run}` });
const completed = (id = "t1", run = 1, overrides: Record<string, unknown> = {}) =>
  wireThread(id, {
    status: "completed",
    latestRunId: `run-${run}`,
    latestRunCompletedAt: DateTime.makeUnsafe(`2026-01-01T00:0${run}:00.000Z`),
    ...overrides,
  });
const failed = () => completed("t1", 1, { status: "failed" });
const asking = (kind: string, request = "req-1") => ({ ...working(), pendingRuntimeRequest: { id: request, kind, createdAt: DateTime.makeUnsafe(AT) } });

interface Harness {
  readonly written: string[];
  readonly toasts: Array<ThreadToast | null>;
  settings: ThreadNotificationSettings;
  focus: boolean | null;
  open: string | null;
  set(...threads: unknown[]): void;
  disconnect(): void;
  changed(): void;
  expire(): void;
  subagentAsks(threadId: string, request: "approval" | "user_input"): void;
  hide(threadId: string): void;
  dispose(): void;
}

function harness(initial: readonly unknown[] = [], settings: Partial<ThreadNotificationSettings> = {}): Harness {
  const registry = AtomRegistry.make();
  const shell = Atom.make<unknown>({ status: "synchronizing", snapshot: Option.none() });
  const requests = Atom.make(new Map());
  const delegated = Atom.make(new Set<string>());
  const hidden = Atom.make(new Set<string>());
  let listener = () => {};
  let timer: (() => void) | null = null;
  const live = (threads: readonly unknown[]) => registry.set(shell, { status: "live", snapshot: Option.some({ threads }) });
  const alerts: TerminalAlerts = {
    protocol: "osc9",
    focused: () => result.focus,
    write: (sequence) => result.written.push(sequence),
    dispose: () => {},
  };
  let stop = () => {};
  const result: Harness = {
    written: [],
    toasts: [],
    settings: {
      notificationMode: "notifications-and-sound",
      notificationsOnlyWhenNeeded: false,
      inAppNotificationsEnabled: true,
      ...settings,
    },
    focus: false,
    open: null,
    set: (...threads) => live(threads),
    disconnect: () => registry.set(shell, { status: "cached", snapshot: Option.some({ threads: [] }) }),
    changed: () => listener(),
    expire: () => timer?.(),
    subagentAsks: (threadId, request) => registry.set(requests, new Map([[threadId, request]])),
    hide: (threadId) => registry.set(hidden, new Set([`env-a\u0000${threadId}`])),
    dispose: () => stop(),
  };
  if (initial.length > 0) live(initial);
  const notifications = createThreadNotifications({
    registry,
    environmentIds: () => ["env-a" as never],
    shellStateAtom: (() => shell) as never,
    threads: {
      pendingSubagentRequestsAtom: () => requests,
      delegatedUnderParentAtom: delegated,
      hiddenThreadKeysAtom: hidden,
    } as never,
    settings: () => result.settings,
    inProjectScope: () => true,
    isOnScreen: (_environmentId, thread) => thread.id === result.open,
    subscribe: (next) => {
      listener = next;
      return () => {};
    },
    alerts,
    publish: (toast) => result.toasts.push(toast),
    setTimer: (run, ms) => {
      expect(ms).toBe(THREAD_TOAST_MS);
      timer = run;
      return () => {
        timer = null;
      };
    },
  });
  stop = () => notifications.dispose();
  return result;
}

describe("thread notifications", () => {
  test("a finished turn rings, notifies the desktop once, and shows nothing twice", () => {
    const h = harness([working()]);
    h.set(completed());
    expect(h.written).toEqual([BEL, DONE]);
    h.set(completed());
    h.changed();
    h.set(completed("t1", 1, { title: "Renamed" }));
    expect(h.written).toEqual([BEL, DONE]);
  });

  test("nothing fires at startup for threads already done, failed or waiting", () => {
    const h = harness([completed("t1"), { ...failed(), id: "t2" }, { ...asking("command_execution"), id: "t3" }]);
    h.changed();
    expect(h.written).toEqual([]);
    expect(h.toasts).toEqual([]);
  });

  test("a reconnect stays quiet for what was already done and alerts what finished while away", () => {
    const h = harness([working("t1"), working("t2")]);
    h.set(completed("t1"), working("t2"));
    h.written.length = 0;
    h.disconnect();
    h.set(completed("t1"), working("t2"));
    expect(h.written).toEqual([]);
    h.disconnect();
    h.set(completed("t1"), completed("t2"));
    expect(h.written).toEqual([BEL, DONE]);
  });

  test("approvals, questions and failures are titled as web titles them, once per request", () => {
    const h = harness([working()], { notificationMode: "notifications" });
    h.set(asking("command_execution"));
    h.set(asking("command_execution"));
    h.set(asking("user_input", "req-2"));
    h.set(failed());
    expect(h.written).toEqual([
      "\x1b]9;Approval needed: Fix login\x1b\\",
      "\x1b]9;Input needed: Fix login\x1b\\",
      "\x1b]9;Thread failed: Fix login\x1b\\",
    ]);
  });

  test("a subagent's request alerts through its parent", () => {
    const h = harness([working()], { notificationMode: "notifications" });
    h.subagentAsks("t1", "approval");
    expect(h.written).toEqual(["\x1b]9;Approval needed: Fix login\x1b\\"]);
  });

  test("snoozed and hidden threads stay quiet about a finished turn", () => {
    const snoozed = {
      snoozedAt: DateTime.makeUnsafe(AT),
      snoozedUntil: DateTime.makeUnsafe("2999-01-01T00:00:00.000Z"),
    };
    const h = harness([working()]);
    h.set(completed("t1", 1, snoozed));
    expect(h.written).toEqual([]);
    const other = harness([working()]);
    other.hide("t1");
    other.set(completed());
    expect(other.written).toEqual([]);
  });

  test("the open thread only rings the bell while the app is focused, or while focus is unknown", () => {
    for (const focus of [true, null]) {
      const h = harness([working()]);
      h.focus = focus;
      h.open = "t1";
      h.set(completed());
      expect(h.written).toEqual([BEL]);
      expect(h.toasts).toEqual([]);
    }
    const away = harness([working()]);
    away.open = "t1";
    away.set(completed());
    expect(away.written).toEqual([BEL, DONE]);
  });

  test("focused: a toast and the bell, no desktop notification; unfocused: no toast; unknown: both", () => {
    const run = (focus: boolean | null) => {
      const h = harness([working()]);
      h.focus = focus;
      h.set(completed());
      return [h.written, h.toasts.length];
    };
    expect(run(true)).toEqual([[BEL], 1]);
    expect(run(false)).toEqual([[BEL, DONE], 0]);
    expect(run(null)).toEqual([[BEL, DONE], 1]);
  });

  test("only when needed silences finished turns but not failures, approvals or questions", () => {
    const h = harness([working()], { notificationsOnlyWhenNeeded: true });
    h.focus = null;
    h.set(completed());
    expect(h.written).toEqual([]);
    // The toast has its own setting.
    expect(h.toasts.at(-1)).toMatchObject({ title: "Thread completed" });
    for (const next of [asking("command_execution"), asking("user_input", "req-2"), failed()]) {
      h.written.length = 0;
      h.set(next);
      expect(h.written).toHaveLength(2);
    }
  });

  test("off writes nothing, and sound and notifications write only their own bytes", () => {
    const run = (notificationMode: ThreadNotificationSettings["notificationMode"]) => {
      const h = harness([working()], { notificationMode });
      h.set(completed());
      h.set(asking("command_execution"));
      return h.written;
    };
    expect(run("off")).toEqual([]);
    expect(run("sound")).toEqual([BEL, BEL]);
    expect(run("notifications").join("")).not.toContain(`Fix login${BEL}`);
    expect(run("notifications")).toHaveLength(2);
  });

  test("turning alerts on starts from a silent baseline", () => {
    const h = harness([working()], { notificationMode: "off", inAppNotificationsEnabled: false });
    h.set(completed());
    h.settings = { ...h.settings, notificationMode: "sound" };
    h.changed();
    expect(h.written).toEqual([]);
    h.set(working("t1", 2));
    h.set(completed("t1", 2));
    expect(h.written).toEqual([BEL]);
  });

  test("the toast names the thread and closes after its lifetime, on opening it, or with alerts off", () => {
    const shown = () => {
      const h = harness([working()], { notificationMode: "off" });
      h.focus = true;
      h.set(completed());
      expect(h.toasts).toEqual([
        { environmentId: "env-a" as never, threadId: "t1" as never, title: "Thread completed", threadTitle: "Fix login", parentThreadId: null },
      ]);
      return h;
    };
    const expired = shown();
    expired.expire();
    expect(expired.toasts.at(-1)).toBeNull();
    const opened = shown();
    opened.open = "t1";
    opened.changed();
    expect(opened.toasts.at(-1)).toBeNull();
    const off = shown();
    off.settings = { ...off.settings, inAppNotificationsEnabled: false };
    off.changed();
    expect(off.toasts.at(-1)).toBeNull();
  });

  test("in-app notifications off shows no toast", () => {
    const h = harness([working()], { inAppNotificationsEnabled: false });
    h.focus = true;
    h.set(completed());
    expect(h.toasts).toEqual([]);
  });

  test("a hostile title cannot leave the escape sequence, and is cut", () => {
    const h = harness([working()], { notificationMode: "notifications" });
    h.focus = null;
    const title = `a\x1b]52;c;ZXZpbA==\x07b\x9c\x9b2J\x7f\n${"x".repeat(500)}`;
    h.set(completed("t1", 1, { title }));
    const [sequence] = h.written;
    expect(sequence!.slice(2, -2)).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
    expect(sequence!.length).toBeLessThan(240);
    expect(h.toasts.at(-1)!.threadTitle).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
  });
});

describe("terminal notifications", () => {
  test("the protocol follows the terminal, and tmux and screen get none", () => {
    expect(resolveNotificationProtocol({ TERM_PROGRAM: "iTerm.app" })).toBe("osc9");
    expect(resolveNotificationProtocol({ TERM_PROGRAM: "ghostty" })).toBe("osc9");
    expect(resolveNotificationProtocol({ TERM_PROGRAM: "WezTerm" })).toBe("osc9");
    expect(resolveNotificationProtocol({ WT_SESSION: "fake" })).toBe("osc9");
    expect(resolveNotificationProtocol({ TERM: "xterm-kitty", KITTY_WINDOW_ID: "1" })).toBe("osc99");
    expect(resolveNotificationProtocol({ TERM_PROGRAM: "ghostty", KITTY_WINDOW_ID: "1" })).toBe("osc9");
    expect(resolveNotificationProtocol({ TERM_PROGRAM: "Apple_Terminal", WT_SESSION: "fake" })).toBeNull();
    expect(resolveNotificationProtocol({ TERM: "xterm-256color" })).toBeNull();
    expect(resolveNotificationProtocol({ TERM_PROGRAM: "tmux", TMUX: "fake", KITTY_WINDOW_ID: "1" })).toBeNull();
    expect(resolveNotificationProtocol({ TERM: "screen-256color", WT_SESSION: "fake" })).toBeNull();
  });

  test("kitty takes OSC 99 with title and body, silent", () => {
    expect(desktopNotificationSequence("osc99", "Input needed", "Fix login", "env-a-t1:x")).toBe(
      "\x1b]99;i=env-a-t1-x:d=0:s=c2lsZW50;Input needed\x1b\\\x1b]99;i=env-a-t1-x:d=1:p=body;Fix login\x1b\\",
    );
  });

  test("the length cap does not split a surrogate pair", () => {
    expect(sanitizeNotificationText("😀😀😀", 2)).toBe("😀😀…");
  });

  test("focus reports on stdin set the focus, and nothing is written without a TTY", () => {
    let listener: ((chunk: string | Uint8Array) => void) | null = null;
    const input = {
      on: (_event: "data", next: (chunk: string | Uint8Array) => void) => {
        listener = next;
      },
      removeListener: () => {
        listener = null;
      },
    };
    const written: string[] = [];
    const make = (isTTY: boolean) =>
      createTerminalAlerts({ input, output: { isTTY, write: (data) => written.push(data) }, env: {} });
    const alerts = make(true);
    expect(alerts.focused()).toBeNull();
    listener!("\x1b[O");
    expect(alerts.focused()).toBe(false);
    listener!(new TextEncoder().encode("a\x1b[Ob\x1b[I"));
    expect(alerts.focused()).toBe(true);
    listener!("j");
    expect(alerts.focused()).toBe(true);
    alerts.write(BEL);
    alerts.dispose();
    expect(listener).toBeNull();
    make(false).write(BEL);
    expect(written).toEqual([BEL]);
  });
});

describe("thread notification gate (web logic tests)", () => {
  const idle: ThreadNotificationObservation = { attention: null, requestId: null, settled: false, completedAt: null, backgroundWake: false };
  const done = (at: number): ThreadNotificationObservation => ({ ...idle, settled: true, completedAt: at });
  const visible = { archived: false, quiet: false, snoozed: false };
  function gate() {
    const calls: string[] = [];
    const made = createThreadNotificationGate<string>((_key, kind) => calls.push(kind));
    let prior: ThreadNotificationObservation | undefined;
    return {
      calls,
      observe(next: ThreadNotificationObservation, options = visible) {
        made.observe("thread", prior, next, options);
        prior = next;
      },
    };
  }

  test("never notifies existing, archived or stopped completions", () => {
    const { calls, observe } = gate();
    observe(done(1));
    observe(idle);
    observe(done(2), { ...visible, quiet: true });
    observe(done(2));
    observe(idle);
    observe(done(3), { ...visible, archived: true });
    observe(done(3));
    expect(calls).toEqual([]);
    observe(idle);
    observe(done(4));
    expect(calls).toEqual(["completion"]);
  });

  test("notifies each attention once per stretch and then the completion", () => {
    const { calls, observe } = gate();
    const attention = { ...idle, attention: "run-1:approval:a", requestId: "a" };
    observe(idle);
    observe(attention);
    observe({ ...attention });
    observe({ ...attention, attention: "run-1:approval:b", requestId: "b" });
    observe(attention);
    observe(idle);
    observe(attention);
    observe(idle);
    observe(done(1));
    expect(calls).toEqual(["input", "input", "input", "completion"]);
  });
});
