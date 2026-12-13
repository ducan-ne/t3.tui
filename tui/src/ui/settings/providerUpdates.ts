/**
 * Provider updates (web ProviderUpdatesAction.tsx, and the restart notice and version advisory of
 * ProviderInstanceCard.tsx with ProviderSettingsPanel.tsx's runProviderUpdate).
 */
import type { ProviderInstanceListRow } from "../../state/providerSettings.ts";
import {
  describeProviderUpdateMachines,
  isProviderSettingsUpdateCandidate,
  isProviderUpdateActive,
  providerUpdateMachines,
  updatingKey,
} from "../../state/providerUpdates.ts";
import {
  getProviderReinstallCommand,
  getProviderRestartNotice,
  getProviderVersionAdvisoryPresentation,
  getProviderVersionLabel,
} from "../../state/providerStatus.ts";
import type { SettingRow } from "./catalog.ts";
import { info, row, type InstancePresentation, type PageContext } from "./providerPage.ts";

/** The page header's update actions, beside Refresh. */
export function providerUpdatesRows(context: PageContext): SettingRow[] {
  const { actions, state } = context;
  const view = state.providerUpdates;
  const environments = state.environments ?? [];
  const machines = providerUpdateMachines(
    environments.map((environment) => ({
      environmentId: environment.environmentId as never,
      label: environment.label ?? environment.environmentId,
      connected: environment.phase === "connected",
      manageable: environment.providersManageAllowed === true,
      providers: environment.serverConfig?.providers ?? [],
    })),
  );
  const checking = view?.checking === true;
  const updatingAll = view?.updatingAll === true;
  const canCheck = environments.some((environment) => environment.phase === "connected" && environment.providersManageAllowed === true);
  const rows: SettingRow[] = [
    row({
      id: "providers:action:check-updates",
      dense: true,
      label: "Check for provider updates",
      valueText: checking ? "Checking…" : "Check",
      description:
        "Refreshes the model catalogs on every connected machine you can manage, which also looks up the latest provider versions.",
      searchTerms: ["check for updates provider versions latest refresh model catalogs"],
      ...(checking || !canCheck ? { readOnly: true } : { run: () => void actions.providerUpdates?.check() }),
    }),
  ];
  // Web shows Update all only while a machine has something to update, or while it runs.
  if (machines.length > 0 || updatingAll) {
    rows.push(
      row({
        id: "providers:action:update-all",
        label: "Update all",
        valueText: updatingAll ? "Updating…" : "Update",
        description: describeProviderUpdateMachines(machines).replaceAll("\n", " · "),
        searchTerms: ["update all providers install latest versions"],
        ...(updatingAll ? { readOnly: true } : { run: () => void actions.providerUpdates?.runUpdateAll() }),
      }),
    );
  }
  return rows;
}

/** An instance's restart notice and version advisory, with web's Update now / Reinstall / Install actions. */
export function instanceAdvisoryRows(
  context: PageContext,
  listRow: ProviderInstanceListRow,
  presentation: InstancePresentation,
): SettingRow[] {
  const { live, enabled, displayName } = presentation;
  const instanceId = listRow.instanceId;
  const rows: SettingRow[] = [];
  const updateView = context.state.providerUpdates;
  const isUpdating =
    updateView?.updating.includes(updatingKey(context.environmentId, instanceId)) === true ||
    (live !== undefined && isProviderUpdateActive(live));
  const updateState = live?.updateState;
  const restartNotice = enabled && !isUpdating && live !== undefined ? getProviderRestartNotice(live) : null;
  if (restartNotice !== null) rows.push(info(`restart:${instanceId}`, "Restart needed", { description: restartNotice }));
  const updateAdvisory = getProviderVersionAdvisoryPresentation(live?.versionAdvisory, live?.compatibilityAdvisory, enabled);
  const reinstallCommand = enabled && updateAdvisory === null ? getProviderReinstallCommand(live) : null;
  const isReinstall = reinstallCommand !== null;
  const advisory =
    updateAdvisory ??
    (isReinstall
      ? {
          title: "Reinstall needed",
          detail: "This installation is missing files it needs to start. Reinstall it to fix it.",
          updateCommand: reinstallCommand,
          emphasis: "strong" as const,
          targetVersion: null,
        }
      : null);
  // Web's advisory is inert in a read-only session: it can neither run the update nor open its details.
  if (advisory === null || context.readOnly) return rows;
  rows.push(info(`advisory:${instanceId}`, advisory.title, { description: advisory.detail }));

  const progress = isUpdating
    ? ((updateState?.status === "queued" || updateState?.status === "running" ? updateState.message : null) ?? "Starting update")
    : null;
  const problem =
    !isUpdating && (updateState?.status === "failed" || updateState?.status === "unchanged") ? updateState.message : null;
  const updateCandidate =
    live !== undefined && (isProviderSettingsUpdateCandidate(live) || getProviderReinstallCommand(live) !== null) ? live : undefined;
  const recommendedVersion = live?.compatibilityAdvisory?.recommendedVersion;
  const canInstallRecommended =
    live !== undefined &&
    Boolean(live.compatibilityAdvisory?.message) &&
    Boolean(recommendedVersion) &&
    live.versionAdvisory?.canInstallVersion === true;
  // Web runs the recommended version when the advisory names one, and the plain update otherwise.
  const runVersionAction =
    advisory.targetVersion
      ? canInstallRecommended
        ? () => void context.actions.providerUpdates?.runProviderUpdate(context.environmentId, live!, recommendedVersion ?? undefined)
        : undefined
      : updateCandidate !== undefined
        ? () => {
            if (!isUpdating) void context.actions.providerUpdates?.runProviderUpdate(context.environmentId, updateCandidate);
          }
        : undefined;
  if (runVersionAction !== undefined) {
    const label = isUpdating
      ? "Updating"
      : advisory.targetVersion
        ? `Install ${getProviderVersionLabel(advisory.targetVersion) ?? advisory.targetVersion}`
        : isReinstall
          ? "Reinstall"
          : "Update now";
    rows.push(
      row({
        id: `providers:action:update-now:${instanceId}`,
        label,
        valueText: isUpdating ? "Updating…" : "Run",
        ...((progress ?? problem) === null ? {} : { description: (progress ?? problem)! }),
        searchTerms: ["update now reinstall install recommended version", displayName],
        ...(isUpdating ? { readOnly: true } : { run: runVersionAction }),
      }),
    );
  }
  if (advisory.updateCommand) {
    const command = advisory.updateCommand;
    rows.push(
      row({
        id: `providers:action:copy-update-command:${instanceId}`,
        label: "Copy update command",
        valueText: "Copy",
        description: `Or update manually using: ${command}`,
        searchTerms: ["copy update command manual", displayName],
        run: () => context.actions.providerUpdates?.copyUpdateCommand(command, displayName),
      }),
    );
  }
  return rows;
}
