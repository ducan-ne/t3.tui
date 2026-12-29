import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "../../src/t3-bridge/index.ts";
import {
  createProviderInstanceWrites,
  type ProviderCommandResult,
  type ProviderInstanceWriteDependencies,
  type ProviderInstanceWriteRequest,
} from "../../src/state/providerInstanceWrites.ts";
import type { ProviderRefreshStamp } from "../../src/state/providerSettings.ts";
import type { SettingsNotice } from "../../src/state/settingsWrites.ts";

const env = "env-a" as EnvironmentId;
const id = (value: string) => value as ProviderInstanceId;
const driver = (value: string) => value as ProviderDriverKind;

type Session = ReturnType<ProviderInstanceWriteDependencies["readSessionState"]>;
const granted = (...permissions: string[]): Session => AsyncResult.success({ authenticated: true, permissions } as never);
const everything = granted("providers:manage", "settings:write", "orchestration:read");

const provider = (instanceId: string, driverKind: string, overrides: Partial<ServerProvider> = {}): ServerProvider =>
  ({
    instanceId,
    driver: driverKind,
    enabled: true,
    installed: true,
    status: "ready",
    availability: "available",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T10:00:00.000Z",
    models: [],
    ...overrides,
  }) as unknown as ServerProvider;

function fixture(options: {
  readonly settings?: Partial<ServerSettings>;
  readonly providers?: ServerProvider[];
  readonly session?: Session;
  readonly mutate?: (request: ProviderInstanceWriteRequest) => ProviderCommandResult<ServerSettings> | undefined;
  readonly uninstall?: ProviderCommandResult<unknown>;
  readonly refresh?: () => Promise<ProviderCommandResult<unknown>>;
} = {}) {
  let settings: ServerSettings = { ...DEFAULT_SERVER_SETTINGS, ...options.settings };
  const requests: ProviderInstanceWriteRequest[] = [];
  const uninstalls: unknown[] = [];
  const refreshes: unknown[] = [];
  const environmentPatches: unknown[] = [];
  const notices: SettingsNotice[] = [];
  const refreshEvents: [boolean, ProviderRefreshStamp | undefined][] = [];
  const writes = createProviderInstanceWrites({
    async updateSettings(request) {
      requests.push(request);
      const custom = options.mutate?.(request);
      if (custom !== undefined) return custom;
      // The server applies the patch, then the mutation, and answers with the saved settings.
      settings = { ...settings, ...(request.input.patch as Partial<ServerSettings>) };
      const mutation = request.input.providerInstanceMutation;
      if (mutation !== undefined) {
        const instances = { ...settings.providerInstances };
        if (mutation.operation === "remove") delete instances[mutation.instanceId];
        else instances[mutation.instanceId] = mutation.instance;
        settings = { ...settings, providerInstances: instances };
      }
      return { _tag: "Success", value: settings };
    },
    async uninstallAcpRegistryManagedBinary(request) {
      uninstalls.push(request);
      return options.uninstall ?? { _tag: "Success", value: undefined };
    },
    async refreshProviders(request) {
      refreshes.push(request);
      return options.refresh ? options.refresh() : { _tag: "Success", value: undefined };
    },
    readSettings: () => settings,
    readProviders: () => options.providers ?? [],
    readSessionState: () => options.session ?? everything,
    async updateEnvironmentSettings(environmentId, patch) {
      environmentPatches.push([environmentId, patch]);
    },
    notify: (notice) => notices.push(notice),
    onRefresh: (_environmentId, refreshing, stamp) => refreshEvents.push([refreshing, stamp]),
    now: () => new Date("2026-12-01T12:00:00.000Z"),
  });
  return { writes, requests, uninstalls, refreshes, environmentPatches, notices, refreshEvents };
}

const codex = { driver: driver("codex") } as ProviderInstanceConfig;

const row = (instanceId: string, instance: ProviderInstanceConfig, isDefault = false) => ({
  instanceId: id(instanceId),
  driver: instance.driver,
  explicitInstance: instance,
  isDefault,
});

