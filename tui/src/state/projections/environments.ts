import type { ServerConfig } from "../../t3-bridge/index.ts";
import type { ConnectionPhase, TuiEnvironmentSummary } from "../../ui/types.ts";

export interface EnvironmentSummaryInput {
  readonly environmentId: string;
  readonly label?: string;
  readonly phase: ConnectionPhase;
  readonly serverConfig?: ServerConfig | null;
  readonly errorMessage?: string;
  readonly settingsWriteAllowed?: boolean;
  readonly providersManageAllowed?: boolean;
  readonly providerOperateAccess?: "granted" | "denied" | "pending";
  readonly orchestrationReadAllowed?: boolean;
  readonly orchestrationOperateAllowed?: boolean;
  readonly pinned?: boolean;
}

export function projectEnvironmentSummaries(
  environments: readonly EnvironmentSummaryInput[],
): readonly TuiEnvironmentSummary[] {
  return environments.map((environment) => ({
    environmentId: environment.environmentId,
    ...(environment.label === undefined
      ? environment.serverConfig == null
        ? {}
        : { label: environment.serverConfig.environment.label }
      : { label: environment.label }),
    phase: environment.phase,
    ...(environment.serverConfig === undefined ? {} : { serverConfig: environment.serverConfig }),
    ...(environment.errorMessage === undefined ? {} : { errorMessage: environment.errorMessage }),
    ...(environment.settingsWriteAllowed === undefined ? {} : { settingsWriteAllowed: environment.settingsWriteAllowed }),
    ...(environment.providersManageAllowed === undefined ? {} : { providersManageAllowed: environment.providersManageAllowed }),
    ...(environment.providerOperateAccess === undefined ? {} : { providerOperateAccess: environment.providerOperateAccess }),
    ...(environment.orchestrationReadAllowed === undefined ? {} : { orchestrationReadAllowed: environment.orchestrationReadAllowed }),
    ...(environment.orchestrationOperateAllowed === undefined ? {} : { orchestrationOperateAllowed: environment.orchestrationOperateAllowed }),
    ...(environment.pinned === true ? { pinned: true } : {}),
  }));
}
