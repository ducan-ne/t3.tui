/**
 * Settings › Providers: the update actions (ProviderUpdatesAction.tsx, the version advisory of
 * ProviderInstanceCard.tsx), usage sources (UsageProviderSettings.tsx, AddUsageLimitSourceDialog.tsx), the
 * health check interval (ProviderSettingsPanel.tsx) and the sidebar's update pill
 * (SidebarProviderUpdatePill.tsx), through the keys a user presses and the exact calls they make.
 */
import { describe, expect, test } from "bun:test";
import * as Duration from "effect/Duration";

import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { updatingKey, type ProviderUpdatesView } from "../../src/state/providerUpdates.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";
import {
  calls,
  CLAUDE,
  CODEX,
  clickText,
  highlight,
  liveProvider,
  openProviders,
  pageText,
  providersHarness,
  rowById,
  type ProvidersFixture,
} from "./providersPageHarness.ts";

const advisory = (overrides: Record<string, unknown> = {}) => ({
  status: "behind_latest",
  currentVersion: "0.98.0",
  latestVersion: "1.2.0",
  updateCommand: "npm i -g @openai/codex",
  canUpdate: true,
  checkedAt: "2026-12-11T10:00:00.000Z",
  message: null,
  ...overrides,
});

const MANAGE = { providersManageAllowed: true };

/** Records what the page asks the update actions to do, and echoes server patches into the settings. */
function withUpdates(fixture: ProvidersFixture & { updates?: Partial<ProviderUpdatesView> } = {}): UiHarness {
  const { updates, ...rest } = fixture;
  const harness = providersHarness({
    ...rest,
    environment: { ...MANAGE, ...rest.environment },
    state: {
      ...rest.state,
      ...(updates === undefined ? {} : { providerUpdates: { checking: false, updatingAll: false, updating: [], pill: null, ...updates } }),
    },
  });
  const record = (name: string) => (...args: unknown[]) => {
    harness.calls.push([`providerUpdates.${name}`, ...args]);
    return Promise.resolve();
  };
  (harness.actions as { providerUpdates: unknown }).providerUpdates = {
    check: record("check"),
    runUpdateAll: record("runUpdateAll"),
    runProviderUpdate: record("runProviderUpdate"),
    copyUpdateCommand: record("copyUpdateCommand"),
    dismissPill: record("dismissPill"),
  };
  harness.actions.updateEnvironmentSettings = (patch, environmentId) => {
    harness.calls.push(["updateEnvironmentSettings", patch, environmentId]);
    return Promise.resolve();
  };
  return harness;
}

const environmentId = (harness: UiHarness) => harness.state.environments![0]!.environmentId;
const stale = liveProvider("codex", "codex", { version: "0.98.0", versionAdvisory: advisory(), models: [] });