describe("saving an instance edit (web updateInstance / persistInstance)", () => {
  test("sends one upsert of the whole instance with an empty patch", async () => {
    const { writes, requests, notices } = fixture();
    const next = { ...codex, displayName: "Work", accentColor: "#3366ff" } as ProviderInstanceConfig;
    expect(await writes.update(env, id("codex"), codex, next)).toBe(true);
    expect(requests).toEqual([
      { environmentId: env, input: { patch: {}, providerInstanceMutation: { operation: "upsert", instanceId: id("codex"), instance: next } } },
    ]);
    expect(notices).toEqual([]);
  });

  test("turning off the instance that generates text also resets the text generation selection", async () => {
    const { writes, requests } = fixture({ providers: [provider("codex", "codex"), provider("claudeAgent", "claudeAgent")] });
    await writes.update(env, id("codex"), codex, { ...codex, enabled: false });
    expect(requests[0]?.input.patch).toEqual({ textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection });
  });

  test("turning off another instance, or lacking settings:write, leaves the selection alone", async () => {
    const providers = [provider("codex", "codex"), provider("claudeAgent", "claudeAgent")];
    const other = fixture({ providers });
    await other.writes.update(env, id("claudeAgent"), { driver: driver("claudeAgent") } as ProviderInstanceConfig, {
      driver: driver("claudeAgent"),
      enabled: false,
    } as ProviderInstanceConfig);
    expect(other.requests[0]?.input.patch).toEqual({});

    const managerOnly = fixture({ providers, session: granted("providers:manage") });
    await managerOnly.writes.update(env, id("codex"), codex, { ...codex, enabled: false });
    expect(managerOnly.requests[0]?.input.patch).toEqual({});
  });

  test("an instance that was already off is not 'disabled' again", async () => {
    const { writes, requests } = fixture({ providers: [provider("codex", "codex")] });
    const off = { ...codex, enabled: false } as ProviderInstanceConfig;
    await writes.update(env, id("codex"), off, { ...off, displayName: "Off" } as ProviderInstanceConfig);
    expect(requests[0]?.input.patch).toEqual({});
  });

  test("a server that drops a field it does not know is reported, and the save counts as failed", async () => {
    const { writes, notices } = fixture({
      mutate: () => ({ _tag: "Success", value: { ...DEFAULT_SERVER_SETTINGS, providerInstances: { [id("codex")]: codex } } }),
    });
    expect(await writes.update(env, id("codex"), codex, { ...codex, usageAccess: "allowed" } as ProviderInstanceConfig)).toBe(false);
    expect(notices).toEqual([
      {
        level: "error",
        title: "Could not save provider settings",
        description: "This environment does not support this setting. Update T3 Code on it.",
      },
    ]);
  });

  test("a failed save is reported with the server's message; an interrupted one is not", async () => {
    const failed = fixture({ mutate: () => ({ _tag: "Failure", cause: Cause.fail(new Error("revision conflict")) }) });
    expect(await failed.writes.update(env, id("codex"), codex, { ...codex, displayName: "x" } as ProviderInstanceConfig)).toBe(false);
    expect(failed.notices).toEqual([{ level: "error", title: "Could not save provider settings", description: "revision conflict" }]);

    const interrupted = fixture({ mutate: () => ({ _tag: "Failure", cause: Cause.interrupt(), interrupted: true }) });
    await interrupted.writes.update(env, id("codex"), codex, { ...codex, displayName: "x" } as ProviderInstanceConfig);
    expect(interrupted.notices).toEqual([]);
  });

  test("a second edit made before the first one landed keeps both (web's rebaseProviderInstance)", async () => {
    const { writes, requests } = fixture();
    const first = writes.update(env, id("codex"), codex, { ...codex, displayName: "Work" } as ProviderInstanceConfig);
    const second = writes.update(env, id("codex"), codex, { ...codex, accentColor: "#3366ff" } as ProviderInstanceConfig);
    await Promise.all([first, second]);
    expect(requests[1]?.input.providerInstanceMutation).toMatchObject({ instance: { displayName: "Work", accentColor: "#3366ff" } });
  });
});

