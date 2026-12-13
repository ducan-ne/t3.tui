/**
 * The Add provider wizard (web's AddProviderInstanceDialog: Provider → Identity → Config, the ACP Registry
 * search under "Show more", and "Connect a ChatGPT account instead"). The state and every rule live in
 * state/addProviderWizard.ts; this draws it. Clicks become keys: ↑/↓ move between controls, ←/→ move along
 * a row or change a select, Enter presses (in a text field it submits), Space presses a switch, Esc cancels.
 * The body scrolls to keep the focused control in view. After a create that continues to sign-in the wizard
 * stays open on web's sign-in step (ProviderWizardAuthenticationStep.tsx), drawn from providerWizardSignIn.ts
 * with the sign-in dialog's body; Tab / Shift+Tab move between its controls like the arrows.
 */
import {
  center,
  definePrimitive,
  drawBox,
  type Frame,
  Input,
  paint,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";

import { MULTIPLE_ACCOUNTS_FAQ_URL, isConfiguredAcpRegistryAgent, normalizeProviderAccentColor } from "../state/addProviderLogic.ts";
import {
  createAddProviderWizard,
  type AddProviderEnvironment,
  type AddProviderView,
  type AddProviderWizard,
} from "../state/addProviderWizard.ts";
import { isWebUrl } from "../state/providerAuthFlow.ts";
import type { SignInSource } from "../state/providerWizardSignIn.ts";
import {
  addCommandArgument,
  clearSecretField,
  commitTextField,
  configuredCommandArgs,
  editCommandArgument,
  newEnvironmentDraftRow,
  nextConfigForSelect,
  nextProviderConfigWithFieldValue,
  publishEnvironmentRows,
  readProviderConfigBoolean,
  readProviderConfigString,
  readSecretState,
  readSelectValue,
  REJECTED_FIELD_TEXT,
  removeCommandArgument,
  type EnvironmentDraftRow,
  type ManagedInstanceLocks,
  type ProviderSettingsFieldModel,
} from "../state/providerSettingsFields.ts";
import { encodeKeyToVt } from "../terminal/index.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import { drawAuthTerminal, freshAuthBodyState, type AuthBodyState, type BodyItem } from "./providerAuthBody.ts";
import { sessionBodyItems, signInStepItems, type SignInItemsInput } from "./providerWizardSignIn.ts";
import type { T3Styles } from "./theme.ts";
import type { T3AppRenderOptions, TuiAppActions, TuiAppState } from "./types.ts";

const FALLBACK_ACCENT_COLOR = "#2563eb";

type Tone = "text" | "muted" | "danger" | "warning" | "success" | "accent";

interface Button {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean;
  readonly tone?: "accent" | "danger" | "muted";
}

type Item =
  | { readonly kind: "text"; readonly text: string; readonly tone: Tone; readonly bold?: boolean }
  | { readonly kind: "gap" }
  | {
      readonly kind: "option";
      readonly id: string;
      readonly label: string;
      readonly badge?: string | undefined;
      readonly selected: boolean;
      readonly disabled: boolean;
      readonly press: () => void;
    }
  | { readonly kind: "buttons"; readonly prefix?: string; readonly buttons: readonly Button[] }
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly disabled: boolean;
      readonly cycle: (delta: 1 | -1) => void;
    }
  | {
      readonly kind: "switch";
      readonly id: string;
      readonly label: string;
      readonly checked: boolean;
      readonly disabled: boolean;
      readonly toggle: () => void;
    }
  | {
      readonly kind: "field";
      readonly id: string;
      readonly label: string;
      readonly description?: string | undefined;
      readonly value: string;
      readonly placeholder: string;
      readonly secret: boolean;
      readonly disabled: boolean;
      /** `live` fields write on every keystroke; `draft` fields commit on Enter or when focus leaves. */
      readonly mode: "live" | "draft";
      readonly onChange: (value: string) => void;
      readonly submit?: () => void;
      readonly error?: string | undefined;
      /** A colour drawn after the label. */
      readonly swatch?: `#${string}` | undefined;
    }
  | { readonly kind: "terminal"; readonly id: string; readonly disabled: boolean };

interface Control {
  readonly id: string;
  readonly kind: "button" | "option" | "select" | "switch" | "field" | "terminal";
  readonly zone: "header" | "body" | "footer";
  readonly row: number;
  readonly col: number;
  readonly disabled: boolean;
  readonly top: number;
  readonly press: () => void;
  readonly cycle?: (delta: 1 | -1) => void;
}

interface DialogView {
  modal: unknown;
  wizard: AddProviderWizard;
  /** The latest state and actions, read by the wizard's dependencies. */
  live: { state: TuiAppState; actions: TuiAppActions; options: T3AppRenderOptions };
  focus: string;
  contextKey: string;
  scroll: number;
  drafts: Record<string, string>;
  /** Draft fields whose commit was rejected, by id. */
  rejected: Record<string, boolean>;
  commits: Map<string, () => void>;
  inputs: Map<string, { readonly edit: (key: Key) => boolean }>;
  /** The sign-in step's body state (shared with the sign-in dialog's body) and its Setup section's own state. */
  body: AuthBodyState;
  setupSections: Record<string, unknown>;
  /** The dialog asked to close itself: the new ChatGPT account connected. */
  closing: boolean;
}

const views = new WeakMap<Frame, DialogView>();

interface HitProps extends RootProps {
  readonly onPress: () => void;
}

const Hit = definePrimitive({
  name: "t3-add-provider-hit",
  state: (_context: PrimitiveContext<HitProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", { focusable: false, press: (part) => part.props.onPress() });
    return { Root, Area };
  },
});

interface KeysProps extends RootProps {
  readonly onKey: (key: Key) => boolean;
}

const Keys = definePrimitive({
  name: "t3-add-provider-keys",
  state: (_context: PrimitiveContext<KeysProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      focusable: true,
      trap: true,
      // Tab moves between the dialog's controls like ↓ (and Shift+Tab like ↑); the app's focus order is not used.
      acceptsTab: true,
      // Ctrl+C is never captured by a modal: it falls through so the app can quit.
      keys: (key, part) => (key.ctrl && key.name === "char" && key.text.toLowerCase() === "c" ? false : part.props.onKey(key)),
    });
    return { Root, Trap };
  },
});

export function addProviderDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(30, Math.min(84, boundary.columns - 4)), Math.max(14, Math.min(32, boundary.rows - 2)));
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

