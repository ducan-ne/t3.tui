/**
 * MCP sign-in through the real runtime (`createLiveTuiStore`): the card/action/dialog of web's `McpSignInCard.tsx`,
 * `McpSignInAction.tsx` and `McpSignInDialog.tsx`. Each step must reach the command web calls
 * (`threadEnvironment.mcpSignInStart` / `mcpSignInComplete`, `serverEnvironment.updateSettings`) with web's payload,
 * for the thread's environment, under the same permission gates (`providers:manage`, `settings:write`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS, ProviderMcpSignInError } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const shell = {
  environmentId: "env-a",
  id: "thread-a",
  projectId: "project-a",
  title: "Linear thread",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  modelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" },
  runtimeMode: "approval-required",
  runtime: null,
  providerInstanceHistory: [],
  pendingBackgroundTasks: [],
  issues: [],
  pullRequests: [],
  linkedPullRequest: null,
  branchPullRequest: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  lastVisitedAt: null,
  latestRun: null,
  lineage: { parentThreadId: null },
  forkedFrom: null,
  worktreePath: null,
  branch: null,
  activeOrderKey: "a",
  pinOrderKey: "a",
  tags: [],
  archivedAt: null,
  pinnedAt: null,
};

const NOTICE_AT = "2026-01-01T00:00:10.000Z";
const notice = (overrides: Record<string, unknown> = {}) => ({
  type: "system_notice",
  id: "item-notice",
  threadId: "thread-a",
  runId: "run-1",
  nodeId: null,
  providerThreadId: "pt-1",
  createdAt: DateTime.makeUnsafe(NOTICE_AT),
  updatedAt: DateTime.makeUnsafe(NOTICE_AT),
  message: "linear needs a sign-in",
  mcpSignIn: { server: "linear", requested: true },
  ...overrides,
});

const config = () => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS,
  keybindings: [],
  issues: [],
  providers: [],
});

interface Mount {
  /** The server is only the agent's own, so it can be turned off. */
  readonly ownServer?: boolean;
  readonly off?: readonly string[];
  readonly permissions?: readonly string[];
  readonly items?: readonly unknown[];
  readonly dismissed?: readonly string[];
  readonly gateway?: { readonly enabled: boolean; readonly servers: readonly unknown[] };
  readonly onOpenExternalUrl?: (url: string) => void;
}

const ALL = ["orchestration:operate", "providers:manage", "settings:write"];

/** One thread in `env-a` holding the given turn items; the server's settings and gateway are fakes. */
function mounted(options: Mount = {}) {
  live = isolatedLiveStore("t3-mcp-sign-in-runtime", options.onOpenExternalUrl === undefined ? {} : { onOpenExternalUrl: options.onOpenExternalUrl });
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config() }, options.permissions ?? ALL);
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell]));
  Reflect.set(services.threadDetails, "visibleTurnItemsAtom", () =>
    Atom.make((options.items ?? [notice()]).map((item) => ({ visibility: "local", item }))),
  );
  Reflect.set(services.server, "settingsValueAtom", () =>
    Atom.make({
      ...DEFAULT_SERVER_SETTINGS,
      dismissedMcpSignIns: [...(options.dismissed ?? [])],
      mcpServers: options.ownServer === true ? {} : { linear: { transport: "http", url: "https://mcp.linear.app/mcp" } },
      disabledAgentMcpServers: [...(options.off ?? [])],
    }),
  );
  Reflect.set(services.server, "mcpGatewayServers", () =>
    Atom.make(AsyncResult.success(options.gateway ?? { enabled: false, servers: [] })),
  );
  // The signed-in times client-runtime keeps per thread and server, as a writable fake.
  const signedAt = Atom.make<number | null>(null);
  Reflect.set(services.commands, "mcpSignedInAtom", (_environmentId: string, input: { readonly noticeAt: number }) =>
    Atom.make((get) => {
      const at = get(signedAt);
      return at !== null && input.noticeAt <= at;
    }),
  );
  refreshProjection(store);
  const copies: string[] = [];
  store.actions.copyToClipboard = (text) => void copies.push(text);
  return { store, services, signedAt, copies };
}

/** Records a command and keeps the real command's scope table, so the permission gate is the one web uses. */
function recordWithScopes(target: object, name: string, reply?: (request: any) => Effect.Effect<unknown, unknown>) {
  const real = Reflect.get(target, name) as { readonly requiredScopes: (input?: unknown) => readonly string[] };
  const sent = recordCommand(target, name, reply);
  Reflect.set(Reflect.get(target, name) as object, "requiredScopes", real.requiredScopes);
  return sent;
}