describe("header update actions", () => {
  test("Check for provider updates refreshes catalogs through the update action, only for a session that can manage", () => {
    const harness = withUpdates();
    const app = openProviders(harness);
    expect(rowById(harness, "providers:action:check-updates")?.readOnly).toBeUndefined();
    highlight(app, harness, "providers:action:check-updates");
    app.press("enter");
    expect(calls(harness, "providerUpdates.check")).toEqual([["providerUpdates.check"]]);

    const limited = withUpdates({ environment: { providersManageAllowed: false } });
    openProviders(limited);
    expect(rowById(limited, "providers:action:check-updates")?.readOnly).toBe(true);
  });

  test("while it runs the row says so and cannot start a second run", () => {
    const harness = withUpdates({ updates: { checking: true } });
    openProviders(harness);
    expect(rowById(harness, "providers:action:check-updates")).toMatchObject({ valueText: "Checking…", readOnly: true });
  });

  test("Update all appears only while a manageable machine has a one-click update, listing what it would update", () => {
    const quiet = withUpdates();
    openProviders(quiet);
    expect(rowById(quiet, "providers:action:update-all")).toBeUndefined();

    const harness = withUpdates({ providers: [stale, CLAUDE] });
    const app = openProviders(harness);
    expect(rowById(harness, "providers:action:update-all")).toMatchObject({ valueText: "Update", description: "test-env: Codex" });
    highlight(app, harness, "providers:action:update-all");
    app.press("enter");
    expect(calls(harness, "providerUpdates.runUpdateAll")).toEqual([["providerUpdates.runUpdateAll"]]);
  });

  test("Update all stays hidden for a session that cannot manage providers, and for a manual-only update", () => {
    const limited = withUpdates({ providers: [stale], environment: { providersManageAllowed: false } });
    openProviders(limited);
    expect(rowById(limited, "providers:action:update-all")).toBeUndefined();
    const manual = withUpdates({ providers: [liveProvider("codex", "codex", { versionAdvisory: advisory({ canUpdate: false }) })] });
    openProviders(manual);
    expect(rowById(manual, "providers:action:update-all")).toBeUndefined();
  });

  test("while updating, the row reads Updating… and is inert, even after its candidates are gone", () => {
    const harness = withUpdates({ updates: { updatingAll: true } });
    openProviders(harness);
    expect(rowById(harness, "providers:action:update-all")).toMatchObject({ valueText: "Updating…", readOnly: true });
  });
});

