/**
 * History gaps through the real thread state: the TUI's capabilities opt in, the gap survives the TUI's disk cache
 * into an offline reopen, and filling it goes through the shared history loader. The server is a fake `fetch`.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";

import {
  v2MessageRow,
  v2Projection,
  v2ThreadId,
} from "../../../t3/packages/client-runtime/src/state/orchestrationV2TestFixtures.ts";
import { layerCapabilities } from "../../src/platform/connectivity.ts";
import { makeStorageLayer, resolveTuiStoragePaths } from "../../src/platform/storage.ts";
import { createLiveTuiStore } from "../../src/state/runtime.ts";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadHistoryPage,
  T3Connection,
  T3State,
} from "../../src/t3-bridge/index.ts";

const runId = "run:long" as never;
const row = (text: string, ordinal: number) => {
  const base = v2MessageRow(text, ordinal);
  // Positions rise along the timeline, as the server's do; the cache refuses a snapshot without that.
  return { ...base, position: ordinal, item: { ...base.item, runId } } as typeof base;
};
const older = row("older", 5);
const prompt = row("prompt", 10);
const middle = row("middle", 20);
const recent = row("recent", 50);

const BOUNDED = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadBoundedSnapshot))({
  snapshotSequence: 14,
  eventLogId: "log-1" as never,
  projection: { ...v2Projection, turnItems: [prompt.item, recent.item], visibleTurnItems: [prompt, recent] },
  historyCursor: "before-prompt" as never,
  hasMoreHistory: true,
  latestLocalTurnOrdinal: 50,
  historyGapCursor: "before-recent" as never,
});
const PAGE = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage))({
  snapshotSequence: 14,
  items: [older, prompt, middle],
  nextCursor: "before-older" as never,
  hasMoreHistory: true,
});

const TARGET = new T3Connection.PrimaryConnectionTarget({
  environmentId: "env-gap" as never,
  label: "Gap environment",
  httpBaseUrl: "http://gap.invalid",
  wsBaseUrl: "ws://gap.invalid",
});

/** One reading of the thread: online answers from the fake server, offline has only the disk cache. */
function openThread<A>(
  cacheDir: string,
  server: { online: boolean; readonly requests: URL[]; failPages?: boolean },
  use: (thread: {
    readonly state: SubscriptionRef.SubscriptionRef<T3State.ThreadsState.EnvironmentThreadState>;
    readonly until: (
      predicate: (state: T3State.ThreadsState.EnvironmentThreadState) => boolean,
    ) => Effect.Effect<T3State.ThreadsState.EnvironmentThreadState>;
    readonly loadGap: (seam: string) => Effect.Effect<T3State.ThreadsState.ThreadHistoryController.ThreadHistoryLoadEarlierResult>;
  }) => Effect.Effect<A>,
): Promise<A> {
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), init === undefined ? undefined : TARGET.httpBaseUrl);
    server.requests.push(url);
    const isPage = url.searchParams.has("cursor");
    if (isPage && server.failPages === true) return new Response("no", { status: 500 });
    return Response.json(isPage ? PAGE : BOUNDED);
  }) as typeof fetch;

  const program = Effect.gen(function* () {
    const client = { [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: () => Stream.never } as never;
    const session = yield* SubscriptionRef.make(
      server.online
        ? Option.some({
            client,
            initialConfig: Effect.succeed({}),
            ready: Effect.void,
            closed: Effect.never,
          } as never)
        : Option.none<never>(),
    );
    const prepared = yield* SubscriptionRef.make(
      server.online
        ? Option.some({
            environmentId: TARGET.environmentId,
            label: TARGET.label,
            httpBaseUrl: TARGET.httpBaseUrl,
            socketUrl: TARGET.wsBaseUrl,
            httpAuthorization: null,
            target: TARGET,
          } as never)
        : Option.none<never>(),
    );
    const supervisor = {
      target: TARGET,
      state: yield* SubscriptionRef.make(T3Connection.AVAILABLE_CONNECTION_STATE),
      session,
      prepared,
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    } as never;
    const controller = yield* T3State.ThreadsState.ThreadHistoryController.ThreadHistoryController;
    const state = yield* T3State.ThreadsState.EnvironmentThreads.makeEnvironmentThreadState(v2ThreadId).pipe(
      Effect.provideService(T3Connection.EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    );
    return yield* use({
      state,
      until: (predicate) =>
        SubscriptionRef.changes(state).pipe(
          Stream.filter(predicate),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.timeout("3 seconds"),
          Effect.orDie,
        ),
      loadGap: (seam) =>
        controller.loadEarlier(TARGET.environmentId, v2ThreadId, undefined, undefined, { gapSeamItemId: seam }),
    });
  });

  const http = T3Connection.layerRemoteHttpClient(fakeFetch);
  return Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(
        T3State.ThreadsState.BoundedThreadSnapshotLoader.layer.pipe(
          Layer.provideMerge(T3State.ThreadsState.ThreadHistoryController.layer),
          Layer.provideMerge(http),
          Layer.provideMerge(makeStorageLayer(resolveTuiStoragePaths({}, cacheDir))),
          Layer.provideMerge(layerCapabilities),
        ),
      ),
    ) as Effect.Effect<A>,
  );
}

