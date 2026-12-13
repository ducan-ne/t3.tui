/**
 * Provider updates as web runs them: which instances can be updated (ProviderUpdateLaunchNotification.logic.ts),
 * "Check for updates" and "Update all" (ProviderUpdatesAction.tsx), one instance's Update now / Reinstall /
 * Install recommended (ProviderSettingsPanel.tsx's `runProviderUpdate`) and the sidebar pill that announces
 * updates (SidebarProviderUpdatePill.tsx). Web's UI-only parts (the pill's exit animation) are not ported.
 */
import * as Cause from "effect/Cause";

import {
  AuthProvidersManageScope,
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  T3State,
  type AuthSessionState,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUpdateInput,
} from "../t3-bridge/index.ts";
import type { AsyncResult } from "effect/reactivity";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import { getProviderRestartNotice } from "./providerStatus.ts";
import { latestProviderCheckedAt } from "./providerSettings.ts";
import { sessionHasScope, type SettingsNotice } from "./settingsWrites.ts";

export type ProviderUpdateCandidate = ServerProvider & {
  readonly versionAdvisory: NonNullable<ServerProvider["versionAdvisory"]> & {
    readonly status: "behind_latest";
    readonly latestVersion: string;
  };
};

export type ProviderSettingsUpdateCandidate = ServerProvider & {
  readonly versionAdvisory: NonNullable<ServerProvider["versionAdvisory"]> & { readonly canUpdate: true };
};

export type ProviderUpdateSidebarPillTone = "loading" | "warning" | "error" | "success";

export interface ProviderUpdateSidebarPillView {
  readonly key: string;
  readonly tone: ProviderUpdateSidebarPillTone;
  readonly title: string;
  readonly description: string;
  readonly dismissible?: boolean;
  readonly dismissAfterVisibleMs?: number;
  readonly dismissKeys?: ReadonlyArray<string>;
}

interface ProviderUpdateSidebarPillOptions {
  readonly visibleAfterIso?: string;
  readonly dismissedKeys?: ReadonlySet<string>;
}

const PROVIDER_UPDATE_SUCCESS_VISIBLE_MS = 3_000;

const providerName = (driver: ProviderDriverKind): string => PROVIDER_DISPLAY_NAMES[driver] ?? driver;

function formatVersion(value: string): string {
  return value.startsWith("v") ? value : `v${value}`;
}

function chooseRepresentativeProvider(current: ServerProvider | undefined, candidate: ServerProvider): ServerProvider {
  if (!current) return candidate;
  const defaultInstanceId = defaultInstanceIdForDriver(candidate.driver);
  if (candidate.instanceId === defaultInstanceId) return candidate;
  if (current.instanceId === defaultInstanceId) return current;
  return candidate.checkedAt.localeCompare(current.checkedAt) >= 0 ? candidate : current;
}

function dedupeProvidersByDriver<T extends ServerProvider>(providers: ReadonlyArray<T>): T[] {
  const latestProviderByDriver = new Map<ProviderDriverKind, T>();
  for (const provider of providers) {
    latestProviderByDriver.set(
      provider.driver,
      chooseRepresentativeProvider(latestProviderByDriver.get(provider.driver), provider) as T,
    );
  }
  return [...latestProviderByDriver.values()];
}

function getProviderUpdatedTitle(provider: Pick<ServerProvider, "driver" | "version" | "installedVersion">): string {
  const version = provider.installedVersion ?? provider.version;
  return version
    ? `${providerName(provider.driver)} updated: ${formatVersion(version)}`
    : `${providerName(provider.driver)} updated`;
}

function getProviderUpdatedDescription(providerCount: number): string {
  return providerCount === 1
    ? "New sessions will use the updated provider."
    : "New sessions will use the updated providers.";
}

function getProviderFailedUpdateTitle(provider: Pick<ServerProvider, "driver" | "versionAdvisory">): string {
  const attemptedVersion = provider.versionAdvisory?.latestVersion;
  return attemptedVersion
    ? `${providerName(provider.driver)} ${formatVersion(attemptedVersion)} update failed`
    : `${providerName(provider.driver)} update failed`;
}

