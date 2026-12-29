/**
 * Settings › Projects as web runs it. Ported from `components/settings/ProjectSettingsPanel.logic.ts`
 * (`tui/test/differential/projectSettings.test.ts` runs both on the same inputs); the writes follow
 * `hooks/useProjectGroupUpdate.ts` (`updateProjectGroup`, `useProjectPin`, `checkProjectAccess`,
 * `reportProjectFailure`) and `components/settings/ProjectSettingsPanel.tsx` (rename, icon reset,
 * pin, archive, `removeMembers`, the checkout grouping rule).
 */
import * as Cause from "effect/Cause";
import type { AsyncResult } from "effect/reactivity";

import {
  AuthOrchestrationOperateScope,
  T3State,
  type AuthSessionState,
  type ClientSettings,
  type EnvironmentId,
  type ProjectIconOverride,
  type ProjectId,
  type SidebarProjectGroupingMode,
} from "../t3-bridge/index.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../ui/types.ts";
import type { ConfirmRequest } from "./archivedThreads.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import {
  buildSettingsScopeGroups,
  selectProjectAxis,
  type SettingsScopeGroup,
  type SettingsScopeMember,
  type SettingsScopeSearch,
} from "./scopedSettings.ts";
import type { SettingsScopeContext } from "./settingsScopeContext.ts";
import { deriveSidebarModel } from "./sidebarProjection.ts";
import { sessionHasScope, type SettingsNotice } from "./settingsWrites.ts";

const { deriveProjectGroupLabel } = T3State.ProjectGroupingState;
const { SCRATCH_PROJECT_TITLE } = T3State.ScratchProjectTitleState;
const { planProjectRemoval } = T3State.ProjectsState;
const { unloadedOlderSettledCount } = T3State.ThreadsState;

// ── Logic (ProjectSettingsPanel.logic.ts) ────────────────────────────────────

const SCRATCH_PROJECT_ICON = {
  kind: "lucide",
  name: "message-square-dashed",
  color: "gray",
} as const satisfies ProjectIconOverride;

/** The group the panel edits: web's `scopeProjectSettingsGroup` snapshot, with the fields the panel reads. */
export interface ProjectSettingsGroup {
  readonly projectKey: string;
  readonly displayName: string;
  readonly title: string;
  readonly faviconPath: string | null;
  readonly projectIcon: SettingsScopeMember["projectIcon"] | null;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly memberProjects: readonly SettingsScopeMember[];
}

export function scopeProjectSettingsGroup(
  group: SettingsScopeGroup,
  members: readonly SettingsScopeMember[],
): ProjectSettingsGroup {
  const representative =
    members.find(
      (member) =>
        member.environmentId === group.representative.environmentId && member.id === group.representative.id,
    ) ?? members[0]!;
  const displayName =
    members.length === group.memberProjects.length
      ? group.displayName
      : deriveProjectGroupLabel({ groupKey: group.projectKey, representative, members });
  return {
    projectKey: group.projectKey,
    displayName,
    title: representative.title,
    faviconPath: representative.faviconPath ?? null,
    projectIcon: representative.projectIcon ?? null,
    pinned: group.pinned,
    archived: group.archived,
    memberProjects: members,
  };
}

export function projectGroupTitleNeedsUpdate(
  members: ReadonlyArray<Pick<SettingsScopeMember, "title" | "hasCustomTitle">>,
  nextTitle: string,
  wasEdited: boolean,
): boolean {
  return (
    wasEdited &&
    members.some((member) => member.title !== nextTitle || member.hasCustomTitle !== true)
  );
}

export function defaultProjectIcon(project: Pick<SettingsScopeMember, "isScratch">) {
  return { faviconPath: null, projectIcon: project.isScratch ? SCRATCH_PROJECT_ICON : null };
}

