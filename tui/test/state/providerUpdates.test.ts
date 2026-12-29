/**
 * The provider update runs against fake deps that record each request: what web's `runProviderUpdate`,
 * `useCheckProviderUpdates`, `useProviderUpdates().updateAll` (components/ProviderUpdatesAction.tsx) and the
 * sidebar pill (SidebarProviderUpdatePill.tsx) send and show.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import type { AuthSessionState, EnvironmentId, ServerProvider } from "../../src/t3-bridge/index.ts";
import {
  createProviderUpdates,
  updatingKey,
  type ProviderUpdatesDependencies,
  type ProviderUpdatesView,
} from "../../src/state/providerUpdates.ts";
import type { SettingsNotice } from "../../src/state/settingsWrites.ts";

const ENV = "env-1" as EnvironmentId;
const OTHER = "env-2" as EnvironmentId;

const session = (scopes: readonly string[]) =>
  AsyncResult.success({ authenticated: true, scopes, role: "client" } as unknown as AuthSessionState);

const advisory = (overrides: Record<string, unknown> = {}) => ({
  status: "behind_latest",
  currentVersion: "1.0.0",
  latestVersion: "1.2.0",
  updateCommand: "npm i -g tool",
  canUpdate: true,
  checkedAt: "2026-12-01T10:00:00.000Z",
  message: null,
  ...overrides,
});

const provider = (overrides: Record<string, unknown> = {}): ServerProvider =>
  ({
    instanceId: "codex",
    driver: "codex",
    enabled: true,
    installed: true,
    status: "ready",
    availability: "available",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T10:00:00.000Z",
    models: [],
    version: "1.0.0",
    versionAdvisory: advisory(),
    ...overrides,
  }) as unknown as ServerProvider;

const finishedState = (status: string, message: string | null = null) => ({
  status,
  startedAt: "2026-12-01T10:00:00.000Z",
  finishedAt: "2026-12-01T10:05:00.000Z",
  message,
  output: null,
});

interface Fixture {
  readonly requests: { readonly method: string; readonly request: unknown }[];
  readonly notices: SettingsNotice[];
  readonly views: ProviderUpdatesView[];
  readonly copies: [string, string][];
  readonly timers: { run: () => void; ms: number; cancelled: boolean }[];
  providers: Record<string, readonly ServerProvider[]>;
  primary: readonly ServerProvider[];
  updateResult: (request: { environmentId: EnvironmentId; input: { instanceId?: string } }) => Promise<unknown>;
  refreshResult: (request: { environmentId: EnvironmentId }) => Promise<unknown>;
  scopes: Record<string, readonly string[]>;
  environments: { environmentId: EnvironmentId; label: string; connected: boolean }[];
}

function fixture(overrides: Partial<Fixture> = {}) {
  const f: Fixture = {
    requests: [],
    notices: [],
    views: [],
    copies: [],
    timers: [],
    providers: { [ENV]: [provider()] },
    primary: [],
    updateResult: async ({ input }) => ({
      _tag: "Success",
      value: { providers: [provider({ instanceId: input.instanceId, updateState: finishedState("succeeded") })] },
    }),
    refreshResult: async () => ({ _tag: "Success", value: undefined }),
    scopes: { [ENV]: ["providers:manage"], [OTHER]: ["providers:manage"] },
    environments: [{ environmentId: ENV, label: "Laptop", connected: true }],
    ...overrides,
  };
  const deps: ProviderUpdatesDependencies = {
    updateProvider: async (request) => {
      f.requests.push({ method: "server.updateProvider", request });
      return (await f.updateResult(request as never)) as never;
    },
    refreshProviders: async (request) => {
      f.requests.push({ method: "server.refreshProviders", request });
      return (await f.refreshResult(request)) as never;
    },
    environments: () => f.environments,
    readProviders: (environmentId) => f.providers[environmentId] ?? [],
    primaryProviders: () => f.primary,
    readSessionState: (environmentId) => session(f.scopes[environmentId] ?? []),
    notify: (notice) => f.notices.push(notice),
    copy: (text, label) => f.copies.push([text, label]),
    publish: (view) => f.views.push(view),
    schedule: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      f.timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  return { f, updates: createProviderUpdates(deps) };
}

describe("runProviderUpdate (ProviderSettingsPanel.tsx)", () => {
  test("sends the provider, the instance and, for Install recommended, the target version", async () => {
    const { f, updates } = fixture();
    await updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex" } as never);
    await updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex_work" } as never, "1.1.0");
    expect(f.requests).toEqual([
      { method: "server.updateProvider", request: { environmentId: ENV, input: { provider: "codex", instanceId: "codex" } } },
      {
        method: "server.updateProvider",
        request: { environmentId: ENV, input: { provider: "codex", instanceId: "codex_work", targetVersion: "1.1.0" } },
      },
    ]);
  });

  test("sends nothing without providers:manage", async () => {
    const { f, updates } = fixture({ scopes: { [ENV]: ["settings:write"] } });
    await updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex" } as never);
    expect(f.requests).toEqual([]);
    expect(f.views).toEqual([]);
  });

  test("one run per instance at a time, shown as updating until it settles", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { f, updates } = fixture({ updateResult: () => new Promise((resolve) => (finish = resolve)) });
    const first = updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex" } as never);
    const second = updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex" } as never);
    await second;
    expect(f.requests).toHaveLength(1);
    expect(f.views.at(-1)?.updating).toEqual([updatingKey(ENV, "codex")]);
    finish({ _tag: "Success", value: { providers: [] } });
    await first;
    expect(f.views.at(-1)?.updating).toEqual([]);
    f.updateResult = async () => ({ _tag: "Success", value: { providers: [] } });
    await updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex" } as never);
    expect(f.requests).toHaveLength(2);
  });

  test("a failed command is reported under the provider's name; an interruption is not", async () => {
    const failing = fixture({ updateResult: async () => ({ _tag: "Failure", cause: Cause.fail(new Error("spawn npm ENOENT")) }) });
    await failing.updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex" } as never);
    expect(failing.f.notices).toEqual([{ level: "error", title: "Could not update Codex", description: "spawn npm ENOENT" }]);

    // A server `Effect.die("text")` reads as an Error; anything else that is not an Error has no text to show.
    const text = fixture({ updateResult: async () => ({ _tag: "Failure", cause: Cause.fail("boom") }) });
    await text.updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex" } as never);
    expect(text.f.notices).toEqual([{ level: "error", title: "Could not update Codex", description: "boom" }]);

    const bare = fixture({ updateResult: async () => ({ _tag: "Failure", cause: Cause.fail({ code: 1 }) }) });
    await bare.updates.runProviderUpdate(ENV, { driver: "claudeAgent", instanceId: "claudeAgent" } as never);
    expect(bare.f.notices).toEqual([
      { level: "error", title: "Could not update Claude", description: "The provider update command could not be started." },
    ]);

    const interrupted = fixture({ updateResult: async () => ({ _tag: "Failure", cause: Cause.interrupt(), interrupted: true }) });
    await interrupted.updates.runProviderUpdate(ENV, { driver: "codex", instanceId: "codex" } as never);
    expect(interrupted.f.notices).toEqual([]);
  });

  test("copying the manual command says so", () => {
    const { f, updates } = fixture();
    updates.copyUpdateCommand("npm i -g tool", "Codex");
    expect(f.copies).toEqual([["npm i -g tool", "Codex update command"]]);
    expect(f.notices).toEqual([
      { level: "success", title: "Codex update command copied", description: "Run it in a terminal when you are ready to update." },
    ]);
  });
});

describe("check for updates (useCheckProviderUpdates)", () => {
  test("refreshes the model catalogs of every connected machine the session can manage", async () => {
    const { f, updates } = fixture({
      environments: [
        { environmentId: ENV, label: "Laptop", connected: true },
        { environmentId: OTHER, label: "Server", connected: true },
        { environmentId: "env-3" as EnvironmentId, label: "Offline", connected: false },
        { environmentId: "env-4" as EnvironmentId, label: "Limited", connected: true },
      ],
      scopes: { [ENV]: ["providers:manage"], [OTHER]: ["providers:manage"], "env-3": ["providers:manage"], "env-4": ["settings:write"] },
    });
    await updates.check();
    expect(f.requests).toEqual([
      { method: "server.refreshProviders", request: { environmentId: ENV, input: { refreshModels: true, omitProviders: false } } },
      { method: "server.refreshProviders", request: { environmentId: OTHER, input: { refreshModels: true, omitProviders: false } } },
    ]);
    expect(f.notices).toEqual([]);
  });

  test("lists each failed machine, and stays quiet when asked to", async () => {
    const refreshResult = async ({ environmentId }: { environmentId: EnvironmentId }) =>
      environmentId === OTHER
        ? { _tag: "Failure", cause: Cause.fail(new Error("Provider catalog unavailable")) }
        : { _tag: "Failure", cause: Cause.fail({ code: 1 }) };
    const environments = [
      { environmentId: ENV, label: "Laptop", connected: true },
      { environmentId: OTHER, label: "Server", connected: true },
    ];
    const loud = fixture({ refreshResult, environments });
    await loud.updates.check();
    expect(loud.f.notices).toEqual([
      { level: "error", title: "Could not check provider updates", description: "Laptop: Refresh failed.\nServer: Provider catalog unavailable" },
    ]);
    const quiet = fixture({ refreshResult, environments });
    await quiet.updates.check({ quiet: true });
    expect(quiet.f.notices).toEqual([]);
  });

  test("a repeat click while one runs shares it", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { f, updates } = fixture({ refreshResult: () => new Promise((resolve) => (finish = resolve)) });
    const first = updates.check();
    const second = updates.check();
    expect(second).toBe(first);
    expect(f.requests).toHaveLength(1);
    expect(f.views.at(-1)?.checking).toBe(true);
    finish({ _tag: "Success", value: undefined });
    await first;
    expect(f.views.at(-1)?.checking).toBe(false);
  });
});

describe("Update all (useProviderUpdates)", () => {
  test("updates every one-click instance on every manageable machine, one request each", async () => {
    const { f, updates } = fixture({
      environments: [
        { environmentId: ENV, label: "Laptop", connected: true },
        { environmentId: OTHER, label: "Server", connected: true },
      ],
      providers: {
        [ENV]: [provider(), provider({ instanceId: "claudeAgent", driver: "claudeAgent" })],
        [OTHER]: [provider({ versionAdvisory: advisory({ canUpdate: false }) })],
      },
    });
    expect(updates.machines().map((machine) => [machine.label, machine.candidates.map((candidate) => String(candidate.instanceId))])).toEqual<unknown>([
      ["Laptop", ["codex", "claudeAgent"]],
    ]);
    await updates.runUpdateAll();
    expect(f.requests).toEqual([
      { method: "server.updateProvider", request: { environmentId: ENV, input: { provider: "codex", instanceId: "codex" } } },
      { method: "server.updateProvider", request: { environmentId: ENV, input: { provider: "claudeAgent", instanceId: "claudeAgent" } } },
    ]);
    expect(f.notices).toEqual([
      { level: "success", title: "2 providers updated", description: "New sessions will use the updated providers." },
    ]);
    expect(f.views.map((view) => view.updatingAll)).toEqual([true, false]);
  });

  test("skips machines the session cannot manage and the ones that are not connected", async () => {
    const { f, updates } = fixture({
      environments: [
        { environmentId: ENV, label: "Laptop", connected: false },
        { environmentId: OTHER, label: "Server", connected: true },
      ],
      providers: { [ENV]: [provider()], [OTHER]: [provider()] },
      scopes: { [ENV]: ["providers:manage"], [OTHER]: [] },
    });
    await updates.runUpdateAll();
    expect(f.requests).toEqual([]);
    expect(f.notices).toEqual([]);
  });

  test("a second click while it runs does nothing", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { f, updates } = fixture({ updateResult: () => new Promise((resolve) => (finish = resolve)) });
    const first = updates.runUpdateAll();
    await updates.runUpdateAll();
    expect(f.requests).toHaveLength(1);
    finish({ _tag: "Success", value: { providers: [provider({ updateState: finishedState("succeeded") })] } });
    await first;
  });

  test("reports a failed update with the machine and provider", async () => {
    const { f, updates } = fixture({
      updateResult: async () => ({ _tag: "Success", value: { providers: [provider({ updateState: finishedState("failed", "exit 1") })] } }),
    });
    await updates.runUpdateAll();
    expect(f.notices).toEqual([{ level: "error", title: "Provider update failed", description: "Laptop · Codex: exit 1" }]);
  });
});

describe("sidebar pill (SidebarProviderUpdatePill.tsx)", () => {
  const running = provider({ updateState: { ...finishedState("running"), finishedAt: null } });

  test("announces a running update from the primary environment's providers", () => {
    const { f, updates } = fixture({ primary: [running] });
    updates.syncPill();
    expect(f.views.at(-1)?.pill).toMatchObject({ tone: "loading", title: "Updating Codex" });
  });

  test("hides what finished before it was first visible, shows what finishes later", () => {
    const failedBefore = provider({ updateState: finishedState("failed", "exit 1"), checkedAt: "2026-12-01T10:06:00.000Z" });
    const { f, updates } = fixture({ primary: [failedBefore] });
    updates.syncPill();
    expect(f.views).toEqual([]);
    const failedLater = provider({
      updateState: { ...finishedState("failed", "exit 2"), finishedAt: "2026-12-01T10:07:00.000Z" },
      checkedAt: "2026-12-01T10:07:00.000Z",
    });
    f.primary = [failedLater];
    updates.syncPill();
    expect(f.views.at(-1)?.pill).toMatchObject({ tone: "error", title: "Codex v1.2.0 update failed", description: "exit 2", dismissible: true });
  });

  test("dismissing hides it until provider status changes", () => {
    const { f, updates } = fixture({ primary: [provider({ checkedAt: "2026-12-01T10:00:00.000Z" })] });
    updates.syncPill();
    const failed = (message: string, finishedAt: string) =>
      provider({ updateState: { ...finishedState("failed", message), finishedAt }, checkedAt: finishedAt });
    f.primary = [failed("exit 1", "2026-12-01T10:07:00.000Z")];
    updates.syncPill();
    expect(f.views.at(-1)?.pill?.title).toBe("Codex v1.2.0 update failed");
    updates.dismissPill();
    expect(f.views.at(-1)?.pill).toBeNull();
    updates.syncPill();
    expect(f.views.at(-1)?.pill).toBeNull();
    f.primary = [failed("exit 2", "2026-12-01T10:08:00.000Z")];
    updates.syncPill();
    expect(f.views.at(-1)?.pill?.description).toBe("exit 2");
  });

  test("a success hides itself three seconds after it appears; it has no dismiss", () => {
    const { f, updates } = fixture({ primary: [provider({ checkedAt: "2026-12-01T10:00:00.000Z" })] });
    updates.syncPill();
    f.primary = [provider({ updateState: { ...finishedState("succeeded"), finishedAt: "2026-12-01T10:07:00.000Z" }, checkedAt: "2026-12-01T10:07:00.000Z" })];
    updates.syncPill();
    expect(f.views.at(-1)?.pill).toMatchObject({ tone: "success", title: "Codex updated: v1.0.0" });
    updates.dismissPill();
    expect(f.views.at(-1)?.pill?.tone).toBe("success");
    const timer = f.timers.at(-1)!;
    expect(timer.ms).toBe(3000);
    timer.run();
    expect(f.views.at(-1)?.pill).toBeNull();
  });
});