describe("version advisory", () => {
  test("Update now runs the update for the instance", () => {
    const harness = withUpdates({ providers: [stale] });
    const app = openProviders(harness);
    expect(pageText(harness)).toContain("Update available | v0.98.0 → v1.2.0");
    expect(rowById(harness, "providers:action:update-now:codex")?.label).toBe("Update now");
    highlight(app, harness, "providers:action:update-now:codex");
    app.press("enter");
    expect(calls(harness, "providerUpdates.runProviderUpdate")).toEqual([
      ["providerUpdates.runProviderUpdate", environmentId(harness), stale],
    ]);
    // The command to run by hand shows only where T3 Code can't run the update, or its own try failed.
    expect(rowById(harness, "providers:action:copy-update-command:codex")).toBeUndefined();
  });

  test("an advisory with no one-click update offers only the manual command", () => {
    const harness = withUpdates({ providers: [liveProvider("codex", "codex", { versionAdvisory: advisory({ canUpdate: false }) })] });
    const app = openProviders(harness);
    expect(rowById(harness, "providers:action:update-now:codex")).toBeUndefined();
    expect(rowById(harness, "providers:action:copy-update-command:codex")).toBeDefined();
    highlight(app, harness, "providers:action:copy-update-command:codex");
    expect(rowById(harness, "providers:action:copy-update-command:codex")?.description).toContain("npm i -g @openai/codex");
    app.press("enter");
    expect(calls(harness, "providerUpdates.copyUpdateCommand")).toEqual([["providerUpdates.copyUpdateCommand", "npm i -g @openai/codex", "Codex"]]);
  });

  test("an unsupported version offers the recommended one when the server can install it", () => {
    const compatibility = {
      status: "unsupported",
      latestVersionStatus: "supported",
      message: "0.98 is too old for this app.",
      recommendedVersion: "1.1.0",
      recommendedRange: ">=1.1.0",
    };
    const installable = withUpdates({
      providers: [liveProvider("codex", "codex", { compatibilityAdvisory: compatibility, versionAdvisory: advisory({ canInstallVersion: true }) })],
    });
    const app = openProviders(installable);
    expect(rowById(installable, "providers:action:update-now:codex")?.label).toBe("Install v1.1.0");
    highlight(app, installable, "providers:action:update-now:codex");
    app.press("enter");
    expect(calls(installable, "providerUpdates.runProviderUpdate")).toEqual([
      ["providerUpdates.runProviderUpdate", environmentId(installable), expect.objectContaining({ instanceId: "codex" }), "1.1.0"],
    ]);

    const notInstallable = withUpdates({
      providers: [liveProvider("codex", "codex", { compatibilityAdvisory: compatibility, versionAdvisory: advisory({ canInstallVersion: false }) })],
    });
    openProviders(notInstallable);
    expect(pageText(notInstallable)).toContain("Unsupported");
    expect(rowById(notInstallable, "providers:action:update-now:codex")).toBeUndefined();
  });

  test("a broken launcher is offered a reinstall", () => {
    const harness = withUpdates({
      providers: [
        liveProvider("codex", "codex", {
          status: "error",
          version: null,
          message: "Missing optional dependency @openai/codex-darwin-arm64",
          versionAdvisory: advisory({ status: "unknown", latestVersion: null }),
        }),
      ],
    });
    openProviders(harness);
    expect(rowById(harness, "providers:info:advisory:codex")?.label).toBe("Reinstall needed");
    expect(rowById(harness, "providers:action:update-now:codex")?.label).toBe("Reinstall");
  });

  test("a running update shows its progress and is inert; a failed one shows why", () => {
    const running = withUpdates({
      providers: [
        liveProvider("codex", "codex", {
          versionAdvisory: advisory(),
          updateState: { status: "running", startedAt: null, finishedAt: null, message: "Installing 1.2.0", output: null },
        }),
      ],
    });
    openProviders(running);
    expect(rowById(running, "providers:action:update-now:codex")).toMatchObject({ label: "Updating", description: "Installing 1.2.0", readOnly: true });

    const dispatching = withUpdates({ providers: [stale], updates: { updating: [updatingKey(environmentId(running), "codex")] } });
    openProviders(dispatching);
    expect(rowById(dispatching, "providers:action:update-now:codex")).toMatchObject({ label: "Updating", description: "Starting update", readOnly: true });

    const failed = withUpdates({
      providers: [
        liveProvider("codex", "codex", {
          versionAdvisory: advisory(),
          updateState: { status: "failed", startedAt: null, finishedAt: "2026-12-11T10:00:00.000Z", message: "npm exited with 1", output: null },
        }),
      ],
    });
    openProviders(failed);
    // The alert says why, and the command to run by hand appears beside the button.
    expect(rowById(failed, "providers:info:advisory:codex")?.description).toContain("npm exited with 1");
    expect(rowById(failed, "providers:action:update-now:codex")?.label).toBe("Update now");
    expect(rowById(failed, "providers:action:copy-update-command:codex")).toBeDefined();
  });

  test("a read-only session cannot run the update, and is given the command instead", () => {
    const harness = withUpdates({ providers: [stale], environment: { providerOperateAccess: "denied" } });
    openProviders(harness);
    expect(rowById(harness, "providers:action:update-now:codex")).toBeUndefined();
    expect(rowById(harness, "providers:action:copy-update-command:codex")?.description).toBe("npm i -g @openai/codex");
  });

  test("the restart notice waits for an update in progress to end", () => {
    const succeeded = {
      status: "succeeded",
      startedAt: null,
      finishedAt: "2026-12-11T10:00:00.000Z",
      message: "Restart OpenCode to use 1.3.0.",
      output: null,
    };
    const harness = withUpdates({ providers: [liveProvider("codex", "codex", { version: "1.2.0", installedVersion: "1.3.0", updateState: succeeded })] });
    openProviders(harness);
    expect(rowById(harness, "providers:info:restart:codex")?.description).toBe("Restart OpenCode to use 1.3.0.");
    const updating = withUpdates({
      providers: [liveProvider("codex", "codex", { version: "1.2.0", installedVersion: "1.3.0", updateState: succeeded })],
      updates: { updating: [updatingKey(environmentId(harness), "codex")] },
    });
    openProviders(updating);
    expect(rowById(updating, "providers:info:restart:codex")).toBeUndefined();
  });
});