const sign = {
  environmentId: "env-a",
  threadId: "thread-a",
  providerThreadId: "pt-1",
  server: "linear",
};
const input = { threadId: "thread-a", providerThreadId: "pt-1", server: "linear" };
const URL = "https://linear.app/oauth/authorize?state=abc";
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const startReply = (authorizationUrl: string | null = URL) => () => Effect.succeed({ authorizationUrl, signedInAt: null });
const completeReply = () => Effect.succeed({ signedInAt: "2026-01-01T00:01:00.000Z" });

describe("the sign-in dialog (McpSignInDialog.useMcpSignInDialog)", () => {
  test("Sign in calls mcpSignInStart for the thread, the provider thread and the server, and opens the dialog on its page", async () => {
    const { store, services } = mounted();
    const started = recordWithScopes(services.commands, "mcpSignInStart", startReply());
    await store.actions.mcpSignIn!.begin(sign);
    expect(started).toEqual([{ environmentId: "env-a", input }]);
    expect(store.getState().modal.kind).toBe("mcp-sign-in");
    expect(store.getState().mcpSignIn).toEqual({ server: "linear", phase: "ready", url: URL, message: null, callbackUrl: "" });
  });

  test("the dialog says 'starting' until the start answers", async () => {
    const { store, services } = mounted();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    recordWithScopes(services.commands, "mcpSignInStart", () => Effect.promise(() => gate).pipe(Effect.map(() => ({ authorizationUrl: URL, signedInAt: null }))));
    const begun = store.actions.mcpSignIn!.begin(sign);
    await settle();
    expect(store.getState().mcpSignIn?.phase).toBe("starting");
    release();
    await begun;
    expect(store.getState().mcpSignIn?.phase).toBe("ready");
  });

  test("Open sign-in page opens the authorization page, Copy link copies it", async () => {
    const opened: string[] = [];
    const { store, services, copies } = mounted({ onOpenExternalUrl: (url) => void opened.push(url) });
    recordWithScopes(services.commands, "mcpSignInStart", startReply());
    await store.actions.mcpSignIn!.begin(sign);
    store.actions.mcpSignIn!.openPage();
    store.actions.mcpSignIn!.copyLink();
    expect(opened).toEqual([URL]);
    expect(copies).toEqual([URL]);
  });

  test("Finish sign-in calls mcpSignInComplete with the pasted address, trimmed, then closes and says 'Signed in to linear'", async () => {
    const { store, services } = mounted();
    recordWithScopes(services.commands, "mcpSignInStart", startReply());
    const completed = recordWithScopes(services.commands, "mcpSignInComplete", completeReply);
    await store.actions.mcpSignIn!.begin(sign);
    store.actions.mcpSignIn!.setCallbackUrl("  http://localhost:6274/callback?code=fake-code  ");
    expect(await store.actions.mcpSignIn!.finish()).toBe(true);
    expect(completed).toEqual([{ environmentId: "env-a", input: { ...input, callbackUrl: "http://localhost:6274/callback?code=fake-code" } }]);
    expect(store.getState().modal.kind).toBe("none");
    expect(store.getState().mcpSignIn).toBeNull();
    expect(store.getState().statusMessage).toBe("Signed in to linear");
  });

  test("an empty address finishes nothing, and the field holds at most 16,384 characters", async () => {
    const { store, services } = mounted();
    recordWithScopes(services.commands, "mcpSignInStart", startReply());
    const completed = recordWithScopes(services.commands, "mcpSignInComplete", completeReply);
    await store.actions.mcpSignIn!.begin(sign);
    store.actions.mcpSignIn!.setCallbackUrl("   ");
    expect(await store.actions.mcpSignIn!.finish()).toBe(false);
    expect(completed).toEqual([]);
    store.actions.mcpSignIn!.setCallbackUrl("x".repeat(20_000));
    expect(store.getState().mcpSignIn?.callbackUrl).toHaveLength(16_384);
  });

  test("a start that finds the server already signed in closes at once with the toast and no page", async () => {
    const { store, services } = mounted();
    recordWithScopes(services.commands, "mcpSignInStart", startReply(null));
    await store.actions.mcpSignIn!.begin(sign);
    expect(store.getState().modal.kind).toBe("none");
    expect(store.getState().mcpSignIn).toBeNull();
    expect(store.getState().statusMessage).toBe("Signed in to linear");
  });

  test("a failed start shows its message, and Try again issues the start again", async () => {
    const { store, services } = mounted();
    recordWithScopes(services.commands, "mcpSignInStart", () => Effect.fail(new ProviderMcpSignInError({ server: "linear", detail: "linear is unreachable" })));
    await store.actions.mcpSignIn!.begin(sign);
    expect(store.getState().mcpSignIn).toMatchObject({ phase: "failed", url: null, message: "linear is unreachable" });
    const again = recordWithScopes(services.commands, "mcpSignInStart", startReply());
    await store.actions.mcpSignIn!.retry();
    expect(again).toEqual([{ environmentId: "env-a", input }]);
    expect(store.getState().mcpSignIn).toMatchObject({ phase: "ready", url: URL, callbackUrl: "" });
  });

  test("a failed finish keeps the page and the pasted address and shows the server's message", async () => {
    const { store, services } = mounted();
    recordWithScopes(services.commands, "mcpSignInStart", startReply());
    recordWithScopes(services.commands, "mcpSignInComplete", () => Effect.fail(new ProviderMcpSignInError({ server: "linear", detail: "That address has no code." })));
    await store.actions.mcpSignIn!.begin(sign);
    store.actions.mcpSignIn!.setCallbackUrl("http://localhost/x");
    expect(await store.actions.mcpSignIn!.finish()).toBe(false);
    expect(store.getState().mcpSignIn).toMatchObject({ phase: "failed", url: URL, message: "That address has no code.", callbackUrl: "http://localhost/x" });
    expect(store.getState().modal.kind).toBe("mcp-sign-in");
  });

  test("Cancel discards a start that lands late: nothing opens", async () => {
    const { store, services } = mounted();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    recordWithScopes(services.commands, "mcpSignInStart", () => Effect.promise(() => gate).pipe(Effect.map(() => ({ authorizationUrl: URL, signedInAt: null }))));
    const begun = store.actions.mcpSignIn!.begin(sign);
    await settle();
    store.actions.mcpSignIn!.cancel();
    expect(store.getState().modal.kind).toBe("none");
    release();
    await begun;
    expect(store.getState().mcpSignIn).toBeNull();
    expect(store.getState().modal.kind).toBe("none");
  });

  test("Cancel discards a finish that lands late: no toast, no reopening", async () => {
    const { store, services } = mounted();
    recordWithScopes(services.commands, "mcpSignInStart", startReply());
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    recordWithScopes(services.commands, "mcpSignInComplete", () => Effect.promise(() => gate).pipe(Effect.flatMap(completeReply)));
    await store.actions.mcpSignIn!.begin(sign);
    store.actions.mcpSignIn!.setCallbackUrl("http://localhost/x");
    const finished = store.actions.mcpSignIn!.finish();
    await settle();
    expect(store.getState().mcpSignIn?.phase).toBe("finishing");
    store.actions.mcpSignIn!.cancel();
    release();
    await finished;
    expect(store.getState().mcpSignIn).toBeNull();
    expect(store.getState().statusMessage ?? "").not.toContain("Signed in");
  });

  test("closing the dialog by any other modal discards it too", async () => {
    const { store, services } = mounted();
    const started = recordWithScopes(services.commands, "mcpSignInStart", startReply());
    await store.actions.mcpSignIn!.begin(sign);
    store.actions.setModal({ kind: "none" });
    expect(store.getState().mcpSignIn).toBeNull();
    expect(started).toHaveLength(1);
  });

  test("without the providers:manage scope the sign-in is not started", async () => {
    const { store, services } = mounted({ permissions: ["orchestration:operate"] });
    const started = recordWithScopes(services.commands, "mcpSignInStart", startReply());
    await store.actions.mcpSignIn!.begin(sign);
    expect(started).toEqual([]);
    expect(store.getState().modal.kind).toBe("none");
  });
});

