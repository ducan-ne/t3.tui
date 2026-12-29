/**
 * Settings › Providers against web's ProviderSettingsPanel / ProviderInstanceCard / ProviderModelsSection:
 * the instance list, the selected instance's editor, and the exact writes each control sends.
 */
import { describe, expect, setSystemTime, test } from "bun:test";

import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, T3State, type ServerConfig } from "../../src/t3-bridge/index.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import { createHarness, createUiTestApp, screenText, setEnvironmentServerSettings } from "./testUtils.ts";
import {
  calls,
  CLAUDE,
  clickText,
  CODEX,
  highlight,
  highlighted,
  liveProvider,
  model,
  openProviders,
  pageRows,
  pageText,
  providersHarness,
  rowById,
  type ProvidersFixture,
} from "./providersPageHarness.ts";

describe("Providers page scope and access", () => {
  test("without a connected environment the page says how to get one", () => {
    const harness = createHarness({ modal: { kind: "settings" }, clientSettings: DEFAULT_CLIENT_SETTINGS });
    const app = openProviders(harness);
    expect(screenText(app)).toContain("Connect an environment to set up its providers.");
    expect(screenText(app)).not.toContain("Compact idle threads");
  });

  test("while the session's permissions load, a placeholder replaces the list and the Advanced section", () => {
    const app = openProviders(providersHarness({ environment: { providerOperateAccess: "pending" } }));
    const screen = screenText(app);
    expect(screen).toContain("Loading provider settings");
    expect(screen).toContain("Checking what this session is allowed to change.");
    expect(screen).not.toContain("Codex");
    expect(screen).not.toContain("Compact idle threads");
  });

  test("a session without provider access sees the list read-only, with no Add provider and inert switches", () => {
    const harness = providersHarness({ environment: { providerOperateAccess: "denied" } });
    const app = openProviders(harness);
    expect(pageText(harness)).toContain(
      "Limited permissions | This session can view test-env's providers but can't change their settings.",
    );
    expect(pageText(harness)).not.toContain("Add provider");
    expect(rowById(harness, "providers:display-name:codex")?.readOnly).toBe(true);
    expect(rowById(harness, "providers:enabled:codex")?.readOnly).toBe(true);
    highlight(app, harness, "providers:instance:codex");
    app.press("space");
    expect(calls(harness, "providerInstances.update")).toEqual([]);
  });
});

describe("Providers list", () => {
  test("each instance shows its version and status; the detail of the first one has the switch", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", enabled: true } } } });
    const app = openProviders(harness);
    const screen = screenText(app);
    // Beside a green dot the plan alone says it is signed in.
    expect(screen).toMatch(/▸ .*Codex v0\.98\.0 +● ChatGPT Plus/);
    expect(screen).toMatch(/Claude +● Needs attention/);
    expect(screen).not.toContain("[● On]");
    expect(screen).toContain("Add provider");
    // The detail follows the list, starting with the first instance.
    expect(rowById(harness, "providers:editor:codex")?.description).toBe("v0.98.0 · Signed in · ChatGPT Plus");
    expect(rowById(harness, "providers:enabled:codex")?.valueText).toBe("On");
    expect(highlighted(harness)).toBe("providers:instance:codex");
  });

  test("the detail's switch turns the instance off with one instance update, keeping its config", () => {
    const harness = providersHarness({
      settings: { providerInstances: { codex: { driver: "codex", enabled: true, config: { homePath: "/x" } } } },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:enabled:codex");
    app.press("enter");
    expect(calls(harness, "providerInstances.update")).toEqual([
      [
        "providerInstances.update",
        "env",
        "codex",
        { driver: "codex", enabled: true, config: { homePath: "/x" } },
        { driver: "codex", enabled: false, config: { homePath: "/x" } },
      ],
    ]);
  });

  test("Enter or a click on another instance shows it in the editor and moves there", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    app.press("down");
    expect(highlighted(harness)).toBe("providers:instance:claudeAgent");
    app.press("enter");
    expect(screenText(app)).toMatch(/▸ .*Claude/);
    expect(screenText(app)).toContain("Needs attention");
    expect(pageText(harness)).toContain("Rate limited");
    // The highlight lands on the detail's first control.
    expect(highlighted(harness)).toBe("providers:enabled:claudeAgent");
    highlight(app, harness, "providers:instance:codex");
    clickText(app, "Codex v0.98.0");
    expect(highlighted(harness)).toBe("providers:enabled:codex");
  });

  test("Refresh re-probes the environment, and Add provider opens the wizard for it", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    clickText(app, "[Checked", "Refresh provider status");
    expect(calls(harness, "providerInstances.refresh")).toEqual([["providerInstances.refresh", "env"]]);
    clickText(app, "[Add]", "Add provider");
    expect(calls(harness, "openAddProvider")).toEqual([["openAddProvider", "env", { returnTo: "settings" }]]);
  });

  test("the Checked label moves on by itself, as web's relative time does", async () => {
    const now = Date.parse("2026-12-11T12:00:00.000Z");
    setSystemTime(now);
    try {
      const checkedAt = new Date(now - 59_950).toISOString();
      const harness = providersHarness({ providers: [liveProvider("codex", "codex", { checkedAt })] });
      const app = openProviders(harness);
      expect(rowById(harness, "providers:action:refresh")?.valueText).toBe("Checked just now");
      // Nothing else changes: the page's own timer, due in 50 ms, rebuilds the label.
      setSystemTime(now + 50);
      await new Promise((resolve) => setTimeout(resolve, 200));
      app.settle();
      expect(rowById(harness, "providers:action:refresh")?.valueText).toBe("Checked 1m ago");
      expect(screenText(app)).toContain("[Checked 1m ago]");
    } finally {
      setSystemTime();
    }
  });

  test("a policy that allows no driver leaves nothing to add", () => {
    const harness = providersHarness();
    harness.state = {
      ...harness.state,
      environments: harness.state.environments?.map((environment) => ({
        ...environment,
        serverConfig: {
          ...environment.serverConfig!,
          // The schema wants a non-empty list, but web still guards an empty one.
          managedPolicy: { organization: "Acme", lockedSettings: [], limits: { providers: { allowedDrivers: [] } } },
        } as unknown as ServerConfig,
      })),
    };
    openProviders(harness);
    expect(pageText(harness)).not.toContain("Add provider");
  });
});

