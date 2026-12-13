/**
 * A new thread draft (Ctrl+N) shows, and will send with, the model web's draft shows: the project's default, else
 * the first provider that is usable, never a made-up "default" model. Bug: `defaultModelSelectionFor` looked only at
 * `providers[0]`; when it listed no model the draft pinned `{instanceId:"default", model:"default"}`.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { createTestApp } from "tui";
import { Atom } from "effect/reactivity";

import { renderComposerControlsBar } from "../../src/composer/index.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const provider = (instanceId: string, patch: Record<string, unknown>) => ({
  instanceId, driver: instanceId, displayName: instanceId, enabled: true, installed: true, version: null,
  status: "ready", auth: { status: "authenticated" }, checkedAt: BASE, slashCommands: [], skills: [], models: [], ...patch,
});
const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function mountedWith(providers: readonly unknown[]) {
  live = isolatedLiveStore("t3-draft-model");
  const { store, services } = live;
  connectEnvironments(services, {
    "env-a": {
      environment: { label: "L", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "l" } },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          claudeAgent: { driver: "claudeAgent", enabled: false },
        },
      }, keybindings: [], issues: [], providers,
    },
  }, ["orchestration:operate"]);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  refreshProjection(store);
  return store;
}

function chipText(store: ReturnType<typeof mountedWith>): string {
  const app = createTestApp({
    columns: 100,
    rows: 3,
    view: (frame) => renderComposerControlsBar(frame, { x: 0, y: 0, columns: 100, rows: 1 }, store.getState(), store.actions),
  });
  return app.screen().join("\n");
}

describe("a new thread draft's model", () => {
  test("skips a first provider that lists no model: the draft is the first usable provider's default model", () => {
    const store = mountedWith([
      provider("claudeAgent", { enabled: false, installed: false, models: [] }),
      provider("codex", { models: [{ slug: "gpt-5", name: "GPT-5" }, { slug: "gpt-6", name: "GPT-6", isDefault: true }] }),
    ]);
    store.actions.createThread?.("p-a");
    expect(store.getState().activeDraft).not.toBeNull();
    expect(store.getState().composerControls).toMatchObject({ provider: "codex", model: "gpt-6" });
    expect(chipText(store)).toContain("GPT-6");
    expect(chipText(store)).not.toMatch(/default/i);
  });

  test("with no model anywhere the controls stay unset (no made-up 'default'), and the chip says so", () => {
    const store = mountedWith([provider("codex", { models: [] })]);
    store.actions.createThread?.("p-a");
    expect(store.getState().composerControls?.provider).toBeUndefined();
    expect(store.getState().composerControls?.model).toBeUndefined();
    expect(chipText(store)).toContain("No model");
    expect(chipText(store)).not.toMatch(/default/i);
  });

  test("a provider that is disabled is not the draft's model even when it is listed first", () => {
    const store = mountedWith([
      provider("claudeAgent", { enabled: false, models: [{ slug: "opus", name: "Opus" }] }),
      provider("codex", { models: [{ slug: "gpt-5", name: "GPT-5" }] }),
    ]);
    store.actions.createThread?.("p-a");
    expect(store.getState().composerControls).toMatchObject({ provider: "codex", model: "gpt-5" });
  });
});
