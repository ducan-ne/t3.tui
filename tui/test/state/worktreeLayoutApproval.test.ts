/**
 * The layout approval gate before a worktree send, against the cases of web's own
 * `worktreeLayoutApproval.test.ts` (`ensureWorktreeLayoutApproved`). Web's module cannot load under
 * `importWebLogic` (it needs the app's atom registry), so its cases are pinned here one for one.
 */
import { describe, expect, test } from "bun:test";

import * as Cause from "effect/Cause";

import { createWorktreeLayoutApproval } from "../../src/state/worktreeLayoutApproval.ts";
import { AuthFilesystemReadScope, AuthTerminalOperateScope } from "../../src/t3-bridge/index.ts";

const environmentId = "environment:layout" as never;
const projectId = "project:layout" as never;
const create = { kind: "create", command: "./scripts/new-workspace.sh", approved: false } as const;
const remove = { kind: "remove", command: "./scripts/rm-workspace.sh", approved: false } as const;

function harness(
  options: {
    readonly scopes?: readonly string[];
    readonly commands?: readonly (typeof create | typeof remove | { kind: "create" | "remove"; command: string; approved: boolean })[] | null;
    readonly policy?: unknown;
    readonly answer?: boolean;
    readonly approveFails?: Error;
  } = {},
) {
  const scopes = new Set(options.scopes ?? [AuthFilesystemReadScope, AuthTerminalOperateScope]);
  const reads: unknown[] = [];
  const approvals: unknown[] = [];
  const asked: unknown[] = [];
  const gate = createWorktreeLayoutApproval({
    hasScope: (_environment, scope) => scopes.has(scope),
    managedPolicy: () => options.policy as never,
    readCommands: async (request) => {
      reads.push(request);
      return options.commands === null
        ? { _tag: "Failure", cause: Cause.fail(new Error("unavailable")) }
        : { _tag: "Success", value: { commands: options.commands ?? [create, remove] } };
    },
    approveCommands: async (request) => {
      approvals.push(request);
      return options.approveFails === undefined
        ? { _tag: "Success", value: { commands: [] } }
        : { _tag: "Failure", cause: Cause.fail(options.approveFails) };
    },
    ask: async (request) => {
      asked.push(request);
      return options.answer ?? true;
    },
  });
  return { gate, reads, approvals, asked };
}

const input = { environmentId, projectId, projectTitle: "Layout" };

describe("ensureWorktreeLayoutApproved (web worktreeLayoutApproval.test.ts)", () => {
  test("shows both unapproved commands and records the texts shown once the user approves", async () => {
    const { gate, reads, approvals, asked } = harness();
    expect(await gate.ensureApproved(input)).toEqual({ status: "proceed" });
    expect(reads).toEqual([{ environmentId, input: { projectId } }]);
    expect(asked).toEqual([{ projectTitle: "Layout", commands: [create, remove] }]);
    expect(approvals).toEqual([
      {
        environmentId,
        input: {
          projectId,
          approvals: [
            { kind: "create", command: create.command },
            { kind: "remove", command: remove.command },
          ],
        },
      },
    ]);
  });

  test("asks only about the command whose text is not approved", async () => {
    const approvedRemove = { ...remove, approved: true };
    const { gate, approvals, asked } = harness({ commands: [create, approvedRemove] });
    expect(await gate.ensureApproved(input)).toEqual({ status: "proceed" });
    expect(asked).toEqual([{ projectTitle: "Layout", commands: [create] }]);
    expect(approvals).toMatchObject([{ input: { approvals: [{ kind: "create", command: create.command }] } }]);
  });

  test("records nothing and stops the send when the user cancels", async () => {
    const { gate, approvals } = harness({ answer: false });
    expect(await gate.ensureApproved(input)).toEqual({ status: "cancelled" });
    expect(approvals).toEqual([]);
  });

  test("does not ask when every command is approved, or the project declares none", async () => {
    for (const commands of [[{ ...create, approved: true }, { ...remove, approved: true }], []]) {
      const { gate, asked, approvals } = harness({ commands });
      expect(await gate.ensureApproved(input)).toEqual({ status: "proceed" });
      expect(asked).toEqual([]);
      expect(approvals).toEqual([]);
    }
  });

  test("stops with a reason on a connection that cannot approve", async () => {
    const { gate, asked, approvals } = harness({ scopes: [AuthFilesystemReadScope] });
    const outcome = await gate.ensureApproved(input);
    expect(outcome.status).toBe("blocked");
    expect(outcome.status === "blocked" && outcome.message).toContain("This connection cannot approve it");
    expect(asked).toEqual([]);
    expect(approvals).toEqual([]);
  });

  test("leaves the answer to the server when the commands cannot be read, the scope is missing, or policy turns them off", async () => {
    const unreadable = harness({ commands: null });
    expect(await unreadable.gate.ensureApproved(input)).toEqual({ status: "proceed" });
    expect(unreadable.asked).toEqual([]);

    const noRead = harness({ scopes: [AuthTerminalOperateScope] });
    expect(await noRead.gate.ensureApproved(input)).toEqual({ status: "proceed" });
    expect(noRead.reads).toEqual([]);

    const denied = harness({
      policy: { organization: "Acme", lockedSettings: [], limits: { worktreeLayoutCommands: false } },
    });
    expect(await denied.gate.ensureApproved(input)).toEqual({ status: "proceed" });
    expect(denied.asked).toEqual([]);
  });

  test("a failed approval stops the send with the server's words", async () => {
    const { gate } = harness({ approveFails: new Error("refused by the server") });
    expect(await gate.ensureApproved(input)).toEqual({ status: "blocked", message: "refused by the server" });
  });
});
