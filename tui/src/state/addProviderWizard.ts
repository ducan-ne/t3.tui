/**
 * The Add provider wizard's state and actions, ported from apps/web/src/components/settings/
 * AddProviderInstanceDialog.tsx (the wizard), AcpRegistrySearchStep.tsx (`useAcpRegistrySearch`) and
 * AddCodexAccountDialog.tsx (the "Connect a ChatGPT account instead" screen).
 *
 * `createAddProviderWizard` holds one open dialog's state; `deriveAddProviderView` derives what the
 * dialog shows from it and from the environment (existing instances, managed policy, session scope).
 * The wizard's writes go through `deps.create` (`actions.providerInstances.create`), which sends the
 * `create` provider-instance mutation; a ChatGPT account goes through `deps.addChatGptAccount`, the
 * settings patch web's AddCodexAccountDialog sends. After a create that continues to sign-in the wizard
 * stays open on its sign-in step (ProviderWizardAuthenticationStep.tsx) for the new instance:
 * `deps.watchSignIn` has the runtime watch that instance's sign-in and install state while the step
 * shows, `deps.signInSource` reads it, and the footer's Done / Skip for now closes the wizard.
 */
import {
  ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH,
  resolveOfficialAcpRegistryIconUrl,
  T3Features,
  T3Shared,
  type AcpRegistrySearchAgent,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
} from "../t3-bridge/index.ts";
import type { AcpRegistryPrepareOutcome, AcpRegistrySearchOutcome } from "./acpRegistry.ts";
import {
  ACP_REGISTRY_DRIVER,
  ACP_REGISTRY_WIZARD_STEPS,
  acpSelectionError as deriveAcpSelectionError,
  ADD_PROVIDER_WIZARD_STEPS,
  buildProviderInstance,
  CODEX_DRIVER_KIND,
  deriveWizardInstanceId,
  initialWizardDriver,
  LOCAL_ACP_WIZARD_STEPS,
  multipleAccountsNote,
  registryResultAgents,
  reservedInstanceIds,
  resolveAcpRegistryWizardNavigation,
  resolveWizardNavigation,
  trimmedConfigString,
  updateProviderIdentityDraft,
  validateInstanceId,
  wizardDriverOptions,
  type ProviderIdentityDraft,
  type WizardDriverOptions,
  type WizardNavigation,
} from "./addProviderLogic.ts";
import {
  deriveProviderSettingsFields,
  managedInstanceLocks,
  publishEnvironmentRows,
  type EnvironmentDraftRow,
  type ManagedInstanceLocks,
  type ProviderSettingsFieldModel,
} from "./providerSettingsFields.ts";
import type { ProviderAuthAutoStart } from "./providerAuth.ts";
import { deriveSignInStep, type SignInSource, type SignInStep } from "./providerWizardSignIn.ts";

type ProviderClientDefinition = (typeof T3Features.ProviderClients.providerClients.definitions)[number];

export const REGISTRY_SEARCH_DEBOUNCE_MS = 300;
export const DEFAULT_CHATGPT_ACCOUNT_NAME = "Personal";

/** What the wizard reads of the environment it adds a provider to; read afresh on every use. */
export interface AddProviderEnvironment {
  readonly environmentLabel: string;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  /** The session holds `providers:manage`. */
  readonly canManage: boolean;
  /** The environment's live providers, for the multiple-accounts note. */
  readonly providers?: ReadonlyArray<{ readonly driver: string; readonly auth: { readonly status: string } }>;
}