export function isProviderUpdateCandidate(provider: ServerProvider): provider is ProviderUpdateCandidate {
  return (
    provider.enabled &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "broken" &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "unsupported" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.latestVersion !== null
  );
}

export function isProviderUpdateActive(provider: Pick<ServerProvider, "updateState">): boolean {
  return provider.updateState?.status === "queued" || provider.updateState?.status === "running";
}

export function collectProviderUpdateCandidates(providers: ReadonlyArray<ServerProvider>): ProviderUpdateCandidate[] {
  return dedupeProvidersByDriver(providers.filter(isProviderUpdateCandidate));
}

export function isProviderSettingsUpdateCandidate(provider: ServerProvider): provider is ProviderSettingsUpdateCandidate {
  return (
    provider.enabled &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "broken" &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "unsupported" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.canUpdate === true
  );
}

function hasOneClickUpdateProviderCandidate(candidate: ProviderUpdateCandidate, providers: ReadonlyArray<ServerProvider>): boolean {
  if (candidate.versionAdvisory.canUpdate !== true) return false;
  const driverProviders = providers.filter((provider) => provider.driver === candidate.driver);
  if (driverProviders.length === 0) return false;
  // A null command is an installer T3 Code runs itself, such as a managed runtime.
  const updateCommands = new Set<string | null>();
  for (const provider of driverProviders) {
    if (!isProviderUpdateCandidate(provider)) continue;
    const advisory = provider.versionAdvisory;
    if (!advisory || advisory.canUpdate !== true) return false;
    updateCommands.add(advisory.updateCommand);
  }
  return updateCommands.size === 1;
}

export function canOneClickUpdateProviderCandidate(candidate: ProviderUpdateCandidate, providers: ReadonlyArray<ServerProvider>): boolean {
  return !isProviderUpdateActive(candidate) && hasOneClickUpdateProviderCandidate(candidate, providers);
}