describe("the notice's card and action (McpSignInCard, McpSignInAction)", () => {
  test("a requested notice becomes a card with the sign-in's target; an unrequested one an action", () => {
    const { store } = mounted({ items: [notice(), notice({ id: "item-plain", mcpSignIn: { server: "notion" } })] });
    const cards = store.getState().requestCards;
    expect(cards?.environmentId).toBe("env-a");
    expect(cards?.mcp["item-notice"]).toMatchObject({
      requested: true, environmentId: "env-a", threadId: "thread-a", providerThreadId: "pt-1", server: "linear", allowed: true, signedIn: false,
    });
    expect(cards?.mcp["item-plain"]).toMatchObject({ requested: false, server: "notion" });
  });

  test("a notice with no provider thread has no sign-in", () => {
    const { store } = mounted({ items: [notice({ providerThreadId: null })] });
    expect(store.getState().requestCards?.mcp["item-notice"]).toBeUndefined();
  });

  test("a sign-in made after the notice marks it signed in; one made before it does not (mcpSignedInAtom)", () => {
    const { store, signedAt, services } = mounted();
    expect(store.getState().requestCards?.mcp["item-notice"]?.signedIn).toBe(false);
    services.registry.set(signedAt, Date.parse(NOTICE_AT) + 1);
    expect(store.getState().requestCards?.mcp["item-notice"]?.signedIn).toBe(true);
    services.registry.set(signedAt, Date.parse(NOTICE_AT) - 1);
    expect(store.getState().requestCards?.mcp["item-notice"]?.signedIn).toBe(false);
  });

  test("the card also counts a sign-in the gateway holds, and shows the server's address from the gateway listing", () => {
    const { store } = mounted({
      gateway: { enabled: true, servers: [{ name: "linear", summary: "https://mcp.linear.app/mcp", signIn: "signed-in" }] },
    });
    expect(store.getState().requestCards?.mcp["item-notice"]).toMatchObject({ signedIn: true, summary: "https://mcp.linear.app/mcp" });
  });

  test("a gateway sign-in does not count while the gateway is off, and never counts for the action", () => {
    const off = mounted({ gateway: { enabled: false, servers: [{ name: "linear", summary: "x", signIn: "signed-in" }] } });
    expect(off.store.getState().requestCards?.mcp["item-notice"]?.signedIn).toBe(false);
    live?.cleanup();
    const plain = mounted({
      items: [notice({ mcpSignIn: { server: "linear" } })],
      gateway: { enabled: true, servers: [{ name: "linear", summary: "x", signIn: "signed-in" }] },
    });
    expect(plain.store.getState().requestCards?.mcp["item-notice"]?.signedIn).toBe(false);
  });

  test("without providers:manage the notice is not allowed to start a sign-in", () => {
    const { store } = mounted({ permissions: ["orchestration:operate"] });
    expect(store.getState().requestCards?.mcp["item-notice"]?.allowed).toBe(false);
  });
});

