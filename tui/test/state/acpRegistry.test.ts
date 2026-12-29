/**
 * The wizard's ACP Registry calls (tui/src/state/acpRegistry.ts) against fake client-runtime atoms:
 * the search query atom web's AcpRegistrySearchStep subscribes to, and the prepare command.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import { createAcpRegistryActions, PREPARE_FAILURE_TEXT, prepareFailureText } from "../../src/state/acpRegistry.ts";

type Server = Parameters<typeof createAcpRegistryActions>[0]["server"];

function fakeServer(options: {
  readonly search?: (target: { readonly environmentId: string; readonly input: unknown }) => Effect.Effect<unknown, unknown>;
  readonly prepare?: (request: { readonly environmentId: string; readonly input: unknown }) => Effect.Effect<unknown, unknown>;
}) {
  const searches: unknown[] = [];
  const prepares: unknown[] = [];
  const server = {
    searchAcpRegistry: (target: { readonly environmentId: string; readonly input: unknown }) => {
      searches.push(target);
      return Atom.make(options.search?.(target) ?? Effect.succeed({ agents: [] }));
    },
    prepareAcpRegistryAgent: {
      run: (_registry: unknown, request: { readonly environmentId: string; readonly input: unknown }) => {
        prepares.push(request);
        return options.prepare?.(request) ?? Effect.succeed({ agentId: "x", version: "1", distribution: "npx", prepared: true });
      },
    },
  } as unknown as Server;
  return { server, searches, prepares, actions: createAcpRegistryActions({ registry: AtomRegistry.make(), server }) };
}

describe("search", () => {
  test("an empty query lists the whole registry, a typed one searches the trimmed text", async () => {
    const agents = [{ id: "goose", name: "Goose" }];
    const { actions, searches } = fakeServer({ search: () => Effect.succeed({ agents }) });
    expect(await actions.search("env", "")).toEqual({ ok: true, agents: agents as never });
    expect(await actions.search("env", "  pi ")).toEqual({ ok: true, agents: agents as never });
    expect(searches).toEqual([
      { environmentId: "env", input: { query: "", limit: 512 } },
      { environmentId: "env", input: { query: "pi" } },
    ]);
  });

  test("a failed search reports its message", async () => {
    const { actions } = fakeServer({ search: () => Effect.fail(new Error("Registry unreachable.")) });
    const outcome = await actions.search("env", "");
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.error).toContain("Registry unreachable.");
  });
});

describe("prepare", () => {
  test("sends the agent id to the environment and returns what the server prepared", async () => {
    const result = { agentId: "goose", version: "1.2.1", distribution: "npx", prepared: true };
    const { actions, prepares } = fakeServer({ prepare: () => Effect.succeed(result) });
    expect(await actions.prepare("env", "goose")).toEqual({ ok: true, result: result as never });
    expect(prepares).toEqual([{ environmentId: "env", input: { agentId: "goose" } }]);
  });

  test("a failure carries its message, an interruption is flagged, and an empty message falls back", async () => {
    expect(await fakeServer({ prepare: () => Effect.fail(new Error("Download failed.")) }).actions.prepare("env", "goose")).toEqual({
      ok: false,
      interrupted: false,
      error: "Download failed.",
    });
    expect(await fakeServer({ prepare: () => Effect.fail(new Error("  ")) }).actions.prepare("env", "goose")).toEqual({
      ok: false,
      interrupted: false,
      error: PREPARE_FAILURE_TEXT,
    });
    expect(await fakeServer({ prepare: () => Effect.failCause(Cause.interrupt()) }).actions.prepare("env", "goose")).toMatchObject({
      ok: false,
      interrupted: true,
    });
  });

  test("prepareFailureText is web's errorMessage", () => {
    expect(prepareFailureText(new Error("boom"))).toBe("boom");
    expect(prepareFailureText("boom")).toBe("The agent could not be downloaded. Try again.");
    expect(prepareFailureText(new Error(""))).toBe("The agent could not be downloaded. Try again.");
  });
});