describe("usage sources", () => {
  const hub = { kind: "cliproxy", url: "https://hub.example.com", label: "Home hub", managementKey: "", enabled: true };
  const http = { kind: "http", url: "https://quota.example.com/limits", managementKey: "", enabled: false };

  test("lists each source with its kind, state and URL, or says there are none", () => {
    const empty = withUpdates();
    openProviders(empty);
    expect(pageText(empty)).toContain("No usage sources yet");
    const harness = withUpdates({ settings: { usageLimitSources: { "cliproxy-hub.example.com": hub, "http-quota.example.com": http } } });
    openProviders(harness);
    expect(rowById(harness, "providers:usage-source:cliproxy-hub.example.com")).toMatchObject({
      label: "Home hub",
      description: "CLIProxyAPI hub · https://hub.example.com",
    });
    expect(rowById(harness, "providers:usage-source:http-quota.example.com")).toMatchObject({
      label: "quota.example.com",
      description: "Off · HTTP quota source · https://quota.example.com/limits",
    });
  });

  test("s on a source turns it off, and on again, on its environment", () => {
    const source = { kind: "cliproxy" as const, url: "https://hub.example.com", managementKey: "", enabled: true };
    for (const enabled of [true, false]) {
      const harness = withUpdates({ settings: { usageLimitSources: { "hub.example.com": { ...source, enabled } } } });
      const app = openProviders(harness);
      highlight(app, harness, "providers:usage-source:hub.example.com");
      app.press("s");
      expect(calls(harness, "updateEnvironmentSettings")).toEqual([
        ["updateEnvironmentSettings", { usageLimitSources: { "hub.example.com": { ...source, enabled: !enabled } } }, environmentId(harness)],
      ]);
    }
  });

  test("a hub is added from its URL and management key, with an optional label, under an id from its host", () => {
    const harness = withUpdates();
    const app = openProviders(harness);
    highlight(app, harness, "providers:action:usage-source-add-hub");
    app.press("enter");
    expect(screenText(app)).toContain("Add a CLIProxyAPI hub");
    expect(rowById(harness, "providers:usage-source-form:save")).toMatchObject({ label: "Add hub", readOnly: true });

    app.press("enter");
    app.type("https://hub.example.ts.net:8318");
    app.press("enter");
    highlight(app, harness, "providers:usage-source-form:key");
    app.press("enter");
    app.type("secret-management-key");
    expect(screenText(app)).toContain("•".repeat("secret-management-key".length));
    expect(screenText(app)).not.toContain("secret-management-key");
    app.press("enter");
    highlight(app, harness, "providers:usage-source-form:label");
    app.press("enter");
    app.type("  Home  ");
    app.press("enter");
    expect(screenText(app)).not.toContain("secret-management-key");
    expect(rowById(harness, "providers:usage-source-form:key")?.valueText).toBe("Set");

    highlight(app, harness, "providers:usage-source-form:save");
    app.press("enter");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([
      [
        "updateEnvironmentSettings",
        {
          usageLimitSources: {
            "cliproxy-hub.example.ts.net-8318": {
              kind: "cliproxy",
              label: "Home",
              url: "https://hub.example.ts.net:8318",
              managementKey: "secret-management-key",
              enabled: true,
            },
          },
        },
        environmentId(harness),
      ],
    ]);
    expect(rowById(harness, "providers:usage-source-form:url")).toBeUndefined();
  });

  test("an HTTP source needs only an http(s) URL; the token is optional", () => {
    const harness = withUpdates();
    const app = openProviders(harness);
    highlight(app, harness, "providers:action:usage-source-add-http");
    app.press("enter");
    expect(screenText(app)).toContain("Add an HTTP quota source");
    expect(rowById(harness, "providers:usage-source-form:key")?.label).toBe("Bearer token (optional)");
    app.press("enter");
    app.type("ftp://quota.example.com");
    app.press("enter");
    expect(rowById(harness, "providers:usage-source-form:save")?.readOnly).toBe(true);
    highlight(app, harness, "providers:usage-source-form:url");
    app.press("enter");
    app.press("ctrl+u");
    app.type("https://quota.example.com/limits");
    app.press("enter");
    highlight(app, harness, "providers:usage-source-form:save");
    app.press("enter");
    expect(calls(harness, "updateEnvironmentSettings")[0]?.[1]).toEqual({
      usageLimitSources: {
        "http-quota.example.com": { kind: "http", url: "https://quota.example.com/limits", managementKey: "", enabled: true },
      },
    });
  });

  test("Cancel closes the form and forgets what was typed", () => {
    const harness = withUpdates();
    const app = openProviders(harness);
    highlight(app, harness, "providers:action:usage-source-add-hub");
    app.press("enter");
    app.press("enter");
    app.type("https://hub.example.com");
    app.press("enter");
    highlight(app, harness, "providers:usage-source-form:cancel");
    app.press("enter");
    expect(rowById(harness, "providers:usage-source-form:url")).toBeUndefined();
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([]);
    highlight(app, harness, "providers:action:usage-source-add-hub");
    app.press("enter");
    expect(rowById(harness, "providers:usage-source-form:url")?.valueText).toBe("");
  });

  test("Remove asks first, then sends null under the source's id", () => {
    const harness = withUpdates({ settings: { usageLimitSources: { "cliproxy-hub.example.com": hub } } });
    const app = openProviders(harness);
    highlight(app, harness, "providers:usage-source:cliproxy-hub.example.com");
    app.press("enter");
    expect(pageText(harness)).toContain("Remove Home hub? | The saved connection and its credentials are removed from this environment.");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([]);
    highlight(app, harness, "providers:usage-source-cancel:cliproxy-hub.example.com");
    app.press("enter");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([]);
    highlight(app, harness, "providers:usage-source:cliproxy-hub.example.com");
    app.press("enter");
    highlight(app, harness, "providers:usage-source-confirm:cliproxy-hub.example.com");
    app.press("enter");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([
      ["updateEnvironmentSettings", { usageLimitSources: { "cliproxy-hub.example.com": null } }, environmentId(harness)],
    ]);
  });

  test("a read-only session sees the list but no Add or Remove", () => {
    const harness = withUpdates({
      environment: { providerOperateAccess: "denied" },
      settings: { usageLimitSources: { "cliproxy-hub.example.com": hub } },
    });
    openProviders(harness);
    expect(pageText(harness)).toContain("Home hub");
    expect(rowById(harness, "providers:action:usage-source-add-hub")).toBeUndefined();
    expect(rowById(harness, "providers:action:usage-source-add-http")).toBeUndefined();
    expect(rowById(harness, "providers:usage-source:cliproxy-hub.example.com")?.valueText).toBeUndefined();
  });
});