describe("adding an instance (web AddProviderInstanceDialog handleSave)", () => {
  const work = { driver: driver("codex"), enabled: true, displayName: "Work", config: { setupMode: "existing" } } as ProviderInstanceConfig;

  const open = { dialogClosed: () => false };
  const closed = { dialogClosed: () => true };
  const failure = () => ({ _tag: "Failure" as const, cause: Cause.fail(new Error("revision conflict")) });

  test("creates it and announces it", async () => {
    const { writes, requests, notices } = fixture();
    expect(await writes.create(env, id("codex_work"), work, open)).toEqual({ created: true });
    expect(requests).toEqual([
      { environmentId: env, input: { patch: {}, providerInstanceMutation: { operation: "create", instanceId: id("codex_work"), instance: work } } },
    ]);
    expect(notices).toEqual([{ level: "success", title: "Work added" }]);
  });

  test("needs providers:manage before anything is sent", async () => {
    const { writes, requests } = fixture({ session: granted("settings:write") });
    expect(await writes.create(env, id("codex_work"), work, open)).toEqual({ created: false, error: null });
    expect(requests).toEqual([]);
  });

  test("a failure goes back to the open dialog, and is a toast once it has closed", async () => {
    const shown = fixture({ mutate: failure });
    expect(await shown.writes.create(env, id("codex_work"), work, open)).toEqual({ created: false, error: "revision conflict" });
    expect(shown.notices).toEqual([]);
    const gone = fixture({ mutate: failure });
    expect(await gone.writes.create(env, id("codex_work"), work, closed)).toEqual({ created: false, error: null });
    expect(gone.notices).toEqual([{ level: "error", title: "Could not add Work", description: "revision conflict" }]);
  });
});

describe("adding a ChatGPT account (web AddCodexAccountDialog createAccount)", () => {
  const account = {
    driver: driver("codex"),
    displayName: "ChatGPT - Work",
    enabled: true,
    config: { enabled: true, setupMode: "managed" },
  } as ProviderInstanceConfig;

  test("sends the environment's instance map with the account added, as one settings patch", async () => {
    const opencode = { driver: driver("opencode"), enabled: false } as ProviderInstanceConfig;
    const { writes, requests, notices } = fixture({ settings: { providerInstances: { [id("opencode")]: opencode } } });
    expect(await writes.addChatGptAccount(env, id("codex_1"), account, { dialogClosed: () => false })).toEqual({ created: true });
    expect(requests).toEqual([
      { environmentId: env, input: { patch: { providerInstances: { [id("opencode")]: opencode, [id("codex_1")]: account } } } },
    ]);
    expect(notices).toEqual([]);
  });

  test("needs providers:manage; a failure goes back to the open dialog, and is a toast once it has closed", async () => {
    const denied = fixture({ session: granted("settings:write") });
    expect(await denied.writes.addChatGptAccount(env, id("codex_1"), account, { dialogClosed: () => false })).toEqual({ created: false, error: null });
    expect(denied.requests).toEqual([]);
    const failure = () => ({ _tag: "Failure" as const, cause: Cause.fail(new Error("conflict")) });
    const shown = fixture({ mutate: failure });
    expect(await shown.writes.addChatGptAccount(env, id("codex_1"), account, { dialogClosed: () => false })).toEqual({ created: false, error: "conflict" });
    expect(shown.notices).toEqual([]);
    const gone = fixture({ mutate: failure });
    await gone.writes.addChatGptAccount(env, id("codex_1"), account, { dialogClosed: () => true });
    expect(gone.notices.map((notice) => notice.title)).toEqual(["Could not add ChatGPT - Work"]);
  });
});

