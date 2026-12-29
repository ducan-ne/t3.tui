/**
 * The Add provider dialog's state, as web's AddProviderInstanceDialog.tsx keeps it: a Provider step (a
 * built-in provider or an agent from the ACP Registry), one Details step, and the Add ChatGPT account screen
 * (AddCodexAccountDialog.tsx) a Codex add can switch to. What a choice is named, which id it gets, what is
 * wrong with it and the instance it creates come from client-runtime, as in web. ui/addProviderDialog.ts
 * draws it.
 *
 * Web opens this dialog from Settings with `signInAfterAdding={false}`, the TUI's only entry: a provider is
 * created, selected on the page and the dialog closes. Signing in happens on the provider's own page.
 */
import * as Schema from "effect/Schema";
import { mSource } from "gt-i18n";

import {
  ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH,
  isManagedDriverAllowed,
  ProviderDriverKind,
  ProviderInstanceId,
  T3Features,
  T3Providers,
  T3Shared,
  type AcpRegistrySearchAgent,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ServerProvider,
  type ServerSettings,
} from "../t3-bridge/index.ts";
import type { AcpRegistryPrepareOutcome, AcpRegistrySearchOutcome } from "./acpRegistry.ts";
import type { ProviderAuthAutoStart } from "./providerAuth.ts";

const {
  NewProvider,
  AcpAgents,
  ProviderSettingsForm,
  ProviderInstanceSettings,
  ProviderEnvironmentVariables,
} = T3Providers;

type ProviderClientDefinition = (typeof T3Features.ProviderClients.providerClients.definitions)[number];
type EnvironmentDraftRow = T3Providers.ProviderEnvironmentVariables.EnvironmentDraftRow;
type ProviderSettingsFieldModel = ReturnType<typeof ProviderSettingsForm.deriveProviderSettingsFields>[number];

export const REGISTRY_SEARCH_DEBOUNCE_MS = 300;

const CODEX = ProviderDriverKind.make("codex");
const ACP = ProviderDriverKind.make("acpRegistry");
const ACP_DEFINITION = T3Features.ProviderClients.providerClients.get(ACP)!;

/** Every built-in provider, the featured ones first. */
const PROVIDER_OPTIONS: ReadonlyArray<ProviderClientDefinition> = [
  ...NewProvider.NEW_PROVIDER_DEFINITIONS.filter((option) => option.featured !== false),
  ...NewProvider.NEW_PROVIDER_DEFINITIONS.filter((option) => option.featured === false),
];

/** The agent form's fields that must be filled in, apart from the ones that go under Advanced. */
const pickAcpFields = (...keys: ReadonlyArray<string>) => ({
  driverKind: ACP,
  settingsSchema: Schema.Struct(Object.fromEntries(keys.map((key) => [key, ACP_DEFINITION.settingsSchema.fields[key]!]))),
});
const ACP_COMMAND_FORM = pickAcpFields("commandPath");
const ACP_ID_FORM = pickAcpFields("agentId");
const ACP_ID_ADVANCED_FORM = pickAcpFields("commandPath", "authMethodId");

/** What is being added: a built-in provider, or one of the three ways to add another agent. */
export type AddProviderChoice =
  | { readonly kind: "provider"; readonly driver: ProviderDriverKind }
  | { readonly kind: "agent"; readonly agent: AcpRegistrySearchAgent }
  | { readonly kind: "command" }
  | { readonly kind: "agentId" };

export const choiceKey = (choice: AddProviderChoice): string =>
  choice.kind === "provider" ? choice.driver : choice.kind === "agent" ? `agent:${choice.agent.id}` : choice.kind;

export interface AddProviderDraft {
  /** Null while the name is the suggested one. */
  readonly label: string | null;
  readonly accentColor: string;
  /** Null while the ID follows the name. */
  readonly instanceIdOverride: string | null;
  readonly config: Record<string, unknown> | undefined;
  /** The variables of a local command as typed, and the part of them that is publishable. */
  readonly environmentRows: ReadonlyArray<EnvironmentDraftRow>;
  readonly environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>;
}

