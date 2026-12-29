import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { EnvironmentId, ServerConfig, T3Connection, T3State, VcsListRefsResult } from "../t3-bridge/index.ts";
import { resolveTuiConfigDir } from "./index.ts";

type ConnectionCatalogDocument = T3Connection.ConnectionCatalogDocument;
type Operation = T3Connection.Persistence.ConnectionPersistenceError["operation"];

const CatalogJson = Schema.fromJsonString(T3Connection.ConnectionCatalogDocument);
const decodeCatalog = Schema.decodeEffect(CatalogJson);
const encodeCatalog = Schema.encodeEffect(CatalogJson);

// Encoded, not plain JSON: the session merges the server's changes into the cached config, so its values must read
// back as the types they were (a Duration, for one).
const StoredServerConfigJson = Schema.fromJsonString(
  Schema.Struct({ schemaVersion: Schema.Literal(1), environmentId: EnvironmentId, config: ServerConfig }),
);
const decodeStoredServerConfig = Schema.decodeUnknownEffect(StoredServerConfigJson);
const encodeStoredServerConfig = Schema.encodeEffect(StoredServerConfigJson);
const StoredVcsRefsJson = Schema.fromJsonString(
  Schema.Struct({ schemaVersion: Schema.Literal(1), environmentId: EnvironmentId, cwd: Schema.String, refs: VcsListRefsResult }),
);
const decodeStoredVcsRefs = Schema.decodeUnknownEffect(StoredVcsRefsJson);
const encodeStoredVcsRefs = Schema.encodeEffect(StoredVcsRefsJson);

const persistenceError = (operation: Operation) => (cause: unknown) =>
  new T3Connection.Persistence.ConnectionPersistenceError({
    operation,
    message: `Could not ${operation.replaceAll("-", " ")}: ${String(cause)}`,
  });

const transientError = (action: string) => (cause: unknown) =>
  new T3Connection.ConnectionTransientError({
    reason: "remote-unavailable",
    detail: `Could not ${action}: ${String(cause)}`,
  });

function writeFileAtomically(path: string, contents: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  writeFileSync(temporary, contents, { encoding: "utf8", mode });
  try {
    chmodSync(temporary, mode);
  } catch {
    // Some filesystems do not support chmod; the rename below still keeps the write atomic.
  }
  renameSync(temporary, path);
}

