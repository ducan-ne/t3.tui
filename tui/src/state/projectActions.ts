/**
 * Project actions the sidebar, the hero and the clone dialog run, with web's write paths:
 *
 * - cloning: `CommandPalette.tsx` `submitAddProjectCloneFlow` (`projectClone.start`), `ProjectCloneToastCoordinator`
 *   (`projectClone.cancel`, `projectClone.retry`) and `useRemoveClonedProject` (an unforced `project.delete`);
 * - the scratch project: `useScratchProject` (`projects.openScratch`);
 * - opening a folder: `useOpenLocalWorkspace` with `desktopAppActivation.ts` (`project.create` or an unarchive).
 *
 * The runtime builds one controller (`createProjectActions`) and calls it from `TuiAppActions`.
 */
import { randomUUID } from "node:crypto";

import { mSource } from "gt-i18n";

import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  T3State,
  type EnvironmentId,
  type ProjectId,
} from "../t3-bridge/index.ts";
import type { CloneRepositoryLookup, CloneSourceOption, TuiEnvironmentSummary } from "../ui/types.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

const {
  addProjectRemoteSourceLabel,
  addProjectRemoteSourcePathHint,
  addProjectRemoteSourceProvider,
  availableScratchWorkspaceRoot,
  buildAddProjectRemoteSourceReadiness,
  canCreateProjectInEnvironment,
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
  getDefaultCloneUrl,
  getNewProjectPublishTarget,
  getNewProjectPublishTargets,
  getNewProjectRepository,
  githubIncompleteOwnerRepositoryMessage,
  normalizePastedCloneUrl,
  sortAddProjectProviderSources,
} = T3State.ProjectsOperations;
const {
  findProjectByPath,
  inferProjectTitleFromPath,
  isExplicitRelativeProjectPath,
  isUnsupportedWindowsProjectPath,
  resolveProjectPathForDispatch,
} = T3State.ProjectsState;

type ProjectRow = T3State.ModelsState.EnvironmentProject;
type Command = { readonly run: unknown };
type Run = <T>(command: Command, request: object) => Promise<ProviderCommandResult<T>>;

export interface ProjectActionsDependencies {
  readonly environments: () => readonly TuiEnvironmentSummary[];
  readonly projects: () => readonly ProjectRow[];
  readonly hasScope: (environmentId: string, scope: string) => boolean;
  /** The active project's folder on that environment: a relative clone destination is resolved against it. */
  readonly activeProjectWorkspaceRoot: (environmentId: string) => string | null;
  /** Runs a command for one environment and settles to web's atom command result shape. */
  readonly run: Run;
  readonly commands: {
    readonly startClone: Command;
    readonly cancelClone: Command;
    readonly retryClone: Command;
    readonly deleteProject: Command;
    readonly createProject: Command;
    readonly updateProject: Command;
    readonly openScratch: Command;
    readonly publishRepository: Command;
  };
  /** `sourceControl.discovery` and `sourceControl.repository`: queries, run to their first answer. */
  readonly queries: {
    readonly discovery: (environmentId: string) => Promise<ProviderCommandResult<unknown>>;
    readonly lookupRepository: (
      environmentId: string,
      input: { readonly provider: string; readonly repository: string },
    ) => Promise<ProviderCommandResult<unknown>>;
  };
  /** Resolves true once the project is in the store, false after `timeoutMs`. */
  readonly waitForProject: (environmentId: string, projectId: string, timeoutMs: number) => Promise<boolean>;
  readonly waitForRemoval: (environmentId: EnvironmentId, projectId: ProjectId) => Promise<unknown>;
  readonly openDraft: (project: ProjectRow) => void;
  /** The removed project's draft goes, and the draft view with it. */
  readonly dropDraftOf: (project: { readonly environmentId: string; readonly id: string }) => void;
  readonly notify: (message: string) => void;
  /** `process.platform` as an execution environment OS. */
  readonly hostPlatformOs: string;
}

export type ProjectActionResult =
  | { readonly ok: true; readonly projectId: string }
  | { readonly ok: false; readonly error: string };

const failureMessage = (result: ProviderCommandResult<unknown>): string => {
  if (result._tag !== "Failure") return "An error occurred.";
  const error = T3State.RuntimeState.squashAtomCommandFailure(result as never);
  return T3State.ClientErrors.thrownErrorMessage(error) ?? "An error occurred.";
};