describe("Provider editor", () => {
  test("the account email is redacted until revealed", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    expect(screenText(app)).toContain("Signed in as ");
    expect(screenText(app)).not.toContain("someone@example.com");
    clickText(app, "[Reveal email]");
    expect(screenText(app)).toContain("Signed in as someone@example.com");
  });

  test("display name and accent color edits send the whole instance, trimmed and normalized", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", displayName: "Old", accentColor: "#112233" } } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:display-name:codex");
    app.press("enter");
    app.press("ctrl+u");
    app.type("  Work  ");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "codex", displayName: "Work", accentColor: "#112233" });
    // An empty name drops the key, as web's DraftInput commit does.
    app.press("enter");
    app.press("ctrl+u");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "codex", accentColor: "#112233" });

    highlight(app, harness, "providers:accent-color:codex");
    app.press("enter");
    app.press("ctrl+u");
    app.type("blue");
    app.press("enter");
    expect(screenText(app)).toContain("Enter a hex color like #2563eb.");
    app.press("ctrl+u");
    app.type("#AABBCC");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "codex", displayName: "Old", accentColor: "#AABBCC" });
    // An empty colour clears it.
    app.press("enter");
    app.press("ctrl+u");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "codex", displayName: "Old" });
  });

  test("usage access says what it reads and writes allowed or denied", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    app.press("down");
    app.press("enter");
    expect(rowById(harness, "providers:usage-access:claudeAgent")?.description).toBe(
      T3State.UsageAccessState.usageAccessReadsSentence("claudeAgent")!,
    );
    highlight(app, harness, "providers:usage-access:claudeAgent");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "claudeAgent", usageAccess: "allowed" });
  });

  test("an added instance is removed only after its confirmation", () => {
    const work = { driver: "codex", displayName: "Work" };
    const harness = providersHarness({
      providers: [CODEX, liveProvider("codex_work", "codex")],
      settings: { providerInstances: { codex_work: work } },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:codex_work");
    app.press("enter");
    highlight(app, harness, "providers:remove:codex_work");
    clickText(app, "[Remove]", "Remove provider");
    expect(pageText(harness)).toContain("Remove the Work provider? | Its saved settings, including any custom command, will be removed.");
    expect(highlighted(harness)).toBe("providers:confirm:codex_work");
    expect(calls(harness, "providerInstances.remove")).toEqual([]);
    highlight(app, harness, "providers:confirm-cancel:codex_work");
    clickText(app, "[Cancel]", "No, keep it");
    expect(pageText(harness)).not.toContain("Remove the Work provider?");
    expect(highlighted(harness)).toBe("providers:remove:codex_work");
    clickText(app, "[Remove]", "Remove provider");
    clickText(app, "[Remove]", "Yes, remove it");
    expect(calls(harness, "providerInstances.remove")).toEqual([
      ["providerInstances.remove", "env", { instanceId: "codex_work", driver: "codex", explicitInstance: work, isDefault: false }],
    ]);
  });

  test("a configured default slot resets to its driver's defaults, warning when that turns it off", () => {
    const opencode = { driver: "opencode", enabled: true };
    const harness = providersHarness({
      providers: [liveProvider("opencode", "opencode"), CODEX],
      settings: { providerInstances: { opencode } },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:opencode");
    app.press("enter");
    highlight(app, harness, "providers:remove:opencode");
    clickText(app, "[Reset]", "Reset to defaults");
    expect(pageText(harness)).toContain(
      "Reset the OpenCode provider to its defaults? | Its saved settings, including any custom command, will be removed. It will also be turned off.",
    );
    clickText(app, "[Reset]", "Yes, reset it");
    expect(calls(harness, "providerInstances.remove")).toEqual([
      ["providerInstances.remove", "env", { instanceId: "opencode", driver: "opencode", explicitInstance: opencode, isDefault: true }],
    ]);
  });

  test("runtime fields write the instance config, and an unknown driver keeps its config untouched", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", config: { launchArgs: "--x" } } } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:config:codex:homePath");
    app.press("enter");
    app.type("/home/codex");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      driver: "codex",
      config: { launchArgs: "--x", homePath: "/home/codex" },
    });

    const legacy = providersHarness({
      providers: [CODEX, liveProvider("legacy", "someFutureDriver")],
      settings: { providerInstances: { legacy: { driver: "someFutureDriver", config: { a: 1 } } } },
    });
    const legacyApp = openProviders(legacy);
    highlight(legacyApp, legacy, "providers:instance:legacy");
    legacyApp.press("enter");
    expect(pageText(legacy)).toContain(
      "Not supported | This provider uses someFutureDriver, which this version of T3 Code doesn't include. Its settings are kept.",
    );
    expect(pageText(legacy)).not.toContain("Models");
  });

  test("a local ACP command's arguments are added, edited and removed as the whole list", () => {
    const local = { driver: "acpRegistry", enabled: true, displayName: "Local ACP", config: { source: "local", commandPath: "dsh", commandArgs: ["--acp"] } };
    const harness = providersHarness({
      providers: [liveProvider("local_acp", "acpRegistry")],
      settings: { providerInstances: { local_acp: local } },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:local_acp");
    app.press("enter");
    expect(pageText(harness)).toContain("Arguments | Add argument | One literal argument per row, in launch order.");
    expect(rowById(harness, "providers:arg:local_acp:0")?.valueText).toBe("--acp");
    highlight(app, harness, "providers:args:local_acp");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      ...local,
      config: { source: "local", commandPath: "dsh", commandArgs: ["--acp", ""] },
    });
    highlight(app, harness, "providers:arg:local_acp:0");
    app.press("enter");
    app.press("ctrl+u");
    app.type("--stdio");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      ...local,
      config: { source: "local", commandPath: "dsh", commandArgs: ["--stdio"] },
    });
    app.press("r");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      ...local,
      config: { source: "local", commandPath: "dsh", commandArgs: [] },
    });
  });

  test("environment variables publish the whole list: add, replace a value, mark plain text, remove", () => {
    const harness = providersHarness({
      settings: {
        providerInstances: {
          codex: { driver: "codex", environment: [{ name: "SAVED_KEY", value: "", sensitive: true, valueRedacted: true }] },
        },
      },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:env-add:codex");
    app.press("enter");
    app.type("9BAD");
    app.press("enter");
    expect(screenText(app)).toContain("Use letters, numbers, and underscores for the name");
    app.press("ctrl+u");
    app.type("API_BASE");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      driver: "codex",
      environment: [
        { name: "SAVED_KEY", value: "", sensitive: true, valueRedacted: true },
        { name: "API_BASE", value: "", sensitive: true },
      ],
    });

    // A stored secret keeps its value on an empty commit and cannot be marked plain until replaced.
    highlight(app, harness, "providers:env:codex:SAVED_KEY");
    expect(rowById(harness, "providers:env:codex:SAVED_KEY")?.valueText).toBe("Configured");
    app.press("s");
    app.press("enter");
    app.type("new-secret");
    expect(screenText(app)).toContain("••••••••••");
    expect(screenText(app)).not.toContain("new-secret");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      driver: "codex",
      environment: [{ name: "SAVED_KEY", value: "new-secret", sensitive: true, valueRedacted: false }],
    });
    app.press("r");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "codex" });
    expect(calls(harness, "providerInstances.update")).toHaveLength(3);
  });

  test("a plain variable toggles to sensitive with web's redaction flags", () => {
    const plain = { name: "PLAIN", value: "1", sensitive: false };
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", environment: [plain] } } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:env:codex:PLAIN");
    clickText(app, "[Plain text]", "PLAIN");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      driver: "codex",
      environment: [{ name: "PLAIN", value: "1", sensitive: true }],
    });
  });
});