export function hasDefaultProjectIcon(
  project: Pick<SettingsScopeMember, "isScratch" | "faviconPath" | "projectIcon">,
): boolean {
  if (project.faviconPath != null) return false;
  const icon = project.projectIcon ?? null;
  if (!project.isScratch) return icon === null;
  return (
    icon?.kind === "lucide" &&
    icon.name === SCRATCH_PROJECT_ICON.name &&
    icon.color === SCRATCH_PROJECT_ICON.color
  );
}

/** Web's `withProjectGroupingOverride` (apps/web/src/sidebarProjectGrouping.ts). */
export function withProjectGroupingOverride(
  overrides: Readonly<Record<string, SidebarProjectGroupingMode>> | undefined,
  overrideKey: string,
  selection: SidebarProjectGroupingMode | "inherit",
): Record<string, SidebarProjectGroupingMode> {
  const next = { ...overrides };
  if (selection === "inherit") delete next[overrideKey];
  else next[overrideKey] = selection;
  return next;
}

export const PROJECT_SCRATCH_TITLE: string = SCRATCH_PROJECT_TITLE;

/** What the page shows about the selected project: web's `ProjectDetail` props. */
export interface ProjectSettingsTarget {
  /** The members in scope (one machine or checkout when picked). */
  readonly group: ProjectSettingsGroup;
  /** Pin and archive belong to the whole project, even when one machine is picked. */
  readonly allMembers: readonly SettingsScopeMember[];
  readonly hasOtherMembers: boolean;
}

/** The panel shows for a project or checkout scope; any other scope has no target. */
export function projectSettingsTarget(context: Pick<SettingsScopeContext, "scope">): ProjectSettingsTarget | null {
  const { scope } = context;
  if (scope.kind !== "project" && scope.kind !== "checkout") return null;
  return {
    group: scopeProjectSettingsGroup(scope.group, scope.members),
    allMembers: scope.group.memberProjects,
    hasOtherMembers: scope.members.length < scope.group.memberProjects.length,
  };
}

/** The scope that opens a project's settings: web's `/projects/$projectKey` redirect drops the machine. */
export function projectSettingsScopeFor(
  groups: readonly SettingsScopeGroup[],
  projectId: string,
): SettingsScopeSearch | null {
  const group = groups.find((candidate) => candidate.memberProjects.some((member) => member.id === projectId));
  return group === undefined ? null : selectProjectAxis({}, group.projectKey);
}

type EnvironmentFacts = Pick<TuiEnvironmentSummary, "environmentId" | "orchestrationOperateAllowed" | "serverConfig">;
type EnvironmentMember = Pick<SettingsScopeMember, "environmentId">;

/** Older servers drop pin and archive, so their projects do not offer them. */
export function canOrganizeProjectGroup(
  members: readonly EnvironmentMember[],
  environments: readonly Pick<EnvironmentFacts, "environmentId" | "serverConfig">[],
): boolean {
  return members.every(
    (member) =>
      environments.find((environment) => environment.environmentId === member.environmentId)?.serverConfig?.environment
        .capabilities.projectOrganization === true,
  );
}

/** Web's `useProjectPin().canPinProjectGroup`. */
export function canPinProjectGroup(
  members: readonly EnvironmentMember[],
  environments: readonly EnvironmentFacts[],
): boolean {
  return (
    canOrganizeProjectGroup(members, environments) &&
    members.every(
      (member) =>
        environments.find((environment) => environment.environmentId === member.environmentId)
          ?.orchestrationOperateAllowed === true,
    )
  );
}

/**
 * The project group the user is working in: the active project's group (web's `currentProjectGroup`),
 * or the first group the sidebar lists (web's palette falls back to `projectGroups[0]`).
 */
export function contextualProjectGroup(
  state: TuiAppState,
  groups: readonly SettingsScopeGroup[],
): { readonly group: SettingsScopeGroup; readonly isCurrent: boolean } | null {
  const current = groups.find((group) =>
    group.memberProjects.some(
      (member) =>
        member.id === state.activeProjectId &&
        (state.activeEnvironmentId == null || member.environmentId === state.activeEnvironmentId),
    ),
  );
  if (current !== undefined) return { group: current, isCurrent: true };
  const first = deriveSidebarModel(state).projectGroups[0]?.members[0];
  const group =
    first === undefined
      ? undefined
      : groups.find((candidate) =>
          candidate.memberProjects.some((member) => member.environmentId === first.environmentId && member.id === first.id),
        );
  return group === undefined ? null : { group, isCurrent: false };
}