describe("health check interval", () => {
  const custom = (seconds: number) => ({
    backgroundActivity: {
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: { providerHealthRefreshInterval: Duration.seconds(seconds) },
    },
  });

  test("shows the resolved seconds and, when it is not the profile's own, can be reset", () => {
    const stock = withUpdates();
    openProviders(stock);
    expect(rowById(stock, "providers:advanced:health-check-interval")?.reset).toBeUndefined();
    expect(rowById(stock, "providers:advanced:health-check-interval")?.valueText).toMatch(/^\d+ seconds$/);

    const harness = withUpdates({ settings: custom(90) });
    const app = openProviders(harness);
    expect(rowById(harness, "providers:advanced:health-check-interval")?.valueText).toBe("90 seconds");
    highlight(app, harness, "providers:advanced:health-check-interval");
    app.press("r");
    const [, patch, target] = calls(harness, "updateEnvironmentSettings")[0]!;
    expect(target).toBe(environmentId(harness));
    const background = (patch as { backgroundActivity: { profile: string; overrides: Record<string, unknown> } }).backgroundActivity;
    expect(background.profile).toBe("custom");
    expect("providerHealthRefreshInterval" in background.overrides).toBe(false);
  });

  test("a typed number of seconds is sent as the whole background activity override; 0 turns it off", () => {
    const harness = withUpdates({ settings: custom(90) });
    const app = openProviders(harness);
    highlight(app, harness, "providers:advanced:health-check-interval");
    app.press("enter");
    app.press("ctrl+u");
    app.type("120");
    app.press("enter");
    const sent = (index: number) =>
      (calls(harness, "updateEnvironmentSettings")[index]?.[1] as { backgroundActivity: { overrides: Record<string, unknown> } }).backgroundActivity.overrides;
    expect(sent(0).providerHealthRefreshInterval).toEqual(Duration.seconds(120));
    expect(Object.keys(sent(0))).toContain("automaticGitFetchInterval");

    app.press("enter");
    app.press("ctrl+u");
    app.type("0");
    app.press("enter");
    expect(sent(1).providerHealthRefreshInterval).toEqual(Duration.seconds(0));
  });

  test("an unchanged value and a non-number send nothing", () => {
    const harness = withUpdates({ settings: custom(90) });
    const app = openProviders(harness);
    highlight(app, harness, "providers:advanced:health-check-interval");
    app.press("enter");
    app.press("enter");
    app.press("enter");
    app.press("ctrl+u");
    app.type("soon");
    app.press("enter");
    expect(screenText(app)).toContain("Enter a whole number of seconds");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([]);
  });

  test("a session without settings:write sees it read-only", () => {
    const harness = withUpdates({ settings: custom(90) });
    harness.state = {
      ...harness.state,
      environments: harness.state.environments!.map((environment) => ({ ...environment, settingsWriteAllowed: false })),
    };
    openProviders(harness);
    expect(rowById(harness, "providers:advanced:health-check-interval")).toMatchObject({ readOnly: true });
  });
});

