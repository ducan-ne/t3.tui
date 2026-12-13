/**
 * The Keybindings page's writes through the real runtime: web's saveKeybinding and removeKeybinding go to every
 * connected environment of the settings scope with the web payloads, a failure on one becomes web's notice, and
 * "Open keybindings.json" runs the open-in-editor command on the primary environment.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { createLiveTuiStore } from "../../src/state/runtime.ts";
import { buildKeybindingRows } from "../../src/state/keybindingsSettings.ts";
import { DEFAULT_SERVER_SETTINGS, T3Connection, T3Shared } from "../../src/t3-bridge/index.ts";

function isolatedTempEnv(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), `${prefix}-`));
  return {
    root,
    home: join(root, "home"),
    configDir: join(root, "tui-config"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function connectedStore(options: { readonly permissions?: Record<string, readonly string[]> } = {}) {
  const env = isolatedTempEnv("t3-keybindings-runtime-test");
  const store = createLiveTuiStore({
    argv: [],
    env: { T3_HOME: env.home, T3_TUI_CONFIG_DIR: env.configDir },
    configDir: env.configDir,
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
  });
  const configFor = (label: string) => ({
    environment: { label, serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "server" } },
    settings: DEFAULT_SERVER_SETTINGS,
    keybindings: T3Shared.Keybindings.compileResolvedKeybindingsConfig([{ command: "chat.new", key: "mod+9", when: "!terminalFocus" }] as never),
    keybindingsConfigPath: `/srv/${label}/keybindings.json`,
    availableEditors: ["vscode", "zed"],
    issues: [],
    providers: [],
  });
  const configs: Record<string, ReturnType<typeof configFor>> = { "env-a": configFor("laptop"), "env-b": configFor("server") };
  const permissions = options.permissions ?? {};
  const services = store.liveServices!;
  Reflect.set(services.catalog, "catalogValueAtom", Atom.make({ isReady: true, entries: new Map([["env-a", { enabled: true }], ["env-b", { enabled: true }]]) }));
  Reflect.set(services.catalog, "stateValueAtom", () => Atom.make({ ...T3Connection.AVAILABLE_CONNECTION_STATE, phase: "connected" }));
  Reflect.set(services.server, "configValueAtom", (environmentId: string) => Atom.make(configs[environmentId] ?? null));
  Reflect.set(services.session, "sessionStateAtom", (environmentId: string) =>
    Atom.make(AsyncResult.success({ authenticated: true, permissions: permissions[environmentId] ?? ["settings:write", "orchestration:operate"] })));
  const requests: Array<readonly [string, unknown]> = [];
  const failing = new Set<string>();
  const command = (name: string) => ({
    run: (_registry: unknown, request: { readonly environmentId: string }) => {
      requests.push([name, request]);
      return failing.has(`${name}:${request.environmentId}`) ? Effect.fail(new Error("rpc failed")) : Effect.succeed([]);
    },
  });
  Reflect.set(services.server, "upsertKeybinding", command("upsert"));
  Reflect.set(services.server, "removeKeybinding", command("remove"));
  Reflect.set(services.shellCommands, "openInEditor", command("open"));
  // Any state change republishes the projection.
  store.actions.setModal({ kind: "none" });
  return { store, env, requests, failing };
}

const upsertInput = { command: "chat.new" as const, key: " mod+8 ", when: "!terminalFocus", replace: { command: "chat.new" as const, key: "mod+9", when: "!terminalFocus" } };

test("a save goes to both connected environments with web's payload, and a failure on one is the 'Unable to save keybinding' notice", async () => {
  const { store, env, requests, failing } = connectedStore();
  try {
    expect(await store.actions.keybindings?.save(upsertInput)).toBe(true);
    const input = { command: "chat.new", key: "mod+8", when: "!terminalFocus", replace: { command: "chat.new", key: "mod+9", when: "!terminalFocus" } };
    expect(requests).toEqual([
      ["upsert", { environmentId: "env-a", input }],
      ["upsert", { environmentId: "env-b", input }],
    ]);
    expect(store.getState().keybindingsSaving).toBeNull();
    expect(store.getState().settingsNotice).toBeNull();

    failing.add("upsert:env-b");
    expect(await store.actions.keybindings?.save(upsertInput)).toBe(false);
    expect(store.getState().settingsNotice).toEqual({ level: "error", title: "Unable to save keybinding", description: "rpc failed" });
  } finally {
    store.dispose();
    env.cleanup();
  }
});

test("a remove sends the row's key, command and when to both environments, and a failure is the 'Unable to remove keybinding' notice", async () => {
  const { store, env, requests, failing } = connectedStore();
  try {
    const row = buildKeybindingRows(T3Shared.Keybindings.mergeWithDefaultKeybindings(store.getState().environments?.[0]?.serverConfig?.keybindings ?? [])).find(
      (candidate) => candidate.command === "chat.new" && candidate.key === "mod+9",
    )!;
    await store.actions.keybindings?.remove(row);
    const input = { command: "chat.new", key: "mod+9", when: "!terminalFocus" };
    expect(requests).toEqual([
      ["remove", { environmentId: "env-a", input }],
      ["remove", { environmentId: "env-b", input }],
    ]);
    failing.add("remove:env-a");
    await store.actions.keybindings?.remove(row);
    expect(store.getState().settingsNotice).toEqual({ level: "error", title: "Unable to remove keybinding", description: "rpc failed" });
  } finally {
    store.dispose();
    env.cleanup();
  }
});

test("nothing is sent unless every connected environment grants settings:write", async () => {
  const { store, env, requests } = connectedStore({ permissions: { "env-b": ["orchestration:read"] } });
  try {
    expect(await store.actions.keybindings?.save(upsertInput)).toBe(false);
    expect(requests).toEqual([]);
    expect(store.getState().settingsNotice).toBeNull();
  } finally {
    store.dispose();
    env.cleanup();
  }
});

test("Open keybindings.json runs shell.openInEditor on the primary environment with its config path and the first available editor", async () => {
  const { store, env, requests, failing } = connectedStore();
  try {
    await store.actions.keybindings?.openFile();
    expect(requests).toEqual([["open", { environmentId: "env-a", input: { cwd: "/srv/laptop/keybindings.json", editor: "vscode" } }]]);
    failing.add("open:env-a");
    await store.actions.keybindings?.openFile();
    expect(store.getState().settingsNotice).toEqual({ level: "error", title: "Unable to open keybindings file", description: "rpc failed" });
  } finally {
    store.dispose();
    env.cleanup();
  }
});
