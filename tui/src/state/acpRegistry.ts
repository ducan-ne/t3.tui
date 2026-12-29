/**
 * The Add provider wizard's two ACP Registry calls, over the client-runtime `server` atoms web uses in
 * AcpRegistrySearchStep.tsx: the `searchAcpRegistry` query and the `prepareAcpRegistryAgent` command.
 * Each settles to a plain outcome the wizard shows; an interrupted prepare is reported as such so the
 * wizard stays quiet, as web's `isAtomCommandInterrupted` check does.
 */
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import {
  T3Providers,
  T3State,
  type AcpRegistryPrepareResult,
  type AcpRegistrySearchAgent,
  type EnvironmentId,
} from "../t3-bridge/index.ts";

type ServerAtoms = ReturnType<typeof T3State.ServerState.createServerEnvironmentAtoms>;

export type AcpRegistrySearchOutcome =
  | { readonly ok: true; readonly agents: readonly AcpRegistrySearchAgent[] }
  | { readonly ok: false; readonly error: string };

export type AcpRegistryPrepareOutcome =
  | { readonly ok: true; readonly result: AcpRegistryPrepareResult }
  | { readonly ok: false; readonly interrupted: boolean; readonly error: string };

/** What the Add provider wizard runs against the ACP Registry. */
export interface AcpRegistryActions {
  /** An empty query lists the registry; otherwise it searches. `refresh` asks again for a query already answered. */
  search(environmentId: string, query: string, options?: { readonly refresh?: boolean }): Promise<AcpRegistrySearchOutcome>;
  /** Downloads and verifies the agent on the environment (`providers:manage`). */
  prepare(environmentId: string, agentId: string): Promise<AcpRegistryPrepareOutcome>;
}

export const PREPARE_FAILURE_TEXT = "The agent could not be downloaded. Try again.";
const SEARCH_FAILURE_TEXT = "The ACP Registry search failed.";

/** AcpRegistrySearchStep's `errorMessage`. */
export const prepareFailureText = (error: unknown): string =>
  error instanceof Error && error.message.trim() ? error.message : PREPARE_FAILURE_TEXT;

export function createAcpRegistryActions(deps: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly server: ServerAtoms;
}): AcpRegistryActions {
  const { registry, server } = deps;
  return {
    async search(environmentId, query, options) {
      const atom = server.searchAcpRegistry({
        environmentId: environmentId as EnvironmentId,
        input: T3Providers.AcpAgents.acpRegistrySearchInput(query),
      } as never);
      if (options?.refresh === true) registry.refresh(atom as never);
      const exit = await Effect.runPromiseExit(
        Effect.scoped(
          AtomRegistry.mount(registry, atom as never).pipe(
            Effect.andThen(AtomRegistry.getResult(registry, atom as never, { suspendOnWaiting: true })),
            Effect.timeout("30 seconds"),
          ),
        ),
      );
      if (exit._tag === "Success") return { ok: true, agents: (exit.value as { readonly agents: readonly AcpRegistrySearchAgent[] }).agents };
      const error = Cause.squash(exit.cause);
      return {
        ok: false,
        error: error instanceof Error ? (T3State.ClientErrors.errorDisplayMessage(error) ?? error.message) : SEARCH_FAILURE_TEXT,
      };
    },
    async prepare(environmentId, agentId) {
      const exit = await Effect.runPromiseExit(
        (server.prepareAcpRegistryAgent as never as {
          readonly run: (registry: AtomRegistry.AtomRegistry, request: never) => Effect.Effect<AcpRegistryPrepareResult, unknown>;
        }).run(registry, { environmentId, input: { agentId } } as never),
      );
      if (exit._tag === "Success") return { ok: true, result: exit.value };
      return {
        ok: false,
        interrupted: Cause.hasInterruptsOnly(exit.cause),
        error: prepareFailureText(Cause.squash(exit.cause)),
      };
    },
  };
}