const interrupted = (result: ProviderCommandResult<unknown>): boolean =>
  result._tag === "Failure" && result.interrupted === true;

export function createProjectActions(deps: ProjectActionsDependencies) {
  const environmentOf = (environmentId: string) =>
    deps.environments().find((candidate) => candidate.environmentId === environmentId);
  const connected = (environmentId: string) =>
    canCreateProjectInEnvironment(environmentOf(environmentId)?.phase === "connected" ? "connected" : undefined);
  const platformOf = (environmentId: string) => environmentOf(environmentId)?.serverConfig?.environment.platform.os ?? "";
  const scratchRootOf = (environmentId: string) => {
    const environment = environmentOf(environmentId);
    return availableScratchWorkspaceRoot(
      environment?.phase === "connected" ? "connected" : undefined,
      environment?.serverConfig,
    );
  };

  /** Failures web puts in a toast: the status line, as `title: description`. */
  const report = (title: string, result: ProviderCommandResult<unknown>) => {
    if (!interrupted(result)) deps.notify(`${title}: ${failureMessage(result)}`);
  };

  // ── Start without a project (useScratchProject) ──────────────────────────────────────────────

  /** The first environment (this computer's) wins; `fallback` only applies when it offers no scratch folder. */
  const scratchEnvironmentId = (fallback: string | null = null): string | null => {
    const environments = deps.environments();
    const primary = environments[0]?.environmentId ?? null;
    if (primary !== null && scratchRootOf(primary) !== null) return primary;
    if (fallback !== null && scratchRootOf(fallback) !== null) return fallback;
    const offering = environments.filter((environment) => scratchRootOf(environment.environmentId) !== null);
    return offering.length === 1 ? (offering[0]?.environmentId ?? null) : null;
  };

  const startScratchThread = async (environmentId?: string): Promise<void> => {
    const target = environmentId ?? scratchEnvironmentId();
    if (target === null) return;
    const title = "Could not start without a project";
    const opened = await deps.run<ProjectRow>(deps.commands.openScratch, { environmentId: target, input: {} });
    if (opened._tag !== "Success") {
      report(title, opened);
      return;
    }
    deps.openDraft(opened.value);
  };

  // ── Clone (CommandPalette submitAddProjectCloneFlow) ─────────────────────────────────────────

  const cloneGate = (environmentId: string): string | null =>
    deps.hasScope(environmentId, AuthSourceControlWriteScope) && deps.hasScope(environmentId, AuthOrchestrationOperateScope)
      ? null
      : "This connection needs permission to write source control and add projects.";

  /** The sources the dialog offers: the Git URL first, then the offered providers, ready ones before the rest. */
  const loadCloneSources = async (environmentId: string): Promise<readonly CloneSourceOption[]> => {
    const discovery = await deps.queries.discovery(environmentId);
    const readiness = buildAddProjectRemoteSourceReadiness(
      discovery._tag === "Success" ? (discovery.value as never) : null,
    );
    const offered = environmentOf(environmentId)?.serverConfig?.settings.offeredSourceControlProviders;
    return (["url", ...sortAddProjectProviderSources(readiness, offered)] as const).map((source) => {
      const entry = readiness(source);
      return {
        source,
        label: source === "url" ? "Git URL" : `${addProjectRemoteSourceLabel(source)} repository`,
        hint: source === "url" ? "Clone from a remote URL" : `Clone ${addProjectRemoteSourceLabel(source)} ${addProjectRemoteSourcePathHint(source)}`,
        ready: entry.ready,
        setupHint: entry.ready ? null : entry.hint,
      };
    });
  };

  /** The folder a clone gets by default: `<add-project folder>/<repository>` (web's `getDefaultCloneDestination`). */
  const defaultCloneDestination = (environmentId: string, remoteUrl: string, repository?: string): string => {
    const config = environmentOf(environmentId)?.serverConfig;
    return getCloneDestinationPath(
      getAddProjectInitialQuery(config?.settings?.addProjectBaseDirectory),
      getCloneDirectoryPath(remoteUrl, config?.settings?.ghqCloneLayout === true, repository),
    );
  };

  /** The repository step: a provider's repository is looked up, a URL is taken as typed. */
  const lookupCloneRepository = async (input: {
    readonly environmentId: string;
    readonly source: string;
    readonly repository: string;
  }): Promise<CloneRepositoryLookup> => {
    if (!connected(input.environmentId)) {
      return { ok: false, error: `${environmentOf(input.environmentId)?.label ?? "The selected environment"} is not connected.` };
    }
    const raw = input.repository.trim();
    const incomplete = githubIncompleteOwnerRepositoryMessage(input.source as never, raw);
    if (incomplete !== null) return { ok: false, error: incomplete };
    const provider = addProjectRemoteSourceProvider(input.source as never);
    if (provider === null) {
      const remoteUrl = normalizePastedCloneUrl(raw);
      return { ok: true, remoteUrl, destinationPath: defaultCloneDestination(input.environmentId, remoteUrl), repository: null };
    }
    const looked = await deps.queries.lookupRepository(input.environmentId, { provider, repository: raw });
    if (looked._tag !== "Success") return { ok: false, error: failureMessage(looked) };
    const repository = looked.value as { readonly nameWithOwner: string; readonly provider: never; readonly url: string; readonly sshUrl: string };
    const remoteUrl = getDefaultCloneUrl(repository);
    return {
      ok: true,
      remoteUrl,
      destinationPath: defaultCloneDestination(input.environmentId, remoteUrl, repository.nameWithOwner),
      repository: repository.nameWithOwner,
    };
  };

  const startProjectClone = async (input: {
    readonly environmentId: string;
    readonly remoteUrl: string;
    readonly destinationPath: string;
  }): Promise<ProjectActionResult> => {
    const { environmentId } = input;
    if (!connected(environmentId)) {
      return { ok: false, error: `${environmentOf(environmentId)?.label ?? "The selected environment"} is not connected.` };
    }
    const denied = cloneGate(environmentId);
    if (denied !== null) return { ok: false, error: denied };
    const raw = input.destinationPath.trim();
    if (raw.length === 0) return { ok: false, error: "Enter a destination folder." };
    const platform = platformOf(environmentId);
    if (isUnsupportedWindowsProjectPath(raw, platform)) {
      return { ok: false, error: "Windows-style paths are only supported on Windows." };
    }
    const cwd = deps.activeProjectWorkspaceRoot(environmentId);
    if (isExplicitRelativeProjectPath(raw) && cwd === null) {
      return { ok: false, error: "Relative paths require an active project." };
    }
    if (T3State.ProjectsState.hasUnrepresentableProjectPathWhitespace(input.destinationPath, platform, cwd)) {
      return { ok: false, error: mSource(T3State.ProjectsOperations.projectPathWhitespaceMessage) };
    }
    const destinationPath = resolveProjectPathForDispatch(raw, cwd, platform);
    if (destinationPath.length === 0) return { ok: false, error: "Enter a destination folder." };
    const projectId = randomUUID();
    const started = await deps.run<{ readonly projectId: string }>(deps.commands.startClone, {
      environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(destinationPath),
        createdAt: new Date().toISOString(),
        remoteUrl: input.remoteUrl,
        destinationPath,
      },
    });
    if (started._tag !== "Success") return { ok: false, error: failureMessage(started) };
    return { ok: true, projectId: started.value.projectId };
  };

  /** Opens the project a clone created once the store lists it (web waits three seconds). */
  const openClonedProject = async (environmentId: string, projectId: string): Promise<void> => {
    await deps.waitForProject(environmentId, projectId, 3_000);
    const project = deps.projects().find((candidate) => candidate.environmentId === environmentId && candidate.id === projectId);
    if (project === undefined) {
      deps.notify("Failed to open project: It will appear in the sidebar once this client catches up.");
      return;
    }
    deps.openDraft(project);
  };

  const cloneCommand = (command: () => Command, failureTitle: string) =>
    async (row: { readonly environmentId: string; readonly projectId: string }): Promise<void> => {
      const result = await deps.run(command(), { environmentId: row.environmentId, input: { projectId: row.projectId } });
      if (result._tag === "Failure") report(failureTitle, result);
    };

  /** Web's `useRemoveClonedProject`: unforced, so a thread created since the failed clone is not silently deleted. */
  const removeClonedProject = async (row: { readonly environmentId: string; readonly projectId: string }): Promise<boolean> => {
    const result = await deps.run(deps.commands.deleteProject, {
      environmentId: row.environmentId,
      input: { projectId: row.projectId },
    });
    if (result._tag === "Failure") {
      report("Failed to remove project", result);
      return false;
    }
    await deps.waitForRemoval(row.environmentId as EnvironmentId, row.projectId as ProjectId);
    deps.dropDraftOf({ environmentId: row.environmentId, id: row.projectId });
    return true;
  };

  // ── Publish a new project (useNewProject) ────────────────────────────────────────────────────

  const publishTargets = async (environmentId: string) => {
    const discovery = await deps.queries.discovery(environmentId);
    return getNewProjectPublishTargets(
      discovery._tag === "Success" ? (discovery.value as never) : null,
      environmentOf(environmentId)?.serverConfig?.settings.offeredSourceControlProviders,
    );
  };

  /** The hosts a new project can be published to: offered and set up (web's `getNewProjectPublishTargets`). */
  const loadPublishTargets = async (environmentId: string) =>
    (await publishTargets(environmentId)).map((target) => ({ kind: target.definition.kind as string, label: target.definition.label }));

  const publishNewRepository = async (input: {
    readonly environmentId: string;
    readonly workspaceRoot: string;
    readonly kind: string;
  }): Promise<void> => {
    const target = getNewProjectPublishTarget(await publishTargets(input.environmentId), input.kind as never);
    if (target === null) return;
    const { label } = target.definition;
    const published = await deps.run<{ readonly repository: { readonly nameWithOwner: string } }>(deps.commands.publishRepository, {
      environmentId: input.environmentId,
      input: {
        cwd: input.workspaceRoot,
        provider: target.definition.kind,
        repository: getNewProjectRepository(target, input.workspaceRoot),
        visibility: "private",
      },
    });
    if (published._tag === "Success") {
      deps.notify(`Published to ${label}: ${published.value.repository.nameWithOwner}`);
    } else if (!interrupted(published)) {
      deps.notify(`Could not create the ${label} repository: ${failureMessage(published)} Use Publish Repository in the Git menu to try again.`);
    }
  };

  // ── Open a folder (useOpenLocalWorkspace, handleDesktopAppActivationRequest) ─────────────────

  /** `t3-tui <dir>`: opens the folder's project on this computer's environment (the first), adding it when it is new. */
  const openLocalWorkspace = async (workspaceRoot: string): Promise<ProjectActionResult> => {
    const target = deps.environments()[0];
    if (target === undefined || target.phase !== "connected" || target.serverConfig == null) {
      return { ok: false, error: "The primary local environment is not connected." };
    }
    const { environmentId } = target;
    const targetPlatform = target.serverConfig.environment.platform.os;
    if (deps.hostPlatformOs !== targetPlatform) {
      return {
        ok: false,
        error: `The command path is for ${deps.hostPlatformOs}, but the primary environment uses ${targetPlatform}. Cross-platform path mapping is not supported.`,
      };
    }
    let project = findProjectByPath(
      deps.projects().filter((candidate) => candidate.environmentId === environmentId),
      workspaceRoot,
    );
    if (project === undefined) {
      const projectId = randomUUID();
      const created = await deps.run(deps.commands.createProject, {
        environmentId,
        input: {
          projectId,
          title: inferProjectTitleFromPath(workspaceRoot),
          workspaceRoot,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        },
      });
      if (created._tag !== "Success") return { ok: false, error: failureMessage(created) };
      await deps.waitForProject(environmentId, projectId, 10_000);
      project = deps.projects().find((candidate) => candidate.environmentId === environmentId && candidate.id === projectId);
      if (project === undefined) return { ok: false, error: "T3 Code could not add the project." };
    } else if (project.archivedAt != null) {
      // Opening an archived project's folder again brings the project back.
      const unarchived = await deps.run(deps.commands.updateProject, {
        environmentId,
        input: { projectId: project.id, archived: false },
      });
      if (unarchived._tag === "Failure") report("Failed to unarchive project", unarchived);
    }
    deps.openDraft(project);
    return { ok: true, projectId: project.id };
  };

  return {
    scratchEnvironmentId,
    startScratchThread,
    loadCloneSources,
    lookupCloneRepository,
    startProjectClone,
    openClonedProject,
    cancelProjectClone: cloneCommand(() => deps.commands.cancelClone, "Failed to cancel clone"),
    retryProjectClone: cloneCommand(() => deps.commands.retryClone, "Failed to retry clone"),
    removeClonedProject,
    openLocalWorkspace,
    loadPublishTargets,
    publishNewRepository,
  };
}

export type ProjectActionsController = ReturnType<typeof createProjectActions>;