function readJsonFile(path: string): string | undefined {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

function removePath(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

const encodeEnvironmentPathPart = (value: string) => encodeURIComponent(value);


export interface TuiStoragePaths {
  readonly rootDir: string;
  readonly catalogPath: string;
  readonly cacheDir: string;
}

export function resolveTuiStoragePaths(
  env: NodeJS.ProcessEnv = process.env,
  configDirOverride?: string,
): TuiStoragePaths {
  const rootDir =
    configDirOverride && configDirOverride.trim().length > 0
      ? configDirOverride.trim()
      : resolveTuiConfigDir(env);
  return {
    rootDir,
    catalogPath: join(rootDir, "connection-catalog.json"),
    cacheDir: join(rootDir, "cache"),
  };
}

const makeCatalog = (paths: TuiStoragePaths) =>
  Effect.gen(function* () {
    const cached = yield* Ref.make(Option.none<ConnectionCatalogDocument>());
    const lock = yield* Semaphore.make(1);

    const load = Effect.gen(function* () {
      const current = yield* Ref.get(cached);
      if (Option.isSome(current)) return current.value;
      const raw = yield* Effect.try({
        try: () => readJsonFile(paths.catalogPath),
        catch: transientError("load the connection catalog"),
      });
      const document =
        raw === undefined || raw.trim() === ""
          ? T3Connection.EMPTY_CONNECTION_CATALOG_DOCUMENT
          : yield* decodeCatalog(raw).pipe(
              Effect.mapError(transientError("decode the connection catalog")),
            );
      yield* Ref.set(cached, Option.some(document));
      return document;
    });

    const update = (transform: (document: ConnectionCatalogDocument) => ConnectionCatalogDocument) =>
      Semaphore.withPermit(
        lock,
        Effect.gen(function* () {
          const next = transform(yield* load);
          const raw = yield* encodeCatalog(next).pipe(
            Effect.mapError(transientError("encode the connection catalog")),
          );
          yield* Effect.try({
            try: () => writeFileAtomically(paths.catalogPath, `${raw}\n`, 0o600),
            catch: transientError("save the connection catalog"),
          });
          yield* Ref.set(cached, Option.some(next));
        }),
      );

    return { read: Semaphore.withPermit(lock, load), update };
  });

type TargetOperation = T3Connection.ConnectionPersistenceError["operation"];

const targetError = (operation: TargetOperation) => (error: { readonly message: string }) =>
  new T3Connection.Persistence.ConnectionPersistenceError({ operation, message: error.message });

export function makeConnectionStorageLayer(paths = resolveTuiStoragePaths()) {
  return Layer.effectContext(
    Effect.gen(function* () {
      const catalog = yield* makeCatalog(paths);
      const routingPermissions = yield* T3Connection.makePullRequestRoutingPermissions({
        read: catalog.read.pipe(Effect.map((document) => document.githubRoutingPermissions ?? [])),
        write: (githubRoutingPermissions) =>
          catalog.update((document) => ({ ...document, githubRoutingPermissions })),
      });

      const targetStore = T3Connection.Persistence.ConnectionTargetStore.of({
        list: catalog.read.pipe(
          Effect.map((document) => document.targets),
          Effect.mapError(targetError("list-targets")),
        ),
        listDisabled: catalog.read.pipe(
          Effect.map((document) => document.disabledEnvironmentIds),
          Effect.mapError(targetError("list-disabled-targets")),
        ),
        listRemoved: catalog.read.pipe(
          Effect.map((document) => document.removedEnvironmentIds ?? []),
          Effect.mapError(targetError("list-targets")),
        ),
        listUnlisted: catalog.read.pipe(
          Effect.map((document) => document.unlistedEnvironmentIds ?? []),
          Effect.mapError(targetError("list-targets")),
        ),
        listLastConnectedRoutes: catalog.read.pipe(
          Effect.map(T3Connection.lastConnectedRoutesFromCatalog),
          Effect.mapError(targetError("list-targets")),
        ),
        listPinned: catalog.read.pipe(
          Effect.map((document) => document.pinnedEnvironmentIds),
          Effect.mapError(targetError("list-pinned-targets")),
        ),
      });
      const registrationStore = T3Connection.Persistence.ConnectionRegistrationStore.of({
        register: (registration, routes, _sshTunnelClaim) =>
          catalog
            .update((document) =>
              T3Connection.registerConnectionInCatalog(document, registration, routes),
            )
            .pipe(Effect.mapError(targetError("register-connection"))),
        setRoutes: (environmentId, routes) =>
          catalog
            .update((document) => T3Connection.setRoutesInCatalog(document, environmentId, routes))
            .pipe(Effect.mapError(targetError("set-connection-routes"))),
        remove: (environmentId, options) =>
          catalog
            .update((document) =>
              T3Connection.removeConnectionFromCatalog(document, environmentId, options),
            )
            .pipe(Effect.mapError(targetError("remove-connection"))),
        setEnabled: (environmentId, enabled) =>
          catalog
            .update((document) =>
              T3Connection.setConnectionEnabledInCatalog(document, environmentId, enabled),
            )
            .pipe(Effect.mapError(targetError("set-connection-enabled"))),
        forgetRemoved: catalog
          .update(T3Connection.forgetRemovedConnectionsInCatalog)
          .pipe(Effect.mapError(targetError("remove-connection"))),
        setPinned: (environmentId, pinned) =>
          catalog
            .update((document) =>
              T3Connection.setConnectionPinnedInCatalog(document, environmentId, pinned),
            )
            .pipe(Effect.mapError(targetError("set-connection-pinned"))),
        setLastConnectedRoute: (environmentId, routeId) =>
          catalog
            .update((document) =>
              T3Connection.setLastConnectedRouteInCatalog(document, environmentId, routeId),
            )
            .pipe(Effect.mapError(targetError("set-connection-routes"))),
      });
      const profileStore = T3Connection.ProfileStore.make({
        get: (connectionId) =>
          catalog.read.pipe(
            Effect.map((document) =>
              Option.fromUndefinedOr(
                document.profiles.find((profile) => profile.connectionId === connectionId),
              ),
            ),
          ),
        put: (profile) =>
          catalog.update((document) => ({
            ...document,
            profiles: T3Connection.replaceCatalogValue(
              document.profiles,
              (value) => value.connectionId,
              profile,
            ),
          })),
        remove: (connectionId) =>
          catalog.update((document) => ({
            ...document,
            profiles: T3Connection.removeCatalogValue(
              document.profiles,
              (value) => value.connectionId,
              connectionId,
            ),
          })),
      });
      const credentialStore = T3Connection.CredentialStore.make({
        get: (connectionId) =>
          catalog.read.pipe(
            Effect.map((document) =>
              Option.fromUndefinedOr(
                document.credentials.find((entry) => entry.connectionId === connectionId)?.credential,
              ),
            ),
          ),
        put: (connectionId, credential) =>
          catalog.update((document) => ({
            ...document,
            credentials: T3Connection.replaceCatalogValue(
              document.credentials,
              (value) => value.connectionId,
              { connectionId, credential },
            ),
          })),
        remove: (connectionId) =>
          catalog.update((document) => ({
            ...document,
            credentials: T3Connection.removeCatalogValue(
              document.credentials,
              (value) => value.connectionId,
              connectionId,
            ),
          })),
      });

      const remoteDpopTokenStore = T3Connection.Authorization.TokenStore.make({
        get: (environmentId) =>
          catalog.read.pipe(
            Effect.map((document) =>
              Option.fromUndefinedOr(
                document.remoteDpopTokens.find((token) => token.environmentId === environmentId),
              ),
            ),
          ),
        put: (token) =>
          catalog.update((document) => T3Connection.putRemoteDpopTokenInCatalog(document, token)),
        remove: (environmentId) =>
          catalog.update((document) => ({
            ...document,
            remoteDpopTokens: document.remoteDpopTokens.filter(
              (token) => token.environmentId !== environmentId,
            ),
          })),
      });

      return Context.make(T3Connection.Persistence.ConnectionTargetStore, targetStore).pipe(
        Context.add(T3Connection.Persistence.ConnectionRegistrationStore, registrationStore),
        Context.add(T3Connection.PullRequestRoutingPermissions, routingPermissions),
        Context.add(T3Connection.ProfileStore.ConnectionProfileStore, profileStore),
        Context.add(T3Connection.CredentialStore.ConnectionCredentialStore, credentialStore),
        Context.add(
          T3Connection.Authorization.TokenStore.RemoteDpopAccessTokenStore,
          remoteDpopTokenStore,
        ),
      );
    }),
  );
}

const cachePaths = {
  environment: (root: string, environmentId: string) =>
    join(root, "environments", encodeEnvironmentPathPart(environmentId)),
  shell: (root: string, environmentId: string) =>
    join(cachePaths.environment(root, environmentId), "shell.json"),
  serverConfig: (root: string, environmentId: string) =>
    join(cachePaths.environment(root, environmentId), "server-config.json"),
  thread: (root: string, environmentId: string, threadId: string) =>
    join(
      cachePaths.environment(root, environmentId),
      "threads",
      `${encodeEnvironmentPathPart(threadId)}.json`,
    ),
  vcsRefs: (root: string, environmentId: string, cwd: string) =>
    join(
      cachePaths.environment(root, environmentId),
      "vcs-refs",
      `${encodeEnvironmentPathPart(cwd)}.json`,
    ),
  vcsRefsDir: (root: string, environmentId: string) =>
    join(cachePaths.environment(root, environmentId), "vcs-refs"),
};

const readRaw = (path: string, operation: Operation) =>
  Effect.try({ try: () => readJsonFile(path), catch: persistenceError(operation) });

const readRecord = <A>(input: {
  readonly path: string;
  readonly operation: Operation;
  readonly decode: (raw: string) => Effect.Effect<Option.Option<A>, unknown>;
}) =>
  readRaw(input.path, input.operation).pipe(
    Effect.flatMap((raw) =>
      raw === undefined
        ? Effect.succeedNone
        : T3Connection.decodeOrDiscardOrchestrationCache(
            input.decode(raw),
            Effect.try({
              try: () => removePath(input.path),
              catch: persistenceError(input.operation),
            }),
          ),
    ),
  );

const writeRecord = (path: string, contents: string, operation: Operation) =>
  Effect.try({
    try: () => writeFileAtomically(path, contents, 0o600),
    catch: persistenceError(operation),
  });

const removeRecord = (path: string, operation: Operation) =>
  Effect.try({
    try: () => removePath(path),
    catch: persistenceError(operation),
  });

/** File-backed orchestration cache. Everything lives below the TUI's own config directory. */
export function makeEnvironmentCacheLayer(paths = resolveTuiStoragePaths()) {
  return Layer.sync(T3Connection.Persistence.EnvironmentCacheStore, () => {
    const encodeShell = T3Connection.makeStoredShellSnapshotEncoder({ rowsPerChunk: 16 });
    const encodeThread = T3Connection.makeStoredThreadSnapshotEncoder({ format: "compact" });
    const threadWriteOrder = T3Connection.makeThreadCacheWriteOrder();
    const cacheRoot = paths.cacheDir;
    return T3Connection.Persistence.EnvironmentCacheStore.of({
      loadShell: (environmentId) =>
        readRecord({
          path: cachePaths.shell(cacheRoot, environmentId),
          operation: "load-shell",
          decode: (raw) =>
            T3State.ShellState.decodeStoredShellSnapshot(raw).pipe(
              Effect.map((stored) =>
                stored.environmentId === environmentId
                  ? Option.some(
                      stored.origin === undefined
                        ? stored.snapshot
                        : { ...stored.snapshot, origin: stored.origin },
                    )
                  : Option.none(),
              ),
            ),
        }),
      saveShell: Effect.fn("TuiCache.saveShell")(function* (environmentId, snapshot, origin) {
        const encoded = yield* encodeShell({
          schemaVersion: T3Connection.ORCHESTRATION_CACHE_SCHEMA_VERSION,
          environmentId,
          snapshot,
          ...(origin === undefined ? {} : { origin }),
        }).pipe(Effect.mapError(persistenceError("save-shell")));
        yield* writeRecord(cachePaths.shell(cacheRoot, environmentId), encoded, "save-shell");
      }),
      loadThread: (environmentId, threadId) =>
        readRecord({
          path: cachePaths.thread(cacheRoot, environmentId, threadId),
          operation: "load-thread",
          decode: (raw) =>
            T3Connection.decodeStoredThreadSnapshot(raw).pipe(
              Effect.map((stored) =>
                stored.environmentId === environmentId && stored.threadId === threadId
                  ? Option.some(stored.snapshot)
                  : Option.none(),
              ),
            ),
        }),
      saveThread: Effect.fn("TuiCache.saveThread")(function* (environmentId, snapshot) {
        const threadId = snapshot.projection.thread.id;
        yield* threadWriteOrder.save(environmentId, threadId, (isLatest) =>
          Effect.gen(function* () {
            const encoded = yield* encodeThread({ environmentId, threadId, snapshot }).pipe(
              Effect.mapError(persistenceError("save-thread")),
            );
            if (!isLatest()) return;
            const path = cachePaths.thread(cacheRoot, environmentId, threadId);
            yield* Option.match(encoded, {
              onNone: () => removeRecord(path, "save-thread"),
              onSome: (payload) => writeRecord(path, payload, "save-thread"),
            });
          }),
        );
      }),
      saveThreadIfNewer: Effect.fn("TuiCache.saveThreadIfNewer")(function* (environmentId, snapshot, wanted) {
        const threadId = snapshot.projection.thread.id;
        if (!wanted()) return false;
        const encoded = yield* encodeThread({ environmentId, threadId, snapshot }).pipe(
          Effect.mapError(persistenceError("save-thread")),
        );
        if (Option.isNone(encoded)) return false;
        const path = cachePaths.thread(cacheRoot, environmentId, threadId);
        const stored = yield* readRaw(path, "save-thread");
        if (!wanted() || !T3Connection.storedThreadIsOlderThan(stored, snapshot)) return false;
        yield* writeRecord(path, encoded.value, "save-thread");
        return true;
      }),
      removeThread: (environmentId, threadId) => {
        threadWriteOrder.removeThread(environmentId, threadId);
        return removeRecord(cachePaths.thread(cacheRoot, environmentId, threadId), "remove-thread");
      },
      loadServerConfig: (environmentId) =>
        readRecord({
          path: cachePaths.serverConfig(cacheRoot, environmentId),
          operation: "load-server-config",
          decode: (raw) =>
            decodeStoredServerConfig(raw).pipe(
              Effect.map((stored) => (stored.environmentId === environmentId ? Option.some(stored.config) : Option.none())),
            ),
        }),
      saveServerConfig: (environmentId, config) =>
        encodeStoredServerConfig({ schemaVersion: 1, environmentId, config }).pipe(
          Effect.mapError(persistenceError("save-server-config")),
          Effect.flatMap((encoded) =>
            writeRecord(cachePaths.serverConfig(cacheRoot, environmentId), encoded, "save-server-config"),
          ),
        ),
      loadVcsRefs: (environmentId, cwd) =>
        readRecord({
          path: cachePaths.vcsRefs(cacheRoot, environmentId, cwd),
          operation: "load-vcs-refs",
          decode: (raw) =>
            decodeStoredVcsRefs(raw).pipe(
              Effect.map((stored) =>
                stored.environmentId === environmentId && stored.cwd === cwd ? Option.some(stored.refs) : Option.none(),
              ),
            ),
        }),
      saveVcsRefs: (environmentId, cwd, refs) =>
        encodeStoredVcsRefs({ schemaVersion: 1, environmentId, cwd, refs }).pipe(
          Effect.mapError(persistenceError("save-vcs-refs")),
          Effect.flatMap((encoded) =>
            writeRecord(cachePaths.vcsRefs(cacheRoot, environmentId, cwd), encoded, "save-vcs-refs"),
          ),
        ),
      removeVcsRefs: (environmentId, cwd) =>
        removeRecord(cachePaths.vcsRefs(cacheRoot, environmentId, cwd), "remove-vcs-refs"),
      clearVcsRefs: (environmentId) =>
        removeRecord(cachePaths.vcsRefsDir(cacheRoot, environmentId), "clear-vcs-refs"),
      clear: (environmentId) =>
        removeRecord(cachePaths.environment(cacheRoot, environmentId), "clear-environment"),
    });
  });
}

export function makeStorageLayer(paths = resolveTuiStoragePaths()) {
  return Layer.merge(makeConnectionStorageLayer(paths), makeEnvironmentCacheLayer(paths));
}

export const layer = makeStorageLayer();
