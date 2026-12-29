import { describe, expect, test } from "bun:test";

import type { ProviderAuthActions } from "../../src/state/providerAuth.ts";
import type { ProviderAuthView } from "../../src/state/providerAuthFlow.ts";
import type { ProviderAuthState, ProviderInstallState, ServerProvider } from "../../src/t3-bridge/index.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type Call = readonly [string, ...unknown[]];

function provider(overrides: Record<string, unknown> = {}): ServerProvider {
  return {
    instanceId: "claude-main",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "unauthenticated" },
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: false },
    ...overrides,
  } as unknown as ServerProvider;
}

type AuthOverrides = Partial<Omit<ProviderAuthState, "instanceId">> & { readonly instanceId?: string };

function auth(overrides: AuthOverrides = {}): ProviderAuthState {
  return {
    instanceId: "claude-main",
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    ...overrides,
  } as unknown as ProviderAuthState;
}

function view(overrides: Partial<ProviderAuthView> = {}): ProviderAuthView {
  return {
    environmentId: "env",
    instanceId: "claude-main",
    provider: provider(),
    managedCodex: false,
    readOnly: false,
    callbackMode: "server",
    auth: auth(),
    authError: null,
    install: null,
    installError: null,
    pending: false,
    error: null,
    awaitingSignIn: false,
    requestedMethodId: "chatgpt",
    startingAutomatically: false,
    ...overrides,
  };
}

function mount(
  initial: ProviderAuthView,
  options: { readonly columns?: number; readonly rows?: number; readonly accountPicker?: boolean } = {},
) {
  const opened: string[] = [];
  const harness: UiHarness = createHarness({
    modal: {
      kind: "provider-auth",
      environmentId: "env",
      instanceId: "claude-main",
      ...(options.accountPicker === true ? { accountPicker: true } : {}),
    },
    providerAuth: initial,
  });
  const calls: Call[] = [];
  const record =
    (name: string, result = true) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return result as never;
    };
  const providerAuth: ProviderAuthActions = {
    signIn: async (methodId) => record("signIn")(methodId),
    setupCodex: async (methodId) => record("setupCodex")(methodId),
    openBrowser: async () => record("openBrowser")(),
    openCodexPage: async () => record("openCodexPage")(),
    copyLink: async () => record("copyLink")(),
    respond: async (response) => record("respond")(response),
    sendTerminal: (response) => void record("sendTerminal")(response),
    complete: async (callbackUrl) => record("complete")(callbackUrl),
    cancel: async () => record("cancel")(),
    cancelInstall: async () => record("cancelInstall")(),
    updateCodex: async () => record("updateCodex")(),
    logout: async () => record("logout")(),
    removeMethod: async (methodId) => record("removeMethod")(methodId),
    retryStatus: () => void record("retryStatus")(),
  };
  Object.assign(harness.actions, { providerAuth });
  const app = createUiTestApp(harness, {
    columns: options.columns ?? 100,
    rows: options.rows ?? 30,
    renderOptions: { onOpenExternalUrl: (url) => opened.push(url) },
  });
  const set = (next: Partial<ProviderAuthView>) => {
    harness.state = { ...harness.state, providerAuth: { ...harness.state.providerAuth!, ...next } };
    app.frame.redraw();
    app.settle();
  };
  app.frame.redraw();
  app.settle();
  return { app, harness, calls, opened, set };
}

const waiting = (overrides: AuthOverrides = {}) =>
  auth({ phase: "waiting", flowId: "flow-1", authorizationUrl: "https://claude.ai/oauth/authorize?x=1", ...overrides });