describe("Provider editor fields", () => {
  test("an empty field shows the form's placeholder as it is, as web's input does, and a value replaces it", () => {
    const harness = providersHarness({
      settings: { providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: "/opt/claude" } } } },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:claudeAgent");
    app.press("enter");
    const launchArgs = rowById(harness, "providers:config:claudeAgent:launchArgs");
    expect([launchArgs?.placeholder, launchArgs?.description]).toEqual(["e.g. --chrome", "Extra arguments for claude."]);
    expect(rowById(harness, "providers:config:claudeAgent:homePath")?.placeholder).toBe("~/.claude");
    const line = (label: string) => app.screen().find((candidate) => candidate.includes(label)) ?? "";
    highlight(app, harness, "providers:config:claudeAgent:launchArgs");
    expect(line("Launch arguments")).toMatch(/e\.g\. --chrome \[Edit\]/);
    expect(line("Command")).toMatch(/\/opt\/claude \[Edit\]/);
    expect(screenText(app)).not.toContain("e.g. e.g.");
    // The draft shows the placeholder until something is typed.
    app.press("enter");
    expect(screenText(app)).toMatch(/› ▏e\.g\. --chrome/);
    app.type("--x");
    expect(screenText(app)).toMatch(/› --x▏/);
    expect(screenText(app)).not.toMatch(/--x▏e\.g\./);
  });

  test("a select field cycles its options into the config, and its first option clears the key", () => {
    const harness = providersHarness({ settings: { providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true } } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:claudeAgent");
    app.press("enter");
    const select = rowById(harness, "providers:config:claudeAgent:idleCompaction");
    expect([select?.valueText, select?.choiceLabels]).toEqual([
      "Use default",
      ["Use default", "When you return", "Before the cache expires (beta)", "Never"],
    ]);
    highlight(app, harness, "providers:config:claudeAgent:idleCompaction");
    app.press("right");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      driver: "claudeAgent",
      enabled: true,
      config: { idleCompaction: "onReturn" },
    });

    const set = providersHarness({
      settings: { providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true, config: { idleCompaction: "onReturn" } } } },
    });
    const setApp = openProviders(set);
    highlight(setApp, set, "providers:instance:claudeAgent");
    setApp.press("enter");
    highlight(setApp, set, "providers:config:claudeAgent:idleCompaction");
    setApp.press("left");
    expect(calls(set, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "claudeAgent", enabled: true });
  });

  test("a secret config field is masked, shows Configured once saved, and r clears it", () => {
    const harness = providersHarness({
      providers: [liveProvider("opencode", "opencode")],
      settings: { providerInstances: { opencode: { driver: "opencode", enabled: true, config: { serverUrl: "http://x" } } } },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:opencode");
    app.press("enter");
    highlight(app, harness, "providers:config:opencode:serverPassword");
    expect(rowById(harness, "providers:config:opencode:serverPassword")?.reset).toBeUndefined();
    app.press("enter");
    app.type("hunter2");
    expect(screenText(app)).not.toContain("hunter2");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      driver: "opencode",
      enabled: true,
      config: { serverUrl: "http://x", serverPassword: "hunter2" },
    });

    const saved = providersHarness({
      providers: [liveProvider("opencode", "opencode")],
      settings: { providerInstances: { opencode: { driver: "opencode", enabled: true, config: { serverUrl: "http://x", serverPassword: "hunter2" } } } },
    });
    const savedApp = openProviders(saved);
    highlight(savedApp, saved, "providers:instance:opencode");
    savedApp.press("enter");
    expect(rowById(saved, "providers:config:opencode:serverPassword")?.valueText).toBe("Configured");
    highlight(savedApp, saved, "providers:config:opencode:serverPassword");
    // An empty entry keeps the saved secret.
    savedApp.press("enter");
    savedApp.press("enter");
    expect(calls(saved, "providerInstances.update")).toEqual([]);
    savedApp.press("r");
    expect(calls(saved, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "opencode", enabled: true, config: { serverUrl: "http://x" } });
  });

  test("a key provider's signed-out account offers the key, and names the environment instead once there are two", () => {
    const account = (environments: number) => {
      const harness = providersHarness({
        providers: [liveProvider("kiro", "kiro", { auth: { status: "unauthenticated" }, setup: { canAuthenticate: true, canInstall: false } })],
        settings: { providerInstances: { kiro: { driver: "kiro", enabled: true } } },
      });
      const local = harness.state.environments![0]!;
      if (environments === 2) harness.state = { ...harness.state, environments: [local, { ...local, environmentId: "env-remote", label: "remote" }] as never };
      const app = openProviders(harness);
      highlight(app, harness, "providers:instance:kiro");
      app.press("enter");
      return rowById(harness, "providers:account:kiro")?.description;
    };
    expect(account(1)).toContain("API key");
    expect(account(2)).toBe("Sign in to use it on test-env.");
  });

  test("a driver's environment field writes its variable, keeps a saved secret on an empty entry, and r removes it", () => {
    const harness = providersHarness({
      providers: [liveProvider("kiro", "kiro")],
      settings: { providerInstances: { kiro: { driver: "kiro", enabled: true } } },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:kiro");
    app.press("enter");
    highlight(app, harness, "providers:use-sign-in-key:kiro");
    app.press("enter");
    highlight(app, harness, "providers:sign-in-key:kiro");
    app.press("enter");
    app.type("  key-1 ");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      driver: "kiro",
      enabled: true,
      environment: [{ name: "KIRO_API_KEY", value: "key-1", sensitive: true }],
    });

    const saved = providersHarness({
      providers: [liveProvider("kiro", "kiro")],
      settings: {
        providerInstances: {
          kiro: { driver: "kiro", enabled: true, environment: [{ name: "KIRO_API_KEY", value: "", sensitive: true, valueRedacted: true }] },
        },
      },
    });
    const savedApp = openProviders(saved);
    highlight(savedApp, saved, "providers:instance:kiro");
    savedApp.press("enter");
    expect(rowById(saved, "providers:sign-in-key:kiro")?.valueText).toBe("Configured");
    highlight(savedApp, saved, "providers:sign-in-key:kiro");
    savedApp.press("enter");
    savedApp.press("enter");
    expect(calls(saved, "providerInstances.update")).toEqual([]);
    savedApp.press("r");
    expect(calls(saved, "providerInstances.update").at(-1)?.[4]).toEqual({ driver: "kiro", enabled: true });
  });
});

