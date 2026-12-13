/**
 * Back and Forward through the real runtime (`createLiveTuiStore`): web's `AppSidebarLayout`
 * `registerNavigationHistoryCommands` (`navigation.back` / `navigation.forward`) and `SidebarChrome`'s Go back /
 * Go forward buttons (`useCanNavigateHistory`), over the places the router records.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { Key } from "tui";

import { Atom } from "effect/reactivity";

import { createKeybindingAwareGlobalHandler } from "../../src/platform/keybindings.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import type { ActiveDraftViewState } from "../../src/ui/types.ts";
import { connectEnvironments, isolatedLiveStore, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const shell = (id: string) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "plan",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [],
});
const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
};
const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [],
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

/** One settled change of the view is one history entry, recorded after the action's own updates. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function mounted(threadIds: readonly string[] = ["a", "b", "c"]) {
  live = isolatedLiveStore("t3-view-history");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config }, ["orchestration:operate"]);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make(threadIds.map(shell) as never));
  refreshProjection(store);
  return { store, services };
}

const draftView = (draftId: string): ActiveDraftViewState => ({
  draftId, projectId: "p-a", environmentId: "env-a", projectTitle: "repo", envMode: "local", branch: null, worktreePath: null,
});

const altKey = (text: string): Key => ({ name: "char", text, base: text, event: "press", ctrl: false, alt: true, shift: false, alone: true });

describe("navigation.back and navigation.forward (registerNavigationHistoryCommands)", () => {
  test("Back reopens the previous thread and Forward the one after, as the buttons' availability shows", async () => {
    const { store } = mounted();
    store.actions.selectThread("a");
    await settle();
    store.actions.selectThread("b");
    await settle();
    expect(store.getState().viewHistory).toEqual({ canGoBack: true, canGoForward: false });

    store.actions.navigateBack?.();
    await settle();
    expect(store.getState().activeThreadId).toBe("a");
    // The index the app opened on is the entry before thread a.
    expect(store.getState().viewHistory).toEqual({ canGoBack: true, canGoForward: true });

    store.actions.navigateForward?.();
    await settle();
    expect(store.getState().activeThreadId).toBe("b");
    expect(store.getState().viewHistory).toEqual({ canGoBack: true, canGoForward: false });
  });

  test("a project click between two thread clicks (clear, then select) is one visit, not an entry of its own", async () => {
    const { store } = mounted();
    store.actions.selectThread("a");
    await settle();
    store.actions.selectProject("p-a");
    store.actions.selectThread("b");
    await settle();
    store.actions.navigateBack?.();
    await settle();
    expect(store.getState().activeThreadId).toBe("a");
  });

  test("Settings is a place: Back leaves it for the thread behind, Forward returns", async () => {
    const { store } = mounted();
    store.actions.selectThread("a");
    await settle();
    store.actions.setModal({ kind: "settings" });
    await settle();
    store.actions.navigateBack?.();
    await settle();
    expect(store.getState().modal.kind).toBe("none");
    expect(store.getState().activeThreadId).toBe("a");
    store.actions.navigateForward?.();
    await settle();
    expect(store.getState().modal.kind).toBe("settings");
  });

  test("a workspace view is a place: Back returns to the threads view and its thread", async () => {
    const { store } = mounted();
    store.actions.selectThread("a");
    await settle();
    store.actions.setActiveView?.("pull-requests");
    await settle();
    expect(store.getState().viewHistory?.canGoBack).toBe(true);
    store.actions.navigateBack?.();
    await settle();
    expect(store.getState().activeView).toBe("threads");
    expect(store.getState().activeThreadId).toBe("a");
  });

  test("a draft is a place: Back reopens it as the view last showed it", async () => {
    const { store } = mounted();
    store.actions.setActiveDraft?.(draftView("d1"));
    await settle();
    store.actions.selectThread("a");
    await settle();
    store.actions.navigateBack?.();
    await settle();
    expect(store.getState().activeDraft).toEqual(draftView("d1"));
    expect(store.getState().activeThreadId).toBeNull();
  });

  test("a thread that no longer exists sends Back to the index, which opens a draft in the most recent project", async () => {
    const { store, services } = mounted();
    store.actions.selectThread("a");
    await settle();
    store.actions.selectThread("b");
    await settle();
    Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell("b")] as never));
    refreshProjection(store);
    await settle();
    store.actions.navigateBack?.();
    await settle();
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft?.projectId).toBe("p-a");
  });

  test("forgetDraft drops the draft's place and, when it is open, lands on the index", async () => {
    const { store } = mounted();
    store.actions.selectThread("a");
    await settle();
    store.actions.setActiveDraft?.(draftView("d1"));
    await settle();
    store.actions.forgetDraft?.("d1");
    await settle();
    expect(store.getState().activeDraft?.draftId).not.toBe("d1");
    expect(store.getState().activeDraft?.projectId).toBe("p-a");
    // Back from the fresh draft goes to thread a, never to the discarded d1.
    store.actions.navigateBack?.();
    await settle();
    expect(store.getState().activeThreadId).toBe("a");
  });

  test("alt+[ and alt+] run them through the keymap (the TUI's mod+[ and mod+])", async () => {
    const { store } = mounted();
    store.actions.selectThread("a");
    await settle();
    store.actions.selectThread("b");
    await settle();
    const handle = createKeybindingAwareGlobalHandler(() => store.getState(), () => store.actions, { platform: "MacIntel" });
    expect(handle(altKey("["))).toBe(true);
    await settle();
    expect(store.getState().activeThreadId).toBe("a");
    expect(handle(altKey("]"))).toBe(true);
    await settle();
    expect(store.getState().activeThreadId).toBe("b");
  });
});