type ModalOf = Extract<TuiAppState["modal"], { readonly kind: "add-provider" }>;

function readEnvironment(state: TuiAppState, modal: ModalOf): AddProviderEnvironment {
  const environment = (state.environments ?? []).find((candidate) => candidate.environmentId === modal.environmentId);
  const config = environment?.serverConfig;
  return {
    environmentLabel: environment?.label ?? modal.environmentId,
    providerInstances: (config?.settings?.providerInstances ?? {}) as AddProviderEnvironment["providerInstances"],
    managedPolicy: config?.managedPolicy,
    canManage: environment?.providersManageAllowed === true,
    providers: config?.providers ?? [],
  };
}

/** The created instance's entry in the provider list and the sign-in session the runtime opened for it. */
function readSignInSource(state: TuiAppState, environmentId: string, instanceId: string): SignInSource {
  const config = (state.environments ?? []).find((candidate) => candidate.environmentId === environmentId)?.serverConfig;
  const session = state.providerAuth?.instanceId === instanceId ? state.providerAuth : null;
  return {
    provider: config?.providers?.find((candidate) => String(candidate.instanceId) === instanceId),
    auth: session?.auth ?? null,
    authError: session?.authError ?? null,
  };
}

function viewFor(frame: Frame, state: TuiAppState, actions: TuiAppActions, options: T3AppRenderOptions): DialogView {
  let view = views.get(frame);
  if (view !== undefined && view.modal === state.modal) {
    view.live = { state, actions, options };
    return view;
  }
  view?.wizard.dispose();
  if (state.modal.kind !== "add-provider") throw new Error("The Add provider dialog renders only for its modal.");
  const modal = state.modal;
  const live = { state, actions, options };
  const dialog: DialogView = {
    modal,
    live,
    wizard: undefined as unknown as AddProviderWizard,
    focus: "",
    contextKey: "",
    scroll: 0,
    drafts: {},
    rejected: {},
    commits: new Map(),
    inputs: new Map(),
    body: freshAuthBodyState(),
    setupSections: {},
    closing: false,
  };
  const finish = (next: () => void) => {
    // The sign-in session ends with the step; the flow itself keeps running on the server, as in web.
    if (dialog.wizard.state().createdInstanceId !== null) dialog.live.actions.addProviderWizard?.watchSignIn(modal.environmentId, null);
    dialog.body.terminal?.emulator.dispose();
    dialog.wizard.dispose();
    next();
  };
  dialog.wizard = createAddProviderWizard({
    environment: () => readEnvironment(dialog.live.state, modal),
    create: async (instanceId, instance, createOptions) =>
      (await dialog.live.actions.providerInstances?.create(modal.environmentId as never, instanceId as never, instance, createOptions)) ?? false,
    addChatGptAccount: async (instanceId, instance) =>
      (await dialog.live.actions.providerInstances?.addChatGptAccount(modal.environmentId as never, instanceId as never, instance)) ?? false,
    created: (instanceId) => dialog.live.actions.addProviderWizard?.created(modal.environmentId, instanceId),
    watchSignIn: (instanceId, signInOptions) =>
      dialog.live.actions.addProviderWizard?.watchSignIn(modal.environmentId, instanceId, signInOptions),
    signInSource: (instanceId) => readSignInSource(dialog.live.state, modal.environmentId, instanceId),
    close: () => finish(() => dialog.live.actions.setModal(modal.returnTo === undefined ? { kind: "none" } : { kind: modal.returnTo })),
    ...(actions.acpRegistry === undefined
      ? {}
      : {
          acpRegistry: {
            search: (query: string) => dialog.live.actions.acpRegistry!.search(modal.environmentId, query),
            prepare: (agentId: string) => dialog.live.actions.acpRegistry!.prepare(modal.environmentId, agentId),
          },
        }),
    randomUUID: () => crypto.randomUUID(),
    // Never redraw from inside a render: the wizard starts its registry search while the dialog draws.
    changed: () => queueMicrotask(() => frame.redraw()),
  });
  views.set(frame, dialog);
  dialog.wizard.start();
  return dialog;
}

const providerLabel = (view: AddProviderView, option: { readonly label: string }) => option.label || view.driverOption.label;