describe("provider sign-in dialog: generic sign-in", () => {
  test("an idle provider offers Sign in, which starts the flow", async () => {
    const { app, calls } = mount(view());
    expect(screenText(app)).toContain("Sign in · Claude");
    expect(screenText(app)).toContain("Sign in to use it here.");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["signIn", ""]]);
  });

  test("with more than one environment the account row names the one signed in to", () => {
    const { app, harness, set } = mount(view());
    harness.state = {
      ...harness.state,
      environments: [
        { environmentId: "env", label: "Laptop" },
        { environmentId: "other", label: "Server" },
      ] as never,
    };
    set({});
    expect(screenText(app)).toContain("Sign in to use it on Laptop.");
  });

  test("the method select lists the advertised methods and the choice is sent with Sign in", async () => {
    const methods = [
      { id: "claudeai", name: "Claude account", description: null, type: "agent" },
      { id: "console", name: "Console", description: null, type: "agent" },
    ] as never;
    const { app, calls } = mount(view({ auth: auth({ methods }) }));
    expect(screenText(app)).toContain("Sign-in method: ‹ Provider default ›");
    app.press("right");
    expect(screenText(app)).toContain("‹ Claude account ›");
    app.press("right");
    expect(screenText(app)).toContain("‹ Console ›");
    app.press("down");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["signIn", "console"]]);
  });

  test("a waiting flow shows the link, Open browser, Copy link and Cancel", async () => {
    const { app, calls } = mount(view({ auth: waiting() }));
    const text = screenText(app);
    expect(text).toContain("Waiting for you to finish in your browser…");
    expect(text).toContain("Link: https://claude.ai/oauth/authorize?x=1");
    expect(text).toContain("[Open browser]");
    expect(text).toContain("[Copy link]");
    expect(text).toContain("[Cancel]");
    app.press("enter");
    app.press("right");
    app.press("enter");
    app.press("right");
    app.press("enter");
    await Promise.resolve();
    expect(calls.map(([name]) => name)).toEqual(["openBrowser", "copyLink", "cancel"]);
  });

  test("clicking Open browser runs it", async () => {
    const { app, calls } = mount(view({ auth: waiting() }));
    const at = app.find("[Open browser]")!;
    app.click(at.x + 2, at.y);
    await Promise.resolve();
    expect(calls).toEqual([["openBrowser"]]);
  });

  test("pasting the callback sends the trimmed text with Continue", async () => {
    const { app, calls } = mount(view({ provider: provider({ driver: "cursor" }), auth: waiting() }));
    expect(screenText(app)).toContain("If the final localhost page does not load, paste its full URL here.");
    expect(screenText(app)).toContain("[Continue]");
    app.press("down");
    app.type("  http://localhost:1455/auth/callback?code=abc&state=xyz ");
    expect(screenText(app)).toContain("http://localhost:1455/auth/callback?code=abc&state=xyz");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["complete", "http://localhost:1455/auth/callback?code=abc&state=xyz"]]);
  });

  test("Claude Code asks for a code, and the code stays hidden", async () => {
    const { app, calls } = mount(view({ auth: waiting() }));
    expect(screenText(app)).toContain("Paste the code");
    app.press("down");
    app.type("secret-code-123");
    expect(screenText(app)).not.toContain("secret-code-123");
    expect(screenText(app)).toContain("•••••••••••••••");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["complete", "secret-code-123"]]);
  });

  test("nothing is sent while nothing is pasted", async () => {
    const { app, calls } = mount(view({ auth: waiting() }));
    app.press("down");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([]);
  });

  test("a device-code flow shows the code and no paste field", () => {
    const { app } = mount(
      view({
        auth: waiting({
          authorizationUrl: null,
          interaction: { type: "deviceCode", id: "i1", url: "https://device.example/activate", userCode: "WXYZ-1234" },
        }),
      }),
    );
    const text = screenText(app);
    expect(text).toContain("Enter code WXYZ-1234 in your browser.");
    expect(text).toContain("Link: https://device.example/activate");
    expect(text).not.toContain("paste its full URL");
  });

  test("a credentials interaction shows its fields, masks secrets and submits the typed values with Connect", async () => {
    const { app, calls } = mount(
      view({
        provider: provider({ driver: "antigravity", auth: { status: "unauthenticated", type: "gemini-api-key" } }),
        auth: waiting({
          authorizationUrl: null,
          interaction: {
            type: "credentials",
            id: "i2",
            fields: [
              { name: "apiKey", label: "API key", secret: true },
              { name: "project", label: "Project", secret: false },
            ],
          },
        }),
      }),
    );
    const text = screenText(app);
    expect(text).toContain("Enter your credentials below.");
    expect(text).toContain("API key");
    expect(text).toContain("Project");
    app.type("sk-live-1");
    app.press("down");
    app.type("demo");
    expect(screenText(app)).not.toContain("sk-live-1");
    expect(screenText(app)).toContain("demo");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["respond", { type: "credentials", values: { apiKey: "sk-live-1", project: "demo" } }]]);
  });

  test("a signed-in provider shows Switch account and Sign out, which asks first", async () => {
    const { app, calls } = mount(
      view({ provider: provider({ auth: { status: "authenticated", email: "me@example.com" } }) }),
    );
    const text = screenText(app);
    expect(text).toContain("Signed in as");
    expect(text).not.toContain("me@example.com");
    expect(text).toContain("[Switch account]");
    expect(text).toContain("[Sign out]");
    app.press("down");
    app.press("right");
    app.press("enter");
    expect(screenText(app)).toContain("This stops running threads that share this");
    expect(calls).toEqual([]);
    app.press("escape");
    expect(screenText(app)).toContain("[Sign out]");
    expect(calls).toEqual([]);
    app.press("enter");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["logout"]]);
  });

  test("a failed flow shows the server's message and offers Retry sign-in", () => {
    const { app } = mount(view({ auth: auth({ phase: "failed", flowId: "flow-0", message: "The code expired." }) }));
    const text = screenText(app);
    expect(text).toContain("The code expired.");
    expect(text).toContain("[Retry sign-in]");
  });

  test("a command failure and an unreadable state are shown, with Retry setup status", async () => {
    const { app, calls, set } = mount(view({ error: "Provider sign-in failed. Try again." }));
    expect(screenText(app)).toContain("Provider sign-in failed. Try again.");
    set({ error: null, authError: "The environment request failed." });
    expect(screenText(app)).toContain("The environment request failed.");
    expect(screenText(app)).toContain("[Retry setup status]");
    app.press("enter");
    expect(calls).toEqual([["retryStatus"]]);
  });

  test("a provider without in-app sign-in offers its docs, opened as a web link only", () => {
    const { app, opened } = mount(
      view({
        provider: provider({ setup: { canAuthenticate: false, canInstall: false, documentationUrl: "https://docs.example/setup" } }),
      }),
    );
    expect(screenText(app)).toContain("Sign in to Claude outside T3 Code.");
    app.press("enter");
    expect(opened).toEqual(["https://docs.example/setup"]);
  });

  test("a read-only session cannot start a flow", async () => {
    const { app, calls } = mount(view({ readOnly: true }));
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([]);
  });

  test("Esc closes the dialog", () => {
    const { app, harness } = mount(view());
    app.press("escape");
    expect(harness.state.modal).toEqual({ kind: "none" });
  });
});