function formatProviderList(providers: ReadonlyArray<Pick<ServerProvider, "driver">>): string {
  const names = providers.map((provider) => providerName(provider.driver));
  if (names.length <= 1) return names.join("");
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

export interface ProviderUpdateRun {
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly result: ProviderCommandResult<{ readonly providers: ReadonlyArray<ServerProvider> }>;
}

const isInterrupted = (result: { readonly _tag: string; readonly cause?: Cause.Cause<unknown> }): boolean =>
  result._tag === "Failure" && result.cause !== undefined && Cause.hasInterruptsOnly(result.cause);

export function getProviderUpdateRunOutcome(
  run: ProviderUpdateRun,
): { readonly status: "interrupted" } | { readonly status: "updated"; readonly message: string | null } | { readonly status: "failed"; readonly line: string } {
  if (isInterrupted(run.result)) return { status: "interrupted" };
  const label = `${run.machineLabel} · ${providerName(run.driver)}`;
  if (run.result._tag === "Failure") {
    const error = T3State.RuntimeState.squashAtomCommandFailure(run.result);
    return { status: "failed", line: `${label}: ${T3State.ClientErrors.thrownErrorMessage(error) ?? "Provider update failed."}` };
  }
  const provider = run.result.value.providers.find((candidate) => candidate.instanceId === run.instanceId);
  const updateState = provider?.updateState;
  const restartNotice = provider ? getProviderRestartNotice(provider) : null;
  return updateState?.status === "succeeded"
    ? { status: "updated", message: restartNotice ? `${label}: ${restartNotice}` : null }
    : { status: "failed", line: `${label}: ${updateState?.message ?? "Provider update did not finish."}` };
}

export function getProviderUpdateRunToastView(
  runs: ReadonlyArray<ProviderUpdateRun>,
): { readonly type: "success" | "error"; readonly title: string; readonly description: string } | null {
  const settled = runs.map((run) => getProviderUpdateRunOutcome(run)).filter((outcome) => outcome.status !== "interrupted");
  if (settled.length === 0) return null;
  const failureLines = settled.flatMap((outcome) => (outcome.status === "failed" ? [outcome.line] : []));
  const successMessages = [
    ...new Set(settled.flatMap((outcome) => (outcome.status === "updated" && outcome.message ? [outcome.message] : []))),
  ];
  if (failureLines.length === 0) {
    return {
      type: "success",
      title: settled.length === 1 ? "Provider updated" : `${settled.length} providers updated`,
      description: successMessages.join("\n") || getProviderUpdatedDescription(settled.length),
    };
  }
  return {
    type: "error",
    title:
      failureLines.length < settled.length
        ? `${failureLines.length} of ${settled.length} provider updates failed`
        : settled.length === 1
          ? "Provider update failed"
          : "Provider updates failed",
    description: [...failureLines, ...successMessages].join("\n"),
  };
}

function getUpdateFinishedAt(provider: ServerProvider): string | null {
  return provider.updateState?.finishedAt ?? null;
}

function isRecentTerminalProvider(provider: ServerProvider, visibleAfterIso: string | undefined): boolean {
  const status = provider.updateState?.status;
  if (status !== "failed" && status !== "unchanged" && status !== "succeeded") return false;
  if (visibleAfterIso === undefined) return true;
  const finishedAt = getUpdateFinishedAt(provider);
  return finishedAt !== null && finishedAt >= visibleAfterIso;
}

function latestFinishedAtForProviders(providers: ReadonlyArray<ServerProvider>): string | null {
  return providers.reduce<string | null>((latest, provider) => {
    const finishedAt = getUpdateFinishedAt(provider);
    if (finishedAt === null) return latest;
    return latest === null || finishedAt > latest ? finishedAt : latest;
  }, null);
}

function terminalUpdateKey(provider: ServerProvider): string {
  return `${provider.updateState?.status}:${provider.driver}:${provider.updateState?.finishedAt ?? "pending"}:${provider.updateState?.message ?? ""}`;
}

function terminalPillIdentity(providers: ReadonlyArray<ServerProvider>) {
  const dismissKeys = providers.map(terminalUpdateKey).toSorted();
  return { key: dismissKeys.join("|"), dismissKeys };
}

/** Use each driver's latest finished instance so an older default-instance result cannot hide it. */
function latestTerminalProvidersByDriver(providers: ReadonlyArray<ServerProvider>) {
  const latestProviderByDriver = new Map<ProviderDriverKind, ServerProvider>();
  for (const provider of providers) {
    const current = latestProviderByDriver.get(provider.driver);
    if (!current || (getUpdateFinishedAt(provider) ?? "") >= (getUpdateFinishedAt(current) ?? "")) {
      latestProviderByDriver.set(provider.driver, provider);
    }
  }
  return [...latestProviderByDriver.values()];
}

function getFailedProviderUpdateDescription(providers: ReadonlyArray<ServerProvider>): string {
  if (providers.length === 1) {
    const provider = providers[0]!;
    if (provider.updateState?.message) return provider.updateState.message;
  }
  return `${formatProviderList(providers)} failed to update. Check provider settings for details.`;
}

export function getProviderUpdateSidebarPillView(
  providers: ReadonlyArray<ServerProvider>,
  options?: ProviderUpdateSidebarPillOptions,
): ProviderUpdateSidebarPillView | null {
  // Filter active instances before deduplicating drivers because update state is per instance.
  const activeProviders = dedupeProvidersByDriver(providers.filter(isProviderUpdateActive));
  if (activeProviders.length > 0) {
    const activeProvider = activeProviders[0]!;
    return {
      key: `loading:${activeProviders
        .map((provider) => `${provider.driver}:${provider.updateState?.status ?? "idle"}`)
        .toSorted()
        .join("|")}`,
      tone: "loading",
      title:
        activeProviders.length === 1
          ? `Updating ${providerName(activeProvider.driver)}`
          : `Updating ${activeProviders.length} providers`,
      description:
        activeProviders.length === 1
          ? `${formatProviderList(activeProviders)} update in progress.`
          : `${formatProviderList(activeProviders)} updates are in progress.`,
    };
  }

  const recentTerminalProviders = latestTerminalProvidersByDriver(
    providers.filter((provider) => isRecentTerminalProvider(provider, options?.visibleAfterIso)),
  ).filter((provider) => !options?.dismissedKeys?.has(terminalUpdateKey(provider)));
  const terminalCandidates: ProviderUpdateSidebarPillView[] = [];

  const failedProviders = recentTerminalProviders.filter((provider) => provider.updateState?.status === "failed");
  if (failedProviders.length > 0) {
    terminalCandidates.push({
      ...terminalPillIdentity(failedProviders),
      tone: "error",
      title:
        failedProviders.length === 1
          ? getProviderFailedUpdateTitle(failedProviders[0]!)
          : `${failedProviders.length} provider updates failed`,
      description: getFailedProviderUpdateDescription(failedProviders),
      dismissible: true,
    });
  }

  const unchangedProviders = recentTerminalProviders.filter((provider) => provider.updateState?.status === "unchanged");
  if (unchangedProviders.length > 0) {
    terminalCandidates.push({
      ...terminalPillIdentity(unchangedProviders),
      tone: "warning",
      title:
        unchangedProviders.length === 1
          ? `${providerName(unchangedProviders[0]!.driver)} still needs an update`
          : `${unchangedProviders.length} providers still need updates`,
      description:
        unchangedProviders.length === 1
          ? `${formatProviderList(unchangedProviders)} still appears outdated. Review provider settings for details.`
          : `${formatProviderList(unchangedProviders)} still appear outdated. Review provider settings for details.`,
      dismissible: true,
    });
  }

  const succeededProviders = recentTerminalProviders.filter((provider) => provider.updateState?.status === "succeeded");
  if (succeededProviders.length > 0) {
    terminalCandidates.push({
      ...terminalPillIdentity(succeededProviders),
      tone: "success",
      title:
        succeededProviders.length === 1
          ? getProviderUpdatedTitle(succeededProviders[0]!)
          : `${succeededProviders.length} providers updated`,
      description:
        [...new Set(succeededProviders.map(getProviderRestartNotice).filter(Boolean))].join("\n") ||
        getProviderUpdatedDescription(succeededProviders.length),
      dismissAfterVisibleMs: PROVIDER_UPDATE_SUCCESS_VISIBLE_MS,
    });
  }

  const providersOf = (tone: ProviderUpdateSidebarPillTone) =>
    tone === "error" ? failedProviders : tone === "warning" ? unchangedProviders : succeededProviders;
  return (
    terminalCandidates
      .toSorted((left, right) =>
        (latestFinishedAtForProviders(providersOf(right.tone)) ?? "").localeCompare(
          latestFinishedAtForProviders(providersOf(left.tone)) ?? "",
        ),
      )
      .at(0) ?? null
  );
}

// ── Running updates ──────────────────────────────────────────────────────────

/** What the Providers page and the sidebar show of this module's work. */
export interface ProviderUpdatesView {
  /** "Check for updates" is refreshing model catalogs. */
  readonly checking: boolean;
  /** "Update all" is running. */
  readonly updatingAll: boolean;
  /** Instances whose update command is being sent: `updatingKey(environmentId, instanceId)`. */
  readonly updating: readonly string[];
  /** The sidebar pill, or none. */
  readonly pill: ProviderUpdateSidebarPillView | null;
}

export const updatingKey = (environmentId: string, instanceId: string): string => `${environmentId}\u0000${instanceId}`;

export interface ProviderUpdateEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
}

