/**
 * The ChatGPT plan welcome (web ChatGptWelcomeCoordinator.tsx): which connections get one, the key that
 * remembers it, the TUI's own record of dismissals, and the runtime opening and closing the dialog.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Atom } from "effect/reactivity";

import { readAcknowledgedChatGptProfiles, writeAcknowledgedChatGptProfiles } from "../../src/platform/chatGptWelcomeStore.ts";
import { chatGptWelcomeProfiles, nextChatGptWelcome } from "../../src/state/chatGptWelcome.ts";
import { createLiveTuiStore } from "../../src/state/runtime.ts";
import type { ServerProvider } from "../../src/t3-bridge/index.ts";

const provider = (overrides: Record<string, unknown> = {}) =>
  ({
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    auth: { status: "authenticated", subscriptionSharing: true, email: "me@example.com" },
    ...overrides,
  }) as unknown as ServerProvider;

describe("which connections are welcomed", () => {
  test("only connected environments' authenticated providers that share the ChatGPT plan, keyed by profile, email or default", () => {
    const profiles = chatGptWelcomeProfiles([
      {
        environmentId: "env-a",
        label: "Laptop",
        connected: true,
        providers: [
          provider(),
          provider({ instanceId: "codex-2", displayName: undefined, auth: { status: "authenticated", subscriptionSharing: true, profileId: "p-1", email: "x@example.com" } }),
          provider({ instanceId: "codex-3", auth: { status: "authenticated", subscriptionSharing: true } }),
          provider({ instanceId: "codex-4", auth: { status: "authenticated", subscriptionSharing: false } }),
          provider({ instanceId: "codex-5", auth: { status: "unauthenticated", subscriptionSharing: true } }),
        ],
      },
      { environmentId: "env-b", label: "Offline box", connected: false, providers: [provider()] },
    ]);
    expect(profiles).toEqual([
      { key: JSON.stringify(["env-a", "codex", "me@example.com"]), environmentLabel: "Laptop", providerName: "Codex" },
      { key: JSON.stringify(["env-a", "codex-2", "p-1"]), environmentLabel: "Laptop", providerName: "Codex" },
      { key: JSON.stringify(["env-a", "codex-3", "default"]), environmentLabel: "Laptop", providerName: "Codex" },
    ]);
  });

  test("the next welcome skips the ones already acknowledged", () => {
    const profiles = [
      { key: "a", environmentLabel: "L", providerName: "Codex" },
      { key: "b", environmentLabel: "L", providerName: "Codex" },
    ];
    expect(nextChatGptWelcome(profiles, [])?.key).toBe("a");
    expect(nextChatGptWelcome(profiles, ["a"])?.key).toBe("b");
    expect(nextChatGptWelcome(profiles, ["a", "b"])).toBeUndefined();
  });
});

describe("the record of dismissals", () => {
  test("is a JSON list of keys in the TUI config directory; unreadable content counts as empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "t3-welcome-store-"));
    try {
      const env = { T3_TUI_CONFIG_DIR: dir } as NodeJS.ProcessEnv;
      expect(readAcknowledgedChatGptProfiles(env)).toEqual([]);
      writeAcknowledgedChatGptProfiles(["a", "b"], env);
      expect(JSON.parse(readFileSync(join(dir, "chatgpt-sharing-welcome.json"), "utf8"))).toEqual(["a", "b"]);
      expect(readAcknowledgedChatGptProfiles(env)).toEqual(["a", "b"]);
      writeFileSync(join(dir, "chatgpt-sharing-welcome.json"), "not json");
      expect(readAcknowledgedChatGptProfiles(env)).toEqual([]);
      writeFileSync(join(dir, "chatgpt-sharing-welcome.json"), JSON.stringify(["a", 3, "b"]));
      expect(readAcknowledgedChatGptProfiles(env)).toEqual(["a", "b"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runtime", () => {
  function liveStore(root: string) {
    const home = join(root, "home");
    const configDir = join(root, "tui-config");
    const previous = [process.env.T3_HOME, process.env.T3_TUI_CONFIG_DIR] as const;
    process.env.T3_HOME = home;
    process.env.T3_TUI_CONFIG_DIR = configDir;
    const store = createLiveTuiStore({
      argv: [],
      env: { T3_HOME: home, T3_TUI_CONFIG_DIR: configDir },
      configDir,
      autoIssueLocalToken: false,
      discoveryPollMs: 60_000,
      isProcessAlive: () => false,
    });
    const services = store.liveServices!;
    Reflect.set(services.catalog, "catalogValueAtom", Atom.make({ isReady: true, entries: new Map([["env-a", { enabled: true }]]) }));
    Reflect.set(services.catalog, "stateValueAtom", () => Atom.make({ phase: "connected", stage: null, lastFailure: null }));
    Reflect.set(services.server, "configValueAtom", () =>
      Atom.make({
        cwd: "/work",
        environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {} },
        settings: {},
        keybindings: [],
        issues: [],
        providers: [provider()],
      }),
    );
    return {
      store,
      configDir,
      cleanup() {
        store.dispose();
        for (const [name, value] of [["T3_HOME", previous[0]], ["T3_TUI_CONFIG_DIR", previous[1]]] as const) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      },
    };
  }

  test("opens the welcome once nothing else is open, and Continue remembers it across restarts", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-welcome-runtime-"));
    try {
      const first = liveStore(root);
      try {
        // A modal that is already open is not replaced.
        first.store.actions.setModal({ kind: "settings" });
        expect(first.store.getState().modal.kind).toBe("settings");
        first.store.actions.setModal({ kind: "none" });
        const modal = first.store.getState().modal;
        expect(modal).toMatchObject({ kind: "chatgpt-welcome", providerName: "Codex", environmentLabel: "Laptop" });
        first.store.actions.dismissChatGptWelcome!((modal as { key: string }).key);
        expect(first.store.getState().modal).toEqual({ kind: "none" });
        expect(readAcknowledgedChatGptProfiles({ T3_TUI_CONFIG_DIR: first.configDir } as NodeJS.ProcessEnv)).toEqual([
          JSON.stringify(["env-a", "codex", "me@example.com"]),
        ]);
      } finally {
        first.cleanup();
      }
      const second = liveStore(root);
      try {
        second.store.actions.setModal({ kind: "none" });
        expect(second.store.getState().modal).toEqual({ kind: "none" });
      } finally {
        second.cleanup();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