describe("sidebar update pill", () => {
  const pillHarness = (pill: ProviderUpdatesView["pill"]) => {
    const harness = withUpdates({ updates: { pill } });
    harness.state = { ...harness.state, modal: { kind: "none" } };
    return harness;
  };
  const failed = {
    key: "failed:codex:2026-12-11T10:05:00.000Z:exit 1",
    tone: "error" as const,
    title: "Codex v1.2.0 update failed",
    description: "exit 1",
    dismissible: true,
    dismissKeys: ["failed:codex:2026-12-11T10:05:00.000Z:exit 1"],
  };

  test("shows the title, and a click opens Settings on Providers", () => {
    const harness = pillHarness(failed);
    const app = createUiTestApp(harness, { columns: 130, rows: 40 });
    expect(screenText(app)).toContain("! Codex v1.2.0 update fail");
    clickText(app, "Codex", "Codex v1.2.0");
    expect(debugSettingsUiState(harness.actions).category).toBe("providers");
    expect(harness.calls.some(([name]) => name === "openSettings" || name === "setModal")).toBe(true);
  });

  test("× dismisses a failure; a success has no ×", () => {
    const harness = pillHarness(failed);
    const app = createUiTestApp(harness, { columns: 130, rows: 40 });
    clickText(app, "×", "Codex v1.2.0");
    expect(calls(harness, "providerUpdates.dismissPill")).toEqual([["providerUpdates.dismissPill"]]);

    const success = pillHarness({ key: "ok", tone: "success", title: "Codex updated: v1.2.0", description: "New sessions will use the updated provider." });
    const succeeded = createUiTestApp(success, { columns: 130, rows: 40 });
    const line = succeeded.screen().find((candidate) => candidate.includes("Codex updated: v1.2.0")) ?? "";
    expect(line).toContain("✓ Codex updated: v1.2.0");
    expect(line).not.toContain("×");
  });

  test("nothing shows without a pill", () => {
    const harness = pillHarness(null);
    const app = createUiTestApp(harness, { columns: 130, rows: 40 });
    expect(screenText(app)).not.toContain("update fail");
  });
});

void [DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, CODEX, createHarness];
