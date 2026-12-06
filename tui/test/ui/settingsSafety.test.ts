import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ServerConfig,
} from "../../src/t3-bridge/index.ts";
import {
  assertSafeServerSettingsPatch,
  FORBIDDEN_RAW_SERVER_SETTINGS_PATCH_KEYS,
} from "../../src/state/serverSettingsSafety.ts";
import { createLiveTuiStore } from "../../src/state/runtime.ts";
import { updateServerSettings } from "../../src/ui/settings/shared.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

describe("server settings mutation safety", () => {
  test("provider toggle emits ONLY upsertProviderInstance and NEVER updateServerSettings with providerInstances", () => {
    const upsertCalls: Array<{
      readonly instanceId: string;
      readonly instance: Record<string, unknown>;
      readonly environmentId?: string;
    }> = [];
    const updateCalls: Array<Record<string, unknown>> = [];

    const harness = createHarness({
      modal: { kind: "settings" },
      clientSettings: DEFAULT_CLIENT_SETTINGS,
      serverConfig: {
        environment: { label: "local", serverVersion: "3.0.0", capabilities: {} },
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            codex: { driver: "codex", enabled: true },
            claudeAgent: { driver: "claudeAgent", enabled: true },
            antigravity: { driver: "antigravity", enabled: true },
          },
        },
        keybindings: [],
        issues: [],
        providers: [
          {
            instanceId: "codex",
            driver: "codex",
            displayName: "Codex",
            status: "ready",
            availability: "available",
            enabled: true,
            installed: true,
            auth: { status: "authenticated" },
            models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false }],
          },
          {
            instanceId: "claudeAgent",
            driver: "claudeAgent",
            displayName: "Claude Agent",
            status: "ready",
            availability: "available",
            enabled: true,
            installed: true,
            auth: { status: "authenticated" },
            models: [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6", isCustom: false }],
          },
        ],
      } as unknown as ServerConfig,
    });

    harness.actions.updateServerSettings = (patch) => {
      updateCalls.push(patch);
    };
    harness.actions.upsertProviderInstance = (instanceId, instance, environmentId) => {
      upsertCalls.push({ instanceId, instance, ...(environmentId === undefined ? {} : { environmentId }) });
    };

    const app = createUiTestApp(harness, { columns: 110, rows: 32 });
    const modelsTab = app.find("Providers");
    expect(modelsTab).not.toBeNull();
    app.click(modelsTab!.x, modelsTab!.y);

    const screen = screenText(app);
    expect(screen).toContain("Codex");

    const codexRow = app.find("● Codex");
    expect(codexRow).not.toBeNull();
    app.click(codexRow!.x, codexRow!.y);

    expect(upsertCalls.length).toBe(1);
    expect(upsertCalls[0]?.instanceId).toBe("codex");
    expect(upsertCalls[0]?.instance).toMatchObject({ driver: "codex", enabled: false });
    expect(updateCalls).toEqual([]);
    expect(updateCalls.some((patch) => Object.hasOwn(patch, "providerInstances"))).toBe(false);
  });

  test("assertSafeServerSettingsPatch blocks providerInstances and all replace-map keys", () => {
    for (const key of FORBIDDEN_RAW_SERVER_SETTINGS_PATCH_KEYS) {
      expect(() => assertSafeServerSettingsPatch({ [key]: {} })).toThrow(/Blocked unsafe raw server\.updateSettings patch/);
    }
    expect(() =>
      assertSafeServerSettingsPatch({
        enableAgentBrowserAccess: true,
        workflowsEnabled: false,
      }),
    ).not.toThrow();
  });

  test("settings shared updateServerSettings helper blocks forbidden keys without invoking actions.updateServerSettings", () => {
    const harness = createHarness();
    const calls: Array<Record<string, unknown>> = [];
    harness.actions.updateServerSettings = (patch) => {
      calls.push(patch);
    };
    updateServerSettings(harness.actions, {
      providerInstances: { codex: { driver: "codex", enabled: false } },
    });
    expect(calls).toEqual([]);
  });

  test("createLiveTuiStore blocks updateServerSettings with providerInstances in isolated temp dir", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "t3-tui-safety-test-"));
    try {
      const store = createLiveTuiStore({
        env: {
          T3_HOME: join(tempDir, "home"),
          T3_TUI_CONFIG_DIR: join(tempDir, "tui"),
        },
        configDir: join(tempDir, "tui"),
        autoIssueLocalToken: false,
      });
      try {
        expect(() =>
          store.actions.updateServerSettings?.({
            providerInstances: { codex: { driver: "codex", enabled: false } },
          }),
        ).toThrow(/providerInstances/);
      } finally {
        store.dispose();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("static source audit: no file in tui/src passes providerInstances to updateServerSettings or server.updateSettings", () => {
    const srcRoot = resolve(import.meta.dir, "../../src");
    const files = collectSourceFiles(srcRoot);
    const violations: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (
        /updateServerSettings\s*\([^)]*providerInstances/s.test(text) ||
        /server\.updateSettings[\s\S]{0,160}providerInstances/.test(text)
      ) {
        violations.push(file);
      }
    }
    expect(violations).toEqual([]);
  });
});