describe("provider sign-in dialog: terminal sign-in", () => {
  const terminalView = (output: string, offset?: number) =>
    view({
      auth: waiting({
        authorizationUrl: null,
        interaction: { type: "terminal", id: "t1", output, ...(offset === undefined ? {} : { outputOffset: offset }) },
      }),
    });

  test("shows the provider's output and reports its size", () => {
    const { app, calls } = mount(terminalView("Paste code here> "));
    expect(screenText(app)).toContain("Complete sign-in in the terminal below.");
    expect(screenText(app)).toContain("Paste code here>");
    expect(calls.filter(([name]) => name === "sendTerminal").length).toBe(1);
    const [, response] = calls.find(([name]) => name === "sendTerminal")!;
    expect(response).toMatchObject({ type: "terminal", data: "", size: { cols: expect.any(Number), rows: expect.any(Number) } });
  });

  test("keystrokes in the terminal go to the provider until Ctrl+] leaves it", () => {
    const { app, calls } = mount(terminalView("> "));
    app.press("down");
    calls.length = 0;
    app.type("ab");
    app.press("enter");
    app.press("ctrl+]");
    const sent = calls.filter(([name]) => name === "sendTerminal").map(([, response]) => (response as { data: string }).data);
    expect(sent).toEqual(["a", "b", "\r"]);
    app.type("zz");
    expect(calls.filter(([name]) => name === "sendTerminal")).toHaveLength(3);
  });

  test("later output is appended to the terminal", () => {
    const { app, set } = mount(terminalView("one\r\n", 5));
    expect(screenText(app)).toContain("one");
    set(terminalView("one\r\ntwo\r\n", 10));
    expect(screenText(app)).toContain("one");
    expect(screenText(app)).toContain("two");
  });
});