export interface ProviderUpdateMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly candidates: readonly ProviderUpdateCandidate[];
}

/** Web's `useProviderUpdates().machines`: connected, manageable machines with one-click updatable providers. */
export function providerUpdateMachines(
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connected: boolean;
    readonly manageable: boolean;
    readonly providers: readonly ServerProvider[];
  }>,
): ProviderUpdateMachine[] {
  return environments.flatMap(({ environmentId, label, connected, manageable, providers }) => {
    if (!connected || !manageable) return [];
    const candidates = collectProviderUpdateCandidates(providers).filter((candidate) =>
      canOneClickUpdateProviderCandidate(candidate, providers),
    );
    return candidates.length > 0 ? [{ environmentId, label, candidates }] : [];
  });
}

/** The tooltip web puts on Update all: each machine and the providers it would update. */
export function describeProviderUpdateMachines(machines: readonly ProviderUpdateMachine[]): string {
  return machines
    .map((machine) => `${machine.label}: ${machine.candidates.map((candidate) => providerName(candidate.driver)).join(", ")}`)
    .join("\n");
}

export interface ProviderUpdatesDependencies {
  /** `server.updateProvider`. */
  readonly updateProvider: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: ServerProviderUpdateInput;
  }) => Promise<ProviderCommandResult<{ readonly providers: ReadonlyArray<ServerProvider> }>>;
  /** `server.refreshProviders`. */
  readonly refreshProviders: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly refreshModels: true };
  }) => Promise<ProviderCommandResult<unknown>>;
  readonly environments: () => readonly ProviderUpdateEnvironment[];
  readonly readProviders: (environmentId: EnvironmentId) => readonly ServerProvider[];
  /** The sidebar pill follows these: web's `primaryServerProvidersAtom`. */
  readonly primaryProviders: () => readonly ServerProvider[];
  readonly readSessionState: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<AuthSessionState, unknown>;
  readonly notify: (notice: SettingsNotice) => void;
  readonly copy: (text: string, label: string) => void;
  readonly publish: (view: ProviderUpdatesView) => void;
  /** Runs `run` once after `ms`; the returned function cancels it. */
  readonly schedule: (run: () => void, ms: number) => () => void;
}