export interface AddProviderDeps {
  readonly environment: () => AddProviderEnvironment;
  /** `actions.providerInstances.create`: resolves whether the instance was created, reporting failures itself. */
  readonly create: (
    instanceId: string,
    instance: ProviderInstanceConfig,
    options: { readonly announceAs?: string },
  ) => Promise<boolean>;
  /** `actions.providerInstances.addChatGptAccount`: resolves whether the account's instance was saved. */
  readonly addChatGptAccount: (instanceId: string, instance: ProviderInstanceConfig) => Promise<boolean>;
  /** web's `onCreated`: the page behind the wizard selects the new instance. */
  readonly created: (instanceId: string) => void;
  /**
   * The runtime watches this instance's sign-in and install state while the sign-in step shows; null stops it.
   * `autoStart` starts the managed Codex setup on its own, as the Add ChatGPT account dialog does.
   */
  readonly watchSignIn: (instanceId: string | null, options?: { readonly autoStart?: ProviderAuthAutoStart }) => void;
  /** The created instance's live provider and sign-in flow state, read afresh on every use. */
  readonly signInSource: (instanceId: string) => SignInSource;
  /** Closes the wizard (back to the page that opened it). */
  readonly close: () => void;
  /** The ACP Registry calls; absent while the TUI is not connected. */
  readonly acpRegistry?: {
    readonly search: (query: string) => Promise<AcpRegistrySearchOutcome>;
    readonly prepare: (agentId: string) => Promise<AcpRegistryPrepareOutcome>;
  };
  readonly randomUUID: () => string;
  /** The state changed: redraw. */
  readonly changed: () => void;
  readonly searchDebounceMs?: number;
}

export interface RegistryState {
  /** What the search box holds. */
  readonly text: string;
  readonly results: readonly AcpRegistrySearchAgent[] | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly preparingId: string | null;
  readonly prepareError: string | null;
}

export interface AddProviderState {
  readonly screen: "wizard" | "chatgpt";
  readonly step: number;
  readonly driver: string;
  readonly showMore: boolean;
  readonly identityByDriver: Readonly<Record<string, ProviderIdentityDraft>>;
  readonly configByDriver: Readonly<Record<string, Record<string, unknown>>>;
  readonly selectedAcp: AcpRegistrySearchAgent | null;
  readonly isManualAcpConfiguration: boolean;
  /** The variables list of a local ACP instance as typed, and the part of it that is publishable. */
  readonly environmentRows: readonly EnvironmentDraftRow[];
  readonly localEnvironment: readonly ProviderInstanceEnvironmentVariable[];
  readonly hasAttemptedSubmit: boolean;
  readonly saving: boolean;
  /** The id of the instance this wizard created; the wizard is done once it is set. */
  readonly createdInstanceId: string | null;
  readonly registry: RegistryState;
  readonly chatgpt: { readonly name: string; readonly pending: boolean };
}

export type FooterButtonId = "back" | "configure-manually" | "sign-in-codex" | "next" | "add" | "finish";

export interface FooterButton {
  readonly id: FooterButtonId;
  readonly label: string;
  readonly disabled: boolean;
  /** The sign-in step's Done is the primary button; Skip for now is not. */
  readonly primary?: boolean;
}

export interface AddProviderView {
  readonly driverOption: ProviderClientDefinition;
  readonly options: WizardDriverOptions;
  readonly isAcpRegistry: boolean;
  readonly isLocalAcp: boolean;
  readonly label: string;
  readonly accentColor: string;
  readonly instanceId: string;
  readonly instanceIdError: string | null;
  /** The error shows once the user tried to move on. */
  readonly showInstanceIdError: boolean;
  readonly previewLabel: string;
  readonly configDraft: Readonly<Record<string, unknown>>;
  readonly acpSelectionError: string | null;
  readonly steps: readonly string[];
  readonly summaries: readonly (string | null)[];
  /** The manual and local ACP forms' fields, and the Config step's, as the editor's Runtime section shows them. */
  readonly fields: ReadonlyArray<ProviderSettingsFieldModel>;
  /** The driver has config fields to show at all (web's `driverSettingsFields.length > 0`). */
  readonly hasConfigFields: boolean;
  readonly driverLocks: ManagedInstanceLocks | undefined;
  readonly offerChatGptAccount: boolean;
  /** "We do not recommend managing multiple <provider> accounts" while one is already signed in. */
  readonly multipleAccountsNote: string | null;
  readonly canManage: boolean;
  readonly isPreparing: boolean;
  readonly existingIds: ReadonlySet<string>;
  /** The sign-in step of the instance this wizard created; null before that. */
  readonly signIn: SignInStep | null;
  /** The Add ChatGPT account screen's new account connected with its plan shared: the dialog closes (web's `connected`). */
  readonly chatGptConnected: boolean;
  /** Buttons of the footer, left to right. */
  readonly footer: readonly FooterButton[];
}

const EMPTY_CONFIG: Readonly<Record<string, unknown>> = {};

