/**
 * The settings scope picker (web `SettingsScopeSentence`) and the page notice web's
 * `SettingsScopeBoundary` shows in place of a page whose selection cannot be edited.
 */
import type { EnvironmentId } from "../../t3-bridge/index.ts";
import {
  environmentAxisValue,
  projectScopeMenuGroups,
  selectCheckoutAxis,
  selectEnvironmentAxis,
  selectProjectAxis,
  settingsScopeCheckoutChoices,
  settingsScopeCheckoutLabel,
  settingsScopeEnvironmentLabel,
  settingsScopeProjectLocation,
  type SettingsScopeSearch,
} from "../../state/scopedSettings.ts";
import { settingsScopeContextOf } from "../../state/settingsScopeContext.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow, SettingsCategoryValue } from "./catalog.ts";
import { settingsScopeModeOf } from "./shared.ts";

export function isSettingsScopeRow(row: Pick<SettingRow, "id">): boolean {
  return row.id.includes(":scope:");
}

/** Cycles through `values`; a selection no longer offered starts from either end. */
function step<T>(values: readonly T[], current: T, direction: 1 | -1): T | undefined {
  const index = values.indexOf(current);
  if (index < 0) return direction === 1 ? values[0] : values[values.length - 1];
  return values[(index + direction + values.length) % values.length];
}

/** Project, environment and checkout axes for every page that is not saved on this device only. */
export function settingsScopeRows(
  state: TuiAppState,
  actions: TuiAppActions,
  category: SettingsCategoryValue,
): SettingRow[] {
  const mode = settingsScopeModeOf(category);
  if (mode === "deviceOnly") return [];
  const { search, scope, groups, availableEnvironments: environments } = settingsScopeContextOf(state, mode);
  const select = (next: SettingsScopeSearch) => actions.selectSettingsScope?.(next);
  const singleEnvironment = mode === "singleEnvironment";

  const group = groups.find((candidate) => candidate.projectKey === search.project);
  const projectGroups = projectScopeMenuGroups(groups, search);
  const projectLabel = group?.displayName ?? (search.project ? "Unavailable project" : "All projects");
  const projectValues: readonly (string | null)[] = [null, ...projectGroups.map((candidate) => candidate.projectKey)];

  const environmentValue = environmentAxisValue(search, scope);
  const selectedEnvironment = environments.find((environment) => environment.environmentId === environmentValue);
  const memberEnvironmentIds = group ? new Set(group.memberProjects.map((member) => member.environmentId)) : null;
  const environmentOptions = memberEnvironmentIds
    ? environments.filter((environment) => memberEnvironmentIds.has(environment.environmentId))
    : environments;
  const environmentLabel = selectedEnvironment
    ? settingsScopeEnvironmentLabel(selectedEnvironment, environments)
    : environmentValue !== null
      ? "Unavailable environment"
      : singleEnvironment
        ? "No environments"
        : "All environments";
  const environmentValues: readonly (EnvironmentId | null)[] = [
    ...(singleEnvironment ? [] : [null]),
    ...environmentOptions.map((environment) => environment.environmentId),
  ];

  const checkouts = group ? settingsScopeCheckoutChoices(group, search) : [];
  const selectedCheckout = checkouts.find((member) => member.physicalProjectKey === search.checkout);
  const checkoutLabel = selectedCheckout
    ? settingsScopeCheckoutLabel(selectedCheckout, checkouts)
    : search.checkout
      ? "Unavailable checkout"
      : "All checkouts";
  const checkoutValues: readonly (string | null)[] = [null, ...checkouts.map((member) => member.physicalProjectKey)];

  const onEnvironment = Boolean(search.machine) || scope.kind === "checkout";
  const sentence = [
    `Applying settings for ${projectLabel}`,
    `${onEnvironment ? "on" : "across"} ${environmentLabel}`,
    ...(checkouts.length > 0 ? [`in ${checkoutLabel}`] : []),
  ].join(" ");
  const offline = (environmentId: string) =>
    environments.find((environment) => environment.environmentId === environmentId)?.connection.phase !== "connected";

  const rows: SettingRow[] = [
    { id: `${category}:scope:sentence`, category, kind: "section", label: "Scope", description: sentence },
    {
      id: `${category}:scope:project`,
      category,
      kind: "choice",
      dense: true,
      label: "Project",
      valueText: projectLabel,
      choiceLabels: [
        "All projects",
        ...projectGroups.map((candidate) => {
          const location = settingsScopeProjectLocation(candidate, projectGroups, environments);
          return location ? `${candidate.displayName} (${location})` : candidate.displayName;
        }),
      ],
      run(direction = 1) {
        const next = step(projectValues, search.project ?? null, direction);
        if (next !== undefined) select(selectProjectAxis(search, next));
      },
    },
    {
      id: `${category}:scope:environment`,
      category,
      kind: "choice",
      dense: true,
      label: "Environment",
      valueText: selectedEnvironment && offline(selectedEnvironment.environmentId) ? `${environmentLabel} (offline)` : environmentLabel,
      choiceLabels: environmentValues.map((value) => {
        const environment = environments.find((candidate) => candidate.environmentId === value);
        if (!environment) return "All environments";
        const label = settingsScopeEnvironmentLabel(environment, environments);
        return offline(environment.environmentId) ? `${label} (offline)` : label;
      }),
      run(direction = 1) {
        if (environmentValues.length === 0) return;
        const next = step(environmentValues, environmentValue as EnvironmentId | null, direction);
        if (next !== undefined) select(selectEnvironmentAxis(search, next));
      },
    },
  ];
  if (checkouts.length > 0) {
    rows.push({
      id: `${category}:scope:checkout`,
      category,
      kind: "choice",
      dense: true,
      label: "Checkout",
      valueText: checkoutLabel,
      choiceLabels: ["All checkouts", ...checkouts.map((member) => settingsScopeCheckoutLabel(member, checkouts))],
      run(direction = 1) {
        const next = step(checkoutValues, search.checkout ?? null, direction);
        if (next === undefined) return;
        select(selectCheckoutAxis(search, checkouts.find((member) => member.physicalProjectKey === next) ?? null));
      },
    });
  }
  return rows;
}

/**
 * Why a page's settings cannot be shown for the selected scope, as web's `SettingsScopeBoundary`
 * replaces the page. Projects lists every machine's projects itself.
 */
export function settingsScopeBoundaryNotice(state: TuiAppState, category: SettingsCategoryValue): string | null {
  const mode = settingsScopeModeOf(category);
  if (mode === "deviceOnly" || category === "projects") return null;
  const { scope, connectedEnvironments, configPending } = settingsScopeContextOf(state, mode);
  if (scope.kind === "unavailable") return scope.message;
  if (scope.kind === "environment" && configPending) return "Loading…";
  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return `Reconnect ${scope.label} to change its settings.`;
  }
  return null;
}
