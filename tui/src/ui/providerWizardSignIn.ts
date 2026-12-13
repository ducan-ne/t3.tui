/**
 * The Add provider wizard's last step as items (web's ProviderWizardAuthenticationStep.tsx): the Setup
 * section for a provider that can install itself, the authentication section, or the bare Account row.
 * The Setup section's rows are the ones Settings › Providers shows (settings/providerSetup.ts) and the
 * authentication section is the sign-in dialog's body (providerAuthBody.ts); addProviderDialog.ts lays the
 * items out. Which branch draws is decided in state/providerWizardSignIn.ts.
 */
import { providerForAuthentication, type SignInStep } from "../state/providerWizardSignIn.ts";
import type { ProviderAuthView } from "../state/providerAuthFlow.ts";
import type { EnvironmentId, ProviderInstanceConfig, ProviderInstanceId, ServerProvider } from "../t3-bridge/index.ts";
import { providerAuthPlan, syncAuthDrafts, type AuthBodyState, type BodyItem } from "./providerAuthBody.ts";
import type { SettingRow } from "./settings/catalog.ts";
import { providerSetupSection, type SetupSectionContext } from "./settings/providerSetup.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

export interface SignInItemsInput {
  readonly step: SignInStep;
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly instanceId: string;
  readonly provider: ServerProvider | undefined;
  /** The created instance's configuration as the environment's settings hold it. */
  readonly instance: ProviderInstanceConfig | undefined;
  /** The sign-in session the runtime opened for the instance (`state.providerAuth`), when it is this one. */
  readonly authView: ProviderAuthView | null;
  readonly body: AuthBodyState;
  /** The Setup section's own state (its pending Remove confirm). */
  readonly setupView: SetupSectionContext["view"];
  readonly open: (url: string) => void;
  readonly redraw: () => void;
  /** Web's `onSignInCancelled`: the Add ChatGPT account dialog closes when its sign-in is cancelled. */
  readonly onSignInCancelled?: () => void;
}

/** A Setup row as the step draws it: a line of text, or a button for an action. */
function rowItems(rows: readonly SettingRow[]): BodyItem[] {
  const items: BodyItem[] = [];
  for (const row of rows) {
    if (row.kind === "section") continue;
    if (row.kind === "action") {
      const run = row.run;
      items.push({
        kind: "buttons",
        buttons: [{ id: row.id, label: row.label, disabled: row.readOnly === true || run === undefined, run: () => run?.(1) }],
      });
    } else {
      items.push({ kind: "text", text: row.valueText === undefined ? row.label : `${row.label}: ${row.valueText}`, tone: "text" });
    }
    if (row.description !== undefined) items.push({ kind: "text", text: row.description, tone: "muted" });
  }
  return items;
}

/** The sign-in body of the session the runtime opened for the instance (the sign-in dialog's body). */
export function sessionBodyItems(input: SignInItemsInput, provider: (current: ServerProvider) => ServerProvider = (current) => current): BodyItem[] {
  const { authView, body } = input;
  if (authView === null || input.actions.providerAuth === undefined) {
    return [{ kind: "text", text: "Connect to a T3 server to sign in to a provider.", tone: "muted" }];
  }
  syncAuthDrafts(body, authView);
  const view = authView.provider === null ? authView : { ...authView, provider: provider(authView.provider) };
  return providerAuthPlan({
    view,
    body,
    actions: input.actions.providerAuth,
    environmentLabel: input.environmentLabel,
    open: input.open,
    redraw: input.redraw,
    ...(input.onSignInCancelled === undefined ? {} : { onSignInCancelled: input.onSignInCancelled }),
  }).items;
}

export function signInStepItems(input: SignInItemsInput): BodyItem[] {
  const { step, provider } = input;
  if (provider !== undefined && step.branch === "setup") {
    const context: SetupSectionContext = {
      state: input.state,
      actions: input.actions,
      view: input.setupView,
      environmentId: input.environmentId as EnvironmentId,
      environmentLabel: input.environmentLabel,
      readOnly: false,
    };
    // ProviderWizardAuthenticationStep.tsx: the live provider's `enabled`, and an Enable that does nothing.
    const { rows, tail } = providerSetupSection(context, {
      instanceId: input.instanceId as ProviderInstanceId,
      live: provider,
      name: provider.displayName ?? provider.driver,
      managedRuntime: false,
      enabled: provider.enabled,
      onEnable: () => undefined,
    });
    return [
      ...rowItems(rows),
      ...(tail === null ? [] : [...sessionBodyItems(input, (current) => current), ...rowItems(tail)]),
    ];
  }
  if (step.branch === "authentication") {
    return sessionBodyItems(input, (current) => providerForAuthentication(current, step.canAuthenticate));
  }
  const items: BodyItem[] = [
    { kind: "text", text: "Account", tone: "text" },
    { kind: "text", text: step.accountDescription, tone: "muted" },
  ];
  if (step.isDiscovering) {
    items.push({ kind: "buttons", buttons: [{ id: "account-sign-in", label: "Sign in", disabled: true, run: () => undefined }] });
  } else if (step.docsUrl !== null) {
    const url = step.docsUrl;
    items.push({ kind: "buttons", buttons: [{ id: "account-open-docs", label: "Open docs", run: () => input.open(url) }] });
  }
  return items;
}
