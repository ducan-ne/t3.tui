/**
 * The runtime's bindings of the Providers page sections: each store action runs the client-runtime
 * command web runs, with web's request. The section modules are tested with fake dependencies; this
 * proves `runtime.ts` hands each of them the right `server.*` command (they are bound through casts,
 * so a swapped binding still typechecks).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const ENV = "env-a";
const SCOPE = { environmentId: ENV, instanceId: "acp_agent", projectId: "project-a" } as const;

const config = {
  cwd: "/work",
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "server" } },
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    textGenerators: { tg_one: { kind: "openai-compatible", baseUrl: "https://api.example.test/v1", apiKey: "", enabled: true } },
  },
  keybindings: [],
  issues: [],
  providers: [],
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function connected(permissions: readonly string[]) {
  live = isolatedLiveStore("t3-providers-wiring-test");
  connectEnvironments(live.services, { [ENV]: config }, permissions);
  refreshProjection(live.store);
  return live;
}

describe("Providers page runtime bindings", () => {
  test("ACP session management runs the seven ACP registry commands with web's requests", async () => {
    const { store, services } = connected(["orchestration:operate", "providers:manage"]);
    const session = { sessionId: "s-1", title: "Old session", updatedAt: "2026-12-01T00:00:00.000Z", importedThreadId: null, nativeHistoryPending: false };
    const provider = { providerId: "openai", supported: ["openai"], required: false, current: { apiType: "openai", baseUrl: "https://api.openai.test" } };
    const list = recordCommand(services.server, "listAcpRegistrySessions", () => Effect.succeed({ sessions: [session], nextCursor: null }));
    const importing = recordCommand(services.server, "importAcpRegistrySession", () => Effect.succeed({ threadId: "thread-1", imported: true }));
    const deleting = recordCommand(services.server, "deleteAcpRegistrySession", () => Effect.succeed({}));
    const providers = recordCommand(services.server, "listAcpRegistryProviders", () => Effect.succeed({ providers: [provider] }));
    const setting = recordCommand(services.server, "setAcpRegistryProvider", () => Effect.succeed({}));
    const disabling = recordCommand(services.server, "disableAcpRegistryProvider", () => Effect.succeed({}));
    const logout = recordCommand(services.server, "logoutAcpRegistry", () => Effect.succeed({}));
    const acp = store.actions.acpSessions!;

    await acp.listSessions(SCOPE as never);
    await acp.importSession(SCOPE as never, session as never);
    await acp.deleteSession(SCOPE as never, session as never);
    await acp.listProviders(SCOPE as never);
    acp.updateDraft(SCOPE as never, "openai", { headers: '{"x-team":"core"}' });
    await acp.saveProvider(SCOPE as never, provider as never);
    await acp.disableProvider(SCOPE as never, provider as never);
    await acp.logout(SCOPE as never);

    // AcpSessionManagementSection.tsx: the list, import, delete, providers, set, disable and logout calls.
    expect(list).toEqual([{ environmentId: ENV, input: { instanceId: "acp_agent", projectId: "project-a" } }]);
    expect(importing).toEqual([{
      environmentId: ENV,
      input: { instanceId: "acp_agent", projectId: "project-a", sessionId: "s-1", title: "Old session", updatedAt: "2026-12-01T00:00:00.000Z" },
    }]);
    expect(deleting).toEqual([{ environmentId: ENV, input: { instanceId: "acp_agent", projectId: "project-a", sessionId: "s-1" } }]);
    // Saving and disabling each list the providers again, as web does.
    expect(providers).toHaveLength(3);
    expect(providers[0]).toEqual({ environmentId: ENV, input: { instanceId: "acp_agent", projectId: "project-a" } });
    expect(setting).toEqual([{
      environmentId: ENV,
      input: {
        instanceId: "acp_agent",
        projectId: "project-a",
        providerId: "openai",
        apiType: "openai",
        baseUrl: "https://api.openai.test",
        headers: { "x-team": "core" },
      },
    }]);
    expect(disabling).toEqual([{ environmentId: ENV, input: { instanceId: "acp_agent", projectId: "project-a", providerId: "openai" } }]);
    expect(logout).toEqual([{ environmentId: ENV, input: { instanceId: "acp_agent" } }]);
  });

  test("text generators check, test and refresh through server.listTextGeneratorModels with web's inputs", async () => {
    const { store, services } = connected(["settings:write"]);
    const requests = recordCommand(services.server, "listTextGeneratorModels", () => Effect.succeed({ models: [{ id: "m-1" }] }));
    const generators = store.actions.textGenerators!;
    const unsaved = { kind: "openai-compatible", baseUrl: "https://other.example.test/v1", apiKey: "", enabled: true };

    await generators.check(ENV as never, "tg_one" as never, unsaved as never);
    await generators.test(ENV as never, "tg_one" as never, "m-1");
    await generators.refresh(ENV as never, "tg_one" as never);

    // textGenerators.ts: checkTextGeneratorConfig, testTextGeneratorModel, refreshTextGeneratorModels
    // (then the open list reads again without `refresh`).
    expect(requests).toEqual([
      { environmentId: ENV, input: { id: "tg_one", config: unsaved } },
      { environmentId: ENV, input: { id: "tg_one", test: true, model: "m-1" } },
      { environmentId: ENV, input: { id: "tg_one", refresh: true } },
      { environmentId: ENV, input: { id: "tg_one" } },
    ]);
  });

  test("provider updates check with refreshModels and update through server.updateProvider", async () => {
    const { store, services } = connected(["providers:manage"]);
    const refreshes = recordCommand(services.server, "refreshProviders", () => Effect.succeed({}));
    const updates = recordCommand(services.server, "updateProvider", () => Effect.succeed({}));
    const providerUpdates = store.actions.providerUpdates!;

    await providerUpdates.check();
    await providerUpdates.runProviderUpdate(ENV as never, { driver: "codex", instanceId: "codex" } as never, "0.99.0");

    // ProviderUpdatesAction.tsx useCheckProviderUpdates; ProviderSettingsPanel.tsx runProviderUpdate.
    expect(refreshes).toEqual([{ environmentId: ENV, input: { refreshModels: true, omitProviders: false } }]);
    expect(updates).toEqual([{ environmentId: ENV, input: { provider: "codex", instanceId: "codex", targetVersion: "0.99.0" } }]);
  });
});
