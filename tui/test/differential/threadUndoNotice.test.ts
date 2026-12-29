/**
 * `state/threadUndoNotice.ts` against web's `hooks/showThreadUndoNotice.ts`: one script of undoable thread actions is
 * run through both, over the shared `threadUndo` claims, and the notice, the undo order, the commits, the expiry and the
 * shortcut claim must match step by step. The notice copy is checked against the web sources' own literals
 * (`showThreadUndoNotice.ts` `SUMMARY`/`UNDONE`, `SidebarThreadUndoNotice.tsx` `SHORT_SUMMARY`).
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";

import {
  THREAD_UNDO_NOTICE_MS,
  createThreadUndoNotices,
  threadUndoShortSummary,
  threadUndoSummary,
  threadUndoneSummary,
  type ThreadUndoAction,
  type ThreadUndoNoticeView,
} from "../../src/state/threadUndoNotice.ts";
import { importWebLogic, redirectWebImports, registerWebUiStubs } from "./webLogic.ts";

/** The web module under test, typed loosely: tsc must not pull the web app's sources into this workspace. */
type Web = {
  showThreadUndoNotice(options: unknown): void;
  undoLatestThreadAction(): boolean;
  releaseThreadUndoShortcut(): void;
  threadUndoClaimsShortcut(): boolean;
  useThreadUndoNotice: { getState(): { notice: { action: string; count: number } | null } };
};
let web: Web;
beforeAll(async () => {
  await importWebLogic("worktreeCleanup.ts");
  registerWebUiStubs();
  redirectWebImports((specifier) => (/components\/ui\/toast$/.test(specifier) ? path.join(import.meta.dir, "stubs", "toast.ts") : undefined));
  web = await importWebLogic<Web>("hooks/showThreadUndoNotice.ts");
});

const webSrc = path.resolve(import.meta.dir, "../../../t3/apps/web/src");
const success = async () => ({ _tag: "Success" as const, value: undefined });

interface Observation {
  readonly step: string;
  readonly notice: { readonly action: string; readonly count: number } | null;
  readonly claimed: boolean;
}

interface Driver {
  show(entry: { action: ThreadUndoAction; claim: ReturnType<typeof ThreadUndo.begin>; undo: () => Promise<any>; commit?: () => void }): void;
  undoLatest(): boolean;
  release(): void;
  notice(): { readonly action: string; readonly count: number } | null;
  claimed(): boolean;
  /** Runs the pending expiry timer; false when none is scheduled. */
  expire(): boolean;
  dispose(): void;
}

function webDriver(): Driver {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let pending: { fn: () => void; ms: number } | null = null;
  globalThis.setTimeout = ((fn: () => void, ms: number) => {
    pending = { fn, ms };
    return 1 as never;
  }) as never;
  globalThis.clearTimeout = (() => {
    pending = null;
  }) as never;
  return {
    show: (entry) => web.showThreadUndoNotice({ ...entry, failureTitle: "failed" } as never),
    undoLatest: () => web.undoLatestThreadAction(),
    release: () => web.releaseThreadUndoShortcut(),
    notice: () => {
      const notice = web.useThreadUndoNotice.getState().notice;
      return notice === null ? null : { action: notice.action, count: notice.count };
    },
    claimed: () => web.threadUndoClaimsShortcut(),
    expire: () => {
      const timer = pending;
      if (timer === null) return false;
      expect(timer.ms).toBe(THREAD_UNDO_NOTICE_MS);
      pending = null;
      timer.fn();
      return true;
    },
    dispose: () => {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    },
  };
}

function tuiDriver(): Driver {
  let view: ThreadUndoNoticeView | null = null;
  let pending: { fn: () => void; ms: number } | null = null;
  const notices = createThreadUndoNotices({
    publish: (next) => {
      view = next;
    },
    reportFailure: () => {},
    announce: () => {},
    setTimer: (fn, ms) => {
      pending = { fn, ms };
      return () => {
        pending = null;
      };
    },
  });
  return {
    show: (entry) => notices.show({ ...entry, failureTitle: "failed" }),
    undoLatest: () => notices.undoLatest(),
    release: () => notices.releaseShortcut(),
    notice: () => (view === null ? null : { action: view.action, count: view.count }),
    claimed: () => view?.claimsShortcut === true,
    expire: () => {
      const timer = pending;
      if (timer === null) return false;
      expect(timer.ms).toBe(THREAD_UNDO_NOTICE_MS);
      pending = null;
      timer.fn();
      return true;
    },
    dispose: () => notices.dispose(),
  };
}