describe("Provider models", () => {
  const manyModels = Array.from({ length: 10 }, (_, index) => model(`m-${index}`, `Model ${index}`));

  test("models list favourites first and hidden last, with web's counts", () => {
    const harness = providersHarness({
      settings: {
        favorites: [{ provider: "codex", model: "gpt-5.3" }],
        providerModelPreferences: { codex: { hiddenModels: ["gpt-5.4-mini"], modelOrder: [] } },
      },
    });
    openProviders(harness);
    expect(rowById(harness, "providers:models-bulk:codex")?.label).toBe("Hide all");
    const models = pageRows(harness).flatMap((row) =>
      row.id.startsWith("providers:model:") ? [row.label] : row.id.startsWith("providers:info:group-") ? [`— ${row.label}`] : [],
    );
    expect(models).toEqual(["— Favorites", "GPT-5.3", "— All", "GPT-5.4", "— Hidden from picker", "GPT-5.4 Mini"]);
  });

  test("f favourites, h hides with one model, and [ / ] move within the group", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    highlight(app, harness, "providers:model:codex:gpt-5.4-mini");
    app.press("f");
    expect(calls(harness, "toggleModelFavorite")).toEqual([["toggleModelFavorite", "codex", "gpt-5.4-mini", "env"]]);
    app.press("h");
    expect(calls(harness, "updateModelPreferences").at(-1)).toEqual([
      "updateModelPreferences",
      { setModelsHidden: [{ provider: "codex", model: "gpt-5.4-mini", hidden: true }] },
      "env",
    ]);
    app.press("[");
    expect(calls(harness, "updateModelPreferences").at(-1)).toEqual([
      "updateModelPreferences",
      { setProviderModelOrder: { provider: "codex", modelOrder: ["gpt-5.4-mini", "gpt-5.4", "gpt-5.3"] } },
      "env",
    ]);
    clickText(app, "[↓]", "GPT-5.4 Mini");
    expect(calls(harness, "updateModelPreferences").at(-1)).toEqual([
      "updateModelPreferences",
      { setProviderModelOrder: { provider: "codex", modelOrder: ["gpt-5.4", "gpt-5.3", "gpt-5.4-mini"] } },
      "env",
    ]);
  });

  test("a model hidden on its own keeps its place until the list regroups", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    const groups = () =>
      pageRows(harness).flatMap((row) =>
        row.id.startsWith("providers:model:") ? [row.label] : row.id.startsWith("providers:info:group-") ? [`— ${row.label}`] : [],
      );
    highlight(app, harness, "providers:model:codex:gpt-5.4");
    app.press("h");
    // The server echoes the hidden model; the row stays where it was, marked hidden.
    setEnvironmentServerSettings(harness, "env", {
      ...DEFAULT_SERVER_SETTINGS,
      providerModelPreferences: { codex: { hiddenModels: ["gpt-5.4"], modelOrder: [] } },
    } as never);
    app.press("down");
    expect(groups()).toEqual(["GPT-5.4", "GPT-5.4 Mini", "GPT-5.3"]);
    expect(rowById(harness, "providers:model:codex:gpt-5.4")?.model?.hidden).toBe(true);
    // Showing the editor again regroups it under Hidden from picker.
    highlight(app, harness, "providers:instance:codex");
    app.press("enter");
    expect(groups()).toEqual(["GPT-5.4 Mini", "GPT-5.3", "— Hidden from picker", "GPT-5.4"]);
  });

  test("Hide all hides every built-in model in one write and offers Undo; Show all shows them again", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    highlight(app, harness, "providers:models-bulk:codex");
    clickText(app, "[Hide]", "Hide all");
    const all = (hidden: boolean) => ({
      setModelsHidden: ["gpt-5.4", "gpt-5.4-mini", "gpt-5.3"].map((slug) => ({ provider: "codex", model: slug, hidden })),
    });
    expect(calls(harness, "updateModelPreferences")).toEqual([["updateModelPreferences", all(true), "env"]]);
    highlight(app, harness, "providers:models-bulk-undo:codex");
    app.press("enter");
    expect(calls(harness, "updateModelPreferences").at(-1)?.[1]).toEqual(all(false));

    const hidden = providersHarness({
      settings: { providerModelPreferences: { codex: { hiddenModels: ["gpt-5.4", "gpt-5.4-mini", "gpt-5.3"], modelOrder: [] } } },
    });
    const hiddenApp = openProviders(hidden);
    highlight(hiddenApp, hidden, "providers:models-bulk:codex");
    expect(rowById(hidden, "providers:models-bulk:codex")?.label).toBe("Show all");
    hiddenApp.press("enter");
    expect(calls(hidden, "updateModelPreferences").at(-1)?.[1]).toEqual(all(false));
  });

  test("the filter appears past eight models, narrows by name or slug, and Esc clears it", () => {
    const fewHarness = providersHarness();
    openProviders(fewHarness);
    expect(pageText(fewHarness)).not.toContain("Filter models");
    const harness = providersHarness({ providers: [liveProvider("codex", "codex", { models: manyModels }), CLAUDE] });
    const app = openProviders(harness);
    highlight(app, harness, "providers:filter:models");
    app.press("enter");
    app.type("model 1");
    const shownModels = () => pageRows(harness).filter((row) => row.kind === "model");
    expect(shownModels().map((row) => row.label)).toEqual(["Model 1"]);
    expect(rowById(harness, "providers:filter:models")?.description).toBe("1 of 10 models · Esc clears");
    // Moving models needs the whole list, so a filter hides the move controls.
    expect(shownModels()[0]?.model?.moveUp).toBeUndefined();
    app.press("escape");
    expect(shownModels()).toHaveLength(10);
    expect(harness.calls.filter((call) => String(call[0]).startsWith("update"))).toEqual([]);
  });

  test("a custom model is added once validated, and removed with its order and favourite", async () => {
    const instance = { driver: "codex", config: { customModels: ["my-custom"] } };
    const harness = providersHarness({
      settings: {
        providerInstances: { codex: instance },
        favorites: [{ provider: "codex", model: "my-custom" }],
        providerModelPreferences: { codex: { hiddenModels: [], modelOrder: ["my-custom", "gpt-5.4"] } },
      },
    });
    const app = openProviders(harness);
    highlight(app, harness, "providers:add-custom-model:codex");
    app.press("enter");
    app.type("gpt-5.4");
    app.press("enter");
    expect(screenText(app)).toContain("That model is already built in.");
    app.press("ctrl+u");
    app.type("my-custom");
    app.press("enter");
    expect(screenText(app)).toContain("That custom model is already saved.");
    app.press("ctrl+u");
    app.type("  new-model ");
    app.press("enter");
    // The draft stays open until the save settles, then closes.
    expect(debugSettingsUiState(harness.actions).editing?.saving).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(debugSettingsUiState(harness.actions).editing).toBeUndefined();
    expect(calls(harness, "providerInstances.saveCustomModels")).toEqual([
      [
        "providerInstances.saveCustomModels",
        "env",
        "codex",
        instance,
        [
          { slug: "my-custom", name: "my-custom", capabilities: null },
          { slug: "new-model", name: "new-model", capabilities: null },
        ],
      ],
    ]);

    highlight(app, harness, "providers:model:codex:my-custom");
    app.press("e");
    expect(calls(harness, "openCustomModelEditor")).toEqual([["openCustomModelEditor", "env", "codex", "my-custom", { returnTo: "settings" }]]);
    app.press("x");
    expect(pageText(harness)).toContain("Remove my-custom? | This also removes its options, favorite and place in the list.");
    highlight(app, harness, "providers:model-confirm:codex");
    app.press("enter");
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls(harness, "providerInstances.saveCustomModels").at(-1)).toEqual(["providerInstances.saveCustomModels", "env", "codex", instance, []]);
    expect(calls(harness, "updateModelPreferences").slice(-1)).toEqual([
      [
        "updateModelPreferences",
        {
          setProviderModelOrder: { provider: "codex", modelOrder: ["gpt-5.4"] },
          setModelFavorites: [{ provider: "codex", model: "my-custom", favorite: false }],
        },
        "env",
      ],
    ]);
  });

  test("Esc closes the Add custom model input without saving", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    highlight(app, harness, "providers:add-custom-model:codex");
    app.press("enter");
    app.type("draft-model");
    app.press("escape");
    expect(debugSettingsUiState(harness.actions).editing).toBeUndefined();
    expect(calls(harness, "providerInstances.saveCustomModels")).toEqual([]);
    expect(pageText(harness)).not.toContain("draft-model");
  });

  test("custom models stay shown in the picker, and Antigravity takes none", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", config: { customModels: ["my-custom"] } } } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:model:codex:my-custom");
    expect(screenText(app)).toMatch(/my-custom +custom/);
    app.press("h");
    expect(calls(harness, "updateModelPreferences")).toEqual([]);
    const antigravity = providersHarness({
      providers: [CODEX, liveProvider("antigravity", "antigravity")],
      settings: { providerInstances: { antigravity: { driver: "antigravity", enabled: true } } },
    });
    const antigravityApp = openProviders(antigravity);
    highlight(antigravityApp, antigravity, "providers:instance:antigravity");
    antigravityApp.press("enter");
    expect(pageText(antigravity)).toContain("Models");
    expect(pageText(antigravity)).not.toContain("Add custom model");
  });

  test("a row the server adds above the highlight leaves the highlight on its row", () => {
    const harness = providersHarness();
    const app = openProviders(harness);
    highlight(app, harness, "providers:add-custom-model:codex");
    // The server echoes a saved custom model: its row appears in the list.
    setEnvironmentServerSettings(harness, "env", {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: { codex: { driver: "codex", config: { customModels: ["new-model"] } } },
    } as never);
    app.frame.redraw();
    app.settle();
    expect(rowById(harness, "providers:model:codex:new-model")).toBeDefined();
    expect(highlighted(harness)).toBe("providers:add-custom-model:codex");
  });

  test("a row the server removes above the highlight leaves the highlight on its row, not on the instance", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", config: { customModels: ["my-custom"] } } } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:add-custom-model:codex");
    setEnvironmentServerSettings(harness, "env", { ...DEFAULT_SERVER_SETTINGS, providerInstances: { codex: { driver: "codex" } } } as never);
    app.frame.redraw();
    app.settle();
    expect(rowById(harness, "providers:model:codex:my-custom")).toBeUndefined();
    expect(highlighted(harness)).toBe("providers:add-custom-model:codex");
  });

  test("a dialog opened from the page returns to the row it was opened from, scrolled as it was", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", config: { customModels: ["my-custom"] } } } } });
    const app = createUiTestApp(harness, { columns: 130, rows: 30 });
    for (let count = 0; count < 5; count++) app.press("down");
    app.press("tab");
    highlight(app, harness, "providers:model:codex:my-custom");
    const offset = debugSettingsUiState(harness.actions).rowOffsets.providers;
    expect(offset).toBeGreaterThan(0);
    const draw = () => {
      app.frame.redraw();
      app.settle();
    };
    harness.state = {
      ...harness.state,
      modal: { kind: "custom-model-editor", environmentId: "env", instanceId: "codex", slug: "my-custom", returnTo: "settings" },
    };
    draw();
    draw();
    expect(screenText(app)).toContain("Custom model · my-custom");
    harness.state = { ...harness.state, modal: { kind: "settings" } };
    draw();
    expect(highlighted(harness)).toBe("providers:model:codex:my-custom");
    expect(debugSettingsUiState(harness.actions).rowOffsets.providers).toBe(offset);
  });

  test("closing Settings and opening it again starts the page afresh", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", config: { customModels: ["my-custom"] } } } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:model:codex:my-custom");
    const draw = () => {
      app.frame.redraw();
      app.settle();
    };
    harness.state = { ...harness.state, modal: { kind: "none" } };
    draw();
    harness.state = { ...harness.state, modal: { kind: "settings" } };
    draw();
    expect(highlighted(harness)).toBe("providers:instance:codex");
  });

  test("when the highlighted row goes away the highlight takes the row now in its place", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", config: { customModels: ["my-custom"] } } } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:model:codex:my-custom");
    setEnvironmentServerSettings(harness, "env", { ...DEFAULT_SERVER_SETTINGS, providerInstances: { codex: { driver: "codex" } } } as never);
    app.frame.redraw();
    app.settle();
    // The custom model was the last row of the list, so the next section's first control takes its place.
    expect(highlighted(harness)).toBe("providers:action:usage-source-add-hub");
  });
});

