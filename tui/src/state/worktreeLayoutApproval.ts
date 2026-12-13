/**
 * Before a worktree thread starts: when the project's layout commands are not approved as written, shows
 * them and records the user's approval. Web's `ensureWorktreeLayoutApproved` (`worktreeLayoutApproval.ts`)
 * with `WorktreeLayoutApprovalDialogHost.tsx` as `ask`. The server refuses unapproved commands either way,
 * so a read that fails here lets the send go on to that answer.
 */
import * as Cause from "effect/Cause";

import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  T3State,
  type AuthEnvironmentScope,
  type EnvironmentId,
  type ManagedPolicySummary,
  type ProjectId,
  type WorktreeLayoutCommand,
  type WorktreeLayoutCommandKind,
} from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

/** Web's `WORKTREE_LAYOUT_COMMAND_LABELS`. */
export const WORKTREE_LAYOUT_COMMAND_LABELS: Readonly<Record<WorktreeLayoutCommandKind, string>> = {
  create: "Runs when a worktree thread starts, and when its folder is restored",
  remove: "Runs when a thread's worktree is removed",
};

export interface WorktreeLayoutApprovalRequest {
  readonly projectTitle: string;
  /** The commands that need approval, with the exact text that will be approved. */
  readonly commands: readonly WorktreeLayoutCommand[];
}

export type WorktreeLayoutApprovalOutcome =
  /** Nothing is left to ask here; the server decides. */
  | { readonly status: "proceed" }
  | { readonly status: "cancelled" }
  | { readonly status: "blocked"; readonly message: string };

export interface WorktreeLayoutApprovalDeps {
  /** Web's `readEnvironmentScope`. */
  readonly hasScope: (environmentId: EnvironmentId, scope: AuthEnvironmentScope) => boolean;
  readonly managedPolicy: (environmentId: EnvironmentId) => ManagedPolicySummary | undefined;
  /** `filesystem.readLayoutCommands` (`workspace.layoutCommands`). */
  readonly readCommands: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly projectId: ProjectId };
  }) => Promise<ProviderCommandResult<{ readonly commands: readonly WorktreeLayoutCommand[] }>>;
  /** `filesystem.approveLayoutCommands` (`workspace.approveLayoutCommands`). */
  readonly approveCommands: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly projectId: ProjectId;
      readonly approvals: readonly { readonly kind: WorktreeLayoutCommandKind; readonly command: string }[];
    };
  }) => Promise<ProviderCommandResult<unknown>>;
  /** Shows the dialog; false when it is cancelled, replaced or has no screen to show on. */
  readonly ask: (request: WorktreeLayoutApprovalRequest) => Promise<boolean>;
}

export function createWorktreeLayoutApproval(deps: WorktreeLayoutApprovalDeps) {
  return {
    async ensureApproved(input: {
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
      readonly projectTitle: string;
    }): Promise<WorktreeLayoutApprovalOutcome> {
      const { environmentId, projectId } = input;
      if (!deps.hasScope(environmentId, AuthFilesystemReadScope)) return { status: "proceed" };
      const read = await deps.readCommands({ environmentId, input: { projectId } });
      if (read._tag !== "Success") return { status: "proceed" };
      const commands = read.value.commands.filter((command) => !command.approved);
      if (commands.length === 0) return { status: "proceed" };
      // An approval would change nothing; the server's refusal names the policy.
      if (T3State.ContractLabels.managedCapabilityDenial(deps.managedPolicy(environmentId), "worktreeLayoutCommands") !== undefined) {
        return { status: "proceed" };
      }
      if (!deps.hasScope(environmentId, AuthTerminalOperateScope)) {
        return {
          status: "blocked",
          message:
            "This project sets up worktrees with its own command, which nobody has approved as it is written now. This connection cannot approve it: approve it from a client that can use the terminal.",
        };
      }
      if (!(await deps.ask({ projectTitle: input.projectTitle, commands }))) return { status: "cancelled" };
      const approved = await deps.approveCommands({
        environmentId,
        input: { projectId, approvals: commands.map(({ kind, command }) => ({ kind, command })) },
      });
      if (approved._tag !== "Success") {
        const error = Cause.squash(approved.cause);
        return {
          status: "blocked",
          message: error instanceof Error ? error.message : "Could not approve the worktree layout command.",
        };
      }
      return { status: "proceed" };
    },
  };
}

let worktreeSendGateInFlight = false;

/**
 * Web's `sendInFlightRef` around the gate: one gate at a time, and the send runs only on `proceed`. A
 * cancelled or blocked gate leaves the draft where it was.
 */
export async function gateWorktreeSend(
  ensure: () => Promise<WorktreeLayoutApprovalOutcome>,
  send: () => void,
): Promise<void> {
  if (worktreeSendGateInFlight) return;
  worktreeSendGateInFlight = true;
  let outcome: WorktreeLayoutApprovalOutcome;
  try {
    outcome = await ensure();
  } finally {
    worktreeSendGateInFlight = false;
  }
  if (outcome.status === "proceed") send();
}
