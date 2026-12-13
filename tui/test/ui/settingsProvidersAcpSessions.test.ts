/**
 * Settings › Providers › an ACP registry agent's native sessions and agent providers, against web's
 * AcpSessionManagementSection.tsx: what each row shows and the controller call each one makes.
 */
import { describe, expect, test } from "bun:test";

import type { AcpRegistryConfigurableProvider, AcpRegistrySession } from "../../src/t3-bridge/index.ts";
import {
  acpScopeKey,
  emptyAcpSessionsView,
  type AcpSessionsController,
  type AcpSessionsScope,
  type AcpSessionsView,
} from "../../src/state/acpSessions.ts";
import { screenText, type UiHarness } from "./testUtils.ts";
import {
  calls,
  highlight,
  highlighted,
  liveProvider,
  openProviders,
  pageRows,
  pageText,
  providersHarness,
  rowById,
  type ProvidersFixture,
} from "./providersPageHarness.ts";

const instanceId = "acpRegistry_antigravity";
const scope: AcpSessionsScope = { environmentId: "env" as never, instanceId: instanceId as never, projectId: "p1" as never };

const session = (overrides: Partial<AcpRegistrySession> = {}): AcpRegistrySession => ({
  sessionId: "native-session-1",
  cwd: "/workspace/antigravity",
  additionalDirectories: [],
  title: "Native Antigravity session",
  updatedAt: "2026-08-23T00:00:00Z",
  importedThreadId: null,
  ...overrides,
});

const google: AcpRegistryConfigurableProvider = {
  providerId: "google",
  supported: ["openai", "anthropic"],
  required: false,
  current: { apiType: "openai", baseUrl: "https://api.example.test/v1" },
};

const acpAgent = (overrides: Record<string, unknown> = {}) =>
  liveProvider(instanceId, "acpRegistry", {
    auth: { status: "authenticated", canLogout: true },
    nativeSessions: { canList: true, canLoad: true, canResume: true, canDelete: true },
    configurableProviders: true,
    ...overrides,
  });

const ACP_SETTINGS = {
  providerInstances: { [instanceId]: { driver: "acpRegistry", enabled: true, displayName: "Antigravity", config: {} } },
};

function acpHarness(
  fixture: ProvidersFixture & { readonly view?: Partial<AcpSessionsView> } = {},
): UiHarness {
  const { view, ...rest } = fixture;
  const harness = providersHarness({
    providers: [acpAgent()],
    settings: ACP_SETTINGS,
    environment: { orchestrationOperateAllowed: true },
    ...rest,
  });
  const record = (name: string) => async (...args: unknown[]) => void harness.calls.push([`acpSessions.${name}`, ...args]);
  (harness.actions as { acpSessions?: unknown }).acpSessions = {
    listSessions: record("listSessions"),
    importSession: record("importSession"),
    deleteSession: record("deleteSession"),
    listProviders: record("listProviders"),
    updateDraft: (...args: unknown[]) => void harness.calls.push(["acpSessions.updateDraft", ...args]),
    saveProvider: record("saveProvider"),
    disableProvider: record("disableProvider"),
    logout: record("logout"),
  } as unknown as AcpSessionsController;
  if (view !== undefined) harness.state = { ...harness.state, acpSessions: { ...emptyAcpSessionsView(scope), ...view } };
  return harness;
}

/** Opens the page and shows the ACP agent in the editor, as selecting it in the list does. */
function openAcp(harness: UiHarness) {
  const app = openProviders(harness);
  highlight(app, harness, `providers:instance:${instanceId}`);
  app.press("enter");
  return app;
}

const rowIds = (harness: UiHarness) => pageRows(harness).map((row) => row.id);
const acp = (...parts: string[]) => ["providers", "acp", instanceId, ...parts].join(":");

