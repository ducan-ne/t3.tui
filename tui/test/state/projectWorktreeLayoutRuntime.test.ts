/**
 * Settings › Projects › Worktree layout through the real runtime: `workspace.layoutCommands {projectId}` to read,
 * `workspace.approveLayoutCommands {projectId, approvals:[{kind, command}]}` to approve with the text shown and
 * `command: null` to revoke (web `ProjectWorktreeLayoutSettings.tsx` `save`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

import { AuthFilesystemReadScope, AuthTerminalOperateScope, DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const create = { kind: "create", command: "./scripts/new-workspace.sh", approved: false } as const;
const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [],
};
const member = { environmentId: "env-a", id: "p-a" };

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function mounted(permissions: readonly string[] = [AuthFilesystemReadScope, AuthTerminalOperateScope]) {
  live = isolatedLiveStore("t3-project-worktree-layout");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config }, permissions);
  refreshProjection(store);
  let approved = false;
  const reads = recordCommand(services.filesystem, "readLayoutCommands", () => Effect.succeed({ commands: [{ ...create, approved }] }));
  const writes = recordCommand(services.filesystem, "approveLayoutCommands", (request) => {
    approved = request.input.approvals[0].command !== null;
    return Effect.succeed({ commands: [] });
  });
  return { store, reads, writes, controller: store.actions.projectWorktreeLayout! };
}
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

describe("project worktree layout in the runtime", () => {
  test("ensureLoaded reads workspace.layoutCommands {projectId} once and publishes the commands", async () => {
    const { store, reads, controller } = mounted();
    controller.ensureLoaded(member);
    controller.ensureLoaded(member);
    await settle();
    expect(reads).toEqual([{ environmentId: "env-a", input: { projectId: "p-a" } }]);
    expect(store.getState().projectWorktreeLayout?.["env-a:p-a"]).toMatchObject({ commands: [create], loading: false, error: null });
  });

  test("Approve sends the text shown and re-reads; Revoke sends command: null", async () => {
    const { store, writes, reads, controller } = mounted();
    controller.ensureLoaded(member);
    await settle();
    await controller.setApproved(member, create, true);
    expect(writes).toEqual([{ environmentId: "env-a", input: { projectId: "p-a", approvals: [{ kind: "create", command: "./scripts/new-workspace.sh" }] } }]);
    expect(reads).toHaveLength(2);
    expect(store.getState().projectWorktreeLayout?.["env-a:p-a"]?.commands).toEqual([{ ...create, approved: true }]);
    await controller.setApproved(member, { ...create, approved: true }, false);
    expect(writes.at(-1)).toEqual({ environmentId: "env-a", input: { projectId: "p-a", approvals: [{ kind: "create", command: null }] } });
  });

  test("without the filesystem read scope nothing is read", async () => {
    const { reads, controller } = mounted([]);
    expect(controller.access(member)).toMatchObject({ canRead: false, canApprove: false });
    controller.ensureLoaded(member);
    await settle();
    expect(reads).toEqual([]);
  });

  test("a failed first read is kept as the page's error, not as a project without commands", async () => {
    const { store, controller } = mounted();
    live!.services.filesystem.readLayoutCommands = { run: () => Effect.failCause(Cause.fail(new Error("unavailable"))) } as never;
    controller.ensureLoaded(member);
    await settle();
    expect(store.getState().projectWorktreeLayout?.["env-a:p-a"]).toMatchObject({ commands: null, error: "unavailable" });
  });
});