const texts = (state: T3State.ThreadsState.EnvironmentThreadState) =>
  Option.getOrThrow(state.data).visibleTurnItems.map((entry) => String(entry.sourceItemId));

describe("history gaps through the thread state", () => {
  test("asks for a gap, keeps it through the cache into an offline reopen, and fills it", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "t3-gap-"));
    const gap = { cursor: "before-recent", seamItemId: "recent", ordinal: 50, afterOrdinal: 10, runId: "run:long" };
    try {
      const online = { online: true, requests: [] as URL[] };
      await openThread(cacheDir, online, ({ until }) =>
        Effect.gen(function* () {
          const opened = yield* until((state) => state.history.gaps !== undefined);
          expect(opened.history.gaps).toEqual([gap] as never);
          expect(texts(opened)).toEqual(["prompt", "recent"]);
          // The state publishes before the loader commits it, and closing saves what was committed.
          yield* Effect.sleep("50 millis");
        }),
      );
      expect(online.requests[0]!.searchParams.get("historyGap")).toBe("1");

      const server = { online: false, requests: [] as URL[], failPages: true };
      await openThread(cacheDir, server, ({ state, until, loadGap }) =>
        Effect.gen(function* () {
          const cached = yield* SubscriptionRef.get(state);
          expect(cached.history.gaps).toEqual([gap] as never);
          expect(texts(cached)).toEqual(["prompt", "recent"]);
          expect(server.requests).toEqual([]);

          expect((yield* loadGap("recent"))._tag).toBe("error");
          const failed = yield* until((next) => next.history.error !== null);
          expect(failed.history.gaps).toEqual([gap] as never);
        }),
      );

      // Back online, the reopened thread retries the cached gap.
      const back = { online: true, requests: [] as URL[] };
      await openThread(cacheDir, back, ({ until, loadGap }) =>
        Effect.gen(function* () {
          expect((yield* loadGap("recent"))._tag).toBe("loaded");
          const filled = yield* until((state) => state.history.gaps === undefined);
          expect(texts(filled)).toEqual(["older", "prompt", "middle", "recent"]);
          expect(filled.history).toMatchObject({ historyCursor: "before-older", hasMoreHistory: true, error: null });
        }),
      );
      expect(back.requests.filter((url) => url.searchParams.has("cursor")).map((url) => url.searchParams.get("cursor")))
        .toEqual(["before-recent"]);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("history gaps in the app state", () => {
  test("publishes the thread's gaps and passes the pressed one to the loader", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-gap-store-"));
    const store = createLiveTuiStore({
      argv: [],
      env: { T3_HOME: join(root, "home"), T3_TUI_CONFIG_DIR: join(root, "config") },
      configDir: join(root, "config"),
      autoIssueLocalToken: false,
      discoveryPollMs: 60_000,
      isProcessAlive: () => false,
    });
    try {
      const services = store.liveServices!;
      const at = DateTime.formatIso(DateTime.makeUnsafe("2026-12-01T10:00:00.000Z"));
      Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([{
        environmentId: "env-a", id: "thread-a", projectId: "p1", title: "Long turn", createdAt: at, updatedAt: at,
        modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
        runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null, providerInstanceHistory: [],
        pendingBackgroundTasks: [], issues: [], pullRequests: [], tags: [],
      }]));
      const gaps = [{ cursor: "before-recent", seamItemId: "recent", ordinal: 50, afterOrdinal: 10 }];
      Reflect.set(services.threadDetails, "historyAtom", () => Atom.make({
        historyCursor: null, hasMoreHistory: false, loading: false, error: null, expanded: false,
        latestLocalTurnOrdinal: 50, gaps,
      }));
      const calls: Array<{ readonly input?: Record<string, unknown> }> = [];
      Reflect.set(services.commands, "loadEarlierHistory", {
        run: (_registry: unknown, target: never) => {
          calls.push(target);
          return Effect.succeed({});
        },
      });
      store.actions.selectThread("thread-a");

      expect(store.getState().historyGaps).toEqual(gaps as never);
      store.actions.loadEarlierHistory!("recent");
      store.actions.loadEarlierHistory!();
      expect(calls.map((call) => call.input)).toEqual([
        { threadId: "thread-a", gapSeamItemId: "recent" },
        { threadId: "thread-a" },
      ]);
    } finally {
      store.dispose?.();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