/** One script, run over a driver; everything it can observe goes into the returned log. */
async function script(driver: Driver, name: string): Promise<{ observations: Observation[]; events: string[] }> {
  const observations: Observation[] = [];
  const events: string[] = [];
  const look = (step: string) => observations.push({ step, notice: driver.notice(), claimed: driver.claimed() });
  const entry = (action: ThreadUndoAction, kind: string, key: string) => {
    const claim = ThreadUndo.begin(kind, key);
    return {
      claim,
      entry: {
        action,
        claim,
        undo: async () => {
          events.push(`undo ${action} ${key}`);
          return { _tag: "Success" as const, value: undefined };
        },
        commit: () => events.push(`commit ${action} ${key}`),
      },
    };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  // Timers are faked by the drivers, so the real one needs the original function back for `settle`.
  const sleep = async () => { for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); };
  void settle;

  switch (name) {
    case "groups the latest action": {
      const a = entry("Settled", "settle", "k1");
      const b = entry("Settled", "settle", "k2");
      driver.show(a.entry);
      look("after first settle");
      driver.show(b.entry);
      look("after second settle");
      const c = entry("Snoozed", "snooze", "k3");
      driver.show(c.entry);
      look("after snooze");
      driver.undoLatest();
      await sleep();
      look("after undoing the snooze");
      driver.undoLatest();
      await sleep();
      look("after undoing both settles");
      events.push(`more: ${driver.undoLatest()}`);
      break;
    }
    case "a repeated undo restores once": {
      const a = entry("Archived", "archive", "k1");
      driver.show(a.entry);
      events.push(`first: ${driver.undoLatest()}`);
      events.push(`second: ${driver.undoLatest()}`);
      await sleep();
      look("after");
      break;
    }
    case "an invalidated claim drops its notice and commits": {
      const a = entry("Unpinned", "pin", "k1");
      driver.show(a.entry);
      look("shown");
      ThreadUndo.invalidate("pin", "k1");
      look("invalidated");
      break;
    }
    case "five seconds expire the notice": {
      const a = entry("Settled", "settle", "k1");
      driver.show(a.entry);
      look("shown");
      events.push(`expired: ${driver.expire()}`);
      look("expired");
      events.push(`expired again: ${driver.expire()}`);
      break;
    }
    case "a new notice claims the shortcut until another key": {
      const a = entry("Snoozed", "snooze", "k1");
      driver.show(a.entry);
      look("shown");
      driver.release();
      look("released");
      driver.release();
      look("released twice");
      break;
    }
    case "a claim that is no longer current shows nothing": {
      const a = entry("Settled", "settle", "k1");
      ThreadUndo.invalidate("settle", "k1");
      driver.show(a.entry);
      look("shown");
      break;
    }
    case "a refused undo stays in the notice": {
      const a = entry("Discarded", "discard", "k1");
      let refusals = 1;
      const undo = a.entry.undo;
      driver.show({
        ...a.entry,
        undo: async () => (refusals-- > 0 ? { _tag: "Refused" as const, message: "The draft has new content." } : undo()),
      });
      driver.undoLatest();
      await sleep();
      look("refused");
      events.push(`again: ${driver.undoLatest()}`);
      await sleep();
      look("restored");
      break;
    }
    default:
      throw new Error(name);
  }
  // A copy: web keeps its entries until a later claim change commits them, which is not part of this script.
  return { observations, events: [...events] };
}

const SCRIPTS = [
  "groups the latest action",
  "a repeated undo restores once",
  "an invalidated claim drops its notice and commits",
  "five seconds expire the notice",
  "a new notice claims the shortcut until another key",
  "a claim that is no longer current shows nothing",
  "a refused undo stays in the notice",
];

afterEach(() => {
  for (const kind of ["settle", "snooze", "pin", "archive", "discard"]) for (const key of ["k1", "k2", "k3"]) ThreadUndo.invalidate(kind, key);
});

describe("the notice state machine", () => {
  for (const name of SCRIPTS) {
    test(`${name}: the same notices, undo order, commits and shortcut claim as web`, async () => {
      const webDrive = webDriver();
      let expected: Awaited<ReturnType<typeof script>>;
      try {
        expected = await script(webDrive, name);
      } finally {
        webDrive.dispose();
      }
      for (const kind of ["settle", "snooze", "pin", "archive", "discard"]) for (const key of ["k1", "k2", "k3"]) ThreadUndo.invalidate(kind, key);
      const tui = tuiDriver();
      let actual: Awaited<ReturnType<typeof script>>;
      try {
        actual = await script(tui, name);
      } finally {
        tui.dispose();
      }
      expect(actual.observations).toEqual(expected.observations);
      expect(actual.events).toEqual(expected.events);
    });
  }
});

describe("the notice copy is web's", () => {
  const notice = readFileSync(path.join(webSrc, "hooks/showThreadUndoNotice.ts"), "utf8");
  const sidebar = readFileSync(path.join(webSrc, "components/sidebar/SidebarThreadUndoNotice.tsx"), "utf8");
  const actions: ThreadUndoAction[] = ["Settled", "Snoozed", "Unpinned", "Archived"];

  test("the lifetime is five seconds", () => {
    expect(notice).toContain("}, 5_000);");
    expect(THREAD_UNDO_NOTICE_MS).toBe(5_000);
  });

  test("each full summary, undone summary and short summary appears in web's source with the same words", () => {
    const undoneWord: Record<ThreadUndoAction, string> = { Settled: "settle", Snoozed: "snooze", Unpinned: "unpin", Archived: "archive", Discarded: "discard" };
    for (const action of actions) {
      expect(notice).toContain(`msg\`${action} \${plural(`);
      expect(notice).toContain(`msg\`Undid ${undoneWord[action]} of \${plural(`);
      expect(sidebar).toContain(`"=1": "${action},"`);
      expect(sidebar).toContain(`other: part\`${action} \${{ count }},\``);
      expect(threadUndoSummary(action, 1)).toBe(`${action} 1 thread`);
      expect(threadUndoSummary(action, 3)).toBe(`${action} 3 threads`);
      expect(threadUndoneSummary(action, 1)).toBe(`Undid ${undoneWord[action]} of 1 thread`);
      expect(threadUndoneSummary(action, 2)).toBe(`Undid ${undoneWord[action]} of 2 threads`);
      expect(threadUndoShortSummary(action, 1)).toBe(`${action},`);
      expect(threadUndoShortSummary(action, 2)).toBe(`${action} 2,`);
    }
    expect(notice).toContain("one: part`${{ count }} thread`");
    expect(notice).toContain("other: part`${{ count }} threads`");
  });
});
