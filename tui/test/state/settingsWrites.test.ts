import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  T3Shared,
  type ClientSettings,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerSettings,
} from "../../src/t3-bridge/index.ts";
import {
  resolveSettingsScope,
  type PendingScopedWrite,
  type ScopedSettingsEnvironment,
} from "../../src/state/scopedSettings.ts";
import {
  createSettingsWrites,
  type SettingsNotice,
  type SettingsWriteDependencies,
  type SettingsWriteRequest,
} from "../../src/state/settingsWrites.ts";

const envA = "env-a" as EnvironmentId;
const envB = "env-b" as EnvironmentId;
const envC = "env-c" as EnvironmentId;

type Session = ReturnType<SettingsWriteDependencies["readSessionState"]>;
const granted = (...permissions: string[]): Session =>
  AsyncResult.success({ authenticated: true, permissions } as never);
const writer = granted("settings:write");

interface Fixture {
  readonly environments: ScopedSettingsEnvironment[];
  readonly requests: SettingsWriteRequest[];
  readonly notices: SettingsNotice[];
  readonly clientPatches: Record<string, unknown>[];
  readonly pending: { writes: readonly PendingScopedWrite[] };
  readonly settings: Map<EnvironmentId, ServerSettings>;
  readonly writes: ReturnType<typeof createSettingsWrites>;
}

/**
 * Laptop and Server are connected, Offline is not. The fake server applies each patch and
 * echoes the saved settings back, as the config stream does.
 */
function fixture(options: {
  readonly sessions?: Partial<Record<EnvironmentId, Session>>;
  readonly fail?: (request: SettingsWriteRequest) => Error | "interrupt" | null;
} = {}): Fixture {
  const settings = new Map<EnvironmentId, ServerSettings>([
    [envA, { ...DEFAULT_SERVER_SETTINGS, branchNamePrefix: "a" }],
    [envB, { ...DEFAULT_SERVER_SETTINGS, branchNamePrefix: "b" }],
    [envC, { ...DEFAULT_SERVER_SETTINGS, branchNamePrefix: "c" }],
  ]);
  const environments: ScopedSettingsEnvironment[] = [
    { environmentId: envA, label: "Laptop", connection: { phase: "connected" }, serverConfig: { settings: settings.get(envA)! } },
    { environmentId: envB, label: "Server", connection: { phase: "connected" }, serverConfig: { settings: settings.get(envB)! } },
    { environmentId: envC, label: "Offline", connection: { phase: "offline" }, serverConfig: { settings: settings.get(envC)! } },
  ];
  const requests: SettingsWriteRequest[] = [];
  const notices: SettingsNotice[] = [];
  const clientPatches: Record<string, unknown>[] = [];
  const pending = { writes: [] as readonly PendingScopedWrite[] };
  const writes = createSettingsWrites({
    async persistServer(request) {
      requests.push(request);
      const failure = options.fail?.(request) ?? null;
      if (failure === "interrupt") return { _tag: "Failure", cause: Cause.interrupt(), interrupted: true };
      if (failure) return { _tag: "Failure", cause: Cause.fail(failure) };
      const saved = T3Shared.ServerSettingsShared.applyServerSettingsPatch(settings.get(request.environmentId)!, request.input.patch);
      settings.set(request.environmentId, saved);
      return { _tag: "Success", value: saved };
    },
    readSettings: (environmentId) => settings.get(environmentId) ?? null,
    readSessionState: (environmentId) => options.sessions?.[environmentId] ?? writer,
    persistClient: (patch) => clientPatches.push(patch as Record<string, unknown>),
    updatePendingWrites: (update) => {
      pending.writes = update(pending.writes);
    },
    notify: (notice) => notices.push(notice),
  });
  return { environments, requests, notices, clientPatches, pending, settings, writes };
}

const allScope = (environments: readonly ScopedSettingsEnvironment[]) => resolveSettingsScope({}, [], environments);
const sent = (requests: readonly SettingsWriteRequest[]) =>
  requests.map((request) => [request.environmentId, request.input.patch]);

describe("scoped settings writes (web useUpdateScopedSettings)", () => {
  test("an all-environments save writes every connected environment and skips offline ones", async () => {
    const { environments, requests, notices, settings, pending, writes } = fixture();
    await writes.updateScoped(allScope(environments), environments, { branchNamePrefix: "feature" });
    expect(sent(requests)).toEqual([
      [envA, { branchNamePrefix: "feature" }],
      [envB, { branchNamePrefix: "feature" }],
    ]);
    expect(settings.get(envC)?.branchNamePrefix).toBe("c");
    expect(notices).toEqual([]);
    expect(pending.writes).toEqual([]);
  });

  test("an environment whose session lacks settings:write is refused before the server, and the notice names it", async () => {
    let failed = 0;
    const { environments, requests, notices, writes } = fixture({ sessions: { [envB]: granted("orchestration:operate") } });
    await writes.updateScoped(allScope(environments), environments, { branchNamePrefix: "feature" }, { onFailed: () => failed++ });
    expect(sent(requests)).toEqual([[envA, { branchNamePrefix: "feature" }]]);
    expect(failed).toBe(1);
    expect(notices).toEqual([
      {
        level: "error",
        title: "Setting saved on some environments",
        description: "Could not save on Server: This connection lacks permission to change these settings.\nSaved on Laptop.",
      },
    ]);
  });

  test("a server failure on every target says the setting was not saved", async () => {
    const { environments, notices, writes } = fixture({ fail: () => new Error("revision conflict") });
    await writes.updateScoped(allScope(environments), environments, { autoResumeLimitedThreads: true });
    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toBe("Setting not saved");
    expect(notices[0]?.description).toContain("Could not save on Laptop: revision conflict");
    expect(notices[0]?.description).toContain("Could not save on Server: revision conflict");
  });

  test("client keys in a server page save on this device, server keys on the scope", async () => {
    const { environments, requests, clientPatches, writes } = fixture();
    await writes.updateScoped(allScope(environments), environments, { notificationMode: "off", branchNamePrefix: "x" } as never);
    expect(clientPatches).toEqual([{ notificationMode: "off" }]);
    expect(sent(requests).map(([id]) => id)).toEqual([envA, envB]);
  });

  test("a scope with no connected environment refuses with web's reason", async () => {
    const { environments, requests, notices, writes } = fixture();
    const offline = environments.filter((environment) => environment.environmentId === envC);
    const scope = resolveSettingsScope({ machine: envC }, [], environments);
    await writes.updateScoped(scope, offline, { branchNamePrefix: "x" });
    expect(requests).toEqual([]);
    expect(notices.map((notice) => notice.title)).toEqual(["Setting not saved"]);
  });
});