describe("Don't ask again (McpSignInAction)", () => {
  const dismissAction = { environmentId: "env-a", server: "linear" };

  test("writes the latest dismissed list plus the server through server.updateSettings", async () => {
    const { store, services } = mounted({ dismissed: ["notion"] });
    const wrote = recordWithScopes(services.server, "updateSettings");
    expect(store.getState().requestCards?.mcp["item-notice"]?.dismissible).toBe(true);
    await store.actions.mcpSignIn!.dismiss(dismissAction);
    expect(wrote).toEqual([{ environmentId: "env-a", input: { patch: { dismissedMcpSignIns: ["notion", "linear"] } } }]);
  });

  test("is not offered, and writes nothing, without settings:write or once the server is listed", async () => {
    const denied = mounted({ permissions: ["orchestration:operate", "providers:manage"] });
    const deniedWrote = recordWithScopes(denied.services.server, "updateSettings");
    expect(denied.store.getState().requestCards?.mcp["item-notice"]?.dismissible).toBe(false);
    await denied.store.actions.mcpSignIn!.dismiss(dismissAction);
    expect(deniedWrote).toEqual([]);
    live?.cleanup();
    const listed = mounted({ dismissed: ["linear"] });
    const listedWrote = recordWithScopes(listed.services.server, "updateSettings");
    expect(listed.store.getState().requestCards?.mcp["item-notice"]?.dismissible).toBe(false);
    await listed.store.actions.mcpSignIn!.dismiss(dismissAction);
    expect(listedWrote).toEqual([]);
  });

  test("a server only the agent configures is turned off for T3's sessions instead", async () => {
    const { store, services } = mounted({ ownServer: true, off: ["sentry"] });
    const wrote = recordWithScopes(services.server, "updateSettings");
    expect(store.getState().requestCards?.mcp["item-notice"]).toMatchObject({ canTurnOff: true, dismissible: false, turnedOff: false });
    await store.actions.mcpSignIn!.turnOff(dismissAction);
    expect(wrote).toEqual([{ environmentId: "env-a", input: { patch: { disabledAgentMcpServers: ["sentry", "linear"] } } }]);
    live?.cleanup();
    expect(mounted({ ownServer: true, off: ["linear"] }).store.getState().requestCards?.mcp["item-notice"]?.turnedOff).toBe(true);
  });

  test("a failed write says why in the status line", async () => {
    const { store, services } = mounted();
    recordWithScopes(services.server, "updateSettings", () => Effect.fail(new Error("settings are read-only")));
    await store.actions.mcpSignIn!.dismiss(dismissAction);
    expect(store.getState().statusMessage).toBe("settings are read-only");
  });
});
