/**
 * Pure rules of the Add provider wizard:
 * - the step lists, identity drafts and `resolveWizardNavigation` family  AddProviderInstanceDialog.logic.ts
 * - `validateInstanceId`, `deriveWizardInstanceId`, the driver lists, the ACP selection error and
 *   `buildProviderInstance`                                               AddProviderInstanceDialog.tsx
 * Differential tests (tui/test/differential/addProviderLogic.test.ts) run the web module next to these.
 */
import {
  isManagedDriverAllowed,
  ProviderDriverKind,
  T3Features,
  T3State,
  type AcpRegistrySearchAgent,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
} from "../t3-bridge/index.ts";
import { readProviderConfigString } from "./providerSettingsFields.ts";

export type WizardNavigation =
  | { readonly kind: "navigate"; readonly step: number }
  | { readonly kind: "blocked"; readonly step: number; readonly error: string };

const IDENTITY_STEP = 1;
const ACP_REGISTRY_IDENTITY_STEP = 1;

export const ADD_PROVIDER_WIZARD_STEPS = ["Provider", "Identity", "Config"] as const;
export const ACP_REGISTRY_WIZARD_STEPS = ["Provider", "Identity", "Sign in"] as const;
export const LOCAL_ACP_WIZARD_STEPS = ["Provider", "Identity"] as const;

export interface ProviderIdentityDraft {
  readonly label: string;
  readonly accentColor: string;
  readonly instanceIdOverride: string | null;
}

const EMPTY_PROVIDER_IDENTITY_DRAFT: ProviderIdentityDraft = { label: "", accentColor: "", instanceIdOverride: null };

export function updateProviderIdentityDraft(
  drafts: Readonly<Record<string, ProviderIdentityDraft>>,
  driver: string,
  update: Partial<ProviderIdentityDraft>,
): Record<string, ProviderIdentityDraft> {
  return { ...drafts, [driver]: { ...(drafts[driver] ?? EMPTY_PROVIDER_IDENTITY_DRAFT), ...update } };
}

export function isConfiguredAcpRegistryAgent(
  instances: Readonly<Record<string, { readonly driver: string; readonly config?: unknown }>>,
  agentId: string,
): boolean {
  return Object.values(instances).some((instance) => {
    if (instance.driver !== "acpRegistry" || !instance.config || typeof instance.config !== "object") return false;
    const config = instance.config as Record<string, unknown>;
    return config.source !== "local" && config.agentId === agentId;
  });
}

export function resolveWizardNavigation(
  currentStep: number,
  requestedStep: number,
  stepCount: number,
  validation: {
    readonly instanceIdError: string | null;
    readonly identityStep?: number;
    readonly prerequisite?: { readonly step: number; readonly error: string | null };
  },
): WizardNavigation {
  const lastStep = Math.max(0, stepCount - 1);
  const targetStep = Math.max(0, Math.min(lastStep, requestedStep));
  const identityStep = validation.identityStep ?? IDENTITY_STEP;
  const prerequisite = validation.prerequisite;

  if (prerequisite?.error && currentStep <= prerequisite.step && targetStep > prerequisite.step) {
    return { kind: "blocked", step: Math.min(prerequisite.step, lastStep), error: prerequisite.error };
  }

  const movesForwardPastIdentity = currentStep <= identityStep && targetStep > identityStep;
  if (movesForwardPastIdentity && validation.instanceIdError !== null) {
    return { kind: "blocked", step: Math.min(identityStep, lastStep), error: validation.instanceIdError };
  }

  return { kind: "navigate", step: targetStep };
}

export function resolveAcpRegistryWizardNavigation(
  currentStep: number,
  requestedStep: number,
  validation: { readonly instanceIdError: string | null; readonly selectionError: string | null },
): WizardNavigation {
  return resolveWizardNavigation(currentStep, requestedStep, ACP_REGISTRY_WIZARD_STEPS.length, {
    instanceIdError: validation.instanceIdError,
    identityStep: ACP_REGISTRY_IDENTITY_STEP,
    prerequisite: { step: 0, error: validation.selectionError },
  });
}

const INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

export function validateInstanceId(id: string, existing: ReadonlySet<string>): string | null {
  if (id.length === 0) return "Instance ID is required.";
  if (id.length > 64) return "Instance ID must be 64 characters or fewer.";
  if (!INSTANCE_ID_PATTERN.test(id)) {
    return "Instance ID must start with a letter and use only letters, digits, '-', or '_'.";
  }
  if (existing.has(id)) return `An instance named '${id}' already exists.`;
  return null;
}

/** Codex and Claude's default ids are reserved because they run before configuration. */
export function reservedInstanceIds(providerInstances: Readonly<Record<string, unknown>> | undefined): ReadonlySet<string> {
  return new Set(["codex", "claudeAgent", ...Object.keys(providerInstances ?? {})]);
}

/** The instance id a label produces: the driver's own id for its default label, else `<driver>_<slug>`. */
export function deriveWizardInstanceId(input: {
  readonly driver: string;
  readonly driverLabel: string;
  readonly label: string;
  readonly existingIds: ReadonlySet<string>;
}): string {
  const { driver, driverLabel, label, existingIds } = input;
  return T3Features.ProviderInstanceIds.deriveAvailableInstanceId(
    (candidateLabel) => {
      const fallback = driver === ACP_REGISTRY_DRIVER ? `${driver}_custom` : driver;
      if (candidateLabel === driverLabel) return fallback;
      return T3Features.ProviderInstanceIds.deriveInstanceId(driver, candidateLabel) || fallback;
    },
    label,
    existingIds,
  );
}