describe("environment settings writes (web useUpdateEnvironmentSettings)", () => {
  test("local keys save on the chosen environment only", async () => {
    let saved = 0;
    const { environments, requests, writes } = fixture();
    await writes.updateEnvironment(envB, environments, { worktreesDirectory: "/srv/worktrees" }, { onSaved: () => saved++ });
    expect(sent(requests)).toEqual([[envB, { worktreesDirectory: "/srv/worktrees" }]]);
    expect(saved).toBe(1);
  });

  test("shared keys fan out to every connected environment the session may write, and name the refused ones", async () => {
    const { environments, requests, notices, writes } = fixture({ sessions: { [envB]: granted() } });
    await writes.updateEnvironment(envA, environments, { autoResumeLimitedThreads: true });
    expect(sent(requests)).toEqual([[envA, { autoResumeLimitedThreads: true }]]);
    expect(notices).toEqual([]);

    const cold = fixture({ sessions: { [envB]: AsyncResult.initial() } });
    await cold.writes.updateEnvironment(envA, cold.environments, { autoResumeLimitedThreads: true });
    // A session still loading counts: the server authorizes before the grant arrives.
    expect(sent(cold.requests)).toEqual([
      [envA, { autoResumeLimitedThreads: true }],
      [envB, { autoResumeLimitedThreads: true }],
    ]);
  });

  test("a server patch the selected environment may not make is refused without a request", async () => {
    let failed = 0;
    const { environments, requests, notices, writes } = fixture({ sessions: { [envA]: granted("orchestration:operate") } });
    await writes.updateEnvironment(envA, environments, { worktreesDirectory: "/x" }, { onFailed: () => failed++ });
    expect(requests).toEqual([]);
    expect(failed).toBe(1);
    expect(notices).toEqual([
      { level: "warning", title: "Setting not saved", description: "This connection lacks permission to change settings on Laptop." },
    ]);
  });

  test("an interrupted save stays quiet", async () => {
    const { environments, notices, writes } = fixture({ fail: () => "interrupt" });
    await writes.updateEnvironment(envA, environments, { worktreesDirectory: "/x" });
    expect(notices).toEqual([]);
  });
});

describe("model preferences (web useUpdateEnvironmentModelPreferences / useToggleEnvironmentModelFavorite)", () => {
  const legacyClient: ClientSettings = {
    ...DEFAULT_CLIENT_SETTINGS,
    favorites: [{ provider: "codex" as ProviderInstanceId, model: "gpt-5.4" }],
  };

  test("the first server-side change carries the device's legacy preferences along", async () => {
    const { requests, settings, writes } = fixture();
    settings.set(envA, { ...settings.get(envA)!, favorites: null } as never);
    await writes.updateModelPreferences(envA, { setModelsHidden: [{ provider: "codex" as ProviderInstanceId, model: "gpt-5.4", hidden: true }] }, legacyClient);
    expect(requests[0]?.input.patch).toEqual({
      migrateModelPreferences: { favorites: [{ provider: "codex", model: "gpt-5.4" }] },
      setModelsHidden: [{ provider: "codex", model: "gpt-5.4", hidden: true }],
    } as never);
    // Once the server holds its own preferences, the device's copy is no longer sent.
    await writes.updateModelPreferences(envA, { setModelsHidden: [{ provider: "codex" as ProviderInstanceId, model: "gpt-5.4", hidden: false }] }, legacyClient);
    expect(requests[1]?.input.patch).toEqual({ setModelsHidden: [{ provider: "codex", model: "gpt-5.4", hidden: false }] } as never);
  });

  test("a favourite toggle sends the desired state, and toggling again sends the opposite", async () => {
    const { requests, writes } = fixture();
    const provider = "codex" as ProviderInstanceId;
    await writes.toggleModelFavorite(envA, provider, "gpt-5.4", DEFAULT_CLIENT_SETTINGS);
    await writes.toggleModelFavorite(envA, provider, "gpt-5.4", DEFAULT_CLIENT_SETTINGS);
    expect(requests.map((request) => (request.input.patch as Record<string, unknown>).setModelFavorites)).toEqual([
      [{ provider, model: "gpt-5.4", favorite: true }],
      [{ provider, model: "gpt-5.4", favorite: false }],
    ]);
  });

  test("without an environment nothing is sent", async () => {
    const { requests, writes } = fixture();
    await writes.toggleModelFavorite(null, "codex" as ProviderInstanceId, "gpt-5.4", DEFAULT_CLIENT_SETTINGS);
    expect(requests).toEqual([]);
  });
});