export interface ProjectPinState {
  readonly pinned: boolean;
  readonly canPin: boolean;
}

/**
 * Each project's group-level pin state, keyed `environmentId:projectId`, for the sidebar's project menu.
 * The last result is kept while its inputs are the same, since every state projection asks.
 */
export function createProjectPinStates() {
  let lastKey: readonly unknown[] = [];
  let last: ReadonlyMap<string, ProjectPinState> = new Map();
  return (input: {
    readonly projects: readonly T3State.ModelsState.EnvironmentProject[];
    readonly settings: GroupingSettings;
    readonly environments: readonly TuiEnvironmentSummary[];
  }): ReadonlyMap<string, ProjectPinState> => {
    const facts = input.environments
      .map(
        (environment) =>
          `${environment.environmentId}:${environment.orchestrationOperateAllowed === true}:${environment.serverConfig?.environment.capabilities.projectOrganization === true}`,
      )
      .join("|");
    const key = [
      input.projects,
      input.settings.sidebarProjectGroupingMode,
      input.settings.sidebarProjectGroupingOverrides,
      facts,
    ];
    if (key.length === lastKey.length && key.every((part, index) => part === lastKey[index])) return last;
    const groups = buildSettingsScopeGroups({
      projects: input.projects,
      settings: input.settings,
      primaryEnvironmentId: (input.environments[0]?.environmentId ?? null) as EnvironmentId | null,
      resolveEnvironmentLabel: () => null,
    });
    const states = new Map<string, ProjectPinState>();
    for (const group of groups) {
      const state = { pinned: group.pinned, canPin: canPinProjectGroup(group.memberProjects, input.environments) };
      for (const member of group.memberProjects) states.set(`${member.environmentId}:${member.id}`, state);
    }
    lastKey = key;
    last = states;
    return states;
  };
}

// ── Writes ───────────────────────────────────────────────────────────────────

export type ProjectGroupUpdate = Partial<{
  title: string;
  faviconPath: string | null;
  projectIcon: ProjectIconOverride | null;
  pinned: boolean;
  archived: boolean;
}>;

export interface ProjectUpdateRequest {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly projectId: ProjectId } & ProjectGroupUpdate;
}

export interface ProjectDeleteRequest {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly projectId: ProjectId; readonly force: true };
}

/** The two locks web's panel keeps while a write runs (`isOrganizing`, `isSavingFavicon`). */
export interface ProjectSettingsView {
  readonly organizing: boolean;
  readonly savingIcon: boolean;
}

export const IDLE_PROJECT_SETTINGS: ProjectSettingsView = { organizing: false, savingIcon: false };

type GroupingSettings = Pick<ClientSettings, "sidebarProjectGroupingMode" | "sidebarProjectGroupingOverrides">;
type WriteMember = Pick<SettingsScopeMember, "environmentId" | "id" | "environmentLabel">;

