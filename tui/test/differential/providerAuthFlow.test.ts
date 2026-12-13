/**
 * The TUI's provider sign-in rules (tui/src/state/providerAuthFlow.ts) against the web client's own
 * (apps/web/src/{browser/webUrl,components/settings/CodexSetupSection.logic,components/settings/providerSignInRouting}.ts),
 * fed the same inputs.
 */
import { describe, expect, test } from "bun:test";
import { plugin } from "bun";
import path from "node:path";

import type { ProviderAuthState, ProviderInstallState } from "../../src/t3-bridge/index.ts";
import * as Tui from "../../src/state/providerAuthFlow.ts";
import { importWebLogic } from "./webLogic.ts";

type WebUrl = Pick<typeof Tui, "isWebUrl">;
type WebCodexLogic = Pick<typeof Tui, "readCodexSetupMode" | "settleAuthorizationPage" | "settleProviderInstall">;
type WebRouting = Pick<typeof Tui, "isLocalConnection">;
type WebRedacted = Pick<typeof Tui, "redactedPlaceholder">;

const routingStub = path.join(import.meta.dir, "stubs/providerRoutingDeps.ts");
const redactedStub = path.join(import.meta.dir, "stubs/redactedTextDeps.ts");
plugin({
  name: "t3-redacted-text-stubs",
  setup(build) {
    build.onResolve({ filter: /^(react|react-dom|react\/jsx-dev-runtime|react\/jsx-runtime|\.\.\/\.\.\/lib\/utils|\.\.\/ui\/shared-tooltip)$/ }, (args) =>
      args.importer.endsWith("components/settings/RedactedSensitiveText.tsx") ? { path: redactedStub } : undefined,
    );
  },
});
plugin({
  name: "t3-provider-routing-stubs",
  setup(build) {
    build.onResolve({ filter: /^\.\.\/\.\.\/(rpc\/atomRegistry|state\/(presentation|primaryEnvironment|session))$/ }, (args) =>
      args.importer.endsWith("components/settings/providerSignInRouting.ts") ? { path: routingStub } : undefined,
    );
  },
});

const webUrl = await importWebLogic<WebUrl>("browser/webUrl.ts");
const webCodex = await importWebLogic<WebCodexLogic>("components/settings/CodexSetupSection.logic.ts");
const webRouting = await importWebLogic<WebRouting>("components/settings/providerSignInRouting.ts");
const webRedacted = await importWebLogic<WebRedacted>("components/settings/RedactedSensitiveText.tsx");

function auth(overrides: Partial<ProviderAuthState> = {}): ProviderAuthState {
  return {
    instanceId: "codex",
    phase: "waiting",
    flowId: "flow-1",
    authorizationUrl: "https://auth.example/authorize",
    expiresAt: null,
    message: null,
    ...overrides,
  } as ProviderAuthState;
}

function install(overrides: Partial<ProviderInstallState> = {}): ProviderInstallState {
  return {
    driver: "codex",
    instanceId: "codex",
    operationId: "op-1",
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
    ...overrides,
  } as unknown as ProviderInstallState;
}

describe("provider sign-in rules match web", () => {
  test("isWebUrl", () => {
    for (const url of [
      "https://example.com/a",
      "http://localhost:1455/auth/callback?code=1",
      "HTTPS://EXAMPLE.COM",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "ftp://example.com",
      "claude://login",
      "not a url",
      "",
      "//example.com",
    ]) {
      expect(Tui.isWebUrl(url)).toBe(webUrl.isWebUrl(url));
    }
  });

  test("readCodexSetupMode", () => {
    for (const config of [null, undefined, "managed", 1, {}, { setupMode: "managed" }, { setupMode: "existing" }, { setupMode: 1 }]) {
      expect(Tui.readCodexSetupMode(config)).toBe(webCodex.readCodexSetupMode(config));
    }
  });

  test("settleAuthorizationPage", () => {
    const states: Array<ProviderAuthState | null> = [
      null,
      auth({ flowId: null }),
      auth({ phase: "idle", flowId: null }),
      auth({ phase: "starting" }),
      auth({ phase: "waiting" }),
      auth({ phase: "waiting", authorizationUrl: null }),
      auth({ phase: "waiting", interaction: { type: "browser", id: "i1", url: "https://interaction.example/", requiresConsent: false } }),
      auth({ phase: "waiting", interaction: { type: "deviceCode", id: "i1", url: "https://device.example/", userCode: "AB-CD" } }),
      auth({ phase: "verifying" }),
      auth({ phase: "succeeded" }),
      auth({ phase: "failed" }),
      auth({ phase: "cancelled" }),
    ];
    for (const state of states) {
      for (const flowId of [null, "flow-1", "flow-2"]) {
        expect(Tui.settleAuthorizationPage(state, flowId)).toBe(webCodex.settleAuthorizationPage(state, flowId));
      }
    }
  });

  test("settleProviderInstall", () => {
    const phases = ["idle", "downloading", "extracting", "verifying", "succeeded", "failed", "cancelled"] as const;
    for (const startedPhase of phases) {
      for (const currentPhase of phases) {
        for (const sameOperation of [true, false]) {
          for (const installedVersion of [null, "1.2.3"]) {
            const started = install({ phase: startedPhase, installedVersion });
            for (const current of [
              null,
              install({ phase: currentPhase, operationId: sameOperation ? "op-1" : "op-2", installedVersion }),
            ]) {
              expect(Tui.settleProviderInstall(started, current)).toBe(webCodex.settleProviderInstall(started, current));
            }
          }
        }
      }
    }
  });

  test("redactedPlaceholder", () => {
    for (const value of ["me@example.com", "a", "first.last+tag@sub-domain.example.org", "ünï@çode.dev", "", "a_b-c.d@e"]) {
      expect(Tui.redactedPlaceholder(value)).toBe(webRedacted.redactedPlaceholder(value));
    }
  });

  test("isLocalConnection", () => {
    const direct = { _tag: "DirectConnectionTarget" };
    const ssh = { _tag: "SshConnectionTarget" };
    for (const target of [direct, ssh]) {
      for (const httpBaseUrl of [
        "http://localhost:3773",
        "http://127.0.0.1:3773",
        "http://[::1]:3773",
        "https://example.com",
        "http://192.168.1.4:3773",
        "http://0.0.0.0:3773",
      ]) {
        const connection = { target, httpBaseUrl } as never;
        expect(Tui.isLocalConnection(connection)).toBe(webRouting.isLocalConnection(connection));
      }
    }
    expect(Tui.isLocalConnection(null)).toBe(webRouting.isLocalConnection(null));
  });
});