describe("provider sign-in dialog: managed Codex", () => {
  const codex = (overrides: Record<string, unknown> = {}) =>
    provider({ instanceId: "codex-main", driver: "codex", displayName: "Codex", ...overrides });
  const installed = {
    driver: "codex",
    instanceId: "codex-main",
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: "0.1.0",
    installedVersion: "0.1.0",
    source: "managed",
    canRemove: true,
    message: null,
  } as unknown as ProviderInstallState;
  const managed = (overrides: Partial<ProviderAuthView> = {}) =>
    view({ instanceId: "codex-main", managedCodex: true, provider: codex(), auth: auth({ instanceId: "codex-main" }), install: installed, ...overrides });

  test("Continue with ChatGPT starts the managed sign-in", async () => {
    const { app, calls } = mount(managed());
    expect(screenText(app)).toContain("ChatGPT account · Codex");
    expect(screenText(app)).toContain("Use your ChatGPT subscription.");
    expect(screenText(app)).toContain("[Continue with ChatGPT]");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["setupCodex", undefined]]);
  });

  test("a waiting sign-in offers the page, Cancel and the pasted final URL", async () => {
    const { app, calls } = mount(
      managed({
        awaitingSignIn: true,
        auth: auth({ instanceId: "codex-main", phase: "waiting", flowId: "flow-c", authorizationUrl: "https://auth.openai.com/oauth/authorize?s=1" }),
      }),
    );
    const text = screenText(app);
    expect(text).toContain("[Open sign-in page]");
    expect(text).toContain("[Cancel]");
    // On this machine the paste hides behind "Having trouble signing in?".
    expect(text).not.toContain("If sign-in doesn't return to T3 Code, paste the URL from the final");
    app.press("enter");
    app.press("right");
    app.press("enter");
    app.press("down");
    app.press("enter");
    expect(screenText(app)).toContain("If sign-in doesn't return to T3 Code, paste the URL from the final");
    app.press("down");
    app.type("http://localhost:1455/auth/callback?code=c&state=s");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["openCodexPage"], ["cancel"], ["complete", "http://localhost:1455/auth/callback?code=c&state=s"]]);
  });

  test("for a remote server the page is opened by the user and no local browser retry is offered", async () => {
    const { app, calls } = mount(
      managed({
        callbackMode: "client",
        awaitingSignIn: true,
        auth: auth({ instanceId: "codex-main", phase: "waiting", flowId: "flow-c", authorizationUrl: "https://auth.openai.com/oauth/authorize?s=1" }),
      }),
    );
    expect(screenText(app)).toContain("[Open ChatGPT sign-in]");
    expect(screenText(app)).not.toContain("Try sign-in in your browser");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["openCodexPage"]]);
  });

  test("the pasted URL stays hidden", () => {
    const { app } = mount(
      managed({
        awaitingSignIn: true,
        auth: auth({ instanceId: "codex-main", phase: "waiting", flowId: "flow-c", authorizationUrl: "https://auth.openai.com/oauth/authorize?s=1" }),
      }),
    );
    app.press("down");
    app.press("enter");
    app.press("down");
    app.type("http://localhost:1455/auth/callback?code=hidden");
    expect(screenText(app)).not.toContain("code=hidden");
  });

  test("a connected account offers Switch account and Sign out, which asks first", async () => {
    const { app, calls } = mount(managed({ provider: codex({ auth: { status: "authenticated", email: "me@example.com" } }) }));
    const text = screenText(app);
    expect(text).toContain("Signed in as");
    expect(text).toContain("[Switch account]");
    expect(text).toContain("[Sign out]");
    app.press("right");
    app.press("enter");
    expect(calls).toEqual([]);
    expect(screenText(app)).toContain("This stops running threads");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["logout"]]);
  });

  test("Switch account lists the saved accounts and connects the chosen one", async () => {
    const methods = [
      { id: "chatgpt-profile:abc", name: "me@example.com", description: null, type: "agent", accountEmail: "me@example.com", canRemove: true },
    ] as never;
    const { app, calls } = mount(
      managed({ provider: codex({ auth: { status: "authenticated" } }), auth: auth({ instanceId: "codex-main", methods }) }),
    );
    app.press("enter");
    const text = screenText(app);
    expect(text).toContain("Switch ChatGPT account");
    expect(text).toContain("(•) me@example.com");
    expect(text).toContain("( ) Use a different account");
    app.press("down");
    app.press("enter");
    expect(screenText(app)).toContain("(•) Use a different account");
    app.press("down");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["setupCodex", "chatgpt-change-account"]]);
  });

  test("a saved account offers Reconnect account and Use a different account", async () => {
    const methods = [
      { id: "chatgpt-profile:abc", name: "me@example.com", description: null, type: "agent", accountEmail: "me@example.com" },
    ] as never;
    const { app, calls } = mount(managed({ auth: auth({ instanceId: "codex-main", methods }) }));
    expect(screenText(app)).toContain("[Reconnect account]");
    app.press("right");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["setupCodex", "chatgpt-change-account"]]);
  });

  test("the picker's Remove connection removes the selected saved account", async () => {
    const methods = [
      { id: "chatgpt-profile:abc", name: "me@example.com", description: null, type: "agent", canRemove: true },
    ] as never;
    const { app, calls } = mount(managed({ auth: auth({ instanceId: "codex-main", methods }) }));
    app.press("enter");
    expect(screenText(app)).toContain("[Remove connection]");
    app.press("down");
    app.press("down");
    app.press("right");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["removeMethod", "chatgpt-profile:abc"]]);
  });

  test("opened on the account picker (the page's Reconnect account), the picker shows first and Back shows the card", async () => {
    const methods = [
      { id: "chatgpt-profile:abc", name: "me@example.com", description: null, type: "agent", accountEmail: "me@example.com" },
    ] as never;
    const { app, calls } = mount(managed({ auth: auth({ instanceId: "codex-main", methods }) }), { accountPicker: true });
    expect(screenText(app)).toContain("Reconnect ChatGPT");
    expect(screenText(app)).toContain("(•) me@example.com");
    app.press("escape");
    expect(screenText(app)).toContain("[Reconnect account]");
    expect(calls).toEqual([]);
  });

  test("a setup the dialog was opened to run reads as starting until it runs: no Continue with ChatGPT to press again", () => {
    const { app } = mount(managed({ startingAutomatically: true }));
    const text = screenText(app);
    expect(text).toContain("[Signing in...]");
    expect(text).not.toContain("[Continue with ChatGPT]");
  });

  test("the account a running sign-in asked for comes from the session", () => {
    const methods = [
      { id: "chatgpt-profile:abc", name: "me@example.com", description: null, type: "agent", accountEmail: "me@example.com" },
    ] as never;
    const { app } = mount(
      managed({
        awaitingSignIn: true,
        requestedMethodId: "chatgpt-profile:abc",
        auth: auth({ instanceId: "codex-main", methods, phase: "waiting", flowId: "flow-c", authorizationUrl: "https://auth.openai.com/a" }),
      }),
    );
    expect(screenText(app)).toContain("Continue as me@example.com on OpenAI.");
  });

  test("an install in progress shows its progress", () => {
    const { app } = mount(
      managed({
        install: { ...installed, phase: "downloading", installedVersion: null, downloadedBytes: 5_000_000, totalBytes: 20_000_000 } as never,
      }),
    );
    expect(screenText(app)).toContain("Downloading 5.0 of 20.0 MB.");
  });

  test("a sign-in that is being finished shows Finishing sign-in...", () => {
    const { app } = mount(managed({ awaitingSignIn: true, auth: auth({ instanceId: "codex-main", phase: "succeeded", flowId: "flow-c" }) }));
    expect(screenText(app)).toContain("Finishing sign-in...");
  });
});