export function deriveAddProviderView(
  state: AddProviderState,
  environment: AddProviderEnvironment,
  signInSource?: SignInSource,
): AddProviderView {
  const options = wizardDriverOptions(environment.managedPolicy);
  const definitions = T3Features.ProviderClients.providerClients;
  const driverOption = definitions.get(state.driver as never) ?? definitions.definitions[0]!;
  const isAcpRegistry = state.driver === ACP_REGISTRY_DRIVER;
  const existingIds = reservedInstanceIds(environment.providerInstances);
  const identity = state.identityByDriver[state.driver] ?? { label: driverOption.label, accentColor: "", instanceIdOverride: null };
  const instanceId =
    identity.instanceIdOverride ??
    deriveWizardInstanceId({ driver: state.driver, driverLabel: driverOption.label, label: identity.label, existingIds });
  const instanceIdError = validateInstanceId(instanceId, existingIds);
  const previewLabel = identity.label.trim() || `${driverOption.label} Workspace`;
  const configDraft = state.configByDriver[state.driver] ?? EMPTY_CONFIG;
  const isLocalAcp = isAcpRegistry && state.isManualAcpConfiguration && configDraft.source === "local";
  const manualAgentId = trimmedConfigString(configDraft, "agentId");
  const selectionError = deriveAcpSelectionError({
    isLocalAcp,
    localCommandPath: trimmedConfigString(configDraft, "commandPath"),
    hasSelectedAgent: state.selectedAcp !== null,
    isManualAcpConfiguration: state.isManualAcpConfiguration,
    manualAgentId,
  });
  const summaries = isAcpRegistry
    ? [isLocalAcp ? "Local ACP command" : (state.selectedAcp?.name ?? (manualAgentId || null)), previewLabel, null]
    : [driverOption.label, previewLabel, null];
  const driverLocks = managedInstanceLocks(environment.managedPolicy, driverOption.driverKind);
  const isPreparing = state.registry.preparingId !== null;
  const { step, saving } = state;
  const canManage = environment.canManage;

  const signIn = state.createdInstanceId !== null && signInSource !== undefined ? deriveSignInStep(signInSource) : null;
  let footer: FooterButton[];
  const back: FooterButton = { id: "back", label: step === 0 ? "Cancel" : "Back", disabled: saving || isPreparing };
  if (signIn !== null) {
    footer = [{ id: "finish", label: signIn.signedIn ? "Done" : "Skip for now", disabled: signIn.active, primary: signIn.signedIn }];
  } else if (step === 0 && state.driver === "codex") {
    footer = [
      back,
      { id: "configure-manually", label: "Configure manually", disabled: false },
      {
        id: "sign-in-codex",
        label: saving ? "Adding..." : "Sign in to Codex",
        disabled: saving || !canManage || instanceIdError !== null,
      },
    ];
  } else if (step < (isAcpRegistry ? 1 : 2)) {
    footer = [back, { id: "next", label: "Next", disabled: isPreparing }];
  } else {
    footer = [
      back,
      {
        id: "add",
        label: saving ? "Adding..." : isAcpRegistry && !isLocalAcp ? "Continue to sign-in" : "Add instance",
        disabled: saving || !canManage,
      },
    ];
  }

  return {
    driverOption,
    options,
    isAcpRegistry,
    isLocalAcp,
    label: identity.label,
    accentColor: identity.accentColor,
    instanceId,
    instanceIdError,
    showInstanceIdError: state.hasAttemptedSubmit && instanceIdError !== null,
    previewLabel,
    configDraft,
    acpSelectionError: selectionError,
    steps: isAcpRegistry ? (isLocalAcp ? LOCAL_ACP_WIZARD_STEPS : ACP_REGISTRY_WIZARD_STEPS) : ADD_PROVIDER_WIZARD_STEPS,
    summaries,
    fields: deriveProviderSettingsFields(driverOption, configDraft),
    hasConfigFields: deriveProviderSettingsFields(driverOption, undefined).length > 0,
    driverLocks,
    offerChatGptAccount: state.driver === "codex" && !driverLocks?.configKeys.has("setupMode"),
    multipleAccountsNote: multipleAccountsNote(environment.providers ?? [], state.driver),
    canManage,
    isPreparing,
    existingIds,
    signIn,
    chatGptConnected:
      state.screen === "chatgpt" && state.createdInstanceId !== null && T3Shared.UsageLimits.usesChatGptSharing(signInSource?.provider),
    footer,
  };
}