export interface ProjectSettingsDependencies {
  /** `projectEnvironment.update`. */
  readonly updateProject: (request: ProjectUpdateRequest) => Promise<ProviderCommandResult<unknown>>;
  /** `projectEnvironment.delete`. */
  readonly deleteProject: (request: ProjectDeleteRequest) => Promise<ProviderCommandResult<unknown>>;
  readonly readSessionState: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<AuthSessionState, unknown>;
  /** The environment is connected and has reported its server config. */
  readonly environmentReady: (environmentId: EnvironmentId) => boolean;
  readonly readContext: () => SettingsScopeContext;
  readonly selectScope: (search: SettingsScopeSearch) => void;
  readonly readGroupingSettings: () => GroupingSettings;
  readonly updateClientSettings: (patch: Pick<ClientSettings, "sidebarProjectGroupingOverrides">) => void;
  /** Every thread shell the client holds. */
  readonly readThreads: () => readonly T3State.ModelsState.EnvironmentThreadShell[];
  /** The shell sequence `readThreads` was read at. */
  readonly snapshotSequence: (environmentId: EnvironmentId) => number | undefined;
  /** The members' threads this client does not hold (web `readUnloadedThreadCount`). */
  readonly unloadedThreadCount: (members: readonly WriteMember[]) => number;
  /** Resolves once the project left the live store; the delete reply arrives before the shell stream. */
  readonly waitForRemoval: (environmentId: EnvironmentId, projectId: ProjectId) => Promise<unknown>;
  /** The removed checkout's draft moves to `to`, or is dropped when the group has no other checkout. */
  readonly moveDraft: (from: Pick<SettingsScopeMember, "environmentId" | "id">, to: SettingsScopeMember | null) => void;
  readonly confirm: (request: ConfirmRequest) => Promise<boolean>;
  readonly notify: (notice: SettingsNotice) => void;
  readonly publish: (view: ProjectSettingsView) => void;
}

export interface ProjectSettingsActions {
  /** Saves the Name row; false keeps the draft open. */
  rename(target: ProjectSettingsTarget, title: string): Promise<boolean>;
  resetName(target: ProjectSettingsTarget): Promise<void>;
  resetIcon(target: ProjectSettingsTarget): Promise<void>;
  /** The Pin row: every member of the project, with the page locked meanwhile. */
  setPinned(target: ProjectSettingsTarget, pinned: boolean): Promise<void>;
  setArchived(target: ProjectSettingsTarget, archived: boolean): Promise<void>;
  /** Web's `useProjectPin().setProjectGroupPinned`, for the sidebar and the palette. */
  setGroupPinned(members: readonly SettingsScopeMember[], pinned: boolean): Promise<void>;
  /** Web's `removeMembers`. */
  remove(target: ProjectSettingsTarget, members: readonly SettingsScopeMember[]): Promise<void>;
  setCheckoutGrouping(member: SettingsScopeMember, selection: SidebarProjectGroupingMode | "inherit"): void;
}

export interface ProjectSettingsController {
  readonly actions: ProjectSettingsActions;
}