describe("Providers Advanced section", () => {
  test("Compact idle threads reads an older server's switch, writes the mode, and resets to the default mode", () => {
    const harness = providersHarness({ settings: { compactIdleThreads: true } });
    const app = openProviders(harness);
    expect(rowById(harness, "server.idleCompaction")?.valueText).toBe("Before the cache expires (beta)");
    highlight(app, harness, "server.idleCompaction");
    app.press("right");
    // A server that keeps only the on/off switch cannot store "Never", so it is not offered there.
    expect(calls(harness, "updateScopedSettings").at(-1)).toEqual(["updateScopedSettings", { idleCompaction: "onReturn" }]);
    app.press("r");
    expect(calls(harness, "updateScopedSettings").at(-1)).toEqual(["updateScopedSettings", { idleCompaction: "onReturn" }]);
    // The default mode has nothing to reset.
    const fresh = providersHarness();
    openProviders(fresh);
    expect(rowById(fresh, "server.idleCompaction")?.valueText).toBe("When you return");
    expect(rowById(fresh, "server.idleCompaction")?.reset).toBeUndefined();
  });

  test("Compact idle threads sits under Advanced with web's description", () => {
    const harness = providersHarness();
    openProviders(harness);
    const ids = pageRows(harness).map((row) => row.id);
    // ProviderSettingsPanel's Advanced section: the auto update switch, the health check interval, then CompactIdleThreadsRow.
    expect(ids.slice(-4)).toEqual(["providers:section:advanced", "providers:advanced:auto-update", "providers:advanced:health-check-interval", "server.idleCompaction"]);
    expect(rowById(harness, "server.idleCompaction")?.description).toContain(
      "When to compact an idle Claude thread over 200,000 tokens: after you return, just before its prompt cache expires, or never.",
    );
  });
});