export type AddProviderWizard = ReturnType<typeof createAddProviderWizard>;

export function createAddProviderWizard(deps: AddProviderDeps) {
  const initialEnvironment = deps.environment();
  const initialOptions = wizardDriverOptions(initialEnvironment.managedPolicy);
  let state: AddProviderState = {
    screen: "wizard",
    step: 0,
    driver: initialWizardDriver(initialOptions),
    showMore: false,
    identityByDriver: {},
    configByDriver: {},
    selectedAcp: null,
    isManualAcpConfiguration: false,
    environmentRows: [],
    localEnvironment: [],
    hasAttemptedSubmit: false,
    saving: false,
    createdInstanceId: null,
    registry: { text: "", results: null, loading: false, error: null, preparingId: null, prepareError: null },
    chatgpt: { name: DEFAULT_CHATGPT_ACCOUNT_NAME, pending: false },
  };
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchToken = 0;
  let disposed = false;

  const set = (patch: Partial<AddProviderState>) => {
    state = { ...state, ...patch };
    if (!disposed) deps.changed();
  };
  const setRegistry = (patch: Partial<RegistryState>) => set({ registry: { ...state.registry, ...patch } });
  const view = () =>
    deriveAddProviderView(
      state,
      deps.environment(),
      state.createdInstanceId === null ? undefined : deps.signInSource(state.createdInstanceId),
    );

  const setIdentityDraft = (update: Partial<ProviderIdentityDraft>) => {
    const current = view();
    const base: ProviderIdentityDraft = state.identityByDriver[state.driver] ?? {
      label: current.driverOption.label,
      accentColor: "",
      instanceIdOverride: null,
    };
    set({ identityByDriver: { ...state.identityByDriver, [state.driver]: { ...base, ...update } } });
  };

  const setConfigDraft = (config: Record<string, unknown> | undefined) => {
    const next = { ...state.configByDriver };
    if (config === undefined || Object.keys(config).length === 0) delete next[state.driver];
    else next[state.driver] = config;
    set({ configByDriver: next });
  };

  async function runSearch(query: string): Promise<void> {
    const registry = deps.acpRegistry;
    if (registry === undefined) return;
    const token = ++searchToken;
    setRegistry({ loading: true, error: null });
    const outcome = await registry.search(query.trim());
    if (token !== searchToken || disposed) return;
    if (outcome.ok) setRegistry({ loading: false, results: registryResultAgents(outcome.agents), error: null });
    else setRegistry({ loading: false, error: outcome.error });
  }

  const clearSearchTimer = () => {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
  };

  function applyNavigation(navigation: WizardNavigation): void {
    if (state.saving || state.registry.preparingId !== null || state.createdInstanceId !== null) return;
    const current = view();
    if (navigation.kind === "blocked") set({ hasAttemptedSubmit: true });
    if (current.isAcpRegistry && !current.isLocalAcp && navigation.kind === "navigate" && navigation.step === 2) {
      void save();
      return;
    }
    set({ step: navigation.step });
  }

  function navigateToStep(requestedStep: number): void {
    const current = view();
    applyNavigation(
      current.isAcpRegistry
        ? current.isLocalAcp
          ? resolveWizardNavigation(state.step, requestedStep, LOCAL_ACP_WIZARD_STEPS.length, {
              instanceIdError: current.instanceIdError,
              prerequisite: { step: 0, error: current.acpSelectionError },
            })
          : resolveAcpRegistryWizardNavigation(state.step, requestedStep, {
              instanceIdError: current.instanceIdError,
              selectionError: current.acpSelectionError,
            })
        : resolveWizardNavigation(state.step, requestedStep, ADD_PROVIDER_WIZARD_STEPS.length, {
            instanceIdError: current.instanceIdError,
          }),
    );
  }

  /** `signIn` continues to the new instance's sign-in instead of closing, as Sign in to Codex does. */
  async function save({ signIn = false }: { readonly signIn?: boolean } = {}): Promise<void> {
    const environment = deps.environment();
    if (!environment.canManage) return;
    if (state.saving || state.createdInstanceId !== null) return;
    set({ hasAttemptedSubmit: true });
    const current = view();
    if (current.instanceIdError !== null || (current.isAcpRegistry && current.acpSelectionError !== null)) return;

    const instance = buildProviderInstance({
      driver: state.driver,
      label: current.label,
      accentColor: current.accentColor,
      config: state.configByDriver[state.driver],
      environment: current.isLocalAcp ? state.localEnvironment : null,
    });
    const continuesToSignIn = signIn || (current.isAcpRegistry && !current.isLocalAcp);
    set({ saving: true });
    const created = await deps.create(current.instanceId, instance, continuesToSignIn ? {} : { announceAs: current.driverOption.label });
    if (!created) {
      set({ saving: false });
      return;
    }
    deps.created(current.instanceId);
    if (continuesToSignIn) {
      // web's `setWizardStep(2)`: the last step shows the sign-in.
      set({ saving: false, createdInstanceId: current.instanceId, step: 2 });
      deps.watchSignIn(current.instanceId);
    } else {
      set({ saving: false, createdInstanceId: current.instanceId });
      deps.close();
    }
  }

  function handleAcpPrepared(agent: AcpRegistrySearchAgent): void {
    const environment = deps.environment();
    const registryIconUrl = resolveOfficialAcpRegistryIconUrl(agent.icon);
    const nextInstanceId = T3Features.ProviderInstanceIds.deriveAvailableInstanceId(
      (candidateLabel) => T3Features.ProviderInstanceIds.deriveInstanceId(ACP_REGISTRY_DRIVER, candidateLabel),
      agent.name,
      reservedInstanceIds(environment.providerInstances),
    );
    set({
      driver: ACP_REGISTRY_DRIVER,
      selectedAcp: agent,
      isManualAcpConfiguration: false,
      identityByDriver: updateProviderIdentityDraft(state.identityByDriver, ACP_REGISTRY_DRIVER, {
        label: agent.name,
        instanceIdOverride: nextInstanceId,
      }),
      configByDriver: {
        ...state.configByDriver,
        [ACP_REGISTRY_DRIVER]: { agentId: agent.id, distribution: "auto", ...(registryIconUrl ? { registryIconUrl } : {}) },
      },
      hasAttemptedSubmit: false,
      step: 1,
    });
  }

  return {
    state: (): AddProviderState => state,
    view,

    /** Starts the registry listing the Show more fold opens on. */
    start(): void {
      if (view().options.acpRegistryAllowed) void runSearch("");
    },
    dispose(): void {
      disposed = true;
      searchToken += 1;
      clearSearchTimer();
    },

    selectDriver(driver: string): void {
      set({ driver, isManualAcpConfiguration: false, hasAttemptedSubmit: false });
    },
    setShowMore(showMore: boolean): void {
      set({ showMore });
    },
    setLabel(label: string): void {
      setIdentityDraft({ label });
    },
    setInstanceId(instanceIdOverride: string): void {
      setIdentityDraft({ instanceIdOverride });
    },
    /** ProviderAccentColorPicker's commit: a colour `#rrggbb`, or "" to clear it. */
    setAccentColor(accentColor: string): void {
      setIdentityDraft({ accentColor });
    },
    setConfig: setConfigDraft,
    setEnvironmentRows(rows: readonly EnvironmentDraftRow[]): void {
      const published = publishEnvironmentRows(rows);
      set({ environmentRows: rows, ...(published === null ? {} : { localEnvironment: published }) });
    },

    navigateToStep,
    /** Back steps back, Cancel (step 0) closes. */
    back(): void {
      if (state.saving || state.registry.preparingId !== null || state.createdInstanceId !== null) return;
      if (state.step === 0) {
        deps.close();
        return;
      }
      set({ step: Math.max(0, state.step - 1) });
    },
    cancel(): void {
      deps.close();
    },
    /** Enter in the label or instance id field. */
    identityEnter(): void {
      if (view().isAcpRegistry) void save();
      else navigateToStep(state.step + 1);
    },
    save,

    /** Runs a footer button. */
    pressFooter(id: FooterButtonId): void {
      if (id === "back") this.back();
      else if (id === "configure-manually") navigateToStep(1);
      else if (id === "sign-in-codex") void save({ signIn: true });
      else if (id === "next") navigateToStep(state.step + 1);
      else if (id === "finish") {
        // Done / Skip for now; disabled while a sign-in flow runs. Esc and [×] close regardless, as web's dialog does.
        if (view().signIn?.active !== true) deps.close();
      }
      else void save();
    },

    // The ACP Registry.
    typeRegistryQuery(text: string): void {
      const next = text.slice(0, ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH);
      setRegistry({ text: next, prepareError: null });
      clearSearchTimer();
      searchTimer = setTimeout(() => {
        searchTimer = null;
        void runSearch(next);
      }, deps.searchDebounceMs ?? REGISTRY_SEARCH_DEBOUNCE_MS);
    },
    submitRegistryQuery(): Promise<void> {
      clearSearchTimer();
      const trimmed = state.registry.text.trim();
      setRegistry({ text: trimmed, prepareError: null });
      return runSearch(trimmed);
    },
    /** Add on a registry agent: prepares it on the environment, then continues to the identity step. */
    async prepareAgent(agent: AcpRegistrySearchAgent): Promise<void> {
      const registry = deps.acpRegistry;
      if (registry === undefined || !deps.environment().canManage || state.registry.preparingId !== null) return;
      setRegistry({ prepareError: null, preparingId: agent.id });
      const outcome = await registry.prepare(agent.id);
      if (disposed) return;
      setRegistry({ preparingId: null });
      if (outcome.ok) {
        handleAcpPrepared({
          ...agent,
          id: outcome.result.agentId,
          version: outcome.result.version,
          distribution: outcome.result.distribution,
        });
      } else if (!outcome.interrupted) {
        setRegistry({ prepareError: outcome.error });
      }
    },
    /** Enter manually. */
    manualAcpConfiguration(): void {
      const { [ACP_REGISTRY_DRIVER]: _dropped, ...configByDriver } = state.configByDriver;
      set({
        driver: ACP_REGISTRY_DRIVER,
        selectedAcp: null,
        isManualAcpConfiguration: true,
        configByDriver,
        identityByDriver: updateProviderIdentityDraft(state.identityByDriver, ACP_REGISTRY_DRIVER, { label: "", instanceIdOverride: null }),
        hasAttemptedSubmit: false,
      });
    },
    /** Local ACP command. */
    localAcpConfiguration(): void {
      set({
        driver: ACP_REGISTRY_DRIVER,
        selectedAcp: null,
        isManualAcpConfiguration: true,
        configByDriver: { ...state.configByDriver, [ACP_REGISTRY_DRIVER]: { source: "local", commandArgs: [] } },
        identityByDriver: updateProviderIdentityDraft(state.identityByDriver, ACP_REGISTRY_DRIVER, {
          label: "Local ACP",
          instanceIdOverride: null,
        }),
        environmentRows: [],
        localEnvironment: [],
        hasAttemptedSubmit: false,
      });
    },
    /** Search registry: back from the manual or local form to the search. */
    searchRegistryAgain(): void {
      set({ isManualAcpConfiguration: false, hasAttemptedSubmit: false });
    },

    // Connect a ChatGPT account instead.
    connectChatGptAccount(): void {
      set({ screen: "chatgpt" });
    },
    setChatGptName(name: string): void {
      set({ chatgpt: { ...state.chatgpt, name } });
    },
    /** AddCodexAccountDialog's Continue: a managed Codex instance for another ChatGPT account. */
    async createChatGptAccount(): Promise<void> {
      const name = state.chatgpt.name.trim();
      if (state.chatgpt.pending || !name || !deps.environment().canManage) return;
      set({ chatgpt: { ...state.chatgpt, pending: true } });
      const instanceId = `codex_${deps.randomUUID()}`;
      const created = await deps.addChatGptAccount(instanceId, {
        driver: CODEX_DRIVER_KIND,
        displayName: `ChatGPT - ${name}`,
        enabled: true,
        config: { enabled: true, setupMode: "managed" },
      } as ProviderInstanceConfig);
      set({ chatgpt: { ...state.chatgpt, pending: false } });
      if (created) {
        deps.created(instanceId);
        set({ createdInstanceId: instanceId });
        // AddManagedCodexAccountDialog renders the account's setup with `autoStart`.
        deps.watchSignIn(instanceId, { autoStart: {} });
      }
    },
  };
}
