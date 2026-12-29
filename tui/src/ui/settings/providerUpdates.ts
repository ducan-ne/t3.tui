/**
 * Provider updates (web ProviderUpdatesAction.tsx, and the version alert of ProviderInstanceDetail.tsx
 * with ProviderSettingsPanel.tsx's runProviderUpdate).
 */
import { describeProviderUpdateMachines, providerUpdateMachines } from "../../state/providerUpdates.ts";
import { T3Providers } from "../../t3-bridge/index.ts";
import type { SettingRow } from "./catalog.ts";
import { info, row, type OpenProvider, type PageContext } from "./providerPage.ts";
import { isDispatching } from "./providers.ts";

const { ProviderUpdate, ProviderUpdateAll } = T3Providers;

const environmentsOf = (context: PageContext) =>
  (context.state.environments ?? []).map((environment) => ({
    environmentId: environment.environmentId as never,
    label: environment.label ?? environment.environmentId,
    connected: environment.phase === "connected",
    manageable: environment.providersManageAllowed === true,
    providers: environment.serverConfig?.providers ?? [],
  }));

/** Names the machines whose provider versions could not be checked, or null. */
export function uncheckedProvidersNote(context: PageContext): string | null {
  return ProviderUpdateAll.uncheckedProvidersNote(
    environmentsOf(context).flatMap(({ label, connected, manageable, providers }) =>
      connected && manageable ? [{ label, names: ProviderUpdateAll.uncheckedProviderNames(providers) }] : [],
    ),
  );
}

/** The page header's update actions, beside Refresh. */
export function providerUpdatesRows(context: PageContext): SettingRow[] {
  const { actions, state } = context;
  const view = state.providerUpdates;
  const environments = environmentsOf(context);
  const machines = providerUpdateMachines(environments);
  const checking = view?.checking === true;
  const updatingAll = view?.updatingAll === true;
  const canCheck = environments.some((environment) => environment.connected && environment.manageable);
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

/** The open provider's version alert, with Update now / Reinstall / Install or the command to run by hand. */
export function instanceAdvisoryRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { live, enabled, name } = open;
  const instanceId = open.row.instanceId;
  const rows: SettingRow[] = [];
  const version = ProviderUpdate.providerVersionState(live, { enabled, dispatching: isDispatching(context, instanceId) });
  const { advisory, isReinstall, isUpdating, progress, problem, restartNotice, run } = version;
  if (advisory !== null) {
    const canRun = run !== null && !context.readOnly && live !== undefined;
    const description = [advisory.detail, isReinstall ? open.summary.detail : null, problem].filter(Boolean).join(" · ");
    rows.push(info(`advisory:${instanceId}`, advisory.title, description === "" ? {} : { description }));
    if (canRun) {
      rows.push(
        row({
          id: `providers:action:update-now:${instanceId}`,
          label: isUpdating ? "Updating" : run.label,
          valueText: isUpdating ? "Updating…" : "Run",
          ...(progress === null ? {} : { description: progress }),
          searchTerms: ["update now reinstall install recommended version", name],
          ...(isUpdating
            ? { readOnly: true }
            : { run: () => void context.actions.providerUpdates?.runProviderUpdate(context.environmentId, live, run.targetVersion) }),
        }),
      );
    }
    // Shown where T3 Code can't run it, or its own try did not work.
    const command = advisory.updateCommand;
    if (command && (!canRun || problem !== null)) {
      rows.push(
        row({
          id: `providers:action:copy-update-command:${instanceId}`,
          label: "Copy update command",
          valueText: "Copy",
          description: command,
          searchTerms: ["copy update command manual", name],
          run: () => context.actions.providerUpdates?.copyUpdateCommand(command, name),
        }),
      );
    }
  }
  if (restartNotice !== null) rows.push(info(`restart:${instanceId}`, "Restart needed", { description: restartNotice }));
  return rows;
}