export function createProjectSettings(deps: ProjectSettingsDependencies): ProjectSettingsController {
  let view = IDLE_PROJECT_SETTINGS;
  const setView = (patch: Partial<ProjectSettingsView>) => {
    view = { ...view, ...patch };
    deps.publish(view);
  };

  /** `reportProjectFailure`. */
  const reportFailure = (title: string, result: ProviderCommandResult<unknown>) => {
    if (result._tag !== "Failure" || result.interrupted === true || Cause.hasInterruptsOnly(result.cause)) return;
    const error = T3State.RuntimeState.squashAtomCommandFailure(result);
    deps.notify({
      level: "error",
      title,
      description: T3State.ClientErrors.thrownErrorMessage(error) ?? "An error occurred.",
    });
  };

  const failWith = (title: string, message: string): ProviderCommandResult<never> => {
    const result: ProviderCommandResult<never> = { _tag: "Failure", cause: Cause.fail(new Error(message)) };
    reportFailure(title, result);
    return result;
  };

  /** Reports the first member this connection cannot change, and returns that failure. */
  const checkProjectAccess = (
    members: readonly WriteMember[],
    failureTitle: string,
  ): ProviderCommandResult<never> | null => {
    const denied = members.find(
      (member) => !sessionHasScope(deps.readSessionState(member.environmentId), AuthOrchestrationOperateScope),
    );
    return denied === undefined
      ? null
      : failWith(
          failureTitle,
          denied.environmentLabel == null
            ? "This connection cannot change projects in this environment."
            : `This connection cannot change projects in ${denied.environmentLabel}.`,
        );
  };

  /** Reports the first member whose machine is not connected (web `checkProjectConnection`). */
  const checkProjectConnection = (
    members: readonly WriteMember[],
    failureTitle: string,
  ): ProviderCommandResult<never> | null => {
    const unavailable = members.find((member) => !deps.environmentReady(member.environmentId));
    return unavailable === undefined
      ? null
      : failWith(
          failureTitle,
          unavailable.environmentLabel == null
            ? "Connect the selected environment and try again."
            : `Connect ${unavailable.environmentLabel} and try again.`,
        );
  };

  /** Writes one update to each checkout, one machine at a time, and reports the first failure. */
  const updateProjectGroup = async <TMember extends WriteMember>(
    members: readonly TMember[],
    input: ProjectGroupUpdate | ((member: TMember) => ProjectGroupUpdate),
    failureTitle: string,
  ): Promise<ProviderCommandResult<void>> => {
    const denied = checkProjectAccess(members, failureTitle);
    if (denied !== null) return denied;
    const unavailable = checkProjectConnection(members, failureTitle);
    if (unavailable !== null) return unavailable;
    for (const member of members) {
      // Access can be revoked between writes.
      const revoked = checkProjectAccess([member], failureTitle);
      if (revoked !== null) return revoked;
      const result = await deps.updateProject({
        environmentId: member.environmentId,
        input: { projectId: member.id, ...(typeof input === "function" ? input(member) : input) },
      });
      if (result._tag === "Failure") {
        reportFailure(
          members.length > 1
            ? member.environmentLabel == null
              ? `${failureTitle} on the current environment`
              : `${failureTitle} on ${member.environmentLabel}`
            : failureTitle,
          result,
        );
        return result;
      }
    }
    return { _tag: "Success", value: undefined };
  };

  const organize = async (target: ProjectSettingsTarget, input: ProjectGroupUpdate, failureTitle: string) => {
    setView({ organizing: true });
    try {
      await updateProjectGroup(target.allMembers, input, failureTitle);
    } finally {
      setView({ organizing: false });
    }
  };

  const setProjectIcon = async (
    target: ProjectSettingsTarget,
    input: (member: SettingsScopeMember) => ProjectGroupUpdate,
  ) => {
    if (view.savingIcon) return;
    setView({ savingIcon: true });
    try {
      await updateProjectGroup(target.group.memberProjects, input, "Failed to update project icon");
    } finally {
      setView({ savingIcon: false });
    }
  };

  const removeMembers = async (target: ProjectSettingsTarget, members: readonly SettingsScopeMember[]) => {
    const failureTitle = "Failed to remove project";
    if (checkProjectAccess(members, failureTitle) !== null) return;
    const { group, allMembers, hasOtherMembers } = target;
    const { isWholeGroup, targetKind, confirmationMessage, confirmedThreads, draftMoves } = planProjectRemoval({
      members,
      groupMemberCount: group.memberProjects.length,
      hasOtherMembers,
      checkouts: allMembers,
      displayName: group.displayName,
      threads: deps.readThreads(),
      unloadedThreadCount: deps.unloadedThreadCount(members),
      snapshotSequence: deps.snapshotSequence,
    });
    const confirmed = await deps.confirm({
      title: targetKind === "checkout" ? "Remove checkout" : "Remove project",
      message: confirmationMessage,
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!confirmed) return;
    if (checkProjectAccess(members, failureTitle) !== null) return;
    if (checkProjectConnection(members, failureTitle) !== null) return;

    const removed: SettingsScopeMember[] = [];
    const deleteMembers = async () => {
      for (const member of members) {
        if (checkProjectAccess([member], failureTitle) !== null) return false;
        const result = await deps.deleteProject({
          environmentId: member.environmentId,
          input: { projectId: member.id, force: true, ...confirmedThreads(member) },
        });
        if (result._tag === "Failure") {
          reportFailure(`Failed to remove "${member.title}"`, result);
          return false;
        }
        removed.push(member);
        await deps.waitForRemoval(member.environmentId, member.id);
      }
      return true;
    };
    const allRemoved = await deleteMembers();
    // Once every delete settled, so a draft never moves to a checkout that goes next.
    for (const { from, to } of draftMoves(removed)) {
      deps.moveDraft(from, allMembers.find((member) => member.environmentId === to?.environmentId && member.id === to.id) ?? null);
    }

    if (allRemoved && isWholeGroup && !hasOtherMembers) {
      const { machine } = deps.readContext().search;
      deps.selectScope(machine === undefined ? {} : { machine });
    }
  };

  return {
    actions: {
      async rename(target, title) {
        const next = title.trim();
        if (next.length === 0) {
          deps.notify({ level: "warning", title: "Project title cannot be empty", description: "" });
          return false;
        }
        if (!projectGroupTitleNeedsUpdate(target.group.memberProjects, next, true)) return true;
        const result = await updateProjectGroup(target.group.memberProjects, { title: next }, "Failed to rename project");
        return result._tag === "Success";
      },
      async resetName(target) {
        await updateProjectGroup(target.group.memberProjects, { title: SCRATCH_PROJECT_TITLE }, "Failed to rename project");
      },
      resetIcon: (target) => setProjectIcon(target, defaultProjectIcon),
      setPinned: (target, pinned) =>
        organize(target, { pinned }, pinned ? "Failed to pin project" : "Failed to unpin project"),
      setArchived: (target, archived) =>
        organize(target, { archived }, archived ? "Failed to archive project" : "Failed to unarchive project"),
      async setGroupPinned(members, pinned) {
        await updateProjectGroup(members, { pinned }, pinned ? "Failed to pin project" : "Failed to unpin project");
      },
      remove: removeMembers,
      setCheckoutGrouping(member, selection) {
        const current = deps.readGroupingSettings();
        // The scope as it is now: once the setting is saved the old group is gone and the scope no longer resolves.
        const before = deps.readContext();
        const overrides = withProjectGroupingOverride(
          current.sidebarProjectGroupingOverrides,
          member.physicalProjectKey,
          selection,
        );
        deps.updateClientSettings({ sidebarProjectGroupingOverrides: overrides });
        followRegrouping(deps, before, { ...current, sidebarProjectGroupingOverrides: overrides });
      },
    },
  };
}

/**
 * Web's panel keeps the members it showed so a regrouping carries the page to the group they joined.
 * Here the successor is the first group, by name, holding any member the scope held before.
 */
function followRegrouping(deps: ProjectSettingsDependencies, context: SettingsScopeContext, next: GroupingSettings): void {
  const search = context.search;
  if (search.project === undefined) return;
  const held = new Set(
    context.scope.members.map((member) => (member as SettingsScopeMember).physicalProjectKey),
  );
  if (held.size === 0) return;
  const labels = new Map(context.availableEnvironments.map((environment) => [environment.environmentId, environment.label]));
  const groups = buildSettingsScopeGroups({
    projects: context.groups.flatMap((group) => group.memberProjects),
    settings: next,
    primaryEnvironmentId: context.primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
  });
  const successor = groups.find((group) => group.memberProjects.some((member) => held.has(member.physicalProjectKey)));
  if (successor !== undefined && successor.projectKey !== search.project) {
    deps.selectScope({ ...search, project: successor.projectKey });
  }
}

// ── Removal confirm helper for the runtime ──────────────────────────────────

/** The members' threads this client does not hold: web's `readUnloadedThreadCount`. */
export function unloadedProjectThreadCount(input: {
  readonly members: readonly Pick<SettingsScopeMember, "environmentId" | "id">[];
  readonly threads: readonly T3State.ModelsState.EnvironmentThreadShell[];
  readonly olderSettled: Parameters<typeof unloadedOlderSettledCount>[0]["olderSettled"];
}): number {
  const { members } = input;
  return unloadedOlderSettledCount({
    olderSettled: input.olderSettled,
    scopes: [...new Set(members.map((member) => member.environmentId))].map((environmentId) => ({
      environmentId,
      projectIds: members.flatMap((member) => (member.environmentId === environmentId ? [member.id] : [])),
    })),
    threads: input.threads.filter((thread) =>
      members.some((member) => member.environmentId === thread.environmentId && member.id === thread.projectId),
    ),
  });
}
