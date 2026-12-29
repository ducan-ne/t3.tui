/**
 * What opening the app does: `t3-tui <dir>` opens that folder (`useOpenLocalWorkspace`); otherwise the app goes to the index
 * (`routes/_chat.index.tsx` `IndexDraftLanding`) once a project is listed, or shows the hero while there is none. Which
 * project the index opens a draft in is the runtime's (`openIndex`, tested in projectActionsRuntime and threadActionsRuntime).
 */
import { describe, expect, test } from "bun:test";

import { parseTuiCliFlags, shouldOfferLocalServerOnboarding } from "../../src/app.ts";
import { runStartupLaunch } from "../../src/state/startupLaunch.ts";
import type { TuiAppState } from "../../src/ui/types.ts";

const project = (id: string, updatedAt: string, archivedAt: string | null = null) => ({
  environmentId: "env", id, title: id, workspaceRoot: `/work/${id}`, createdAt: "2026-01-01T00:00:00.000Z", updatedAt, archivedAt,
});

function fakeStore(initial: Partial<TuiAppState> = {}) {
  let state = { activeThreadId: null, activeDraft: null, modal: { kind: "none" }, projects: [], rawProjects: [], rawThreadShells: [], environments: [], ...initial } as unknown as TuiAppState;
  const listeners = new Set<() => void>();
  const calls: unknown[][] = [];
  return {
    calls,
    set(next: Partial<TuiAppState>) {
      state = { ...state, ...next } as TuiAppState;
      for (const listener of [...listeners]) listener();
    },
    store: {
      getState: () => state,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      actions: {
        async openLocalWorkspace(path: string) {
          calls.push(["openLocalWorkspace", path]);
          return { ok: true as const, projectId: "p" };
        },
        openIndex() {
          calls.push(["openIndex"]);
        },
        selectThread(threadId: string) {
          calls.push(["selectThread", threadId]);
        },
      },
    },
    listenerCount: () => listeners.size,
  };
}

const connected = { environmentId: "env", phase: "connected", serverConfig: {} } as never;

describe("t3-tui <dir> (parseTuiCliFlags)", () => {
  test("the first argument that is not a flag or a flag's value is the folder to open", () => {
    expect(parseTuiCliFlags(["/work/app"]).openDirectory).toBe("/work/app");
    expect(parseTuiCliFlags(["--url", "http://127.0.0.1:3773", "../app", "--offline"]).openDirectory).toBe("../app");
    expect(parseTuiCliFlags(["--token=abc", "--base-dir", "/tmp/x", "."]).openDirectory).toBe(".");
  });

  test("no folder when there is only flags", () => {
    expect(parseTuiCliFlags([]).openDirectory).toBeNull();
    expect(parseTuiCliFlags(["--url", "http://x", "--token", "t", "--probe-timeout-ms", "5"]).openDirectory).toBeNull();
  });

  test("local server onboarding is for ordinary local discovery only", () => {
    expect(shouldOfferLocalServerOnboarding({ offline: false, env: {} })).toBe(true);
    expect(shouldOfferLocalServerOnboarding({ offline: true, env: {} })).toBe(false);
    expect(shouldOfferLocalServerOnboarding({ offline: false, url: "http://remote.test", env: {} })).toBe(false);
    expect(shouldOfferLocalServerOnboarding({ offline: false, env: { T3_SERVER_URL: "http://remote.test" } })).toBe(false);
    expect(shouldOfferLocalServerOnboarding({ offline: false, env: { T3_ORIGIN: "http://remote.test" } })).toBe(false);
  });
});

describe("runStartupLaunch", () => {
  test("a folder is opened once the primary environment is connected, as an absolute path", async () => {
    const fake = fakeStore();
    runStartupLaunch(fake.store as never, { threadId: null, directory: "/work/app", cwd: "/home" });
    expect(fake.calls).toEqual([]);
    fake.set({ environments: [connected] });
    await Promise.resolve();
    expect(fake.calls).toEqual([["openLocalWorkspace", "/work/app"]]);
    fake.set({ projects: [] });
    expect(fake.calls).toHaveLength(1);
    expect(fake.listenerCount()).toBe(0);
  });

  test("a relative folder is resolved against the working directory", async () => {
    const fake = fakeStore({ environments: [connected] });
    runStartupLaunch(fake.store as never, { threadId: null, directory: "../app", cwd: "/work/tools" });
    await Promise.resolve();
    expect(fake.calls).toEqual([["openLocalWorkspace", "/work/app"]]);
  });

  test("without a folder, the app goes to the index once a project that is not archived is listed", () => {
    const fake = fakeStore({
      environments: [connected],
      rawProjects: [project("gone", "2026-12-12T00:00:00.000Z", "2026-12-12T01:00:00.000Z")] as never,
    });
    runStartupLaunch(fake.store as never, { threadId: null, directory: null, cwd: "/" });
    expect(fake.calls).toEqual([]);
    fake.set({ rawProjects: [project("gone", "2026-12-12T00:00:00.000Z", "2026-12-12T01:00:00.000Z"), project("new", "2026-12-01T00:00:00.000Z")] as never });
    expect(fake.calls).toEqual([["openIndex"]]);
  });

  test("it waits for a project to be listed, then goes to the index once", () => {
    const fake = fakeStore({ environments: [connected] });
    runStartupLaunch(fake.store as never, { threadId: null, directory: null, cwd: "/" });
    expect(fake.calls).toEqual([]);
    fake.set({ rawProjects: [project("a", "2026-01-01T00:00:00.000Z")] as never });
    fake.set({ rawProjects: [project("a", "2026-01-01T00:00:00.000Z"), project("b", "2026-12-01T00:00:00.000Z")] as never });
    expect(fake.calls).toEqual([["openIndex"]]);
    expect(fake.listenerCount()).toBe(0);
  });

  test("a user who already opened a thread, a draft or a dialog is left where they are", () => {
    for (const taken of [{ activeThreadId: "t1" }, { activeDraft: { draftId: "d" } }, { modal: { kind: "settings" } }]) {
      const fake = fakeStore({ environments: [connected], rawProjects: [project("a", "2026-01-01T00:00:00.000Z")] as never, ...(taken as object) });
      runStartupLaunch(fake.store as never, { threadId: null, directory: null, cwd: "/" });
      expect(fake.calls).toEqual([]);
      expect(fake.listenerCount()).toBe(0);
    }
  });
});

describe("t3-tui --thread <id> (a popped-out TUI)", () => {
  test("opens the thread once it is listed, and not the index", () => {
    expect(parseTuiCliFlags(["--thread", "t9"]).openThreadId).toBe("t9");
    expect(parseTuiCliFlags(["--thread", "t9"]).openDirectory).toBeNull();
    const fake = fakeStore();
    runStartupLaunch(fake.store, { threadId: "t9", directory: null, cwd: "/work" });
    fake.set({ rawProjects: [project("a", "2026-01-02T00:00:00.000Z")] as never });
    expect(fake.calls).toEqual([]);
    fake.set({ rawThreadShells: [{ id: "t9" }] as never });
    expect(fake.calls).toEqual([["selectThread", "t9"]]);
    expect(fake.listenerCount()).toBe(0);
  });
});
