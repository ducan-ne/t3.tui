/** The provider status texts the Providers page shows, compared with web's providerStatus.ts. */
import { describe, expect, test } from "bun:test";

import type { ServerProvider } from "../../src/t3-bridge/index.ts";
import * as tui from "../../src/state/providerStatus.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<typeof tui>("components/settings/providerStatus.ts");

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
    message: undefined,
    ...overrides,
  }) as unknown as ServerProvider;

const providers: [string, ServerProvider | undefined][] = [
  ["no snapshot yet", undefined],
  ["disabled", provider({ enabled: false })],
  ["disabled by the server", provider({ status: "disabled", message: "Turned off by policy" })],
  ["missing CLI", provider({ installed: false })],
  ["signed out with a method", provider({ auth: { status: "unauthenticated", type: "chatgpt", label: "ChatGPT Plus" } })],
  ["signed out", provider({ auth: { status: "unauthenticated" } })],
  ["custom endpoint", provider({ auth: { status: "authenticated", type: "customEndpoint", label: "ignored" } })],
  ["antigravity sign-in unchecked", provider({ driver: "antigravity", status: "warning", auth: { status: "unknown", type: "oauth-personal" } })],
  ["antigravity api key warning", provider({ driver: "antigravity", status: "warning", auth: { status: "unknown", type: "api-key" } })],
  ["warning", provider({ status: "warning" })],
  ["error with message", provider({ status: "error", message: "spawn ENOENT" })],
  ["authenticated by type", provider({ auth: { status: "authenticated", type: "apiKey" } })],
  ["available", provider({ auth: { status: "unknown" } })],
];

describe("status key and summary", () => {
  for (const [name, input] of providers) {
    test(name, () => {
      expect(tui.getProviderStatusKey(input)).toBe(web.getProviderStatusKey(input));
      expect(tui.getProviderSummary(input)).toEqual(web.getProviderSummary(input));
    });
  }
});

describe("versions and advisories", () => {
  test("version labels", () => {
    for (const version of [null, undefined, "", "0.98.0", "agy_acp_server_20261201_3", "agy_acp_server_20261201_3_rc1", "nightly"]) {
      expect([version, tui.getProviderVersionLabel(version)]).toEqual([version, web.getProviderVersionLabel(version)]);
    }
  });

  test("update and compatibility advisories", () => {
    const advisories = [
      undefined,
      { status: "current", currentVersion: "1.0.0", latestVersion: "1.0.0", updateCommand: null, canUpdate: false, checkedAt: null, message: null },
      { status: "behind_latest", currentVersion: "1.0.0", latestVersion: "1.2.0", updateCommand: "npm i -g codex", canUpdate: true, checkedAt: null, message: null },
      { status: "behind_latest", currentVersion: "1.0.0", latestVersion: null, updateCommand: null, canUpdate: false, checkedAt: null, message: "Upgrade soon" },
      { status: "unknown", currentVersion: null, latestVersion: null, updateCommand: null, canUpdate: false, checkedAt: null, message: null },
    ];
    const compatibilities = [
      undefined,
      { status: "supported", message: null, recommendedVersion: null, recommendedRange: null },
      { status: "graceful", message: null, recommendedVersion: "1.3.0", recommendedRange: null },
      { status: "unsupported", message: null, recommendedVersion: null, recommendedRange: ">=1.3" },
      { status: "broken", message: "Crashes on start", recommendedVersion: null, recommendedRange: null, latestVersionStatus: "broken" },
      { status: "unsupported", message: null, recommendedVersion: null, recommendedRange: null },
    ];
    for (const advisory of advisories) {
      for (const compatibility of compatibilities) {
        for (const show of [true, false]) {
          const args = [advisory, compatibility, show] as unknown as Parameters<typeof tui.getProviderVersionAdvisoryPresentation>;
          expect([args, tui.getProviderVersionAdvisoryPresentation(...args)]).toEqual([
            args,
            web.getProviderVersionAdvisoryPresentation(...args),
          ]);
        }
      }
    }
  });

  test("reinstall command for a launcher missing its platform package", () => {
    const advisory = { status: "behind_latest", latestVersion: "2.0.0", updateCommand: "npm i -g codex", canUpdate: true, message: null };
    const cases = [
      undefined,
      provider({ status: "error", message: "Missing optional dependency @openai/codex-darwin", versionAdvisory: advisory }),
      provider({ status: "error", version: "1.0.0", message: "Missing optional dependency x", versionAdvisory: advisory }),
      provider({ status: "error", message: "Missing optional dependency x", versionAdvisory: { ...advisory, canUpdate: false } }),
      provider({ status: "ready", message: "Missing optional dependency x", versionAdvisory: advisory }),
    ];
    for (const input of cases) expect(tui.getProviderReinstallCommand(input)).toBe(web.getProviderReinstallCommand(input));
  });
});