describe("Providers on another environment", () => {
  test("the Environment axis shows another connected environment's providers, as web's scoped page does", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", enabled: true } } } });
    const local = harness.state.environments![0]!;
    const remoteConfig = {
      ...local.serverConfig!,
      environment: { ...local.serverConfig!.environment, label: "remote" },
      providers: [liveProvider("opencode", "opencode")],
      settings: { ...DEFAULT_SERVER_SETTINGS, providerInstances: { opencode: { driver: "opencode", enabled: true } } },
    } as unknown as ServerConfig;
    harness.state = {
      ...harness.state,
      environments: [local, { ...local, environmentId: "env-remote", label: "remote", serverConfig: remoteConfig }] as never,
    };
    const app = openProviders(harness);
    expect(rowById(harness, "providers:section:providers")?.description).toBe("test-env");
    highlight(app, harness, "providers:scope:environment");
    app.press("right");
    expect(rowById(harness, "providers:section:providers")?.description).toBe("remote");
    expect(pageRows(harness).filter((row) => row.kind === "provider").map((row) => row.id)).toContain("providers:instance:opencode");
    highlight(app, harness, "providers:instance:opencode");
    app.press("enter");
    highlight(app, harness, "providers:enabled:opencode");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.slice(1, 3)).toEqual(["env-remote", "opencode"]);
  });
});

