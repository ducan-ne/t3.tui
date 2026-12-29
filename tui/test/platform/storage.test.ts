import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { buildLocalPlatformRegistration } from "../../src/platform/connectivity.ts";
import type { LocalT3ServerDiscovery } from "../../src/platform/discovery.ts";
import {
  makeConnectionStorageLayer,
  makeEnvironmentCacheLayer,
  resolveTuiStoragePaths,
} from "../../src/platform/storage.ts";
import { ServerConfig, T3Connection, VcsListRefsResult } from "../../src/t3-bridge/index.ts";
import { makeTempDir } from "./testUtils.ts";

const discovery: LocalT3ServerDiscovery = {
  origin: "http://127.0.0.1:3773",
  httpBaseUrl: "http://127.0.0.1:3773",
  wsBaseUrl: "ws://127.0.0.1:3773",
  token: "token",
  source: "cli",
  baseDir: "/tmp/t3-home",
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const authenticatedFetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.endsWith("/.well-known/t3/environment")) {
    return jsonResponse({ environmentId: "environment-test", label: "Local test" });
  }
  if (url.endsWith("/api/auth/session")) return jsonResponse({ authenticated: true });
  return jsonResponse({}, 404);
}) as typeof fetch;

describe("file-backed connection storage", () => {
  test("persists registrations and credentials atomically in the isolated config directory", async () => {
    const root = makeTempDir("t3-storage-catalog");
    const paths = resolveTuiStoragePaths({ T3_TUI_CONFIG_DIR: root });
    const registration = await buildLocalPlatformRegistration(discovery, authenticatedFetch);
    expect(registration).not.toBeNull();
    if (registration === null) throw new Error("expected registration");

    await Effect.runPromise(
      Effect.gen(function* () {
        const registrations = yield* T3Connection.Persistence.ConnectionRegistrationStore;
        yield* registrations.register(registration, [registration.target]);
      }).pipe(Effect.provide(makeConnectionStorageLayer(paths))),
    );

    expect(existsSync(paths.catalogPath)).toBe(true);
    expect(statSync(paths.catalogPath).mode & 0o777).toBe(0o600);
    const persisted = JSON.parse(readFileSync(paths.catalogPath, "utf8")) as {
      targets: unknown[];
      credentials: Array<{ credential: { token?: string } }>;
    };
    expect(persisted.targets).toHaveLength(1);
    expect(persisted.credentials[0]?.credential.token).toBe("token");
    expect(readFileSync(paths.catalogPath, "utf8")).not.toContain("statev2.sqlite");

    const reloaded = await Effect.runPromise(
      Effect.gen(function* () {
        const targets = yield* T3Connection.Persistence.ConnectionTargetStore;
        const credentials = yield* T3Connection.CredentialStore.ConnectionCredentialStore;
        const list = yield* targets.list;
        const credential = yield* credentials.get("t3-tui-local-environment-test");
        return { list, credential };
      }).pipe(Effect.provide(makeConnectionStorageLayer(paths))),
    );
    expect(reloaded.list).toHaveLength(1);
    expect(Option.isSome(reloaded.credential)).toBe(true);
  });
});

describe("file-backed environment cache", () => {
  test("a server config read back from the cache is the one that was saved, durations included", async () => {
    const root = makeTempDir("t3-storage-cache");
    const layer = makeEnvironmentCacheLayer(resolveTuiStoragePaths({ T3_TUI_CONFIG_DIR: root }));
    const config = Schema.decodeUnknownSync(ServerConfig)({
      environment: {
        environmentId: "environment-test",
        label: "cached",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "0.1.18",
        capabilities: { repositoryIdentity: true },
      },
      auth: { policy: "loopback-browser", bootstrapMethods: [], sessionMethods: [], sessionCookieName: "t3" },
      cwd: "/work",
      keybindingsConfigPath: "/home/test/keybindings.json",
      keybindings: [],
      issues: [],
      providers: [],
      availableEditors: [],
      observability: { logsDirectoryPath: "/logs", localTracingEnabled: false, otlpTracesEnabled: false, otlpMetricsEnabled: false },
      settings: { automaticGitFetchInterval: 45_000 },
    });
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const cache = yield* T3Connection.Persistence.EnvironmentCacheStore;
        yield* cache.saveServerConfig("environment-test" as never, config);
        return yield* cache.loadServerConfig("environment-test" as never);
      }).pipe(Effect.provide(layer)),
    );
    expect(Option.getOrThrow(result)).toEqual(config);
    expect(Duration.toMillis(Option.getOrThrow(result).settings.automaticGitFetchInterval)).toBe(45_000);
    expect(root).not.toContain(join(".t3", "userdata"));
  });

  test("git refs are read back only for the folder they were saved for", async () => {
    const root = makeTempDir("t3-storage-refs");
    const layer = makeEnvironmentCacheLayer(resolveTuiStoragePaths({ T3_TUI_CONFIG_DIR: root }));
    const refs = Schema.decodeUnknownSync(VcsListRefsResult)({
      refs: [{ name: "main", current: true, isDefault: true, worktreePath: null }],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 1,
    });
    const [same, other] = await Effect.runPromise(
      Effect.gen(function* () {
        const cache = yield* T3Connection.Persistence.EnvironmentCacheStore;
        yield* cache.saveVcsRefs("environment-test" as never, "/work", refs);
        return [
          yield* cache.loadVcsRefs("environment-test" as never, "/work"),
          yield* cache.loadVcsRefs("environment-test" as never, "/other"),
        ] as const;
      }).pipe(Effect.provide(layer)),
    );
    expect(Option.getOrThrow(same)).toEqual(refs);
    expect(Option.isNone(other)).toBe(true);
  });

  test("discards corrupt cache JSON instead of failing reads", async () => {
    const root = makeTempDir("t3-storage-corrupt");
    const environmentDir = join(root, "cache", "environments", encodeURIComponent("environment-test"));
    mkdirSync(environmentDir, { recursive: true });
    writeFileSync(join(environmentDir, "server-config.json"), "not json");
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const cache = yield* T3Connection.Persistence.EnvironmentCacheStore;
        return yield* cache.loadServerConfig("environment-test" as never);
      }).pipe(
        Effect.provide(makeEnvironmentCacheLayer(resolveTuiStoragePaths({ T3_TUI_CONFIG_DIR: root }))),
      ),
    );
    expect(Option.isNone(result)).toBe(true);
    expect(existsSync(join(environmentDir, "server-config.json"))).toBe(false);
  });
});