export const ACP_REGISTRY_DRIVER = "acpRegistry";
export const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make(ACP_REGISTRY_DRIVER);
export const CODEX_DRIVER_KIND = ProviderDriverKind.make("codex");

type ProviderClientDefinition = (typeof T3Features.ProviderClients.providerClients.definitions)[number];

export interface WizardDriverOptions {
  readonly featured: readonly ProviderClientDefinition[];
  readonly more: readonly ProviderClientDefinition[];
  /** The ACP Registry is offered under Show more. */
  readonly acpRegistryAllowed: boolean;
}

/** Drivers the administrator's policy leaves out are not offered at all. */
export function wizardDriverOptions(policy: ManagedPolicySummary | undefined): WizardDriverOptions {
  const drivers = T3Features.ProviderClients.providerClients.definitions.filter(
    (option) => option.driverKind !== ACP_REGISTRY_DRIVER_KIND && isManagedDriverAllowed(policy, option.driverKind),
  );
  return {
    featured: drivers.filter((option) => option.featured !== false),
    more: drivers.filter((option) => option.featured === false),
    acpRegistryAllowed: isManagedDriverAllowed(policy, ACP_REGISTRY_DRIVER_KIND),
  };
}

export function initialWizardDriver(options: WizardDriverOptions): string {
  return (
    (options.featured[0] ?? options.more[0])?.driverKind ?? (options.acpRegistryAllowed ? ACP_REGISTRY_DRIVER : CODEX_DRIVER_KIND)
  );
}

/** What the wizard needs of the registry agents it lists: ones the first-class drivers already cover are left out. */
export function registryResultAgents(agents: readonly AcpRegistrySearchAgent[]): readonly AcpRegistrySearchAgent[] {
  const firstClass = new Set(
    T3Features.ProviderClients.providerClients.definitions.flatMap((definition) => definition.acpRegistryAgentIds ?? []),
  );
  return agents.filter((agent) => !firstClass.has(agent.id));
}

/** Why the ACP step cannot move on, or null when an agent (or a local executable) is chosen. */
export function acpSelectionError(input: {
  readonly isLocalAcp: boolean;
  readonly localCommandPath: string;
  readonly hasSelectedAgent: boolean;
  readonly isManualAcpConfiguration: boolean;
  readonly manualAgentId: string;
}): string | null {
  if (input.isLocalAcp) return input.localCommandPath.length > 0 ? null : "Executable is required.";
  return input.hasSelectedAgent || (input.isManualAcpConfiguration && input.manualAgentId.length > 0)
    ? null
    : "Select an ACP or configure one manually.";
}

/** The trimmed string at `key` of a config draft. */
export function trimmedConfigString(config: unknown, key: string): string {
  return readProviderConfigString(config, key).trim();
}

export const normalizeProviderAccentColor = T3State.ProviderInstanceDisplayState.normalizeProviderAccentColor;

/** The instance `handleSave` creates. */
export function buildProviderInstance(input: {
  readonly driver: string;
  readonly label: string;
  readonly accentColor: string;
  readonly config: Readonly<Record<string, unknown>> | undefined;
  /** Variables of a local ACP instance; other instances never carry any. */
  readonly environment: readonly ProviderInstanceEnvironmentVariable[] | null;
}): ProviderInstanceConfig {
  const config = input.driver === "codex" ? { ...input.config, setupMode: "existing" } : (input.config ?? {});
  const normalizedAccentColor = normalizeProviderAccentColor(input.accentColor);
  const label = input.label.trim();
  return {
    driver: ProviderDriverKind.make(input.driver),
    enabled: true,
    ...(label.length > 0 ? { displayName: label } : {}),
    ...(normalizedAccentColor ? { accentColor: normalizedAccentColor } : {}),
    ...(Object.keys(config).length > 0 ? { config } : {}),
    ...(input.environment !== null && input.environment.length > 0 ? { environment: input.environment } : {}),
  } as ProviderInstanceConfig;
}

const MULTIPLE_ACCOUNTS_PROVIDER_NAMES = new Map<string, string>([
  ["codex", "Codex"],
  ["claudeAgent", "Claude"],
]);
export const MULTIPLE_ACCOUNTS_FAQ_URL =
  "https://github.com/pingdotgg/t3code/blob/main/docs/user/faq.md#can-i-add-a-bunch-of-accounts-for-one-provider";

/** MultipleAccountsNote: shown while adding a Claude or Codex account when one is already signed in. */
export function multipleAccountsNote(
  providers: ReadonlyArray<{ readonly driver: string; readonly auth: { readonly status: string } }>,
  driver: string,
): string | null {
  const name = MULTIPLE_ACCOUNTS_PROVIDER_NAMES.get(driver);
  if (name === undefined || !providers.some((provider) => provider.driver === driver && provider.auth.status === "authenticated")) {
    return null;
  }
  return `We do not recommend managing multiple ${name} accounts in T3 Code.`;
}