const newDraft = (choice: AddProviderChoice): AddProviderDraft => ({
  label: null,
  accentColor: "",
  instanceIdOverride: null,
  config:
    choice.kind === "agent"
      ? AcpAgents.acpRegistryAgentConfig(choice.agent)
      : choice.kind === "command"
        ? { source: "local", commandArgs: [] }
        : undefined,
  environmentRows: [],
  environment: [],
});

/** What the dialog reads of the environment it adds a provider to; read afresh on every use. */
export interface AddProviderEnvironment {
  readonly environmentLabel: string;
  readonly settings: Pick<ServerSettings, "providerInstances">;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  /** The session holds `providers:manage`. */
  readonly canManage: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
}

/** A create's answer. `error` is why it failed, or null when nothing needs saying here. */
export type ProviderWriteOutcome = { readonly created: true } | { readonly created: false; readonly error: string | null };

export interface AddProviderDeps {
  readonly environment: () => AddProviderEnvironment;
  /** `actions.providerInstances.create`, which toasts the success, and a failure once the dialog is gone. */
  readonly create: (
    instanceId: string,
    instance: ProviderInstanceConfig,
    options: { readonly dialogClosed: () => boolean },
  ) => Promise<ProviderWriteOutcome>;
  /** `actions.providerInstances.addChatGptAccount`, likewise. */
  readonly addChatGptAccount: (
    instanceId: string,
    instance: ProviderInstanceConfig,
    options: { readonly dialogClosed: () => boolean },
  ) => Promise<ProviderWriteOutcome>;
  /** Web's `onCreated`: the page behind the dialog opens the new instance. */
  readonly created: (instanceId: string) => void;
  /** The runtime runs the new ChatGPT account's sign-in while its screen shows; null stops it. */
  readonly watchSignIn: (instanceId: string | null, options?: { readonly autoStart?: ProviderAuthAutoStart }) => void;
  /** An instance's live snapshot. */
  readonly provider: (instanceId: string) => ServerProvider | undefined;
  /** Closes the dialog (back to the page that opened it). */
  readonly close: () => void;
  /** The ACP Registry calls; absent while the TUI is not connected. */
  readonly acpRegistry?: {
    readonly search: (query: string, options?: { readonly refresh?: boolean }) => Promise<AcpRegistrySearchOutcome>;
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
  /** The query of the search that ran last. */
  readonly submitted: string;
  readonly results: readonly AcpRegistrySearchAgent[] | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly preparingId: string | null;
  readonly prepareError: { readonly agentId: string; readonly message: string } | null;
}

export interface AddProviderState {
  readonly screen: "wizard" | "chatgpt";
  readonly step: 0 | 1;
  /** The provider the Provider step has selected, which Back returns to after an agent was opened. */
  readonly selectedDriver: ProviderDriverKind;
  readonly choice: AddProviderChoice;
  readonly drafts: Readonly<Record<string, AddProviderDraft>>;
  readonly codexAccount: "cli" | "chatgpt";
  readonly advancedOpen: boolean;
  /** Add was tried, so problems show. */
  readonly attempted: boolean;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly registry: RegistryState;
  readonly chatgpt: {
    readonly name: string;
    readonly pending: boolean;
    readonly error: string | null;
    /** The account's instance once it was created; its sign-in then shows. */
    readonly instanceId: string | null;
  };
}

export type FooterButtonId = "cancel" | "back" | "next" | "add";

export interface FooterButton {
  readonly id: FooterButtonId;
  readonly label: string;
  readonly disabled: boolean;
}

export interface AddProviderView {
  readonly steps: readonly ["Provider", "Details"];
  readonly summaries: readonly [string, null];
  readonly options: ReadonlyArray<ProviderClientDefinition>;
  /** Drivers that already have a row on the page. */
  readonly added: ReadonlySet<string>;
  readonly selectedDriver: ProviderDriverKind;
  readonly agentsAllowed: boolean;
  readonly key: string;
  readonly definition: ProviderClientDefinition;
  readonly draft: AddProviderDraft;
  readonly label: string;
  readonly instanceId: string;
  /** What shows under each field; null while there is nothing to show. */
  readonly nameProblem: string | null;
  readonly instanceIdProblem: string | null;
  readonly requiredProblem: string | null;
  /** The command or registry ID an agent added by hand needs. */
  readonly requiredFields: ReadonlyArray<ProviderSettingsFieldModel>;
  readonly advancedFields: ReadonlyArray<ProviderSettingsFieldModel>;
  readonly advancedOpen: boolean;
  /** The Codex account choice, or null where the add has none. */
  readonly codexAccount: "cli" | "chatgpt" | null;
  /** The provider a second account of is not recommended, while one is signed in. */
  readonly multipleAccountsProvider: string | null;
  readonly driverLocks: T3Providers.ProviderInstanceSettings.ManagedInstanceLocks | undefined;
  readonly canManage: boolean;
  readonly preparing: boolean;
  readonly saveError: string | null;
  /** The new ChatGPT account signed in with its plan shared: the dialog closes. */
  readonly chatGptConnected: boolean;
  readonly footer: readonly FooterButton[];
}

const allowedOptions = (policy: ManagedPolicySummary | undefined) =>
  PROVIDER_OPTIONS.filter((option) => isManagedDriverAllowed(policy, option.driverKind));

const addedDrivers = (environment: AddProviderEnvironment): ReadonlySet<string> =>
  new Set(ProviderInstanceSettings.deriveProviderInstanceRows(environment.settings, environment.providers).map((row) => row.driver));

/** Everything derived about the Details step's choice. */
function deriveDetails(state: AddProviderState, environment: AddProviderEnvironment) {
  const { choice } = state;
  const key = choiceKey(choice);
  const driver = choice.kind === "provider" ? choice.driver : ACP;
  const definition = T3Features.ProviderClients.providerClients.get(driver) ?? ACP_DEFINITION;
  const draft = state.drafts[key] ?? newDraft(choice);
  const taken = NewProvider.takenProviderInstanceIds(environment.settings);
  const suggested =
    choice.kind === "provider" ? NewProvider.defaultNewProviderName(driver, taken) : choice.kind === "agent" ? choice.agent.name : "";
  const label = draft.label ?? suggested;
  const instanceId = NewProvider.newProviderInstanceId(
    {
      driver,
      // The suggestion already carries the free number, which the ID would otherwise repeat.
      label: draft.label ?? (choice.kind === "provider" ? definition.label : suggested),
      instanceIdOverride: draft.instanceIdOverride,
    },
    taken,
  );
  const idProblem = NewProvider.newProviderInstanceIdProblem(instanceId, taken);
  const nameProblem =
    idProblem === null
      ? NewProvider.newProviderNameProblem({ driver, label }, ProviderInstanceId.make(instanceId), mSource)
      : label.trim() === ""
        ? "Enter a name."
        : null;
  const requiredProblem =
    choice.kind === "command" || choice.kind === "agentId"
      ? NewProvider.acpManualProblems({ config: draft.config }).length === 0
        ? null
        : choice.kind === "command"
          ? "Enter the command that starts the agent."
          : "Enter the agent's ID as the ACP Registry lists it, such as devin."
      : null;
  const driverLocks = ProviderInstanceSettings.managedInstanceLocks(environment.managedPolicy, driver);
  // A policy that owns this driver's launch settings also rules out ChatGPT's own runtime.
  const choosesCodexAccount = driver === CODEX && !driverLocks?.configKeys.has("setupMode");
  return {
    key,
    driver,
    definition,
    draft,
    label,
    instanceId,
    idProblem,
    nameProblem,
    requiredProblem,
    driverLocks,
    codexAccount: choosesCodexAccount ? state.codexAccount : null,
  };
}

export function deriveAddProviderView(
  state: AddProviderState,
  environment: AddProviderEnvironment,
  provider: (instanceId: string) => ServerProvider | undefined,
): AddProviderView {
  const details = deriveDetails(state, environment);
  const { choice } = state;
  const { draft, definition } = details;
  const options = allowedOptions(environment.managedPolicy);
  const fields = (form: Parameters<typeof ProviderSettingsForm.deriveProviderSettingsFields>[0]) =>
    ProviderSettingsForm.deriveProviderSettingsFields(form, draft.config);
  const preparing = state.registry.preparingId !== null;
  const usesChatGpt = details.codexAccount === "chatgpt";
  const footer: FooterButton[] = [
    state.step === 0
      ? { id: "cancel", label: "Cancel", disabled: state.saving }
      : { id: "back", label: "Back", disabled: state.saving },
  ];
  if (state.step === 1) {
    footer.push({
      id: "add",
      label: state.saving ? "Adding…" : usesChatGpt ? "Continue" : "Add provider",
      disabled: state.saving || !environment.canManage,
    });
  } else if (options.length > 0) {
    footer.push({ id: "next", label: "Next", disabled: preparing });
  }
  return {
    steps: ["Provider", "Details"],
    summaries: [
      choice.kind === "provider"
        ? definition.label
        : choice.kind === "agent"
          ? choice.agent.name
          : choice.kind === "command"
            ? "Local command"
            : "Registry ID",
      null,
    ],
    options,
    added: addedDrivers(environment),
    selectedDriver: state.selectedDriver,
    agentsAllowed: isManagedDriverAllowed(environment.managedPolicy, ACP),
    key: details.key,
    definition,
    draft,
    label: details.label,
    instanceId: details.instanceId,
    nameProblem: state.attempted ? details.nameProblem : null,
    // An id typed by hand is judged as it is typed.
    instanceIdProblem: state.attempted || draft.instanceIdOverride !== null ? details.idProblem : null,
    requiredProblem: state.attempted ? details.requiredProblem : null,
    requiredFields: choice.kind === "command" ? fields(ACP_COMMAND_FORM) : choice.kind === "agentId" ? fields(ACP_ID_FORM) : [],
    advancedFields:
      choice.kind === "provider" ? fields(definition) : choice.kind === "agentId" ? fields(ACP_ID_ADVANCED_FORM) : [],
    advancedOpen: state.advancedOpen,
    codexAccount: details.codexAccount,
    multipleAccountsProvider: NewProvider.hasSignedInAccount([{ providers: environment.providers }], details.driver)
      ? definition.label
      : null,
    driverLocks: details.driverLocks,
    canManage: environment.canManage,
    preparing,
    saveError: state.saveError,
    chatGptConnected:
      state.screen === "chatgpt" &&
      state.chatgpt.instanceId !== null &&
      T3Shared.UsageLimits.usesChatGptSharing(provider(state.chatgpt.instanceId)),
    footer,
  };
}

export type AddProviderWizard = ReturnType<typeof createAddProviderWizard>;

export function createAddProviderWizard(deps: AddProviderDeps) {
  const initial = deps.environment();
  const options = allowedOptions(initial.managedPolicy);
  const added = addedDrivers(initial);
  const firstDriver = (options.find((option) => !added.has(option.driverKind)) ?? options[0])?.driverKind ?? CODEX;
  let state: AddProviderState = {
    screen: "wizard",
    step: 0,
    selectedDriver: firstDriver,
    choice: { kind: "provider", driver: firstDriver },
    drafts: {},
    codexAccount: "cli",
    advancedOpen: false,
    attempted: false,
    saving: false,
    saveError: null,
    registry: { text: "", submitted: "", results: null, loading: false, error: null, preparingId: null, prepareError: null },
    chatgpt: { name: "Personal", pending: false, error: null, instanceId: null },
  };
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchToken = 0;
  let disposed = false;
  const dialogClosed = () => disposed;

  const set = (patch: Partial<AddProviderState>) => {
    state = { ...state, ...patch };
    if (!disposed) deps.changed();
  };
  const setRegistry = (patch: Partial<RegistryState>) => set({ registry: { ...state.registry, ...patch } });
  const view = () => deriveAddProviderView(state, deps.environment(), deps.provider);

  const updateDraft = (patch: Partial<AddProviderDraft>) => {
    const key = choiceKey(state.choice);
    set({ saveError: null, drafts: { ...state.drafts, [key]: { ...(state.drafts[key] ?? newDraft(state.choice)), ...patch } } });
  };

  const openDetails = (choice: AddProviderChoice) => {
    const changed = choiceKey(choice) !== choiceKey(state.choice);
    set({ choice, step: 1, saveError: null, ...(changed ? { advancedOpen: false, attempted: false } : {}) });
  };

  async function runSearch(query: string, refresh = false): Promise<void> {
    const registry = deps.acpRegistry;
    if (registry === undefined) return;
    const token = ++searchToken;
    setRegistry({ submitted: query, loading: true, error: null });
    const outcome = await registry.search(query, refresh ? { refresh: true } : {});
    if (token !== searchToken || disposed) return;
    if (outcome.ok) {
      setRegistry({ loading: false, error: null, results: outcome.agents.filter((agent) => !AcpAgents.isFirstClassAcpAgent(agent)) });
    } else setRegistry({ loading: false, error: outcome.error });
  }

  const clearSearchTimer = () => {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
  };

  const next = () => {
    if (state.saving || state.registry.preparingId !== null) return;
    if (allowedOptions(deps.environment().managedPolicy).length === 0) return;
    openDetails({ kind: "provider", driver: state.selectedDriver });
  };
  const back = () => {
    if (!state.saving) set({ step: 0 });
  };

  /**
   * Add provider (or Continue for a ChatGPT account). Returns the id of the field to focus when something
   * is wrong. `rejectedField` is a settings field holding text its schema refused, which the draft never saw.
   */
  async function submit(options: { readonly rejectedField?: string } = {}): Promise<string | null> {
    const environment = deps.environment();
    if (state.step !== 1 || state.saving || !environment.canManage) return null;
    const details = deriveDetails(state, environment);
    if (details.codexAccount === "chatgpt") {
      set({ screen: "chatgpt" });
      return null;
    }
    const { rejectedField } = options;
    const { idProblem, nameProblem, requiredProblem } = details;
    if (idProblem !== null || nameProblem !== null || requiredProblem !== null || rejectedField !== undefined) {
      set({ attempted: true, ...(idProblem !== null || rejectedField !== undefined ? { advancedOpen: true } : {}) });
      const required = `required-${state.choice.kind === "command" ? "commandPath" : "agentId"}`;
      if (nameProblem !== null) return "label";
      if (requiredProblem !== null) return required;
      return rejectedField ?? "instance-id";
    }
    set({ saving: true, saveError: null });
    const outcome = await deps.create(
      details.instanceId,
      NewProvider.newProviderInstance({
        driver: details.driver,
        label: details.label,
        accentColor: details.draft.accentColor,
        instanceIdOverride: details.draft.instanceIdOverride,
        config: details.draft.config,
        environment: details.draft.environment,
      }),
      { dialogClosed },
    );
    if (!outcome.created) {
      set({ saving: false, saveError: outcome.error });
      return null;
    }
    deps.created(details.instanceId);
    // Closing does not stop a save on its way; nothing is left to close then.
    if (!disposed) deps.close();
    return null;
  }

  return {
    state: (): AddProviderState => state,
    view,

    /** Starts the registry listing the Provider step shows. */
    start(): void {
      if (view().agentsAllowed) void runSearch("");
    },
    dispose(): void {
      disposed = true;
      searchToken += 1;
      clearSearchTimer();
    },

    selectDriver(driver: ProviderDriverKind | string): void {
      if (state.registry.preparingId === null) set({ selectedDriver: ProviderDriverKind.make(driver) });
    },
    goToStep(step: 0 | 1): void {
      if (step === state.step) return;
      if (step === 0) back();
      else next();
    },
    /** Run a local command / Enter a registry ID. */
    openManual(kind: "command" | "agentId"): void {
      if (state.registry.preparingId === null) openDetails({ kind });
    },
    pressFooter(id: FooterButtonId): void {
      if (id === "cancel") deps.close();
      else if (id === "back") back();
      else if (id === "next") next();
      else void submit();
    },
    cancel(): void {
      deps.close();
    },
    submit,

    setLabel(label: string): void {
      updateDraft({ label });
    },
    setInstanceId(instanceIdOverride: string): void {
      updateDraft({ instanceIdOverride });
    },
    /** A colour `#rrggbb`, or "" to clear it. */
    setAccentColor(accentColor: string): void {
      updateDraft({ accentColor });
    },
    setConfig(config: Record<string, unknown> | undefined): void {
      updateDraft({ config });
    },
    setEnvironmentRows(rows: ReadonlyArray<EnvironmentDraftRow>): void {
      const published = ProviderEnvironmentVariables.publishEnvironmentRows(rows);
      updateDraft({ environmentRows: rows, ...(published === null ? {} : { environment: published }) });
    },
    toggleAdvanced(): void {
      set({ advancedOpen: !state.advancedOpen });
    },
    setCodexAccount(codexAccount: "cli" | "chatgpt"): void {
      set({ codexAccount });
    },

    // The ACP Registry.
    typeRegistryQuery(text: string): void {
      const value = text.slice(0, ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH);
      setRegistry({ text: value, prepareError: null });
      clearSearchTimer();
      searchTimer = setTimeout(() => {
        searchTimer = null;
        if (value.trim() !== state.registry.submitted) void runSearch(value.trim());
      }, deps.searchDebounceMs ?? REGISTRY_SEARCH_DEBOUNCE_MS);
    },
    /** Enter in the search box: searches at once, and reloads the query that already ran. */
    submitRegistryQuery(): Promise<void> {
      clearSearchTimer();
      const trimmed = state.registry.text.trim();
      setRegistry({ text: trimmed, prepareError: null });
      return runSearch(trimmed, trimmed === state.registry.submitted);
    },
    /** Try again. */
    retryRegistrySearch(): void {
      void runSearch(state.registry.submitted, true);
    },
    /** Choose on a registry agent: the environment downloads it, then Details opens for it. */
    async chooseAgent(agent: AcpRegistrySearchAgent): Promise<void> {
      const registry = deps.acpRegistry;
      if (registry === undefined || !deps.environment().canManage || state.registry.preparingId !== null) return;
      setRegistry({ prepareError: null, preparingId: agent.id });
      const outcome = await registry.prepare(agent.id);
      if (disposed) return;
      setRegistry({ preparingId: null });
      if (outcome.ok) {
        const { agentId, version, distribution } = outcome.result;
        openDetails({ kind: "agent", agent: { ...agent, id: agentId, version, distribution } });
      } else if (!outcome.interrupted) {
        setRegistry({ prepareError: { agentId: agent.id, message: outcome.error } });
      }
    },

    // The Add ChatGPT account screen.
    setChatGptName(name: string): void {
      set({ chatgpt: { ...state.chatgpt, name } });
    },
    async createChatGptAccount(): Promise<void> {
      const name = state.chatgpt.name.trim();
      if (state.chatgpt.pending || state.chatgpt.instanceId !== null || !name || !deps.environment().canManage) return;
      set({ chatgpt: { ...state.chatgpt, pending: true, error: null } });
      const instanceId = NewProvider.newChatGptAccountId(deps.randomUUID());
      const outcome = await deps.addChatGptAccount(instanceId, NewProvider.newChatGptAccount(name), { dialogClosed });
      if (!outcome.created) {
        set({ chatgpt: { ...state.chatgpt, pending: false, error: outcome.error } });
        return;
      }
      deps.created(instanceId);
      set({ chatgpt: { ...state.chatgpt, pending: false, instanceId } });
      // Web renders the account's setup with `autoStart`.
      if (!disposed) deps.watchSignIn(instanceId, { autoStart: {} });
    },
  };
}
