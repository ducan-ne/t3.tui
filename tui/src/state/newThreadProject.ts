/**
 * Where a new thread opens when the user named a project but not a machine (web `lib/newThreadProject.ts`
 * `readNewThreadProject`): the named checkout, unless its machine has no ready provider and another checkout of the
 * project's group is on one that does.
 */
import { AuthOrchestrationOperateScope, T3State, type ClientSettings, type EnvironmentId, type ServerConfig } from "../t3-bridge/index.ts";

type ProjectRow = T3State.ModelsState.EnvironmentProject;

export interface NewThreadProjectSources {
  readonly projects: readonly ProjectRow[];
  readonly settings: ClientSettings;
  readonly connected: (environmentId: EnvironmentId) => boolean;
  readonly hasScope: (environmentId: EnvironmentId, scope: typeof AuthOrchestrationOperateScope) => boolean;
  readonly config: (environmentId: EnvironmentId) => ServerConfig | null | undefined;
}

export function readNewThreadProject<T extends { readonly id: string; readonly environmentId: string }>(
  target: T,
  sources: NewThreadProjectSources,
): T | ProjectRow {
  const project = sources.projects.find((candidate) => candidate.id === target.id && candidate.environmentId === target.environmentId);
  if (project === undefined) return target;
  const resolved = T3State.NewThreadProjectState.resolveNewThreadProject({
    project,
    projects: sources.projects,
    settings: T3State.ProjectGroupingState.selectProjectGroupingSettings(sources.settings),
    hasReadyProvider: ({ environmentId, id }) =>
      T3State.NewThreadProjectState.projectHasReadyProvider(
        sources.connected(environmentId) && sources.hasScope(environmentId, AuthOrchestrationOperateScope),
        sources.config(environmentId) ?? undefined,
        id,
      ),
  });
  return resolved === project ? target : resolved;
}