describe("deleting and resetting instances", () => {
  test("a deleted registry agent's managed binary is uninstalled; a local one's is not", async () => {
    const agent = { driver: driver("acpRegistry"), config: { source: "registry", agentId: " gemini-cli " } } as ProviderInstanceConfig;
    const { writes, requests, uninstalls } = fixture();
    expect(await writes.remove(env, row("gemini", agent))).toBe(true);
    expect(requests[0]?.input).toEqual({ patch: {}, providerInstanceMutation: { operation: "remove", instanceId: id("gemini") } });
    expect(uninstalls).toEqual([{ environmentId: env, input: { agentId: "gemini-cli" } }]);

    const local = fixture();
    await local.writes.remove(env, row("mine", { driver: driver("acpRegistry"), config: { source: "local", agentId: "x" } } as ProviderInstanceConfig));
    await local.writes.remove(env, row("other", { driver: driver("codex") } as ProviderInstanceConfig));
    expect(local.uninstalls).toEqual([]);
  });

  test("a cleanup failure is a warning, the delete still counts", async () => {
    const agent = { driver: driver("acpRegistry"), config: { agentId: "gemini-cli" } } as ProviderInstanceConfig;
    const { writes, notices } = fixture({ uninstall: { _tag: "Failure", cause: Cause.fail("disk") } });
    expect(await writes.remove(env, row("gemini", agent))).toBe(true);
    expect(notices).toEqual([
      { level: "success", title: "Removed ACP Registry" },
      { level: "warning", title: "Provider removed, but its installed files remain", description: "Managed binary cleanup failed." },
    ]);
  });

  test("a failed delete names the operation and skips the cleanup", async () => {
    const agent = { driver: driver("acpRegistry"), config: { agentId: "gemini-cli" } } as ProviderInstanceConfig;
    const { writes, notices, uninstalls } = fixture({ mutate: () => ({ _tag: "Failure", cause: Cause.fail(new Error("busy")) }) });
    expect(await writes.remove(env, row("gemini", agent))).toBe(false);
    expect(notices).toEqual([{ level: "error", title: "Could not remove provider", description: "busy" }]);
    expect(uninstalls).toEqual([]);
  });

  test("an interrupted delete is silent, like the other writes", async () => {
    const { writes, notices } = fixture({
      mutate: () => ({ _tag: "Failure", cause: Cause.interrupt(), interrupted: true }),
    });
    expect(await writes.remove(env, row("codex_work", codex))).toBe(false);
    expect(notices).toEqual([]);
    const update = fixture({ mutate: () => ({ _tag: "Failure", cause: Cause.interrupt(), interrupted: true }) });
    expect(await update.writes.update(env, id("codex"), codex, { ...codex, displayName: "x" } as ProviderInstanceConfig)).toBe(false);
    expect(update.notices).toEqual([]);
  });

  test("resetting a default slot removes its stored instance, and says which way it went", async () => {
    const claude = { driver: driver("claudeAgent") } as ProviderInstanceConfig;
    const done = fixture();
    expect(await done.writes.remove(env, row("claudeAgent", claude, true))).toBe(true);
    expect(done.requests[0]?.input.providerInstanceMutation).toEqual({ operation: "remove", instanceId: id("claudeAgent") });
    expect(done.notices).toEqual([{ level: "success", title: "Claude reset to its defaults" }]);

    const failed = fixture({ mutate: () => ({ _tag: "Failure", cause: Cause.fail(new Error("nope")) }) });
    expect(await failed.writes.remove(env, row("claudeAgent", claude, true))).toBe(false);
    expect(failed.notices).toEqual([{ level: "error", title: "Could not reset provider", description: "nope" }]);
  });
});

describe("project overrides and refreshing", () => {
  test("a project page's switch writes the projects' overrides on the environment", async () => {
    const { writes, environmentPatches } = fixture({
      settings: { projectSettingsOverrides: { ["p1" as ProjectId]: { branchNamePrefix: "feat" } } as never },
    });
    await writes.writeProjectOverride(env, ["p1" as ProjectId], id("codex"), false);
    expect(environmentPatches).toEqual([
      [env, { projectSettingsOverrides: { p1: { branchNamePrefix: "feat", providerInstances: { codex: { enabled: false } } } } }],
    ]);
  });

  test("a refresh asks for fresh models and secrets, once at a time, and stamps the newest check", async () => {
    let finish: (value: ProviderCommandResult<unknown>) => void = () => undefined;
    const { writes, refreshes, refreshEvents } = fixture({
      providers: [provider("codex", "codex", { checkedAt: "2026-12-01T11:00:00.000Z" }), provider("claudeAgent", "claudeAgent")],
      refresh: () => new Promise((resolve) => (finish = resolve)),
    });
    const first = writes.refresh(env);
    await writes.refresh(env);
    expect(refreshes).toEqual([{ environmentId: env, input: { refreshModels: true, reloadSecrets: true } }]);
    finish({ _tag: "Success", value: undefined });
    await first;
    expect(refreshEvents).toEqual([
      [true, undefined],
      [false, { refreshedAt: "2026-12-01T12:00:00.000Z", serverCheckedAt: "2026-12-01T11:00:00.000Z" }],
    ]);
  });

  test("a refresh needs orchestration:read, and a failed one keeps the previous stamp", async () => {
    const viewer = fixture({ session: granted("providers:manage") });
    await viewer.writes.refresh(env);
    expect(viewer.refreshes).toEqual([]);

    const failing = fixture({ refresh: async () => ({ _tag: "Failure", cause: Cause.fail(new Error("offline")) }) });
    await failing.writes.refresh(env);
    expect(failing.refreshEvents).toEqual([
      [true, undefined],
      [false, undefined],
    ]);
    expect(failing.notices).toEqual([]);
  });
});

