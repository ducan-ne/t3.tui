/**
 * The Providers page logic the TUI ports from web (ProviderSettingsPanel.logic.ts, modelSelection.ts),
 * fed the same inputs as the web functions.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ProjectId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "../../src/t3-bridge/index.ts";
import {
  buildProviderInstanceOverridePatch,
  classifyProviderEnvironmentAccess,
  providerInstanceFieldsDropped,
  resolveProviderOperateAccess,
  textGenerationInstanceId,
  type ProviderEnvironmentAccess,
  type ProviderOperateAccess,
} from "../../src/state/providerSettings.ts";
import { importWebLogic } from "./webLogic.ts";

interface WebPanelLogic {
  providerInstanceFieldsDropped: typeof providerInstanceFieldsDropped;
  buildProviderInstanceOverridePatch: typeof buildProviderInstanceOverridePatch;
  classifyProviderEnvironmentAccess: typeof classifyProviderEnvironmentAccess;
  resolveRemoteOperateAccess: (input: {
    readonly session: unknown;
    readonly isPending: boolean;
    readonly hasError: boolean;
  }) => ProviderOperateAccess;
}
interface WebModelSelection {
  resolveAppModelSelectionState: (settings: unknown, providers: readonly ServerProvider[]) => { readonly instanceId: string };
}

const web = await importWebLogic<WebPanelLogic>("components/settings/ProviderSettingsPanel.logic.ts");
const webModelSelection = await importWebLogic<WebModelSelection>("modelSelection.ts");

const id = (value: string) => value as ProviderInstanceId;
const project = (value: string) => value as ProjectId;

describe("an instance saved without fields the environment's server does not know", () => {
  const cases: [string, ProviderInstanceConfig, ProviderInstanceConfig | undefined][] = [
    ["nothing saved back", { driver: "codex", usageAccess: "allowed" } as ProviderInstanceConfig, undefined],
    ["usage access dropped", { driver: "codex", enabled: true, usageAccess: "allowed" } as ProviderInstanceConfig, { driver: "codex", enabled: true } as ProviderInstanceConfig],
    ["every field kept", { driver: "codex", enabled: false, displayName: "Work" } as ProviderInstanceConfig, { driver: "codex", enabled: false, displayName: "Work" } as ProviderInstanceConfig],
    ["config keys are the driver's business", { driver: "codex", config: { home: "/x", extra: 1 } } as ProviderInstanceConfig, { driver: "codex", config: {} } as ProviderInstanceConfig],
    ["an undefined field was never sent", { driver: "codex", displayName: undefined } as ProviderInstanceConfig, { driver: "codex" } as ProviderInstanceConfig],
    ["accent colour dropped", { driver: "claudeAgent", accentColor: "#ff0000" } as ProviderInstanceConfig, { driver: "claudeAgent" } as ProviderInstanceConfig],
  ];
  for (const [name, sent, saved] of cases) {
    test(name, () => {
      expect(providerInstanceFieldsDropped(sent, saved)).toBe(web.providerInstanceFieldsDropped(sent, saved));
    });
  }
});

describe("a project-scoped page's switch writes each project's override entry", () => {
  const overrides = {
    [project("p1")]: { branchNamePrefix: "feat", providerInstances: { [id("codex")]: { enabled: false } } },
    [project("p2")]: { providerInstances: { [id("codex")]: { enabled: true }, [id("claudeAgent")]: { enabled: false } } },
    [project("p3")]: { providerInstances: { [id("codex")]: { enabled: true } } },
  } as unknown as ServerSettings["projectSettingsOverrides"];
  const settings = { projectSettingsOverrides: overrides };
  const cases: [string, readonly ProjectId[], string, boolean | undefined][] = [
    ["turning an instance on for projects with and without entries", [project("p1"), project("p4")], "codex", true],
    ["turning an instance off keeps the project's other overrides", [project("p2")], "codex", false],
    ["following the device again clears only that instance", [project("p2")], "codex", undefined],
    ["clearing the last override drops the project entry", [project("p3")], "codex", undefined],
    ["clearing an instance a project never overrode", [project("p4")], "claudeAgent", undefined],
    ["keeps unrelated keys when the instance entry goes away", [project("p1")], "codex", undefined],
  ];
  for (const [name, projectIds, instanceId, value] of cases) {
    test(name, () => {
      expect(buildProviderInstanceOverridePatch(settings, projectIds, id(instanceId), value)).toEqual(
        web.buildProviderInstanceOverridePatch(settings, projectIds, id(instanceId), value),
      );
    });
  }
});

describe("the instance web generates text with, which disabling it resets", () => {
  const provider = (instanceId: string, driver: string, overrides: Partial<ServerProvider> = {}): ServerProvider =>
    ({
      instanceId,
      driver,
      enabled: true,
      installed: true,
      status: "ready",
      availability: "available",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-01T00:00:00.000Z",
      models: [{ slug: `${driver}-model`, name: `${driver} model`, isCustom: false, capabilities: null }],
      ...overrides,
    }) as unknown as ServerProvider;
  const unified = (selection: ServerSettings["textGenerationModelSelection"] | undefined) => ({
    ...DEFAULT_SERVER_SETTINGS,
    ...DEFAULT_CLIENT_SETTINGS,
    ...(selection === undefined ? {} : { textGenerationModelSelection: selection }),
  });
  const cases: [string, ServerSettings["textGenerationModelSelection"] | undefined, ServerProvider[]][] = [
    ["the default selection on an enabled codex", undefined, [provider("codex", "codex"), provider("claudeAgent", "claudeAgent")]],
    [
      "a selected instance that is enabled and available",
      { instanceId: id("claudeAgent"), model: "claudeAgent-model" },
      [provider("codex", "codex"), provider("claudeAgent", "claudeAgent")],
    ],
    [
      "a disabled selection falls to the first usable instance",
      { instanceId: id("claudeAgent"), model: "claudeAgent-model" },
      [provider("claudeAgent", "claudeAgent", { enabled: false }), provider("codex", "codex")],
    ],
    [
      "an unavailable selection falls back as well",
      { instanceId: id("codex"), model: "codex-model" },
      [provider("codex", "codex", { availability: "unavailable" }), provider("claudeAgent", "claudeAgent")],
    ],
    [
      "instances that cannot generate text are skipped",
      undefined,
      [provider("codex", "codex", { supportsTextGeneration: false }), provider("work", "claudeAgent")],
    ],
  ];
  for (const [name, selection, providers] of cases) {
    test(name, () => {
      const settings = unified(selection);
      expect(textGenerationInstanceId(settings, providers)).toBe(
        webModelSelection.resolveAppModelSelectionState(settings, providers).instanceId as ProviderInstanceId,
      );
    });
  }

  test("no usable instance leaves nothing to reset", () => {
    const providers = [provider("codex", "codex", { enabled: false })];
    expect(textGenerationInstanceId(unified(undefined), providers)).toBeNull();
    // Web resolves to its "no provider" selection, whose instance no row can match.
    const resolved = webModelSelection.resolveAppModelSelectionState(unified(undefined), providers).instanceId;
    expect(providers.some((candidate) => candidate.instanceId === resolved && candidate.enabled)).toBe(false);
  });
});

describe("whether the page may show and edit an environment's providers", () => {
  test("classifies every connection, config and permission state as web does", () => {
    const phases = ["connected", "connecting", "reconnecting", "offline", "error"] as const;
    const accesses = ["granted", "denied", "pending"] as const;
    for (const connectionPhase of phases) {
      for (const hasServerConfig of [true, false]) {
        for (const operateAccess of accesses) {
          const input = { connectionPhase, hasServerConfig, operateAccess };
          const expected: ProviderEnvironmentAccess = web.classifyProviderEnvironmentAccess(input);
          expect([input, classifyProviderEnvironmentAccess(input)]).toEqual([input, expected]);
        }
      }
    }
  });

  test("reads the session's providers:manage grant as web's session hook and gate do", () => {
    const granted = { authenticated: true, permissions: ["providers:manage"] };
    const viewer = { authenticated: true, permissions: ["orchestration:read"] };
    const sessions = [
      ["no session yet", AsyncResult.initial()],
      ["session loading", AsyncResult.initial(true)],
      ["manager", AsyncResult.success(granted)],
      ["viewer", AsyncResult.success(viewer)],
      ["manager refreshing", AsyncResult.success(granted, { waiting: true })],
      ["failed", AsyncResult.failure(Cause.fail(new Error("denied")))],
    ] as const;
    for (const [name, session] of sessions) {
      // web's useEnvironmentSessionState
      const hook = {
        session: AsyncResult.getOrElse(session as AsyncResult.AsyncResult<unknown, unknown>, () => null),
        hasError: session._tag === "Failure",
        isPending: session.waiting,
      };
      expect([name, resolveProviderOperateAccess(session as never)]).toEqual([name, web.resolveRemoteOperateAccess(hook)]);
    }
  });
});