describe("which agents get the section", () => {
  test("an ACP agent that lists sessions, logs out and configures providers shows all three", () => {
    const harness = acpHarness();
    openAcp(harness);
    const text = pageText(harness);
    expect(text).toContain("Native sessions | Resume agent-owned conversations as T3 threads.");
    expect(rowById(harness, acp("logout"))?.valueText).toBe("Log out");
    expect(rowById(harness, acp("project-sessions"))).toMatchObject({ label: "Project for ACP sessions", valueText: "t3code" });
    expect(rowById(harness, acp("list-sessions"))?.valueText).toBe("List sessions");
    expect(text).toContain("Agent providers | Configure non-secret routing. Headers are write-only.");
    expect(rowById(harness, acp("list-providers"))?.valueText).toBe("List providers");
    // Web places it between the Environment and Models sections.
    const ids = rowIds(harness);
    expect(ids.indexOf(acp("logout"))).toBeGreaterThan(ids.indexOf("providers:section:acp-sessions:" + instanceId) - 1);
  });

  test("other drivers, and an agent offering none of the three, show nothing", () => {
    const other = acpHarness({ providers: [liveProvider("codex", "codex")], settings: {} });
    openProviders(other);
    expect(rowIds(other).filter((id) => id.includes(":acp:"))).toEqual([]);

    const bare = acpHarness({ providers: [acpAgent({ nativeSessions: undefined, configurableProviders: undefined, auth: { status: "authenticated" } })] });
    openAcp(bare);
    expect(pageText(bare)).not.toContain("Native sessions");
    expect(pageText(bare)).not.toContain("Agent providers");
  });

  test("Log out is hidden while the agent can still authenticate", () => {
    const harness = acpHarness({ providers: [acpAgent({ setup: { canAuthenticate: true } })] });
    openAcp(harness);
    expect(rowById(harness, acp("logout"))).toBeUndefined();
  });

  test("a read-only session sees the rows but cannot run them", () => {
    const harness = acpHarness({ environment: { providerOperateAccess: "denied", orchestrationReadAllowed: true } });
    openAcp(harness);
    expect(rowById(harness, acp("logout"))?.readOnly).toBe(true);
  });
});