describe("Providers on a project page", () => {
  const project = {
    environmentId: "env",
    id: "project-a",
    title: "app",
    workspaceRoot: "/work/app",
    repositoryIdentity: {
      canonicalKey: "github.com/acme/app",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/app.git" },
      displayName: "app",
    },
  };

  function projectPage(fixture: ProvidersFixture) {
    const harness = providersHarness({ ...fixture, state: { rawProjects: [project] as never } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:scope:project");
    app.press("right");
    return { harness, app };
  }

  test("the switch writes the project's override, says it applies over the device, and r follows the device again", () => {
    const { harness, app } = projectPage({
      capabilities: { projectProviderInstanceOverrides: true },
      settings: {
        providerInstances: { codex: { driver: "codex", enabled: true } },
        projectSettingsOverrides: { "project-a": { providerInstances: { codex: { enabled: false } } } },
      },
    });
    expect(rowById(harness, "providers:instance:codex")?.provider?.enabled).toBe(false);
    const toggle = rowById(harness, "providers:enabled:codex");
    expect(toggle?.valueText).toBe("Off");
    expect(toggle?.description).toContain("Overridden for this project · Device On · Turning it on or off applies to this project.");

    highlight(app, harness, "providers:enabled:codex");
    app.press("enter");
    expect(calls(harness, "providerInstances.writeProjectOverride")).toEqual([
      ["providerInstances.writeProjectOverride", "env", ["project-a"], "codex", true],
    ]);
    expect(calls(harness, "providerInstances.update")).toEqual([]);

    app.press("r");
    expect(calls(harness, "providerInstances.writeProjectOverride").at(-1)).toEqual([
      "providerInstances.writeProjectOverride",
      "env",
      ["project-a"],
      "codex",
      undefined,
    ]);
    // An instance without its own override follows the device and has nothing to reset.
    highlight(app, harness, "providers:instance:claudeAgent");
    app.press("enter");
    const claude = rowById(harness, "providers:enabled:claudeAgent");
    expect(claude?.description).not.toContain("Overridden");
    expect(claude?.reset).toBeUndefined();
  });

  test("an older server without project overrides cannot take a choice for the project, and says why", () => {
    const { harness } = projectPage({ settings: { providerInstances: { codex: { driver: "codex", enabled: true } } } });
    const toggle = rowById(harness, "providers:enabled:codex");
    expect(toggle?.readOnly).toBe(true);
    expect(toggle?.description).toContain("This environment does not support this setting. Update T3 Code on it.");
  });

  test("without settings:write the project switch is inert", () => {
    const { harness, app } = projectPage({
      capabilities: { projectProviderInstanceOverrides: true },
      environment: { settingsWriteAllowed: false },
      settings: { projectSettingsOverrides: { "project-a": { providerInstances: { codex: { enabled: false } } } } },
    });
    expect(rowById(harness, "providers:enabled:codex")?.description).toContain("Overridden for this project");
    expect(rowById(harness, "providers:enabled:codex")?.readOnly).toBe(true);
    highlight(app, harness, "providers:instance:codex");
    app.press("space");
    app.press("r");
    expect(calls(harness, "providerInstances.writeProjectOverride")).toEqual([]);
    expect(calls(harness, "providerInstances.update")).toEqual([]);
  });
});

describe("Providers page behaviour new at this upstream pin", () => {
  test("Automatically update provider CLIs writes autoUpdateProviders, and needs providers:manage", () => {
    const harness = providersHarness({ environment: { providersManageAllowed: true } });
    const patches: unknown[] = [];
    Object.assign(harness.actions, { updateEnvironmentSettings: async (patch: unknown) => void patches.push(patch) });
    const app = openProviders(harness);
    const enabled = DEFAULT_SERVER_SETTINGS.autoUpdateProviders;
    highlight(app, harness, "providers:advanced:auto-update");
    app.press("enter");
    expect(patches).toEqual([{ autoUpdateProviders: !enabled }]);

    const limited = providersHarness({ environment: { providersManageAllowed: false } });
    openProviders(limited);
    expect(rowById(limited, "providers:advanced:auto-update")?.readOnly).toBe(true);
  });

  test("a provider whose program is missing says which command failed and copies the install command", () => {
    const harness = providersHarness({
      providers: [liveProvider("pi", "pi", { installed: false, status: "error", auth: { status: "unknown" }, version: null })],
      settings: { providerInstances: { pi: { driver: "pi", enabled: true } } },
    });
    const copied: unknown[] = [];
    Object.assign(harness.actions, { providerUpdates: { copyInstallCommand: (...args: unknown[]) => void copied.push(args) } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:pi");
    app.press("enter");
    expect(rowById(harness, "providers:info:problem:pi")?.label).toBe("Can't start pi");
    highlight(app, harness, "providers:action:copy-install-command:pi");
    const command = rowById(harness, "providers:action:copy-install-command:pi")?.description;
    expect(command).toContain("pi-coding-agent");
    app.press("enter");
    expect(copied).toEqual([[command, "Pi"]]);
  });

  test("an instance switched to the Codex CLI offers the way back to its ChatGPT connection, after a question", () => {
    const instance = { driver: "codex", enabled: true, config: { setupMode: "existing", switchedFromChatGpt: true, homePath: "/h" } };
    const harness = providersHarness({ settings: { providerInstances: { codex: instance } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:codex-switch-back:codex");
    app.press("enter");
    expect(calls(harness, "providerInstances.update")).toEqual([]);
    highlight(app, harness, "providers:codex-switch-back:codex:confirm");
    app.press("enter");
    expect(calls(harness, "providerInstances.update").at(-1)?.[4]).toEqual({
      driver: "codex",
      enabled: true,
      config: { setupMode: "managed", homePath: "/h" },
    });
  });

  test("a long model list shows its first rows and Show all lists the rest", () => {
    const many = Array.from({ length: 30 }, (_, index) => model(`m-${index}`, `Model ${index}`));
    const harness = providersHarness({ providers: [liveProvider("codex", "codex", { models: many })] });
    const app = openProviders(harness);
    const listed = () => pageRows(harness).filter((row) => row.kind === "model").length;
    expect(listed()).toBe(20);
    highlight(app, harness, "providers:models-show-all:codex");
    expect(rowById(harness, "providers:models-show-all:codex")?.label).toBe("Show all 30 models");
    app.press("enter");
    expect(listed()).toBe(30);
    expect(rowById(harness, "providers:models-show-all:codex")?.label).toBe("Show less");
  });
});
