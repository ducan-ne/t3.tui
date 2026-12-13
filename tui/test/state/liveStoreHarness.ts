/**
 * Drives the real runtime (`createLiveTuiStore`) in an isolated temp home, with its client-runtime
 * atoms and commands replaced through `Reflect.set` on `store.liveServices`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { createLiveTuiStore, type TuiLiveServices } from "../../src/state/runtime.ts";
import { T3Connection } from "../../src/t3-bridge/index.ts";

export type LiveStore = ReturnType<typeof createLiveTuiStore>;

export interface IsolatedLiveStore {
  readonly store: LiveStore;
  readonly services: TuiLiveServices;
  readonly root: string;
  readonly home: string;
  readonly configDir: string;
  cleanup(): void;
}

/** A live store whose T3 home and TUI config live in a fresh temp dir (removed by `cleanup`). */
export function isolatedLiveStore(
  prefix: string,
  options: { readonly onOpenExternalUrl?: (url: string) => void } = {},
): IsolatedLiveStore {
  const root = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const previousHome = process.env.T3_HOME;
  const previousConfig = process.env.T3_TUI_CONFIG_DIR;
  const home = join(root, "home");
  const configDir = join(root, "tui-config");
  process.env.T3_HOME = home;
  process.env.T3_TUI_CONFIG_DIR = configDir;
  const store = createLiveTuiStore({
    argv: [],
    env: { T3_HOME: home, T3_TUI_CONFIG_DIR: configDir },
    configDir,
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
    ...(options.onOpenExternalUrl === undefined ? {} : { onOpenExternalUrl: options.onOpenExternalUrl }),
  });
  return {
    store,
    services: store.liveServices!,
    root,
    home,
    configDir,
    cleanup() {
      store.dispose();
      if (previousHome === undefined) delete process.env.T3_HOME;
      else process.env.T3_HOME = previousHome;
      if (previousConfig === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previousConfig;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Connected environments with the given server configs, each session granting `permissions`. */
export function connectEnvironments(
  services: TuiLiveServices,
  configs: Readonly<Record<string, unknown>>,
  permissions: readonly string[],
): void {
  Reflect.set(services.catalog, "catalogValueAtom", Atom.make({
    isReady: true,
    entries: new Map(Object.keys(configs).map((environmentId) => [environmentId, { enabled: true }])),
  }));
  Reflect.set(services.catalog, "stateValueAtom", () => Atom.make({ ...T3Connection.AVAILABLE_CONNECTION_STATE, phase: "connected" }));
  Reflect.set(services.server, "configValueAtom", (environmentId: string) => Atom.make(configs[environmentId] ?? null));
  Reflect.set(services.session, "sessionStateAtom", () =>
    Atom.make(AsyncResult.success({ authenticated: true, permissions: [...permissions] })));
}

/**
 * Replaces the command `name` on `target` with a recorder; `reply` answers each request.
 * Returns the requests in call order.
 */
export function recordCommand(
  target: object,
  name: string,
  reply: (request: any) => Effect.Effect<unknown, unknown> = () => Effect.succeed(undefined),
): unknown[] {
  const requests: unknown[] = [];
  Reflect.set(target, name, {
    run: (_registry: unknown, request: unknown) => {
      requests.push(request);
      return reply(request);
    },
  });
  return requests;
}

/** Re-projects `TuiAppState` after atoms were replaced (any ui atom update does). */
export function refreshProjection(store: LiveStore): void {
  store.actions.setModal({ kind: "none" });
}
