/**
 * Settings › Archive through the real runtime (`createLiveTuiStore`) with fake atoms and commands, the way
 * liveProviderCatalogsAndHistory.test.ts drives it: the snapshot queries the page asks for, the view it
 * publishes, and the commands Unarchive and Delete run.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { createLiveTuiStore } from "../../src/state/runtime.ts";
import { DEFAULT_SERVER_SETTINGS, T3Connection } from "../../src/t3-bridge/index.ts";

function isolatedTempEnv(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const previousHome = process.env.T3_HOME;
  const previousConfig = process.env.T3_TUI_CONFIG_DIR;
  process.env.T3_HOME = join(root, "home");
  process.env.T3_TUI_CONFIG_DIR = join(root, "tui-config");
  return {
    home: process.env.T3_HOME,
    configDir: process.env.T3_TUI_CONFIG_DIR,
    cleanup() {
      if (previousHome === undefined) delete process.env.T3_HOME;
      else process.env.T3_HOME = previousHome;
      if (previousConfig === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previousConfig;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function wireThread(id: string, projectId: string, title: string) {
  const at = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
  return {
    id, projectId, title, providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null,
    activeProviderThreadId: null, latestRunId: null, status: "idle", pendingRuntimeRequest: null,
    hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [], goal: null,
    itemCount: 0, visibleItemCount: 0, pullRequests: [], issues: [], latestUserMessageAt: null,
    createdAt: at, updatedAt: at, archivedAt: at,
    settledOverride: null, settledAt: null, unsettledAt: null, snoozedUntil: null, snoozedAt: null, pinnedAt: null, deletedAt: null,
  };
}

const SNAPSHOTS: Record<string, unknown> = {
  "env-a": { projects: [{ id: "p1", title: "Alpha" }], threads: [wireThread("thread-a", "p1", "Fix flaky test")] },
  "env-b": { projects: [{ id: "q1", title: "Beta" }], threads: [wireThread("thread-b", "q1", "Remote chore")] },
};

function mountStore(env: ReturnType<typeof isolatedTempEnv>) {
  const store = createLiveTuiStore({
    argv: [],
    env: { T3_HOME: env.home, T3_TUI_CONFIG_DIR: env.configDir },
    configDir: env.configDir,
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
  });
  const services = store.liveServices!;
  const configFor = (label: string) => ({
    environment: { label, serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: label } },
    settings: DEFAULT_SERVER_SETTINGS,
    keybindings: [],
    issues: [],
    providers: [],
  });
  const configs: Record<string, ReturnType<typeof configFor>> = { "env-a": configFor("Laptop"), "env-b": configFor("Server") };
  Reflect.set(services.catalog, "catalogValueAtom", Atom.make({
    isReady: true,
    entries: new Map([["env-a", { enabled: true }], ["env-b", { enabled: true }]]),
  }));
  Reflect.set(services.catalog, "stateValueAtom", () => Atom.make({ ...T3Connection.AVAILABLE_CONNECTION_STATE, phase: "connected" }));
  Reflect.set(services.server, "configValueAtom", (environmentId: string) => Atom.make(configs[environmentId] ?? null));
  Reflect.set(services.session, "sessionStateAtom", () =>
    Atom.make(AsyncResult.success({ authenticated: true, permissions: ["orchestration:operate", "settings:write"] })));
  const snapshotRequests: unknown[] = [];
  const snapshotAtoms = new Map<string, Atom.Atom<unknown>>();
  Reflect.set(services.orchestration, "archivedShellSnapshot", (request: { readonly environmentId: string }) => {
    snapshotRequests.push(request);
    let atom = snapshotAtoms.get(request.environmentId);
    if (atom === undefined) {
      atom = Atom.make(AsyncResult.success(SNAPSHOTS[request.environmentId]));
      snapshotAtoms.set(request.environmentId, atom);
    }
    return atom;
  });
  const commandRequests: Array<readonly [string, unknown]> = [];
  for (const name of ["unarchive", "delete"]) {
    Reflect.set(services.commands, name, {
      run: (_registry: unknown, request: unknown) => {
        commandRequests.push([name, request]);
        return Effect.succeed({});
      },
    });
  }
  // Re-project so the environments above are the state's.
  store.actions.setModal({ kind: "none" });
  return { store, snapshotRequests, commandRequests };
}

describe("Settings › Archive in the runtime", () => {
  test("showing the page asks each scope environment for its archived snapshot with input {} and publishes the result", () => {
    const env = isolatedTempEnv("t3-archived-runtime");
    const { store, snapshotRequests } = mountStore(env);
    try {
      expect(snapshotRequests).toEqual([]);
      expect(store.getState().archivedThreads?.environmentKey).toBeNull();
      store.actions.openSettingsCategory?.("archived");
      expect(store.getState().settingsCategory).toBe("archived");
      expect(store.getState().modal.kind).toBe("settings");
      const requested = snapshotRequests.map((request) => request as { environmentId: string; input: unknown });
      expect(requested.map((request) => [request.environmentId, request.input])).toEqual([
        ["env-a", {}],
        ["env-b", {}],
      ]);
      const view = store.getState().archivedThreads;
      expect(view?.environmentKey).toBe("env-a\u001fenv-b");
      expect(view?.isLoading).toBe(false);
      expect(view?.error).toBeNull();
      expect(view?.snapshots.map((entry) => [String(entry.environmentId), entry.snapshot.threads.map((thread) => thread.title)])).toEqual([
        ["env-a", ["Fix flaky test"]],
        ["env-b", ["Remote chore"]],
      ]);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("the page re-keys when the scope changes and stops watching when Settings leaves the page or closes", () => {
    const env = isolatedTempEnv("t3-archived-runtime-scope");
    const { store } = mountStore(env);
    try {
      store.actions.openSettingsCategory?.("archived");
      store.actions.selectSettingsScope?.({ machine: "env-b" });
      expect(store.getState().archivedThreads?.environmentKey).toBe("env-b");
      expect(store.getState().archivedThreads?.snapshots.map((entry) => String(entry.environmentId))).toEqual(["env-b"]);
      store.actions.openSettingsCategory?.("general");
      expect(store.getState().archivedThreads?.environmentKey).toBeNull();
      store.actions.openSettingsCategory?.("archived");
      expect(store.getState().archivedThreads?.environmentKey).toBe("env-b");
      store.actions.setModal({ kind: "none" });
      expect(store.getState().archivedThreads?.environmentKey).toBeNull();
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("Unarchive runs commands.unarchive with web's request and reports nothing on success", async () => {
    const env = isolatedTempEnv("t3-archived-runtime-unarchive");
    const { store, commandRequests } = mountStore(env);
    try {
      store.actions.openSettingsCategory?.("archived");
      await store.actions.archivedThreads?.unarchive("env-b", "thread-b");
      expect(commandRequests).toEqual([["unarchive", { environmentId: "env-b", input: { threadId: "thread-b" } }]]);
      expect(store.getState().settingsNotice).toBeNull();
      expect(store.getState().archivedThreads?.pending).toEqual([]);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("Delete asks in the confirm dialog, which returns to Settings, and only then runs commands.delete", async () => {
    const env = isolatedTempEnv("t3-archived-runtime-delete");
    const { store, commandRequests } = mountStore(env);
    try {
      store.actions.openSettingsCategory?.("archived");
      const deleting = store.actions.archivedThreads?.delete("env-a", "thread-a", "Fix flaky test");
      const modal = store.getState().modal;
      if (modal.kind !== "confirm") throw new Error(`expected the confirm dialog, got ${modal.kind}`);
      expect(modal).toMatchObject({
        title: "Delete thread",
        message: 'Delete thread "Fix flaky test"?\nThis permanently clears conversation history for this thread.',
        confirmLabel: "Delete",
        destructive: true,
        returnTo: "settings",
      });
      expect(commandRequests).toEqual([]);
      expect(store.getState().archivedThreads?.pending).toEqual(["env-a:thread-a"]);
      store.actions.resolveConfirm?.(modal.confirmId, true);
      await deleting;
      expect(store.getState().modal.kind).toBe("settings");
      expect(commandRequests).toEqual([["delete", { environmentId: "env-a", input: { threadId: "thread-a" } }]]);
      expect(store.getState().archivedThreads?.environmentKey).toBe("env-a\u001fenv-b");
      expect(store.getState().archivedThreads?.pending).toEqual([]);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("a cancelled Delete confirm deletes nothing", async () => {
    const env = isolatedTempEnv("t3-archived-runtime-delete-cancel");
    const { store, commandRequests } = mountStore(env);
    try {
      store.actions.openSettingsCategory?.("archived");
      const deleting = store.actions.archivedThreads?.delete("env-a", "thread-a", "Fix flaky test");
      const modal = store.getState().modal;
      if (modal.kind !== "confirm") throw new Error("expected the confirm dialog");
      store.actions.resolveConfirm?.(modal.confirmId, false);
      await deleting;
      expect(commandRequests).toEqual([]);
      expect(store.getState().modal.kind).toBe("settings");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("a confirm replaced by another modal resolves false, and a stale answer is ignored", async () => {
    const env = isolatedTempEnv("t3-archived-runtime-confirm");
    const { store } = mountStore(env);
    try {
      const asking = store.actions.confirm?.({ title: "Sure?", message: "Really?", confirmLabel: "Yes", destructive: false });
      const modal = store.getState().modal;
      if (modal.kind !== "confirm") throw new Error("expected the confirm dialog");
      expect(modal.returnTo).toBeUndefined();
      store.actions.setModal({ kind: "command-palette" });
      expect(await asking).toBe(false);
      store.actions.resolveConfirm?.(modal.confirmId, true);
      expect(store.getState().modal.kind).toBe("command-palette");

      const second = store.actions.confirm?.({ title: "Again?", message: "Really?", confirmLabel: "Yes", destructive: false });
      const next = store.getState().modal;
      if (next.kind !== "confirm") throw new Error("expected the confirm dialog");
      store.actions.resolveConfirm?.(next.confirmId, true);
      expect(await second).toBe(true);
      expect(store.getState().modal.kind).toBe("none");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("openSettingsCategory opens Settings on the page it is given", () => {
    const env = isolatedTempEnv("t3-archived-runtime-category");
    const { store } = mountStore(env);
    try {
      store.actions.openSettingsCategory?.("tui");
      expect(store.getState().modal).toEqual({ kind: "settings" });
      expect(store.getState().settingsCategory).toBe("tui");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });
});
