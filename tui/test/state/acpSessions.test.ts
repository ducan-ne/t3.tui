/**
 * The ACP agent's native sessions and configurable providers against web's AcpSessionManagementSection.tsx
 * (and its browser test): the exact request each action sends, and the guards around it.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  AcpRegistryOperationError,
  type AcpRegistryConfigurableProvider,
  type AcpRegistrySession,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
  type ThreadId,
} from "../../src/t3-bridge/index.ts";
import {
  acpProviderDraft,
  acpScopeKey,
  acpSessionNeedsImport,
  createAcpSessions,
  parseProviderHeaders,
  type AcpSessionsDeps,
  type AcpSessionsScope,
  type AcpSessionsView,
} from "../../src/state/acpSessions.ts";
import type { ProviderCommandResult } from "../../src/state/providerInstanceWrites.ts";
import type { SettingsNotice } from "../../src/state/settingsWrites.ts";

const environmentId = "remote-device" as EnvironmentId;
const instanceId = "acpRegistry_antigravity" as ProviderInstanceId;
const projectId = "project-antigravity" as ProjectId;
const scope: AcpSessionsScope = { environmentId, instanceId, projectId };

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

type Session = ReturnType<AcpSessionsDeps["readSessionState"]>;
const granted = (...permissions: string[]): Session => AsyncResult.success({ authenticated: true, permissions } as never);
const everything = granted("orchestration:read", "orchestration:operate", "providers:manage");

const ok = <T>(value: T): ProviderCommandResult<T> => ({ _tag: "Success", value });
const fail = (error: unknown): ProviderCommandResult<never> => ({ _tag: "Failure", cause: Cause.fail(error) });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function fixture(options: { readonly session?: Session; readonly overrides?: Partial<AcpSessionsDeps> } = {}) {
  const requests: [string, unknown][] = [];
  const notices: SettingsNotice[] = [];
  let view: AcpSessionsView | null = null;
  const record =
    <T>(name: string, result: () => ProviderCommandResult<T> | Promise<ProviderCommandResult<T>>) =>
    async (request: unknown) => {
      requests.push([name, request]);
      return result();
    };
  const deps: AcpSessionsDeps = {
    listSessions: record("listSessions", () =>
      ok({ sessions: [session()], nextCursor: null, canLoad: true, canResume: true, canDelete: true }),
    ),
    importSession: record("importSession", () => ok({ threadId: "thread-imported" as ThreadId, imported: true })),
    deleteSession: record("deleteSession", () => ok({ deleted: true as const })),
    listProviders: record("listProviders", () => ok({ providers: [google] })),
    setProvider: record("setProvider", () => ok({ configured: true as const })),
    disableProvider: record("disableProvider", () => ok({ disabled: true as const })),
    logout: record("logout", () => ok({ loggedOut: true as const })),
    readSessionState: () => options.session ?? everything,
    notify: (notice) => notices.push(notice),
    publish: (next) => {
      view = next;
    },
    ...options.overrides,
  };
  const controller = createAcpSessions(deps);
  return { controller, requests, notices, view: () => view! };
}

describe("native sessions", () => {
  // AcpSessionManagementSection.tsx loadSessions
  test("List sessions requests the first page with the instance and project only", async () => {
    const { controller, requests, view } = fixture();
    await controller.listSessions(scope);
    expect(requests).toEqual([["listSessions", { environmentId, input: { instanceId, projectId } }]]);
    expect(view().sessions.map((candidate) => candidate.sessionId)).toEqual(["native-session-1"]);
    expect(view().loading).toBe(false);
    expect(view().nextCursor).toBeNull();
  });

  test("Load more sends the cursor and appends; the long cursor is used when the legacy one is absent", async () => {
    let page = 0;
    const { controller, requests, view } = fixture({
      overrides: {
        listSessions: async (request) => {
          requests.push(["listSessions", request]);
          page += 1;
          return ok({
            sessions: [session({ sessionId: `s${page}`, title: null })],
            nextCursor: null,
            ...(page === 1 ? { longNextCursor: "long-cursor" } : {}),
            canLoad: true,
            canResume: true,
            canDelete: true,
          });
        },
      },
    });
    await controller.listSessions(scope);
    expect(view().nextCursor).toBe("long-cursor");
    await controller.listSessions(scope, view().nextCursor!);
    expect(requests[1]).toEqual(["listSessions", { environmentId, input: { instanceId, projectId, cursor: "long-cursor" } }]);
    expect(view().sessions.map((candidate) => candidate.sessionId)).toEqual(["s1", "s2"]);
    expect(view().nextCursor).toBeNull();
    // Refresh replaces the list.
    await controller.listSessions(scope);
    expect(view().sessions.map((candidate) => candidate.sessionId)).toEqual(["s3"]);
  });

  test("a failed list is reported with web's title and keeps the list", async () => {
    const { controller, notices, view } = fixture({
      overrides: { listSessions: async () => fail(new Error("agent exploded")) },
    });
    await controller.listSessions(scope);
    expect(notices).toEqual([{ level: "error", title: "Could not list ACP sessions", description: "agent exploded" }]);
    expect(view().loading).toBe(false);
  });

  test("nothing is requested without a project", async () => {
    const { controller, requests } = fixture();
    await controller.listSessions({ ...scope, projectId: null });
    expect(requests).toEqual([]);
  });

  // AcpSessionManagementSection.tsx importNativeSession
  test("Import sends the session's title and update time, then marks it imported", async () => {
    const { controller, requests, notices, view } = fixture();
    await controller.listSessions(scope);
    await controller.importSession(scope, view().sessions[0]!);
    expect(requests[1]).toEqual([
      "importSession",
      {
        environmentId,
        input: {
          instanceId,
          projectId,
          sessionId: "native-session-1",
          title: "Native Antigravity session",
          updatedAt: "2026-08-23T00:00:00Z",
        },
      },
    ]);
    expect(view().sessions[0]).toMatchObject({ importedThreadId: "thread-imported", nativeHistoryPending: false });
    expect(acpSessionNeedsImport(view().sessions[0]!)).toBe(false);
    // Web's success toast has a title only.
    expect(notices).toEqual([{ level: "success", title: "ACP session imported" }]);
    expect(view().importingSessionId).toBeNull();
  });

  test("an already imported session is announced as such", async () => {
    const { controller, notices, view } = fixture({
      overrides: { importSession: async () => ok({ threadId: "thread-1" as ThreadId, imported: false }) },
    });
    await controller.listSessions(scope);
    await controller.importSession(scope, view().sessions[0]!);
    expect(notices[0]?.title).toBe("ACP session already imported");
  });

  // AcpSessionManagementSection.browser.test.tsx "keeps Delete off and Import retryable after a failed history copy"
  test("a failed history copy keeps Import retryable on the thread that now owns the session", async () => {
    const { controller, notices, view } = fixture({
      overrides: {
        importSession: async () =>
          fail(
            new AcpRegistryOperationError({
              reason: "session_import_failed",
              message: "Could not import the ACP session history.",
              threadId: "thread-history-pending" as ThreadId,
            }),
          ),
      },
    });
    await controller.listSessions(scope);
    await controller.importSession(scope, view().sessions[0]!);
    const imported = view().sessions[0]!;
    expect(imported).toMatchObject({ importedThreadId: "thread-history-pending", nativeHistoryPending: true });
    expect(acpSessionNeedsImport(imported)).toBe(true);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ level: "error", title: "Could not import ACP session" });
    expect(notices[0]!.description).toContain("Could not import the ACP session history.");
  });

  test("Import needs orchestration:operate", async () => {
    const { controller, requests, view } = fixture({ session: granted("orchestration:read") });
    await controller.listSessions(scope);
    await controller.importSession(scope, view().sessions[0]!);
    expect(requests.map(([name]) => name)).toEqual(["listSessions"]);
  });

  // AcpSessionManagementSection.tsx deleteNativeSession
  test("Delete sends the session id and removes it from the list", async () => {
    const { controller, requests, view } = fixture();
    await controller.listSessions(scope);
    await controller.deleteSession(scope, view().sessions[0]!);
    expect(requests[1]).toEqual([
      "deleteSession",
      { environmentId, input: { instanceId, projectId, sessionId: "native-session-1" } },
    ]);
    expect(view().sessions).toEqual([]);
    expect(view().deletingSessionId).toBeNull();
  });

  test("an imported session cannot be deleted, and Delete needs orchestration:operate", async () => {
    const { controller, requests, view } = fixture({
      overrides: {
        listSessions: async () =>
          ok({ sessions: [session({ importedThreadId: "t1" as ThreadId })], nextCursor: null, canLoad: true, canResume: true, canDelete: true }),
      },
    });
    await controller.listSessions(scope);
    await controller.deleteSession(scope, view().sessions[0]!);
    expect(requests).toEqual([]);

    const denied = fixture({ session: granted("orchestration:read") });
    await denied.controller.listSessions(scope);
    await denied.controller.deleteSession(scope, denied.view().sessions[0]!);
    expect(denied.requests.map(([name]) => name)).toEqual(["listSessions"]);
  });

  test("a failed delete keeps the session and is reported", async () => {
    const { controller, notices, view } = fixture({
      overrides: { deleteSession: async () => fail(new Error("locked")) },
    });
    await controller.listSessions(scope);
    await controller.deleteSession(scope, view().sessions[0]!);
    expect(view().sessions).toHaveLength(1);
    expect(notices).toEqual([{ level: "error", title: "Could not delete ACP session", description: "locked" }]);
  });

  test("a list answered after a deletion does not bring the deleted session back", async () => {
    const pending = deferred<ProviderCommandResult<unknown>>();
    let calls = 0;
    const { controller, view } = fixture({
      overrides: {
        listSessions: async () => {
          calls += 1;
          if (calls === 1) return ok({ sessions: [session(), session({ sessionId: "s2" })], nextCursor: null, canLoad: true, canResume: true, canDelete: true });
          return (await pending.promise) as never;
        },
      },
    });
    await controller.listSessions(scope);
    const refresh = controller.listSessions(scope);
    await controller.deleteSession(scope, view().sessions[0]!);
    pending.resolve(ok({ sessions: [session(), session({ sessionId: "s2" })], nextCursor: null, canLoad: true, canResume: true, canDelete: true }));
    await refresh;
    expect(view().sessions.map((candidate) => candidate.sessionId)).toEqual(["s2"]);
  });

  test("a list answered after an import keeps the imported thread", async () => {
    const pending = deferred<ProviderCommandResult<unknown>>();
    let calls = 0;
    const { controller, view } = fixture({
      overrides: {
        listSessions: async () => {
          calls += 1;
          if (calls === 1) return ok({ sessions: [session()], nextCursor: null, canLoad: true, canResume: true, canDelete: true });
          return (await pending.promise) as never;
        },
      },
    });
    await controller.listSessions(scope);
    const refresh = controller.listSessions(scope);
    await controller.importSession(scope, view().sessions[0]!);
    pending.resolve(ok({ sessions: [session()], nextCursor: null, canLoad: true, canResume: true, canDelete: true }));
    await refresh;
    expect(view().sessions[0]).toMatchObject({ importedThreadId: "thread-imported", nativeHistoryPending: false });
  });

  // AcpSessionManagementSection.tsx logoutProvider
  test("Log out sends the instance, empties the list, and needs providers:manage", async () => {
    const { controller, requests, view } = fixture();
    await controller.listSessions(scope);
    await controller.logout(scope);
    expect(requests[1]).toEqual(["logout", { environmentId, input: { instanceId } }]);
    expect(view().sessions).toEqual([]);
    expect(view().loggingOut).toBe(false);

    const denied = fixture({ session: granted("orchestration:read") });
    await denied.controller.logout(scope);
    expect(denied.requests).toEqual([]);
  });

  test("a failed logout is reported and keeps the list", async () => {
    const { controller, notices, view } = fixture({ overrides: { logout: async () => fail(new Error("nope")) } });
    await controller.listSessions(scope);
    await controller.logout(scope);
    expect(view().sessions).toHaveLength(1);
    expect(view().loggingOut).toBe(false);
    expect(notices).toEqual([{ level: "error", title: "Could not log out of ACP agent", description: "nope" }]);
  });
});

describe("project scope", () => {
  // AcpSessionManagementSection.tsx: the previousProjectId reset and projectGeneration
  test("another project starts empty, and a list still pending for the old one is dropped", async () => {
    const pending = deferred<ProviderCommandResult<unknown>>();
    let calls = 0;
    const { controller, requests, view } = fixture({
      overrides: {
        listSessions: async (request) => {
          requests.push(["listSessions", request]);
          calls += 1;
          if (calls === 1) return (await pending.promise) as never;
          return ok({ sessions: [session({ sessionId: "other" })], nextCursor: null, canLoad: true, canResume: true, canDelete: true });
        },
      },
    });
    const stale = controller.listSessions(scope);
    const other = { ...scope, projectId: "second" as ProjectId };
    await controller.listSessions(other);
    pending.resolve(ok({ sessions: [session()], nextCursor: null, canLoad: true, canResume: true, canDelete: true }));
    await stale;
    expect(view().key).toBe(acpScopeKey(other));
    expect(view().sessions.map((candidate) => candidate.sessionId)).toEqual(["other"]);
  });

  test("another project drops the provider list and its drafts", async () => {
    const { controller, view } = fixture();
    await controller.listProviders(scope);
    controller.updateDraft(scope, "google", { baseUrl: "https://draft.test" });
    await controller.listSessions({ ...scope, projectId: "second" as ProjectId });
    expect(view().providers).toEqual([]);
    expect(view().drafts).toEqual({});
  });
});

describe("agent providers", () => {
  // AcpSessionManagementSection.tsx loadProviders
  test("List providers requests the instance and project, and starts each draft from the current config", async () => {
    const { controller, requests, view } = fixture({
      overrides: {
        listProviders: async (request) => {
          requests.push(["listProviders", request]);
          return ok({
            providers: [
              google,
              { providerId: "openai", supported: ["responses"], required: true, current: null },
            ],
          });
        },
      },
    });
    await controller.listProviders(scope);
    expect(requests).toEqual([["listProviders", { environmentId, input: { instanceId, projectId } }]]);
    expect(view().drafts).toEqual({
      google: { apiType: "openai", baseUrl: "https://api.example.test/v1", headers: "" },
      openai: { apiType: "responses", baseUrl: "", headers: "" },
    });
    expect(acpProviderDraft(google)).toEqual(view().drafts.google!);
  });

  // AcpSessionManagementSection.browser.test.tsx "preserves a valid selection and clears a removed project's data"
  test("Save sends the draft with the parsed write-only headers, then reloads and clears the saved draft", async () => {
    const { controller, requests, view } = fixture();
    await controller.listProviders(scope);
    controller.updateDraft(scope, "google", { baseUrl: "https://draft.test", headers: '{"Secret":"draft"}' });
    controller.updateDraft(scope, "google", { apiType: "anthropic" });
    await controller.saveProvider(scope, google);
    expect(requests[1]).toEqual([
      "setProvider",
      {
        environmentId,
        input: {
          instanceId,
          projectId,
          providerId: "google",
          apiType: "anthropic",
          baseUrl: "https://draft.test",
          headers: { Secret: "draft" },
        },
      },
    ]);
    expect(requests[2]?.[0]).toBe("listProviders");
    expect(view().drafts.google).toEqual({ apiType: "openai", baseUrl: "https://api.example.test/v1", headers: "" });
    expect(view().savingProviderId).toBeNull();
  });

  test("Save without headers leaves the key out", async () => {
    const { controller, requests } = fixture();
    await controller.listProviders(scope);
    await controller.saveProvider(scope, google);
    expect((requests[1]![1] as { input: object }).input).toEqual({
      instanceId,
      projectId,
      providerId: "google",
      apiType: "openai",
      baseUrl: "https://api.example.test/v1",
    });
  });

  test("invalid headers are reported and nothing is sent", async () => {
    const { controller, requests, notices } = fixture();
    await controller.listProviders(scope);
    controller.updateDraft(scope, "google", { headers: '{"a":1}' });
    await controller.saveProvider(scope, google);
    expect(requests.map(([name]) => name)).toEqual(["listProviders"]);
    expect(notices).toEqual([
      { level: "error", title: "Invalid provider headers", description: "Headers must be a JSON object with string values." },
    ]);
  });

  test("Save needs providers:manage and a protocol and base URL", async () => {
    const denied = fixture({ session: granted("orchestration:read", "orchestration:operate") });
    await denied.controller.listProviders(scope);
    await denied.controller.saveProvider(scope, google);
    expect(denied.requests.map(([name]) => name)).toEqual(["listProviders"]);

    const { controller, requests } = fixture();
    await controller.listProviders(scope);
    controller.updateDraft(scope, "google", { baseUrl: "" });
    await controller.saveProvider(scope, google);
    expect(requests.map(([name]) => name)).toEqual(["listProviders"]);
  });

  test("a failed save is reported and keeps the draft", async () => {
    const { controller, notices, view } = fixture({ overrides: { setProvider: async () => fail(new Error("bad url")) } });
    await controller.listProviders(scope);
    controller.updateDraft(scope, "google", { baseUrl: "https://draft.test" });
    await controller.saveProvider(scope, google);
    expect(notices).toEqual([{ level: "error", title: "Could not configure ACP provider", description: "bad url" }]);
    expect(view().drafts.google?.baseUrl).toBe("https://draft.test");
    expect(view().savingProviderId).toBeNull();
  });

  test("another provider's draft survives a save's reload", async () => {
    const other: AcpRegistryConfigurableProvider = { providerId: "other", supported: ["openai"], required: false, current: null };
    const { controller, view } = fixture({
      overrides: { listProviders: async () => ok({ providers: [google, other] }) },
    });
    await controller.listProviders(scope);
    controller.updateDraft(scope, "other", { baseUrl: "https://other.test" });
    await controller.saveProvider(scope, google);
    expect(view().drafts.other?.baseUrl).toBe("https://other.test");
  });

  // AcpSessionManagementSection.tsx disableConfiguredProvider
  test("Disable sends the provider id, then reloads", async () => {
    const { controller, requests } = fixture();
    await controller.listProviders(scope);
    await controller.disableProvider(scope, google);
    expect(requests[1]).toEqual([
      "disableProvider",
      { environmentId, input: { instanceId, projectId, providerId: "google" } },
    ]);
    expect(requests[2]?.[0]).toBe("listProviders");
  });

  test("a required provider is never disabled, and Disable needs providers:manage", async () => {
    const { controller, requests } = fixture();
    await controller.listProviders(scope);
    await controller.disableProvider(scope, { ...google, required: true });
    expect(requests.map(([name]) => name)).toEqual(["listProviders"]);

    const denied = fixture({ session: granted("orchestration:read") });
    await denied.controller.disableProvider(scope, google);
    expect(denied.requests).toEqual([]);
  });

  test("a failed disable is reported", async () => {
    const { controller, notices } = fixture({ overrides: { disableProvider: async () => fail(new Error("busy")) } });
    await controller.listProviders(scope);
    await controller.disableProvider(scope, google);
    expect(notices).toEqual([{ level: "error", title: "Could not disable ACP provider", description: "busy" }]);
  });
});

describe("parseProviderHeaders", () => {
  test("empty text sends no headers; a string-valued object is parsed; anything else is rejected", () => {
    expect(parseProviderHeaders("   ")).toEqual({ ok: true, headers: undefined });
    expect(parseProviderHeaders('{"Authorization":"Bearer x"}')).toEqual({ ok: true, headers: { Authorization: "Bearer x" } });
    for (const text of ["[]", "null", '"x"', '{"a":1}', '{"a":{"b":"c"}}']) {
      expect(parseProviderHeaders(text)).toEqual({ ok: false, error: "Headers must be a JSON object with string values." });
    }
    expect(parseProviderHeaders("{nope").ok).toBe(false);
  });
});