describe("native sessions", () => {
  test("List sessions asks for the first project's sessions on this environment", () => {
    const harness = acpHarness();
    const app = openAcp(harness);
    highlight(app, harness, acp("list-sessions"));
    app.press("enter");
    expect(calls(harness, "acpSessions.listSessions")).toEqual([["acpSessions.listSessions", scope]]);
  });

  test("without orchestration:read the list actions are inert", () => {
    const harness = acpHarness({ environment: { orchestrationReadAllowed: false }, view: { sessions: [session()], nextCursor: "page-2" } });
    openAcp(harness);
    expect(rowById(harness, acp("list-sessions"))?.readOnly).toBe(true);
    expect(rowById(harness, acp("load-more"))?.readOnly).toBe(true);
    expect(rowById(harness, acp("project-sessions"))?.readOnly).toBe(true);
  });

  test("another project is chosen with the picker and the next list uses it", () => {
    const harness = acpHarness();
    const app = openAcp(harness);
    highlight(app, harness, acp("project-sessions"));
    app.press("right");
    expect(rowById(harness, acp("project-sessions"))?.valueText).toBe("website");
    highlight(app, harness, acp("list-sessions"));
    app.press("enter");
    expect(calls(harness, "acpSessions.listSessions")).toEqual([
      ["acpSessions.listSessions", { ...scope, projectId: "p2" }],
    ]);
  });

  test("with no project the picker and list are replaced by a hint", () => {
    const harness = acpHarness({ state: { projects: [] } });
    openAcp(harness);
    expect(pageText(harness)).toContain("Add a project before importing sessions.");
    expect(rowById(harness, acp("list-sessions"))).toBeUndefined();
    expect(rowById(harness, acp("project-sessions"))).toBeUndefined();
  });

  test("listed sessions show their title and id, a refresh label, and Load more with the cursor", () => {
    const harness = acpHarness({
      view: { key: acpScopeKey(scope), sessions: [session(), session({ sessionId: "s2", title: null })], nextCursor: "page-2" },
    });
    const app = openAcp(harness);
    expect(rowById(harness, acp("list-sessions"))?.valueText).toBe("Refresh");
    expect(rowById(harness, acp("session", "native-session-1"))).toMatchObject({
      label: "Native Antigravity session",
      description: "native-session-1",
      valueText: "Import",
    });
    expect(rowById(harness, acp("session", "s2"))?.label).toBe("s2");
    highlight(app, harness, acp("load-more"));
    app.press("enter");
    expect(calls(harness, "acpSessions.listSessions")).toEqual([["acpSessions.listSessions", scope, "page-2"]]);
  });

  test("another scope's sessions are not shown", () => {
    const harness = acpHarness({ view: { sessions: [session()], key: acpScopeKey({ ...scope, projectId: "p2" as never }) } });
    openAcp(harness);
    expect(rowById(harness, acp("session", "native-session-1"))).toBeUndefined();
  });

  test("Import runs on the session, and an imported one reads Imported and stays put", () => {
    const harness = acpHarness({
      view: { sessions: [session(), session({ sessionId: "done", importedThreadId: "t1" as never })] },
    });
    const app = openAcp(harness);
    highlight(app, harness, acp("session", "native-session-1"));
    app.press("enter");
    expect(calls(harness, "acpSessions.importSession")).toEqual([["acpSessions.importSession", scope, session()]]);
    expect(rowById(harness, acp("session", "done"))?.valueText).toBe("Imported");
    expect(rowById(harness, acp("session", "done"))?.readOnly).toBe(true);
  });

  test("a session whose history copy failed can be imported again but not deleted", () => {
    const pending = session({ importedThreadId: "t1" as never, nativeHistoryPending: true });
    const harness = acpHarness({ view: { sessions: [pending] } });
    const app = openAcp(harness);
    const row = rowById(harness, acp("session", "native-session-1"));
    expect(row?.valueText).toBe("Import");
    expect(row?.secondary).toBeUndefined();
    highlight(app, harness, acp("session", "native-session-1"));
    app.press("enter");
    expect(calls(harness, "acpSessions.importSession")).toHaveLength(1);
  });

  test("Import needs orchestration:operate and an agent that can load or resume", () => {
    const denied = acpHarness({ environment: { orchestrationOperateAllowed: false }, view: { sessions: [session()] } });
    openAcp(denied);
    expect(rowById(denied, acp("session", "native-session-1"))?.readOnly).toBe(true);

    const cannotLoad = acpHarness({
      providers: [acpAgent({ nativeSessions: { canList: true, canLoad: false, canResume: false, canDelete: false } })],
      view: { sessions: [session()] },
    });
    openAcp(cannotLoad);
    expect(rowById(cannotLoad, acp("session", "native-session-1"))?.readOnly).toBe(true);
  });

  test("an importing session reads Importing and blocks other imports", () => {
    const harness = acpHarness({ view: { sessions: [session(), session({ sessionId: "s2" })], importingSessionId: "s2" } });
    openAcp(harness);
    expect(rowById(harness, acp("session", "s2"))?.valueText).toBe("Importing");
    expect(rowById(harness, acp("session", "native-session-1"))?.run).toBeUndefined();
  });

  test("Delete asks first; only the confirmation deletes", () => {
    const harness = acpHarness({ view: { sessions: [session()] } });
    const app = openAcp(harness);
    highlight(app, harness, acp("session", "native-session-1"));
    app.press("d");
    expect(pageText(harness)).toContain('Permanently delete native ACP session "Native Antigravity session"?');
    expect(calls(harness, "acpSessions.deleteSession")).toEqual([]);
    // The confirmation takes the highlight.
    expect(highlighted(harness)).toBe(acp("confirm"));
    expect(screenText(app)).toContain("Yes, delete it");
    app.press("enter");
    expect(calls(harness, "acpSessions.deleteSession")).toEqual([["acpSessions.deleteSession", scope, session()]]);
    expect(pageText(harness)).not.toContain("Permanently delete");
  });

  test("declining the confirmation keeps the session", () => {
    const harness = acpHarness({ view: { sessions: [session()] } });
    const app = openAcp(harness);
    highlight(app, harness, acp("session", "native-session-1"));
    app.press("d");
    highlight(app, harness, acp("confirm-cancel"));
    app.press("enter");
    expect(calls(harness, "acpSessions.deleteSession")).toEqual([]);
    expect(pageText(harness)).not.toContain("Permanently delete");
  });

  test("Delete is offered only to an operator, for an agent that can delete, on a session no thread owns", () => {
    const harness = acpHarness({
      view: { sessions: [session(), session({ sessionId: "owned", importedThreadId: "t1" as never })] },
    });
    openAcp(harness);
    expect(rowById(harness, acp("session", "native-session-1"))?.secondary?.label).toBe("Delete");
    expect(rowById(harness, acp("session", "owned"))?.secondary).toBeUndefined();

    const denied = acpHarness({ environment: { orchestrationOperateAllowed: false }, view: { sessions: [session()] } });
    openAcp(denied);
    expect(rowById(denied, acp("session", "native-session-1"))?.secondary).toBeUndefined();

    const cannotDelete = acpHarness({
      providers: [acpAgent({ nativeSessions: { canList: true, canLoad: true, canResume: true, canDelete: false } })],
      view: { sessions: [session()] },
    });
    openAcp(cannotDelete);
    expect(rowById(cannotDelete, acp("session", "native-session-1"))?.secondary).toBeUndefined();
  });

  test("an agent that cannot load can still have a session deleted", () => {
    const harness = acpHarness({
      providers: [acpAgent({ nativeSessions: { canList: true, canLoad: false, canResume: false, canDelete: true } })],
      view: { sessions: [session()] },
    });
    const app = openAcp(harness);
    highlight(app, harness, acp("session", "native-session-1"));
    app.press("d");
    expect(pageText(harness)).toContain("Permanently delete");
  });

  test("Log out runs for the instance", () => {
    const harness = acpHarness();
    const app = openAcp(harness);
    highlight(app, harness, acp("logout"));
    app.press("enter");
    expect(calls(harness, "acpSessions.logout")).toEqual([["acpSessions.logout", scope]]);
  });

  test("an agent that only logs out shows no session list", () => {
    const harness = acpHarness({ providers: [acpAgent({ nativeSessions: undefined, configurableProviders: undefined })] });
    openAcp(harness);
    expect(rowById(harness, acp("logout"))).toBeDefined();
    expect(rowById(harness, acp("list-sessions"))).toBeUndefined();
  });
});

