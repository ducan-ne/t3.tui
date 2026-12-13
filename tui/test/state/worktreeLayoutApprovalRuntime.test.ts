/**
 * The worktree send gate through the real runtime: `ensureWorktreeLayoutApproved` reads
 * `workspace.layoutCommands {projectId}` and, once the dialog is approved, sends
 * `workspace.approveLayoutCommands {projectId, approvals:[{kind, command}]}` (web's
 * `ensureWorktreeLayoutApproved`, called from `useComposerSend.ts` before a worktree send).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";

import { gateWorktreeSend } from "../../src/state/worktreeLayoutApproval.ts";
import { AuthFilesystemReadScope, AuthTerminalOperateScope, DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const create = { kind: "create", command: "./scripts/new-workspace.sh", approved: false } as const;
const remove = { kind: "remove", command: "./scripts/rm-workspace.sh", approved: false } as const;
const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS,
  keybindings: [],
  issues: [],
  providers: [],
};
const target = { environmentId: "env-a", projectId: "p-a", projectTitle: "Layout" };

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function mounted(permissions: readonly string[] = [AuthFilesystemReadScope, AuthTerminalOperateScope]) {
  live = isolatedLiveStore("t3-worktree-layout-runtime");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config }, permissions);
  refreshProjection(store);
  const reads = recordCommand(services.filesystem, "readLayoutCommands", () => Effect.succeed({ commands: [create, remove] }));
  const approvals = recordCommand(services.filesystem, "approveLayoutCommands");
  const modal = async () => {
    for (let tries = 0; tries < 100 && store.getState().modal.kind !== "worktree-layout-approval"; tries++) await Bun.sleep(1);
    const open = store.getState().modal;
    if (open.kind !== "worktree-layout-approval") throw new Error("the approval dialog did not open");
    return open;
  };
  return { store, reads, approvals, modal };
}

describe("worktree layout approval in the runtime", () => {
  test("reads the layout, shows the dialog, and Approve sends workspace.approveLayoutCommands with the texts shown", async () => {
    const { store, reads, approvals, modal } = mounted();
    const outcome = store.actions.ensureWorktreeLayoutApproved!(target);
    const open = await modal();
    expect(open).toMatchObject({ projectTitle: "Layout", commands: [create, remove] });
    expect(approvals).toEqual([]);
    store.actions.resolveWorktreeLayoutApproval!(open.requestId, true);
    expect(await outcome).toEqual({ status: "proceed" });
    expect(reads).toEqual([{ environmentId: "env-a", input: { projectId: "p-a" } }]);
    expect(approvals).toEqual([
      {
        environmentId: "env-a",
        input: {
          projectId: "p-a",
          approvals: [
            { kind: "create", command: create.command },
            { kind: "remove", command: remove.command },
          ],
        },
      },
    ]);
    expect(store.getState().modal.kind).toBe("none");
  });

  test("Cancel records nothing and the outcome is cancelled", async () => {
    const { store, approvals, modal } = mounted();
    const outcome = store.actions.ensureWorktreeLayoutApproved!(target);
    store.actions.resolveWorktreeLayoutApproval!((await modal()).requestId, false);
    expect(await outcome).toEqual({ status: "cancelled" });
    expect(approvals).toEqual([]);
  });

  test("an answer to a request another one replaced is dropped, and the replaced one is declined", async () => {
    const { store, approvals, modal } = mounted();
    const first = store.actions.ensureWorktreeLayoutApproved!(target);
    const stale = (await modal()).requestId;
    const second = store.actions.ensureWorktreeLayoutApproved!(target);
    expect(await first).toEqual({ status: "cancelled" });
    for (let tries = 0; tries < 100 && (store.getState().modal as { requestId?: number }).requestId === stale; tries++) await Bun.sleep(1);
    store.actions.resolveWorktreeLayoutApproval!(stale, true);
    expect(approvals).toEqual([]);
    store.actions.resolveWorktreeLayoutApproval!((await modal()).requestId, false);
    expect(await second).toEqual({ status: "cancelled" });
  });

  test("another dialog taking the screen declines the question", async () => {
    const { store, approvals, modal } = mounted();
    const outcome = store.actions.ensureWorktreeLayoutApproved!(target);
    await modal();
    store.actions.setModal({ kind: "command-palette" });
    expect(await outcome).toEqual({ status: "cancelled" });
    expect(approvals).toEqual([]);
  });

  test("a connection without the terminal scope is blocked with the reason in the status line, nothing asked", async () => {
    const { store, approvals } = mounted([AuthFilesystemReadScope]);
    const outcome = await store.actions.ensureWorktreeLayoutApproved!(target);
    expect(outcome.status).toBe("blocked");
    expect(store.getState().statusMessage).toContain("This connection cannot approve it");
    expect(store.getState().modal.kind).toBe("none");
    expect(approvals).toEqual([]);
  });

  test("a draft edited while the commands were read is not sent: the status line says to review it", async () => {
    const { store, modal } = mounted();
    const outcome = store.actions.ensureWorktreeLayoutApproved!({ ...target, draftUnchanged: () => false });
    store.actions.resolveWorktreeLayoutApproval!((await modal()).requestId, true);
    expect(await outcome).toEqual({ status: "cancelled" });
    expect(store.getState().statusMessage).toBe("Draft changed while preparing this message. Review it and send again.");
  });
});

describe("gateWorktreeSend", () => {
  test("sends only on proceed, and one gate runs at a time", async () => {
    const sent: string[] = [];
    let release: (() => void) | undefined;
    const slow = () => new Promise<{ status: "proceed" }>((resolve) => (release = () => resolve({ status: "proceed" })));
    const first = gateWorktreeSend(slow, () => sent.push("first"));
    await gateWorktreeSend(async () => ({ status: "proceed" }), () => sent.push("second"));
    expect(sent).toEqual([]);
    release?.();
    await first;
    expect(sent).toEqual(["first"]);
    await gateWorktreeSend(async () => ({ status: "cancelled" }), () => sent.push("cancelled"));
    await gateWorktreeSend(async () => ({ status: "blocked", message: "no" }), () => sent.push("blocked"));
    expect(sent).toEqual(["first"]);
  });
});