export function renderAddProviderDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions = {},
): void {
  if (state.modal.kind !== "add-provider") return;
  const modalEnvironmentId = state.modal.environmentId;
  const dialog = viewFor(frame, state, actions, options);
  const { wizard } = dialog;
  const wizardState = wizard.state();
  const view = wizard.view();
  const palette = styles.surfaces.modal;
  const tones: Record<Tone, number> = {
    text: palette.text,
    muted: palette.muted,
    danger: palette.danger,
    warning: palette.warning,
    success: palette.success,
    accent: palette.accent,
  } as never;
  const environment = readEnvironment(state, state.modal);
  const rect = addProviderDialogRect(frame.rect);
  paint(frame, rect, styles.modalFrame);

  const onChatGpt = wizardState.screen === "chatgpt";
  const createdId = wizardState.createdInstanceId;
  if (view.chatGptConnected && !dialog.closing) {
    // web's AddCodexAccountDialog closes once the account connects; never change the modal inside a render.
    dialog.closing = true;
    queueMicrotask(() => wizard.cancel());
  }
  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: palette.border,
    title: onChatGpt ? (createdId === null ? "Add ChatGPT account" : `ChatGPT - ${wizardState.chatgpt.name.trim()}`) : "Add provider",
    titleStyle: palette.bold,
  });
  if (body.rows < 8 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    "t3-add-provider-backdrop",
    () => {
      if (!pointInsideRect(frame, rect)) wizard.cancel();
    },
    {
      label: "Dismiss add provider dialog",
      onKey: (key) => {
        if (key.name !== "escape" || !key.alone) return false;
        wizard.cancel();
        return true;
      },
    },
  );

  const open = (url: string) => {
    if (isWebUrl(url)) options.onOpenExternalUrl?.(url);
  };
  const redraw = () => frame.redraw();

  // Draft fields commit when focus leaves them or on Enter.
  const commitDraft = (id: string) => dialog.commits.get(id)?.();
  const focusTo = (id: string) => {
    if (dialog.focus !== id) commitDraft(dialog.focus);
    dialog.focus = id;
  };

  const context = `${wizardState.screen}:${wizardState.step}:${wizardState.driver}:${wizardState.isManualAcpConfiguration}:${view.isLocalAcp}:${createdId ?? ""}`;
  if (dialog.contextKey !== context) {
    dialog.contextKey = context;
    dialog.focus = "";
    dialog.scroll = 0;
    dialog.drafts = {};
    dialog.rejected = {};
    dialog.commits.clear();
  }

  const items = onChatGpt ? chatGptItems() : wizardItems();
  const header = onChatGpt ? [] : stepButtons();
  const footer = footerButtons();

  // ---- Items -------------------------------------------------------------------------------------------------

  /** The sign-in step of the instance the wizard created (ProviderWizardAuthenticationStep.tsx). */
  function signInInput(): SignInItemsInput {
    const instanceId = createdId ?? "";
    const source = readSignInSource(state, modalEnvironmentId, instanceId);
    return {
      step: view.signIn!,
      state,
      actions,
      environmentId: modalEnvironmentId,
      environmentLabel: environment.environmentLabel,
      instanceId,
      provider: source.provider,
      instance: environment.providerInstances[instanceId],
      authView: state.providerAuth?.instanceId === instanceId ? state.providerAuth : null,
      body: dialog.body,
      setupView: {
        state: { sections: dialog.setupSections },
        update: (patch) => {
          dialog.setupSections = { ...patch.sections };
          redraw();
        },
        focusRow: (rowId) => {
          dialog.focus = rowId;
        },
      },
      open,
      redraw,
    };
  }

  /** A body item of the sign-in step as the wizard draws it. */
  function fromBodyItem(item: BodyItem): Item {
    if (item.kind !== "field") return item;
    return {
      kind: "field",
      id: item.id,
      label: item.label,
      value: dialog.body.values[item.id] ?? "",
      placeholder: item.placeholder,
      secret: item.secret,
      disabled: item.disabled,
      mode: "live",
      onChange: (value) => {
        dialog.body.values = { ...dialog.body.values, [item.id]: value };
      },
      submit: item.submit,
    };
  }

  function chatGptItems(): Item[] {
    const chatgpt = wizardState.chatgpt;
    // The account exists: its sign-in is CodexSetupSection's managed card, in the sign-in dialog's body, once the
    // provider list has its setup; Cancel of the sign-in closes the dialog (web's `onSignInCancelled`).
    if (createdId !== null) {
      if (readSignInSource(state, modalEnvironmentId, createdId).provider?.setup === undefined) {
        return [
          { kind: "text", text: "Codex runtime", tone: "text" },
          { kind: "text", text: "Preparing managed setup.", tone: "muted" },
        ];
      }
      return sessionBodyItems({ ...signInInput(), onSignInCancelled: () => wizard.cancel() }).map(fromBodyItem);
    }
    return [
      { kind: "text", text: "Each account has its own Codex instance and sign-in. Choose the other account on the sign-in page.", tone: "muted" },
      { kind: "gap" },
      {
        kind: "field",
        id: "chatgpt-name",
        label: "Account name",
        description: "Shown in the provider list and model picker.",
        value: chatgpt.name,
        placeholder: "e.g. Personal or Work",
        secret: false,
        disabled: chatgpt.pending,
        mode: "live",
        onChange: (value) => wizard.setChatGptName(value),
        submit: () => void wizard.createChatGptAccount(),
      },
      ...(view.multipleAccountsNote === null ? [] : multipleAccountsItems()),
    ];
  }

  function multipleAccountsItems(): Item[] {
    return [
      { kind: "gap" },
      { kind: "text", text: view.multipleAccountsNote ?? "", tone: "warning" },
      { kind: "buttons", buttons: [{ id: "more-info", label: "More info", tone: "muted", run: () => open(MULTIPLE_ACCOUNTS_FAQ_URL) }] },
    ];
  }

  function stepButtons(): Button[] {
    return view.steps.map((step, index) => {
      const summary = index < wizardState.step ? view.summaries[index] : null;
      return {
        id: `step-${index}`,
        label: `${index + 1} ${step}${summary ? `: ${truncate(summary, 14)}` : ""}`,
        tone: index === wizardState.step ? "accent" : "muted",
        disabled: wizardState.saving || view.isPreparing || createdId !== null,
        run: () => wizard.navigateToStep(index),
      } satisfies Button;
    });
  }

  function wizardItems(): Item[] {
    if (createdId !== null) return signInStepItems(signInInput()).map(fromBodyItem);
    if (wizardState.step === 0) return providerStepItems();
    if (wizardState.step === 1) return identityItems();
    return view.isAcpRegistry ? [] : configItems();
  }

  function optionItem(option: { readonly driverKind: string; readonly label: string; readonly badgeLabel?: string | undefined }): Item {
    return {
      kind: "option",
      id: `driver-${option.driverKind}`,
      label: providerLabel(view, option),
      badge: option.badgeLabel,
      selected: view.driverOption.driverKind === option.driverKind && !view.isAcpRegistry,
      disabled: view.isPreparing,
      press: () => wizard.selectDriver(option.driverKind),
    };
  }

  function providerStepItems(): Item[] {
    const result: Item[] = [{ kind: "text", text: "Provider", tone: "text", bold: true }];
    for (const option of view.options.featured) result.push(optionItem(option));
    if (view.multipleAccountsNote !== null) result.push(...multipleAccountsItems());
    if (view.offerChatGptAccount) {
      result.push({
        kind: "buttons",
        buttons: [{ id: "connect-chatgpt", label: "Connect a ChatGPT account instead", tone: "muted", run: () => wizard.connectChatGptAccount() }],
      });
    }
    if (view.options.more.length > 0 || view.options.acpRegistryAllowed) {
      result.push({
        kind: "buttons",
        buttons: [
          {
            id: "show-more",
            label: wizardState.showMore ? "Show less ▴" : "Show more ▾",
            tone: "muted",
            run: () => wizard.setShowMore(!wizardState.showMore),
          },
        ],
      });
      if (wizardState.showMore) {
        result.push({ kind: "gap" });
        for (const option of view.options.more) result.push(optionItem(option));
        if (view.options.acpRegistryAllowed) {
          result.push({ kind: "gap" }, { kind: "text", text: "── Or choose from ACP Registry ──", tone: "muted" });
          result.push(...(wizardState.isManualAcpConfiguration && view.isAcpRegistry ? manualAcpItems() : registryItems()));
          if (view.isAcpRegistry && wizardState.hasAttemptedSubmit && view.acpSelectionError !== null) {
            result.push({ kind: "text", text: view.acpSelectionError, tone: "danger" });
          }
        }
      }
    }
    return result;
  }

  function registryItems(): Item[] {
    const registry = wizardState.registry;
    const busy = registry.preparingId !== null;
    const result: Item[] = [
      {
        kind: "field",
        id: "registry-search",
        label: "Search ACP Registry",
        value: registry.text,
        placeholder: "Search agents…",
        secret: false,
        disabled: busy,
        mode: "live",
        onChange: (value) => wizard.typeRegistryQuery(value),
        submit: () => void wizard.submitRegistryQuery(),
      },
      {
        kind: "buttons",
        buttons: [
          { id: "acp-manual", label: "Enter manually", tone: "muted", disabled: busy, run: () => wizard.manualAcpConfiguration() },
          { id: "acp-local", label: "Local ACP command", disabled: busy, run: () => wizard.localAcpConfiguration() },
        ],
      },
    ];
    const failure = registry.prepareError ?? registry.error;
    if (failure !== null) result.push({ kind: "text", text: failure, tone: "danger" });
    if (registry.loading) result.push({ kind: "text", text: registry.results === null ? "Searching the registry..." : "Refreshing ACP Registry results.", tone: "muted" });
    if (registry.results !== null) {
      if (registry.results.length === 0) {
        result.push({ kind: "text", text: "No compatible agents found. Try a broader search.", tone: "muted" });
      }
      for (const agent of registry.results) {
        const added = isConfiguredAcpRegistryAgent(environment.providerInstances, agent.id);
        const preparing = registry.preparingId === agent.id;
        const aboutUrl = agent.website || agent.repository;
        result.push({
          kind: "buttons",
          prefix: agent.name,
          buttons: [
            ...(aboutUrl ? [{ id: `about-${agent.id}`, label: "About", tone: "muted" as const, run: () => open(aboutUrl) }] : []),
            {
              id: `add-${agent.id}`,
              label: added ? "Added" : preparing ? (agent.distribution === "binary" ? "Downloading" : "Preparing") : "Add",
              disabled: !environment.canManage || busy || added,
              run: () => void wizard.prepareAgent(agent),
            },
          ],
        });
        if (agent.description) result.push({ kind: "text", text: `  ${agent.description}`, tone: "muted" });
      }
    }
    return result;
  }

  function manualAcpItems(): Item[] {
    return [
      {
        kind: "buttons",
        prefix: view.isLocalAcp ? "Local ACP command  " : "Enter manually  ",
        buttons: [{ id: "acp-search", label: "Search registry", tone: "muted", run: () => wizard.searchRegistryAgain() }],
      },
      {
        kind: "text",
        text: view.isLocalAcp
          ? `Run an installed ACP executable on ${environment.environmentLabel}.`
          : "Enter an official registry ID and any local executable or auth override.",
        tone: "muted",
      },
      ...settingsFormItems("add-provider-acpRegistry-manual", view.fields, view.configDraft, undefined, (config) => wizard.setConfig(config)),
      ...(view.isLocalAcp ? [...commandArgumentItems(), ...environmentItems()] : []),
    ];
  }

  function identityItems(): Item[] {
    const result: Item[] = [];
    const agent = wizardState.selectedAcp;
    if (view.isAcpRegistry && agent !== null) {
      result.push({ kind: "text", text: agent.name, tone: "text", bold: true }, { kind: "text", text: `v${agent.version} · ${agent.distribution}`, tone: "muted" });
      const links: Button[] = [];
      if (agent.website) links.push({ id: "agent-docs", label: "Docs", tone: "muted", run: () => open(agent.website!) });
      if (agent.repository) links.push({ id: "agent-source", label: "Source", tone: "muted", run: () => open(agent.repository!) });
      if (links.length > 0) result.push({ kind: "buttons", buttons: links });
      result.push({ kind: "gap" });
    }
    const accent = normalizeProviderAccentColor(view.accentColor);
    result.push(
      {
        kind: "field",
        id: "label",
        label: "Label",
        description: "Shown in the provider list.",
        value: view.label,
        placeholder: "e.g. Work",
        secret: false,
        disabled: false,
        mode: "live",
        onChange: (value) => wizard.setLabel(value),
        submit: () => wizard.identityEnter(),
      },
      {
        kind: "field",
        id: "instance-id",
        label: "Instance ID",
        description: "Letters, digits, '-', or '_'.",
        value: view.instanceId,
        placeholder: `${wizardState.driver}_work`,
        secret: false,
        disabled: false,
        mode: "live",
        onChange: (value) => wizard.setInstanceId(value),
        submit: () => wizard.identityEnter(),
        error: view.showInstanceIdError ? (view.instanceIdError ?? undefined) : undefined,
      },
      {
        kind: "field",
        id: "accent-color",
        label: "Accent color",
        description: "Optional marker shown in the picker. A hex colour like #2563eb.",
        value: view.accentColor,
        placeholder: "#rrggbb",
        secret: false,
        disabled: false,
        mode: "draft",
        onChange: (value) => {
          const trimmed = value.trim();
          const next = trimmed === "" ? "" : normalizeProviderAccentColor(trimmed);
          if (next === undefined) {
            dialog.rejected["accent-color"] = true;
            return;
          }
          delete dialog.rejected["accent-color"];
          wizard.setAccentColor(next);
        },
        error: dialog.rejected["accent-color"] ? "Enter a colour like #2563eb. It was not saved." : undefined,
        swatch: accent as `#${string}` | undefined,
      },
      {
        kind: "buttons",
        buttons: [
          accent === undefined
            ? { id: "accent-add", label: "Add color", tone: "muted", run: () => wizard.setAccentColor(FALLBACK_ACCENT_COLOR) }
            : { id: "accent-clear", label: "Clear color", tone: "muted", run: () => wizard.setAccentColor("") },
        ],
      },
    );
    return result;
  }

  function configItems(): Item[] {
    if (view.hasConfigFields) {
      return settingsFormItems(
        `add-provider-${wizardState.driver}`,
        view.fields,
        view.configDraft,
        view.driverLocks,
        (config) => wizard.setConfig(config),
      );
    }
    return [{ kind: "text", text: "This driver has no required configuration. You can add the instance now.", tone: "muted" }];
  }

  /** ProviderSettingsForm in its `settings` variant: one control per schema-derived field. */
  function settingsFormItems(
    idPrefix: string,
    fields: ReadonlyArray<ProviderSettingsFieldModel>,
    config: unknown,
    locks: ManagedInstanceLocks | undefined,
    onChange: (next: Record<string, unknown> | undefined) => void,
  ): Item[] {
    const result: Item[] = [];
    for (const field of fields) {
      const id = `${idPrefix}-${field.key}`;
      if (locks?.configKeys.has(field.key)) {
        const shown = field.secret ? "••••" : readProviderConfigString(config, field.key) || "—";
        result.push({ kind: "text", text: `${field.label}: ${shown}  ${locks.reason}`, tone: "muted" });
        continue;
      }
      if (field.control === "switch") {
        const checked = readProviderConfigBoolean(config, field.key, field.defaultBooleanValue);
        result.push({
          kind: "switch",
          id,
          label: field.label,
          checked,
          disabled: false,
          toggle: () => onChange(nextProviderConfigWithFieldValue(config, field, !checked)),
        });
        if (field.description) result.push({ kind: "text", text: `    ${field.description}`, tone: "muted" });
        continue;
      }
      if (field.control === "select") {
        const choices = field.options ?? [];
        const current = readSelectValue(config, field.key, choices);
        const at = Math.max(0, choices.findIndex((option) => option.value === current));
        result.push({
          kind: "select",
          id,
          label: field.label,
          value: choices[at]?.label ?? current,
          disabled: choices.length === 0,
          cycle: (delta) => {
            const next = choices[(at + delta + choices.length) % choices.length];
            if (next !== undefined) onChange(nextConfigForSelect(config, field, next.value));
          },
        });
        if (field.description) result.push({ kind: "text", text: `    ${field.description}`, tone: "muted" });
        continue;
      }
      if (field.control === "textarea") {
        result.push({
          kind: "field",
          id,
          label: field.label,
          description: field.description,
          value: readProviderConfigString(config, field.key),
          placeholder: field.placeholder ?? "",
          secret: false,
          disabled: false,
          mode: "live",
          onChange: (value) => onChange(nextProviderConfigWithFieldValue(config, field, value)),
        });
        continue;
      }
      if (field.secret) {
        const secret = readSecretState(config, field);
        const savedText = readProviderConfigString(config, field.key);
        const configured = field.acceptsSecretReference ? secret.configured : savedText.length > 0;
        result.push({
          kind: "field",
          id,
          label: field.label,
          description:
            secret.reference === undefined
              ? field.description
              : `Secret reference: ${secret.reference.provider} · ${secret.reference.reference}`,
          value: "",
          placeholder: configured ? "Configured · type to replace" : (field.placeholder ?? ""),
          secret: true,
          disabled: false,
          mode: "draft",
          onChange: (value) => {
            if (value.length > 0) onChange(nextProviderConfigWithFieldValue(config, field, value));
          },
        });
        if (configured) {
          result.push({
            kind: "buttons",
            buttons: [{ id: `${id}-clear`, label: `Clear ${field.label}`, tone: "danger", run: () => onChange(clearSecretField(config, field)) }],
          });
        }
        continue;
      }
      result.push({
        kind: "field",
        id,
        label: field.label,
        description: field.description,
        value: readProviderConfigString(config, field.key),
        placeholder: field.placeholder ?? "",
        secret: field.control === "password",
        disabled: false,
        mode: "draft",
        onChange: (value) => {
          const outcome = commitTextField(config, field, value);
          if (outcome.rejected) {
            dialog.rejected[id] = true;
            return;
          }
          delete dialog.rejected[id];
          onChange(outcome.config);
        },
        error: dialog.rejected[id] ? REJECTED_FIELD_TEXT : undefined,
      });
    }
    return result;
  }

  /** ProviderCommandArguments: one literal argument per row, in launch order. */
  function commandArgumentItems(): Item[] {
    const config = view.configDraft;
    const args = configuredCommandArgs(config);
    const result: Item[] = [
      { kind: "text", text: "Arguments", tone: "text", bold: true },
      { kind: "text", text: "One literal argument per row, in launch order.", tone: "muted" },
    ];
    args.forEach((argument, index) => {
      result.push(
        {
          kind: "field",
          id: `arg-${index}`,
          label: `Argument ${index + 1}`,
          value: argument,
          placeholder: "",
          secret: false,
          disabled: false,
          mode: "draft",
          onChange: (value) => wizard.setConfig(editCommandArgument(config, index, value)),
        },
        {
          kind: "buttons",
          buttons: [{ id: `arg-remove-${index}`, label: `Remove argument ${index + 1}`, tone: "danger", run: () => wizard.setConfig(removeCommandArgument(config, index)) }],
        },
      );
    });
    result.push({ kind: "buttons", buttons: [{ id: "arg-add", label: "Add argument", run: () => wizard.setConfig(addCommandArgument(config)) }] });
    return result;
  }

  /** ProviderEnvironmentSection for a local ACP instance. */
  function environmentItems(): Item[] {
    const rows = wizardState.environmentRows;
    const update = (index: number, patch: Partial<EnvironmentDraftRow>) =>
      wizard.setEnvironmentRows(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
    const result: Item[] = [
      { kind: "gap" },
      { kind: "text", text: "Variables", tone: "text", bold: true },
      { kind: "text", text: "API keys, base URLs, and other per-instance CLI settings.", tone: "muted" },
    ];
    rows.forEach((row, index) => {
      const nameError = publishEnvironmentRows([row]) === null && row.name.trim().length > 0;
      result.push(
        {
          kind: "field",
          id: `env-name-${index}`,
          label: `Environment variable name ${index + 1}`,
          value: row.name,
          placeholder: "VARIABLE_NAME",
          secret: false,
          disabled: false,
          mode: "draft",
          onChange: (value) => update(index, { name: value.trim() }),
          error: nameError ? "Use letters, digits and '_', starting with a letter or '_'." : undefined,
        },
        {
          kind: "field",
          id: `env-value-${index}`,
          label: `Environment variable value ${index + 1}`,
          value: typeof row.value === "string" ? row.value : "",
          placeholder: typeof row.value === "string" ? "value" : "secret reference",
          secret: row.sensitive,
          disabled: false,
          mode: "draft",
          onChange: (value) => update(index, { value }),
        },
        {
          kind: "buttons",
          buttons: [
            {
              id: `env-sensitive-${index}`,
              label: row.sensitive ? "Sensitive" : "Plain text",
              tone: "muted",
              run: () => update(index, { sensitive: !row.sensitive }),
            },
            { id: `env-remove-${index}`, label: "Remove", tone: "danger", run: () => wizard.setEnvironmentRows(rows.filter((_, at) => at !== index)) },
          ],
        },
      );
    });
    result.push({ kind: "buttons", buttons: [{ id: "env-add", label: "Add variable", run: () => wizard.setEnvironmentRows([...rows, newEnvironmentDraftRow()]) }] });
    if (rows.length > 0) {
      result.push({ kind: "text", text: "Sensitive values are stored separately and never returned to the app.", tone: "muted" });
    }
    return result;
  }

  function footerButtons(): Button[] {
    if (onChatGpt && createdId !== null) {
      return [{ id: "chatgpt-finish-later", label: "Finish later", tone: "muted", run: () => wizard.cancel() }];
    }
    if (onChatGpt) {
      const pending = wizardState.chatgpt.pending;
      return [
        { id: "chatgpt-cancel", label: "Cancel", tone: "muted", disabled: pending, run: () => wizard.cancel() },
        {
          id: "chatgpt-continue",
          label: pending ? "Adding account…" : "Continue",
          disabled: pending || wizardState.chatgpt.name.trim().length === 0 || !environment.canManage,
          run: () => void wizard.createChatGptAccount(),
        },
      ];
    }
    return view.footer.map((button) => ({
      id: `footer-${button.id}`,
      label: button.label,
      tone: button.id === "back" || (button.id === "finish" && button.primary !== true) ? "muted" : "accent",
      disabled: button.disabled,
      run: () => wizard.pressFooter(button.id),
    }));
  }

  // ---- Layout ------------------------------------------------------------------------------------------------

  const innerColumns = body.columns - 2;
  const right = body.x + body.columns - 1;
  const hintY = body.y + body.rows - 1;
  const footerY = hintY - 1;
  const descriptionRows = 1;
  const headerY = body.y + descriptionRows;
  const viewportTop = headerY + (header.length > 0 ? 2 : 1);
  const viewport: Rect = { x: body.x, y: viewportTop, columns: body.columns, rows: Math.max(1, footerY - 1 - viewportTop) };
  const wrapped = (value: string, columns = innerColumns) => wrap(value, Math.max(1, columns));

  const controls: Control[] = [];
  const hits: Array<{ id: string; area: Rect; label: string; onPress: () => void }> = [];
  const draws: Array<() => void> = [];
  let rowCounter = 0;

  const description = onChatGpt
    ? ""
    : `Add an account or configure a provider on ${environment.environmentLabel}.`;
  draws.push(() => text(frame, body.x + 1, body.y, truncate(description, innerColumns), palette.muted, body));

  const drawButtons = (buttons: readonly Button[], zone: Control["zone"], y: number, top: number, prefix: string | undefined, visible: boolean) => {
    const row = rowCounter++;
    let x = body.x + 1;
    const labels = buttons.map((button) => `[${button.label}]`);
    const buttonsWidth = labels.reduce((sum, label) => sum + widthOf(label) + 1, 0);
    if (prefix !== undefined) {
      const shown = truncate(prefix, Math.max(4, innerColumns - buttonsWidth - 1));
      const prefixX = x;
      if (visible) draws.push(() => text(frame, prefixX, y, shown, palette.text, zone === "body" ? viewport : body));
      x += widthOf(shown) + 1;
    }
    buttons.forEach((button, col) => {
      const label = labels[col]!;
      const width = Math.min(widthOf(label), Math.max(1, right - x + 1));
      const area: Rect = { x, y, columns: width, rows: 1 };
      const press = () => {
        if (button.disabled === true) return;
        focusTo(button.id);
        button.run();
        redraw();
      };
      controls.push({ id: button.id, kind: "button", zone, row, col, disabled: button.disabled === true, top, press });
      const buttonX = x;
      if (visible) {
        draws.push(() => {
          const focused = dialog.focus === button.id;
          const tone =
            button.disabled === true
              ? palette.subtle
              : focused
                ? styles.popoverSelected
                : button.tone === "danger"
                  ? palette.danger
                  : button.tone === "muted"
                    ? palette.muted
                    : palette.accent;
          text(frame, buttonX, y, truncate(label, width), tone, zone === "body" ? viewport : body);
        });
        hits.push({ id: `t3-add-provider-${button.id}`, area, label: button.label, onPress: press });
      }
      x += widthOf(label) + 1;
    });
  };

  // Header: the step list.
  if (header.length > 0) drawButtons(header, "header", headerY, 0, undefined, true);

  // Body: placed in a virtual column, then drawn through the viewport at the scroll offset.
  interface Placed {
    readonly item: Item;
    readonly y: number;
    readonly height: number;
  }
  const placed: Placed[] = [];
  // The provider's sign-in terminal: tall enough to use, and always fully inside the viewport.
  const terminalRows = Math.max(3, Math.min(10, viewport.rows - 1));
  let virtualY = 0;
  for (const item of items) {
    let height = 1;
    if (item.kind === "terminal") height = terminalRows;
    else if (item.kind === "text") height = wrapped(item.text).length;
    else if (item.kind === "field") {
      height =
        wrapped(item.label).length +
        (item.description === undefined ? 0 : wrapped(item.description).length) +
        1 +
        (item.error === undefined ? 0 : wrapped(item.error).length);
    }
    placed.push({ item, y: virtualY, height });
    virtualY += height;
  }
  const totalRows = virtualY;

  // Controls first (their positions decide the scroll), then draw.
  interface BodyControl {
    readonly id: string;
    readonly top: number;
    readonly bottom: number;
  }
  const bodyControls: BodyControl[] = [];
  const bodyRowOf = new Map<Item, number>();
  for (const entry of placed) {
    const item = entry.item;
    if (item.kind === "option" || item.kind === "select" || item.kind === "switch" || item.kind === "field" || item.kind === "terminal") {
      bodyControls.push({ id: item.id, top: entry.y, bottom: entry.y + entry.height });
    } else if (item.kind === "buttons") {
      bodyControls.push(...item.buttons.map((button) => ({ id: button.id, top: entry.y, bottom: entry.y + 1 })));
    }
    bodyRowOf.set(item, entry.y);
  }
  if (!bodyControls.some((control) => control.id === dialog.focus) && !controls.some((control) => control.id === dialog.focus)) {
    dialog.focus = "";
  }
  const focusedBody = bodyControls.find((control) => control.id === dialog.focus);
  const maxScroll = Math.max(0, totalRows - viewport.rows);
  if (focusedBody !== undefined) {
    if (focusedBody.top < dialog.scroll) dialog.scroll = focusedBody.top;
    else if (focusedBody.bottom > dialog.scroll + viewport.rows) dialog.scroll = focusedBody.bottom - viewport.rows;
  }
  dialog.scroll = Math.max(0, Math.min(maxScroll, dialog.scroll));
  const scroll = dialog.scroll;
  const rowVisible = (y: number) => y - scroll >= 0 && y - scroll < viewport.rows;
  const screenY = (y: number) => viewport.y + y - scroll;

  for (const entry of placed) {
    const { item } = entry;
    const top = entry.y;
    if (item.kind === "gap") continue;
    if (item.kind === "text") {
      wrapped(item.text).forEach((line, offset) => {
        if (!rowVisible(top + offset)) return;
        const lineY = screenY(top + offset);
        draws.push(() =>
          text(frame, body.x + 1, lineY, truncate(line, innerColumns), item.bold ? palette.bold : tones[item.tone], viewport),
        );
      });
      continue;
    }
    if (item.kind === "buttons") {
      drawButtons(item.buttons, "body", rowVisible(top) ? screenY(top) : -1, top, item.prefix, rowVisible(top));
      continue;
    }
    if (item.kind === "option" || item.kind === "select" || item.kind === "switch") {
      const row = rowCounter++;
      const label =
        item.kind === "option"
          ? `${item.selected ? "(●)" : "( )"} ${item.label}${item.badge ? ` [${item.badge}]` : ""}`
          : item.kind === "switch"
            ? `${item.checked ? "[x]" : "[ ]"} ${item.label}`
            : `${item.label}: ‹ ${item.value} ›`;
      const y = screenY(top);
      const area: Rect = { x: body.x + 1, y, columns: Math.min(widthOf(label), innerColumns), rows: 1 };
      const press = () => {
        if (item.disabled) return;
        focusTo(item.id);
        if (item.kind === "option") item.press();
        else if (item.kind === "switch") item.toggle();
        else item.cycle(1);
        redraw();
      };
      controls.push({
        id: item.id,
        kind: item.kind,
        zone: "body",
        row,
        col: 0,
        disabled: item.disabled,
        top,
        press,
        ...(item.kind === "select" ? { cycle: item.cycle } : {}),
      });
      if (rowVisible(top)) {
        draws.push(() => {
          const focused = dialog.focus === item.id;
          const selectedOption = item.kind === "option" && item.selected;
          text(
            frame,
            body.x + 1,
            y,
            truncate(label, innerColumns),
            item.disabled ? palette.subtle : focused ? styles.popoverSelected : selectedOption ? palette.bold : palette.text,
            viewport,
          );
        });
        hits.push({ id: `t3-add-provider-${item.id}`, area, label: item.kind === "option" ? item.label : item.label, onPress: press });
      }
      continue;
    }
    if (item.kind === "terminal") {
      const row = rowCounter++;
      const area: Rect = { x: body.x + 1, y: screenY(top), columns: innerColumns, rows: terminalRows };
      const press = () => {
        if (item.disabled) return;
        focusTo(item.id);
        redraw();
      };
      controls.push({ id: item.id, kind: "terminal", zone: "body", row, col: 0, disabled: item.disabled, top, press });
      const authView = state.providerAuth;
      if (authView != null && actions.providerAuth !== undefined && top >= scroll && top + terminalRows <= scroll + viewport.rows) {
        const authActions = actions.providerAuth;
        draws.push(() => drawAuthTerminal(frame, dialog.body, authView, authActions, area, dialog.focus === item.id, styles));
        hits.push({ id: "t3-add-provider-terminal", area, label: "Sign-in terminal", onPress: press });
      }
      continue;
    }
    // Field.
    const labelLines = wrapped(item.label);
    const descriptionLines = item.description === undefined ? [] : wrapped(item.description);
    const row = rowCounter++;
    const inputOffset = labelLines.length + descriptionLines.length;
    const inputTop = top + inputOffset;
    const inputY = screenY(inputTop);
    const inputRect: Rect = { x: body.x + 3, y: inputY, columns: Math.max(1, body.columns - 4), rows: 1 };
    const press = () => {
      if (item.disabled) return;
      focusTo(item.id);
      redraw();
    };
    controls.push({ id: item.id, kind: "field", zone: "body", row, col: 0, disabled: item.disabled, top, press });
    dialog.commits.set(item.id, () => {
      const draft = dialog.drafts[item.id];
      if (item.mode !== "draft" || draft === undefined) return;
      delete dialog.drafts[item.id];
      item.onChange(draft);
    });
    labelLines.forEach((line, offset) => {
      if (!rowVisible(top + offset)) return;
      const lineY = screenY(top + offset);
      draws.push(() => {
        text(frame, body.x + 1, lineY, truncate(line, innerColumns - (item.swatch === undefined ? 0 : 3)), palette.text, viewport);
        if (item.swatch !== undefined && offset === 0) {
          text(frame, body.x + 1 + widthOf(truncate(line, innerColumns - 3)) + 1, lineY, "██", { fg: item.swatch }, viewport);
        }
      });
    });
    descriptionLines.forEach((line, offset) => {
      if (!rowVisible(top + labelLines.length + offset)) return;
      const lineY = screenY(top + labelLines.length + offset);
      draws.push(() => text(frame, body.x + 1, lineY, truncate(line, innerColumns), palette.muted, viewport));
    });
    if (item.error !== undefined) {
      wrapped(item.error).forEach((line, offset) => {
        if (!rowVisible(inputTop + 1 + offset)) return;
        const lineY = screenY(inputTop + 1 + offset);
        draws.push(() => text(frame, body.x + 1, lineY, truncate(line, innerColumns), palette.danger, viewport));
      });
    }
    if (rowVisible(inputTop)) {
      draws.push(() => {
        const focused = dialog.focus === item.id;
        text(frame, body.x + 1, inputY, "❯", item.disabled ? palette.subtle : focused ? palette.accent : palette.muted, viewport);
        const value = item.mode === "draft" ? (dialog.drafts[item.id] ?? item.value) : item.value;
        Input.Root(
          frame,
          {
            id: `t3-add-provider-input-${item.id}`,
            label: item.label,
            placeholder: item.placeholder,
            value,
            onValueChange: (next) => {
              if (item.mode === "draft") dialog.drafts[item.id] = next;
              else item.onChange(next);
              redraw();
            },
            onSubmit: () => undefined,
          },
          (input) => {
            dialog.inputs.set(item.id, { edit: (key) => input.api.edit(key) });
            if (item.secret) {
              const shown = "•".repeat(Math.min(widthOf(value), inputRect.columns - 1));
              text(
                frame,
                inputRect.x,
                inputY,
                shown.length === 0 ? truncate(item.placeholder, inputRect.columns) : shown,
                shown.length === 0 ? palette.subtle : palette.text,
                inputRect,
              );
              if (focused) frame.cursor = { x: inputRect.x + shown.length, y: inputY };
            } else {
              Input.Field(input, inputRect);
              if (focused) frame.cursor = { x: inputRect.x + Math.min(widthOf(value), inputRect.columns - 1), y: inputY };
            }
          },
        );
      });
      hits.push({ id: `t3-add-provider-${item.id}`, area: inputRect, label: item.label, onPress: press });
    }
  }

  // Footer buttons.
  drawButtons(footer, "footer", footerY, 0, undefined, true);

  // ---- Focus and keys ----------------------------------------------------------------------------------------

  if (!controls.some((control) => control.id === dialog.focus && !control.disabled)) {
    dialog.focus =
      controls.find((control) => control.zone === "body" && !control.disabled)?.id ??
      controls.find((control) => control.zone === "footer" && !control.disabled)?.id ??
      "";
  }

  const move = (direction: "up" | "down" | "left" | "right") => {
    const enabled = controls.filter((control) => !control.disabled);
    const at = enabled.find((control) => control.id === dialog.focus);
    if (at === undefined) return;
    if (direction === "left" || direction === "right") {
      const sameRow = enabled.filter((control) => control.row === at.row).sort((a, b) => a.col - b.col);
      const next = sameRow[sameRow.indexOf(at) + (direction === "right" ? 1 : -1)];
      if (next !== undefined) focusTo(next.id);
      return;
    }
    const rows = [...new Set(enabled.map((control) => control.row))].sort((a, b) => a - b);
    const rowIndex = rows.indexOf(at.row) + (direction === "down" ? 1 : -1);
    const targetRow = rows[(rowIndex + rows.length) % rows.length];
    const inRow = enabled.filter((control) => control.row === targetRow).sort((a, b) => a.col - b.col);
    focusTo((inRow.find((control) => control.col >= at.col) ?? inRow.at(-1))?.id ?? dialog.focus);
  };

  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    const focused = controls.find((control) => control.id === dialog.focus);
    if (focused?.kind === "terminal") {
      // The provider's sign-in terminal takes every key until Ctrl+].
      if (key.ctrl && key.name === "char" && key.text === "]") {
        move("down");
        redraw();
        return true;
      }
      const data = encodeKeyToVt(key);
      if (data !== null && actions.providerAuth !== undefined && !focused.disabled) {
        actions.providerAuth.sendTerminal({ type: "terminal", data });
        return true;
      }
      return data !== null;
    }
    if (key.name === "escape" && key.alone) {
      // A sign-out confirmation or the account picker of the sign-in step closes first; then the wizard.
      if (dialog.body.mode !== "main") {
        dialog.body.mode = "main";
        redraw();
      } else wizard.cancel();
      return true;
    }
    if (key.ctrl || key.alt) return false;
    if (key.name === "tab") {
      move(key.shift ? "up" : "down");
      redraw();
      return true;
    }
    if (key.name === "up" || key.name === "down") {
      move(key.name);
      redraw();
      return true;
    }
    if (key.name === "pageup" || key.name === "pagedown") {
      dialog.scroll = Math.max(0, Math.min(maxScroll, dialog.scroll + (key.name === "pagedown" ? 1 : -1) * Math.max(1, viewport.rows - 1)));
      redraw();
      return true;
    }
    if ((key.name === "left" || key.name === "right") && focused?.kind !== "field") {
      if (focused?.kind === "select" && focused.cycle !== undefined) focused.cycle(key.name === "right" ? 1 : -1);
      else move(key.name);
      redraw();
      return true;
    }
    if (key.name === "enter" && key.alone) {
      if (focused === undefined || focused.disabled) return false;
      if (focused.kind === "field") {
        const field = items.find((item) => item.kind === "field" && item.id === focused.id);
        if (field?.kind === "field") {
          commitDraft(focused.id);
          field.submit?.();
        }
      } else focused.press();
      redraw();
      return true;
    }
    if (focused?.kind === "field" && !focused.disabled) {
      const handled = dialog.inputs.get(focused.id)?.edit(key) ?? false;
      if (handled) redraw();
      return handled;
    }
    if (key.name === "char" && key.text === " " && focused !== undefined && !focused.disabled && focused.kind !== "select") {
      focused.press();
      redraw();
      return true;
    }
    return false;
  };

  Keys.Root(frame, { id: "t3-add-provider-keys", onKey: handleKey }, (keys) =>
    Keys.Trap(keys, rect, () => {
      frame.focused = "t3-add-provider-keys/trap";
      for (const draw of draws) draw();
      for (const hit of hits) {
        if (hit.area.columns <= 0 || hit.area.rows <= 0) continue;
        // Body controls scrolled out of the viewport get no click target.
        if (hit.area.y < viewport.y && hit.area.y >= headerY + 2) continue;
        Hit.Root(frame, { id: hit.id, onPress: hit.onPress }, (node) => Hit.Area(node, hit.area, null, { value: hit.id, label: hit.label }));
      }
      if (scroll > 0) text(frame, right, viewport.y, "▲", palette.muted, body);
      if (scroll < maxScroll) text(frame, right, viewport.y + viewport.rows - 1, "▼", palette.muted, body);
      const focused = controls.find((control) => control.id === dialog.focus);
      const hint =
        focused?.kind === "terminal"
          ? "Typing goes to the provider · Ctrl+] leave terminal"
          : focused?.kind === "field"
          ? "Type · Enter submit · ↑↓ move · Esc cancel"
          : focused?.kind === "select"
            ? "←/→ change · Enter next · ↑↓ move · Esc cancel"
            : focused?.kind === "switch"
              ? "Enter/Space toggle · ↑↓ move · Esc cancel"
              : "↑↓←→ move · Enter select · Esc cancel";
      text(frame, body.x + 1, hintY, truncate(hint, innerColumns), palette.muted, body);
      const closeRect: Rect = { x: rect.x + Math.max(0, rect.columns - 4), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 };
      Hit.Root(frame, { id: "t3-add-provider-close", onPress: () => wizard.cancel() }, (node) =>
        Hit.Area(node, closeRect, null, { value: "close", label: "Close add provider dialog" }),
      );
      text(frame, closeRect.x, closeRect.y, "[×]", palette.muted, closeRect);
    }),
  );
}