describe("agent providers", () => {
  const providerView = { providers: [google, { providerId: "locked", supported: ["openai"], required: true, current: { apiType: "openai", baseUrl: "https://locked.test" } }] };
  const drafts = {
    google: { apiType: "openai", baseUrl: "https://api.example.test/v1", headers: "" },
    locked: { apiType: "openai", baseUrl: "https://locked.test", headers: "" },
  };

  test("List providers asks for the chosen project's providers", () => {
    const harness = acpHarness();
    const app = openAcp(harness);
    highlight(app, harness, acp("list-providers"));
    app.press("enter");
    expect(calls(harness, "acpSessions.listProviders")).toEqual([["acpSessions.listProviders", scope]]);
  });

  test("an agent without native sessions gets the project picker among its providers only when there are several projects", () => {
    const harness = acpHarness({ providers: [acpAgent({ nativeSessions: undefined })] });
    openAcp(harness);
    expect(rowById(harness, acp("project-providers"))).toMatchObject({ label: "Project for ACP providers", valueText: "t3code" });
    expect(rowById(harness, acp("project-sessions"))).toBeUndefined();

    const single = acpHarness({ providers: [acpAgent({ nativeSessions: undefined })], state: { projects: [{ id: "p1", title: "t3code", environmentId: "env", threadIds: [] }] } });
    openAcp(single);
    expect(rowById(single, acp("project-providers"))).toBeUndefined();

    // With native sessions the one picker above serves both.
    const both = acpHarness();
    openAcp(both);
    expect(rowById(both, acp("project-providers"))).toBeUndefined();
  });

  test("each provider shows its status and a draft: protocol, base URL, write-only headers", () => {
    const harness = acpHarness({ view: { ...providerView, drafts } });
    openAcp(harness);
    expect(rowById(harness, "providers:info:acp-provider:" + instanceId + ":google")).toMatchObject({ label: "google", valueText: "Configured" });
    expect(rowById(harness, "providers:info:acp-provider:" + instanceId + ":locked")?.valueText).toBe("Configured · Required");
    expect(rowById(harness, acp("provider", "google", "protocol"))).toMatchObject({
      label: "google protocol",
      valueText: "openai",
      choiceLabels: ["openai", "anthropic"],
    });
    expect(rowById(harness, acp("provider", "google", "base-url"))).toMatchObject({
      label: "google base URL",
      valueText: "https://api.example.test/v1",
    });
    expect(rowById(harness, acp("provider", "google", "headers"))).toMatchObject({
      label: "google write-only headers JSON",
      secretInput: true,
      valueText: "",
    });
  });

  test("editing a field updates that provider's draft; nothing is sent until Save", () => {
    const harness = acpHarness({ view: { ...providerView, drafts } });
    const app = openAcp(harness);
    highlight(app, harness, acp("provider", "google", "protocol"));
    app.press("right");
    highlight(app, harness, acp("provider", "google", "base-url"));
    app.press("enter");
    app.press("ctrl+u");
    app.type("https://draft.test");
    app.press("enter");
    highlight(app, harness, acp("provider", "google", "headers"));
    app.press("enter");
    app.type('{"Secret":"draft"}');
    app.press("enter");
    expect(calls(harness, "acpSessions.updateDraft")).toEqual([
      ["acpSessions.updateDraft", scope, "google", { apiType: "anthropic" }],
      ["acpSessions.updateDraft", scope, "google", { baseUrl: "https://draft.test" }],
      ["acpSessions.updateDraft", scope, "google", { headers: '{"Secret":"draft"}' }],
    ]);
    expect(calls(harness, "acpSessions.saveProvider")).toEqual([]);
  });

  test("Save runs on the provider", () => {
    const harness = acpHarness({ view: { ...providerView, drafts } });
    const app = openAcp(harness);
    highlight(app, harness, acp("provider", "google", "save"));
    app.press("enter");
    expect(calls(harness, "acpSessions.saveProvider")).toEqual([["acpSessions.saveProvider", scope, google]]);
  });

  test("Save is inert while the protocol or base URL is empty, or the page is read-only", () => {
    const empty = acpHarness({ view: { providers: [google], drafts: { google: { apiType: "openai", baseUrl: "", headers: "" } } } });
    openAcp(empty);
    expect(rowById(empty, acp("provider", "google", "save"))?.readOnly).toBe(true);

    const denied = acpHarness({ environment: { providerOperateAccess: "denied" }, view: { providers: [google], drafts: { google: drafts.google } } });
    openAcp(denied);
    for (const field of ["protocol", "base-url", "headers", "save", "disable"]) {
      const row = rowById(denied, acp("provider", "google", field));
      if (row !== undefined) expect(row.readOnly).toBe(true);
    }
  });

  test("Disable asks first; only the confirmation disables", () => {
    const harness = acpHarness({ view: { ...providerView, drafts } });
    const app = openAcp(harness);
    highlight(app, harness, acp("provider", "google", "disable"));
    app.press("enter");
    expect(pageText(harness)).toContain('Disable ACP provider "google"?');
    expect(calls(harness, "acpSessions.disableProvider")).toEqual([]);
    highlight(app, harness, acp("confirm"));
    app.press("enter");
    expect(calls(harness, "acpSessions.disableProvider")).toEqual([["acpSessions.disableProvider", scope, google]]);
  });

  test("a required or already disabled provider has no Disable", () => {
    const harness = acpHarness({
      view: {
        providers: [providerView.providers[1]!, { providerId: "off", supported: ["openai"], required: false, current: null }],
        drafts,
      },
    });
    openAcp(harness);
    expect(rowById(harness, acp("provider", "locked", "disable"))).toBeUndefined();
    expect(rowById(harness, acp("provider", "off", "disable"))).toBeUndefined();
    expect(rowById(harness, "providers:info:acp-provider:" + instanceId + ":off")?.valueText).toBe("Disabled");
  });

  test("while a provider saves, its fields are inert", () => {
    const harness = acpHarness({ view: { providers: [google], drafts: { google: drafts.google }, savingProviderId: "google" } });
    openAcp(harness);
    expect(rowById(harness, acp("provider", "google", "save"))?.valueText).toBe("Saving");
    expect(rowById(harness, acp("provider", "google", "base-url"))?.readOnly).toBe(true);
  });
});