function errorDescription(cause: Cause.Cause<unknown>, fallback: string): string {
  const error = T3State.RuntimeState.squashAtomCommandFailure({ cause });
  return error instanceof Error ? (T3State.ClientErrors.errorDisplayMessage(error) ?? error.message) : fallback;
}

export function createProviderUpdates(deps: ProviderUpdatesDependencies) {
  const hasManage = (environmentId: EnvironmentId) =>
    sessionHasScope(deps.readSessionState(environmentId), AuthProvidersManageScope);

  let checking: Promise<void> | null = null;
  let updatingAll = false;
  const updating = new Set<string>();
  let pill: ProviderUpdateSidebarPillView | null = null;
  let visibleAfterIso: string | undefined;
  const dismissedKeys = new Set<string>();
  let cancelAutoDismiss: (() => void) | null = null;
  let autoDismissKey: string | null = null;

  const publish = () =>
    deps.publish({ checking: checking !== null, updatingAll, updating: [...updating], pill });

  function machines(): ProviderUpdateMachine[] {
    return providerUpdateMachines(
      deps.environments().map((environment) => ({
        ...environment,
        manageable: hasManage(environment.environmentId),
        providers: deps.readProviders(environment.environmentId),
      })),
    );
  }

  /** Web's `useCheckProviderUpdates`: `refreshModels` drops the server's cached latest versions. */
  function check({ quiet = false }: { readonly quiet?: boolean } = {}): Promise<void> {
    // A repeat run must not start a second model rediscovery while one is running.
    if (checking !== null) return checking;
    const run = (async () => {
      const failures = await Promise.all(
        deps
          .environments()
          .filter(({ environmentId, connected }) => connected && hasManage(environmentId))
          .map(async ({ environmentId, label }) => {
            const result = await deps.refreshProviders({ environmentId, input: { refreshModels: true } });
            if (result._tag !== "Failure" || result.interrupted === true) return [];
            const error = T3State.RuntimeState.squashAtomCommandFailure(result);
            return [`${label}: ${T3State.ClientErrors.thrownErrorMessage(error) ?? "Refresh failed."}`];
          }),
      );
      const lines = failures.flat();
      if (quiet || lines.length === 0) return;
      deps.notify({ level: "error", title: "Could not check provider updates", description: lines.join("\n") });
    })().finally(() => {
      checking = null;
      publish();
    });
    checking = run;
    publish();
    return run;
  }

  /** Web's `useProviderUpdates().updateAll`. */
  async function updateAll({ quiet = false }: { readonly quiet?: boolean } = {}): Promise<readonly ProviderUpdateRun[]> {
    const runs = await Promise.all(
      machines().flatMap(({ environmentId, label, candidates }) =>
        candidates.map(
          async (candidate): Promise<ProviderUpdateRun> => ({
            environmentId,
            machineLabel: label,
            driver: candidate.driver,
            instanceId: candidate.instanceId,
            result: await deps.updateProvider({
              environmentId,
              input: { provider: candidate.driver, instanceId: candidate.instanceId },
            }),
          }),
        ),
      ),
    );
    const view = quiet ? null : getProviderUpdateRunToastView(runs);
    if (view) deps.notify({ level: view.type, title: view.title, description: view.description });
    return runs;
  }

  /** The header's Update all button: one run at a time. */
  async function runUpdateAll(): Promise<void> {
    if (updatingAll) return;
    updatingAll = true;
    publish();
    try {
      await updateAll();
    } finally {
      updatingAll = false;
      publish();
    }
  }

  /** Web's `runProviderUpdate`: needs providers:manage, and one run per instance at a time. */
  async function runProviderUpdate(
    environmentId: EnvironmentId,
    candidate: Pick<ServerProvider, "driver" | "instanceId">,
    targetVersion?: string,
  ): Promise<void> {
    if (!hasManage(environmentId)) return;
    const key = updatingKey(environmentId, candidate.instanceId);
    if (updating.has(key)) return;
    updating.add(key);
    publish();
    const result = await deps.updateProvider({
      environmentId,
      input: {
        provider: candidate.driver,
        instanceId: candidate.instanceId,
        ...(targetVersion ? { targetVersion } : {}),
      },
    });
    if (result._tag === "Failure" && result.interrupted !== true) {
      deps.notify({
        level: "error",
        title: `Could not update ${providerName(candidate.driver)}`,
        description: errorDescription(result.cause, "The provider update command could not be started."),
      });
    }
    updating.delete(key);
    publish();
  }

  /** The version advisory's copy button: the manual update command, with web's confirmation. */
  function copyUpdateCommand(command: string, displayName: string): void {
    deps.copy(command, `${displayName} update command`);
    deps.notify({
      level: "success",
      title: `${displayName} update command copied`,
      description: "Run it in a terminal when you are ready to update.",
    });
  }

  // ── Sidebar pill ───────────────────────────────────────────────────────────

  /** Recomputes the pill from the primary environment's providers; call whenever they may have changed. */
  function syncPill(): void {
    const providers = deps.primaryProviders();
    // Web fixes this on the first render that has providers, so results finished before then stay hidden.
    visibleAfterIso ??= latestProviderCheckedAt(providers) ?? undefined;
    const next = getProviderUpdateSidebarPillView(providers, {
      ...(visibleAfterIso === undefined ? {} : { visibleAfterIso }),
      dismissedKeys,
    });
    if (next?.key !== autoDismissKey) {
      cancelAutoDismiss?.();
      cancelAutoDismiss = null;
      autoDismissKey = next?.key ?? null;
      const { dismissAfterVisibleMs, dismissKeys } = next ?? {};
      if (next !== null && dismissAfterVisibleMs !== undefined) {
        cancelAutoDismiss = deps.schedule(() => {
          for (const dismissed of dismissKeys ?? []) dismissedKeys.add(dismissed);
          syncPill();
        }, dismissAfterVisibleMs);
      }
    }
    if (next?.key === pill?.key && next?.title === pill?.title && next?.description === pill?.description) return;
    pill = next;
    publish();
  }

  /** The pill's ×: hides it until provider status changes. */
  function dismissPill(): void {
    if (pill?.dismissible !== true) return;
    for (const key of pill.dismissKeys ?? []) dismissedKeys.add(key);
    syncPill();
  }

  return {
    machines,
    check,
    runUpdateAll,
    updateAll,
    runProviderUpdate,
    copyUpdateCommand,
    syncPill,
    dismissPill,
    stop: () => cancelAutoDismiss?.(),
  };
}

export type ProviderUpdates = ReturnType<typeof createProviderUpdates>;