describe("saving custom models (web useCustomModelSaves)", () => {
  const alpha = { slug: "alpha", name: "alpha", capabilities: null };
  const beta = { slug: "beta", name: "Beta", capabilities: null };

  test("writes the whole list into config.customModels, keeping the other config keys", async () => {
    const { writes, requests } = fixture();
    const instance = { driver: driver("codex"), enabled: true, config: { home: "/x", customModels: ["old"] } } as ProviderInstanceConfig;
    expect(await writes.saveCustomModels(env, id("codex"), instance, [alpha, beta])).toBe(true);
    expect(requests[0]?.input.providerInstanceMutation).toEqual({
      operation: "upsert",
      instanceId: id("codex"),
      instance: { driver: driver("codex"), enabled: true, config: { home: "/x", customModels: ["alpha", { slug: "beta", name: "Beta" }] } },
    });
  });

  test("clearing the list saves an explicit empty list", async () => {
    const { writes, requests } = fixture();
    await writes.saveCustomModels(env, id("codex"), codex, []);
    expect(requests[0]?.input.providerInstanceMutation).toEqual({
      operation: "upsert",
      instanceId: id("codex"),
      instance: { driver: driver("codex"), config: { customModels: [] } },
    });
  });

  test("the next edit starts from the last list sent until the stream echoes it", async () => {
    const held = fixture();
    const stored = { driver: driver("codex"), config: { customModels: ["alpha"] } } as ProviderInstanceConfig;
    expect(held.writes.customModels(env, id("codex"), stored)).toEqual([alpha]);
    const save = held.writes.saveCustomModels(env, id("codex"), stored, [alpha, beta]);
    // Before the echo, the page shows the list it sent.
    expect(held.writes.customModels(env, id("codex"), stored)).toEqual([alpha, beta]);
    await save;
    // Replied but not echoed: still the sent list.
    expect(held.writes.customModels(env, id("codex"), stored)).toEqual([alpha, beta]);
    // The echo settles it; the stored list is the source again.
    const echoed = { driver: driver("codex"), config: { customModels: ["alpha", { slug: "beta", name: "Beta" }] } } as ProviderInstanceConfig;
    expect(held.writes.customModels(env, id("codex"), echoed)).toEqual([alpha, beta]);
    const external = { driver: driver("codex"), config: { customModels: ["gamma"] } } as ProviderInstanceConfig;
    expect(held.writes.customModels(env, id("codex"), external)).toEqual([{ slug: "gamma", name: "gamma", capabilities: null }]);
  });

  test("a failed save is dropped, so the stored list shows again", async () => {
    const { writes, notices } = fixture({ mutate: () => ({ _tag: "Failure", cause: Cause.fail(new Error("denied")) }) });
    const stored = { driver: driver("codex"), config: { customModels: ["alpha"] } } as ProviderInstanceConfig;
    expect(await writes.saveCustomModels(env, id("codex"), stored, [alpha, beta])).toBe(false);
    expect(writes.customModels(env, id("codex"), stored)).toEqual([alpha]);
    expect(notices.map((notice) => notice.title)).toEqual(["Could not save provider settings"]);
  });

  test("Antigravity has no custom models", () => {
    const { writes } = fixture();
    const instance = { driver: driver("antigravity"), config: { customModels: ["alpha"] } } as ProviderInstanceConfig;
    expect(writes.customModels(env, id("antigravity"), instance)).toEqual([]);
  });
});
