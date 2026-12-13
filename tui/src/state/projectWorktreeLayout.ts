/**
 * Settings › Projects › Worktree layout: web's `ProjectWorktreeLayoutSettings.tsx`. Each checkout's `t3.json`
 * `worktreeLayout` commands are read with `workspace.layoutCommands {projectId}`; Approve sends the command text
 * on screen with `workspace.approveLayoutCommands {projectId, approvals: [{kind, command}]}` so a file that
 * changed since is not approved unseen, and Revoke sends `command: null`.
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

export interface WorktreeLayoutMember {
  readonly environmentId: string;
  readonly id: string;
}

export interface WorktreeLayoutEntry {
  /** Null until the first read lands. */
  readonly commands: readonly WorktreeLayoutCommand[] | null;
  readonly loading: boolean;
  /** Which command's approval is being written. */
  readonly saving: WorktreeLayoutCommandKind | null;
  /** A failed read or write, as web shows it under the commands. */
  readonly error: string | null;
}

/** By `<environmentId>:<projectId>`. */
export type ProjectWorktreeLayoutView = Readonly<Record<string, WorktreeLayoutEntry>>;
export const IDLE_PROJECT_WORKTREE_LAYOUT: ProjectWorktreeLayoutView = {};

export const worktreeLayoutKey = (member: WorktreeLayoutMember) => `${member.environmentId}:${member.id}`;

export const WORKTREE_LAYOUT_COMMAND_TITLES: Readonly<Record<WorktreeLayoutCommandKind, string>> = {
  create: "Create command",
  remove: "Remove command",
};

export interface ProjectWorktreeLayoutDeps {
  readonly hasScope: (environmentId: EnvironmentId, scope: AuthEnvironmentScope) => boolean;
  readonly managedPolicy: (environmentId: EnvironmentId) => ManagedPolicySummary | undefined;
  readonly readCommands: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly projectId: ProjectId };
  }) => Promise<ProviderCommandResult<{ readonly commands: readonly WorktreeLayoutCommand[] }>>;
  readonly approveCommands: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly projectId: ProjectId;
      readonly approvals: readonly { readonly kind: WorktreeLayoutCommandKind; readonly command: string | null }[];
    };
  }) => Promise<ProviderCommandResult<unknown>>;
  readonly publish: (view: ProjectWorktreeLayoutView) => void;
  /** Web's error toast. */
  readonly notify: (title: string, description: string | undefined) => void;
}

function errorText(cause: Cause.Cause<unknown>): string | null {
  const error = Cause.squash(cause);
  return error instanceof Error ? (T3State.ClientErrors.thrownErrorMessage(error) ?? error.message) : null;
}

export function createProjectWorktreeLayout(deps: ProjectWorktreeLayoutDeps) {
  let view: ProjectWorktreeLayoutView = IDLE_PROJECT_WORKTREE_LAYOUT;
  const patch = (member: WorktreeLayoutMember, change: Partial<WorktreeLayoutEntry>) => {
    const key = worktreeLayoutKey(member);
    const previous = view[key] ?? { commands: null, loading: false, saving: null, error: null };
    view = { ...view, [key]: { ...previous, ...change } };
    deps.publish(view);
  };
  const environmentOf = (member: WorktreeLayoutMember) => member.environmentId as EnvironmentId;

  async function load(member: WorktreeLayoutMember): Promise<void> {
    patch(member, { loading: true });
    const read = await deps.readCommands({ environmentId: environmentOf(member), input: { projectId: member.id as ProjectId } });
    if (read._tag === "Success") patch(member, { commands: read.value.commands, loading: false, error: null });
    else patch(member, { loading: false, error: errorText(read.cause) ?? "Could not load the worktree layout commands" });
  }

  return {
    /** Web's `canReadFiles`, `canApprove` and `policyDenial` for a checkout. */
    access(member: WorktreeLayoutMember) {
      const environmentId = environmentOf(member);
      return {
        canRead: deps.hasScope(environmentId, AuthFilesystemReadScope),
        canApprove: deps.hasScope(environmentId, AuthTerminalOperateScope),
        policyDenial: T3State.ContractLabels.managedCapabilityDenial(deps.managedPolicy(environmentId), "worktreeLayoutCommands"),
      };
    },
    /** Reads a checkout's commands once; idempotent, so the page can ask on every draw. */
    ensureLoaded(member: WorktreeLayoutMember): void {
      const entry = view[worktreeLayoutKey(member)];
      if (entry !== undefined || !this.access(member).canRead) return;
      void load(member);
    },
    reload: load,
    /** Web's `save`: approving sends the text on screen; revoking sends null. */
    async setApproved(member: WorktreeLayoutMember, command: WorktreeLayoutCommand, approved: boolean): Promise<void> {
      const entry = view[worktreeLayoutKey(member)];
      if (entry?.saving != null) return;
      patch(member, { saving: command.kind });
      const result = await deps.approveCommands({
        environmentId: environmentOf(member),
        input: { projectId: member.id as ProjectId, approvals: [{ kind: command.kind, command: approved ? command.command : null }] },
      });
      patch(member, { saving: null });
      if (result._tag === "Failure") {
        deps.notify(approved ? "Could not approve the command" : "Could not revoke the approval", errorText(result.cause) ?? undefined);
      }
      await load(member);
    },
  };
}
