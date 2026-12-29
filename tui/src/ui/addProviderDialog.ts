/**
 * The Add provider dialog (web's AddProviderInstanceDialog.tsx): a Provider step (the built-in providers,
 * then agents from the ACP Registry), a Details step with its Advanced fold and, for Codex, the choice to
 * connect a ChatGPT account, and that account's own screen (AddCodexAccountDialog.tsx). The state and every
 * rule live in state/addProviderWizard.ts; this draws it. Clicks become keys: ↑/↓ and Tab move between
 * controls, ←/→ move along a row or change a select, Enter presses (in a Details field it adds the
 * provider), Space presses a switch, Esc clears the agent search and then closes. The body scrolls to keep
 * the focused control in view.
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

import {
  choiceKey,
  createAddProviderWizard,
  type AddProviderEnvironment,
  type AddProviderWizard,
} from "../state/addProviderWizard.ts";
import { isWebUrl, signInPlace } from "../state/providerAuthFlow.ts";
import {
  addCommandArgument,
  commitTextField,
  editCommandArgument,
  nextConfigForSelect,
  readSecretState,
  REJECTED_FIELD_TEXT,
  removeCommandArgument,
  type ProviderSettingsFieldModel,
} from "../state/providerSettingsFields.ts";
import { T3Providers, T3State } from "../t3-bridge/index.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import { freshAuthBodyState, providerAuthPlan, syncAuthDrafts, type AuthBodyState, type BodyItem } from "./providerAuthBody.ts";
import type { T3Styles } from "./theme.ts";
import type { T3AppRenderOptions, TuiAppActions, TuiAppState } from "./types.ts";

const { configuredCommandArgs, nextProviderConfigWithFieldValue, readProviderConfigBoolean, readProviderConfigString, readSelectValue } =
  T3Providers.ProviderSettingsForm;
const { environmentRowBlocksPublish, environmentVariableIssueText, makeEnvironmentDraftRow, patchEnvironmentRow, publishEnvironmentRows } =
  T3Providers.ProviderEnvironmentVariables;
const { normalizeProviderAccentColor } = T3State.ProviderInstanceDisplayState;
type EnvironmentDraftRow = T3Providers.ProviderEnvironmentVariables.EnvironmentDraftRow;

const FALLBACK_ACCENT_COLOR = "#2563eb";
const SEARCH_FIELD_ID = "registry-search";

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
      /** Said after the label, such as "Added". */
      readonly note?: string | undefined;
      readonly selected: boolean;
      readonly disabled: boolean;
      readonly press: () => void;
    }
  | { readonly kind: "buttons"; readonly prefix?: string; readonly suffix?: string; readonly buttons: readonly Button[] }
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
      readonly submit?: (() => void) | undefined;
      readonly error?: string | undefined;
      /** A colour drawn after the label. */
      readonly swatch?: `#${string}` | undefined;
    };

interface Control {
  readonly id: string;
  readonly kind: "button" | "option" | "select" | "switch" | "field";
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
  /** The new ChatGPT account's sign-in body state (shared with the sign-in dialog's body). */
  body: AuthBodyState;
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
    settings: { providerInstances: config?.settings?.providerInstances ?? {} },
    managedPolicy: config?.managedPolicy,
    canManage: environment?.providersManageAllowed === true,
    providers: config?.providers ?? [],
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
    closing: false,
  };
  const finish = (next: () => void) => {
    // The new account's sign-in session ends with the dialog; the flow itself keeps running on the server, as in web.
    if (dialog.wizard.state().chatgpt.instanceId !== null) dialog.live.actions.addProviderWizard?.watchSignIn(modal.environmentId, null);
    dialog.wizard.dispose();
    next();
  };
  const notCreated = { created: false as const, error: null };
  dialog.wizard = createAddProviderWizard({
    environment: () => readEnvironment(dialog.live.state, modal),
    create: async (instanceId, instance, createOptions) =>
      (await dialog.live.actions.providerInstances?.create(modal.environmentId as never, instanceId as never, instance, createOptions)) ?? notCreated,
    addChatGptAccount: async (instanceId, instance, createOptions) =>
      (await dialog.live.actions.providerInstances?.addChatGptAccount(modal.environmentId as never, instanceId as never, instance, createOptions)) ??
      notCreated,
    created: (instanceId) => dialog.live.actions.addProviderWizard?.created(modal.environmentId, instanceId),
    watchSignIn: (instanceId, signInOptions) =>
      dialog.live.actions.addProviderWizard?.watchSignIn(modal.environmentId, instanceId, signInOptions),
    provider: (instanceId) =>
      readEnvironment(dialog.live.state, modal).providers.find((candidate) => String(candidate.instanceId) === instanceId),
    close: () => finish(() => dialog.live.actions.setModal(modal.returnTo === undefined ? { kind: "none" } : { kind: modal.returnTo })),
    ...(actions.acpRegistry === undefined
      ? {}
      : {
          acpRegistry: {
            search: (query, searchOptions) => dialog.live.actions.acpRegistry!.search(modal.environmentId, query, searchOptions),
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
  const accountId = wizardState.chatgpt.instanceId;
  if (view.chatGptConnected && !dialog.closing) {
    // web's AddCodexAccountDialog closes once the account connects; never change the modal inside a render.
    dialog.closing = true;
    queueMicrotask(() => wizard.cancel());
  }
  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: palette.border,
    title: !onChatGpt ? "Add provider" : accountId === null ? "Add ChatGPT account" : `ChatGPT - ${wizardState.chatgpt.name.trim()}`,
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

  const context = `${wizardState.screen}:${wizardState.step}:${choiceKey(wizardState.choice)}:${accountId ?? ""}`;
  if (dialog.contextKey !== context) {
    dialog.contextKey = context;
    // Web focuses the checked provider on the first step, and the name once Details shows.
    dialog.focus = onChatGpt ? "" : wizardState.step === 0 ? `driver-${view.selectedDriver}` : "label";
    dialog.scroll = 0;
    dialog.drafts = {};
    dialog.rejected = {};
    dialog.commits.clear();
  }

  // A press first commits the field it leaves, so writes read the draft as it is then, not as it was drawn.
  const latest = () => wizard.view().draft;

  /** Add provider: what is wrong gets the focus. */
  const submit = () => {
    commitDraft(dialog.focus);
    const rejectedField = Object.keys(dialog.rejected).find((id) => id !== "accent-color");
    void wizard.submit(rejectedField === undefined ? {} : { rejectedField }).then((field) => {
      if (field === null) return;
      dialog.focus = field;
      redraw();
    });
  };

  const items = onChatGpt ? chatGptItems() : wizardState.step === 0 ? providerStepItems() : detailsItems();
  const header = onChatGpt ? [] : stepButtons();
  const footer = footerButtons();
  /** Said above the footer: why the last add failed, or that this session cannot add. */
  const notice = onChatGpt
    ? null
    : (view.saveError ?? (view.canManage ? null : "This session can view providers but can't change their settings."));

  // ---- Items -------------------------------------------------------------------------------------------------

  /** A body item of the new account's sign-in as this dialog draws it. */
  function fromBodyItem(item: BodyItem): Item[] {
    // Managed Codex signs in through the browser: it has no terminal to draw.
    if (item.kind === "terminal") return [];
    if (item.kind !== "field") return [item];
    return [
      {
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
      },
    ];
  }

  /** CodexSetupSection's managed card for the new account, as the sign-in dialog's body draws it. */
  function signInItems(instanceId: string): Item[] {
    const authView = state.providerAuth?.instanceId === instanceId ? state.providerAuth : null;
    if (authView === null || actions.providerAuth === undefined) {
      return [{ kind: "text", text: "Connect to a T3 server to sign in to a provider.", tone: "muted" }];
    }
    syncAuthDrafts(dialog.body, authView);
    return providerAuthPlan({
      view: authView,
      body: dialog.body,
      actions: actions.providerAuth,
      environmentLabel: environment.environmentLabel,
      signInPlace: signInPlace(state.environments, modalEnvironmentId),
      open,
      redraw,
      onSignInCancelled: () => wizard.cancel(),
    }).items.flatMap(fromBodyItem);
  }

  function chatGptItems(): Item[] {
    const chatgpt = wizardState.chatgpt;
    if (chatgpt.instanceId !== null) {
      // Its sign-in shows once the provider list has its setup.
      const live = environment.providers.find((provider) => String(provider.instanceId) === chatgpt.instanceId);
      if (live?.setup === undefined) {
        return [
          { kind: "text", text: "ChatGPT account", tone: "text" },
          { kind: "text", text: "Preparing sign-in.", tone: "muted" },
        ];
      }
      return signInItems(chatgpt.instanceId);
    }
    return [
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
      ...(view.canManage
        ? []
        : [{ kind: "text" as const, text: "This session can view providers but can't change their settings.", tone: "muted" as const }]),
      ...(chatgpt.error === null ? [] : [{ kind: "text" as const, text: chatgpt.error, tone: "danger" as const }]),
    ];
  }

  function stepButtons(): Button[] {
    return view.steps.map((step, index) => {
      const summary = index < wizardState.step ? view.summaries[index] : null;
      return {
        id: `step-${index}`,
        label: `${index + 1} ${step}${summary ? `: ${truncate(summary, 20)}` : ""}`,
        tone: index === wizardState.step ? "accent" : "muted",
        disabled: wizardState.saving || view.preparing || (index === 1 && view.options.length === 0),
        run: () => wizard.goToStep(index === 0 ? 0 : 1),
      } satisfies Button;
    });
  }

  function providerStepItems(): Item[] {
    const result: Item[] = view.options.map((option) => ({
      kind: "option",
      id: `driver-${option.driverKind}`,
      label: option.label,
      badge: option.badgeLabel,
      note: view.added.has(option.driverKind) ? "Added" : undefined,
      selected: view.selectedDriver === option.driverKind,
      disabled: view.preparing,
      press: () => wizard.selectDriver(option.driverKind),
    }));
    if (view.agentsAllowed) result.push(...(result.length > 0 ? [{ kind: "gap" as const }] : []), ...registryItems());
    return result;
  }

  function registryItems(): Item[] {
    const registry = wizardState.registry;
    const result: Item[] = [
      { kind: "text", text: "More agents", tone: "text", bold: true },
      { kind: "text", text: "Agents from the ACP Registry, an open list of coding agents.", tone: "muted" },
      {
        kind: "buttons",
        prefix: "Set up manually",
        buttons: [
          { id: "acp-local", label: "Run a local command", tone: "muted", disabled: view.preparing, run: () => wizard.openManual("command") },
          { id: "acp-manual", label: "Enter a registry ID", tone: "muted", disabled: view.preparing, run: () => wizard.openManual("agentId") },
        ],
      },
      {
        kind: "field",
        id: SEARCH_FIELD_ID,
        label: "Search ACP Registry",
        value: registry.text,
        placeholder: "Search agents…",
        secret: false,
        disabled: view.preparing,
        mode: "live",
        onChange: (value) => wizard.typeRegistryQuery(value),
        submit: () => void wizard.submitRegistryQuery(),
      },
    ];
    if (registry.error !== null) {
      result.push(
        { kind: "text", text: registry.error, tone: "danger" },
        {
          kind: "buttons",
          buttons: [{ id: "acp-retry", label: "Try again", disabled: registry.loading, run: () => wizard.retryRegistrySearch() }],
        },
      );
    }
    if (registry.results === null) {
      if (registry.loading) result.push({ kind: "text", text: "Loading agents…", tone: "muted" });
      return result;
    }
    if (registry.results.length === 0) {
      result.push({ kind: "text", text: "No compatible agents found", tone: "text" }, { kind: "text", text: "Try a broader search.", tone: "muted" });
    }
    for (const agent of registry.results) {
      const added = T3Providers.AcpAgents.isConfiguredAcpRegistryAgent(environment.settings.providerInstances, agent.id);
      const preparing = registry.preparingId === agent.id;
      const aboutUrl = agent.website || agent.repository;
      result.push({
        kind: "buttons",
        prefix: agent.name,
        ...(added ? { suffix: "Added" } : {}),
        buttons: [
          ...(aboutUrl ? [{ id: `about-${agent.id}`, label: "About", tone: "muted" as const, run: () => open(aboutUrl) }] : []),
          ...(added
            ? []
            : [
                {
                  id: `choose-${agent.id}`,
                  label: preparing ? (agent.distribution === "binary" ? "Downloading…" : "Preparing…") : "Choose",
                  disabled: !view.canManage || view.preparing,
                  run: () => void wizard.chooseAgent(agent),
                },
              ]),
        ],
      });
      if (agent.description) result.push({ kind: "text", text: `  ${agent.description}`, tone: "muted" });
      if (registry.prepareError?.agentId === agent.id) result.push({ kind: "text", text: `  ${registry.prepareError.message}`, tone: "danger" });
    }
    return result;
  }

  function detailsItems(): Item[] {
    const { choice } = wizardState;
    const result: Item[] = [];
    if (choice.kind === "agent") {
      const agent = choice.agent;
      result.push({ kind: "text", text: agent.name, tone: "text", bold: true }, { kind: "text", text: `Version ${agent.version}`, tone: "muted" });
      const links: Button[] = [];
      if (agent.website) links.push({ id: "agent-docs", label: "Docs", tone: "muted", run: () => open(agent.website!) });
      if (agent.repository) links.push({ id: "agent-source", label: "Source", tone: "muted", run: () => open(agent.repository!) });
      if (links.length > 0) result.push({ kind: "buttons", buttons: links });
      result.push({ kind: "gap" });
    }
    if (view.codexAccount === "cli") {
      result.push(
        { kind: "text", text: `Uses the Codex CLI on ${environment.environmentLabel} and its sign-in.`, tone: "muted" },
        {
          kind: "buttons",
          buttons: [{ id: "codex-chatgpt", label: "Connect a ChatGPT account instead", tone: "muted", run: () => wizard.setCodexAccount("chatgpt") }],
        },
      );
    } else if (view.codexAccount === "chatgpt") {
      result.push(
        { kind: "text", text: "Use Codex CLI instead", tone: "warning", bold: true },
        { kind: "text", text: "With a ChatGPT account, T3 Code installs its own copy of Codex and signs it in with your browser.", tone: "muted" },
        { kind: "buttons", buttons: [{ id: "codex-cli", label: "Use the Codex CLI", run: () => wizard.setCodexAccount("cli") }] },
      );
    }
    if (view.multipleAccountsProvider !== null) {
      result.push(
        { kind: "text", text: `We do not recommend managing multiple ${view.multipleAccountsProvider} accounts in T3 Code.`, tone: "warning" },
        {
          kind: "buttons",
          buttons: [{ id: "more-info", label: "More info", tone: "muted", run: () => open(T3Providers.NewProvider.MULTIPLE_ACCOUNTS_FAQ_URL) }],
        },
      );
    }
    if (view.codexAccount === "chatgpt") return result;

    result.push({
      kind: "field",
      id: "label",
      label: "Name",
      value: view.label,
      placeholder: "e.g. Work",
      secret: false,
      disabled: false,
      mode: "live",
      onChange: (value) => wizard.setLabel(value),
      submit,
      error: view.nameProblem ?? undefined,
    });
    if (choice.kind === "command" || choice.kind === "agentId") {
      result.push(...settingsFormItems("required", view.requiredFields, undefined));
      // The problem goes under the command, above its arguments.
      if (view.requiredProblem !== null) result.push({ kind: "text", text: view.requiredProblem, tone: "danger" });
      if (choice.kind === "command") result.push(...commandArgumentItems());
    }
    result.push(...accentItems(), {
      kind: "buttons",
      buttons: [{ id: "advanced-toggle", label: `${view.advancedOpen ? "▾" : "▸"} Advanced`, tone: "muted", run: () => wizard.toggleAdvanced() }],
    });
    if (!view.advancedOpen) return result;
    result.push({
      kind: "field",
      id: "instance-id",
      label: "Instance ID",
      description: "How settings files refer to this provider. It can't be changed later.",
      value: view.instanceId,
      placeholder: "",
      secret: false,
      disabled: false,
      mode: "live",
      onChange: (value) => wizard.setInstanceId(value),
      submit,
      error: view.instanceIdProblem ?? undefined,
    });
    result.push(...settingsFormItems("advanced", view.advancedFields, choice.kind === "provider" ? view.driverLocks : undefined));
    if (choice.kind === "command") result.push(...environmentItems());
    return result;
  }

  function accentItems(): Item[] {
    const value = view.draft.accentColor;
    const accent = normalizeProviderAccentColor(value);
    return [
      {
        kind: "field",
        id: "accent-color",
        label: "Accent color",
        description: "Optional marker shown in the picker.",
        value,
        placeholder: "#rrggbb",
        secret: false,
        disabled: false,
        mode: "draft",
        onChange: (typed) => {
          const trimmed = typed.trim();
          const next = trimmed === "" ? "" : normalizeProviderAccentColor(trimmed);
          if (next === undefined) {
            dialog.rejected["accent-color"] = true;
            return;
          }
          delete dialog.rejected["accent-color"];
          wizard.setAccentColor(next);
        },
        submit,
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
    ];
  }

  /** ProviderSettingsForm: one control per schema-derived field, ids `<prefix>-<key>`. */
  function settingsFormItems(
    idPrefix: string,
    fields: ReadonlyArray<ProviderSettingsFieldModel>,
    locks: T3Providers.ProviderInstanceSettings.ManagedInstanceLocks | undefined,
  ): Item[] {
    const config = view.draft.config;
    const onChange = (next: Record<string, unknown> | undefined) => wizard.setConfig(next);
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
          toggle: () => onChange(nextProviderConfigWithFieldValue(latest().config, field, !checked)),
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
            if (next !== undefined) onChange(nextConfigForSelect(latest().config, field, next.value));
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
          onChange: (value) => onChange(nextProviderConfigWithFieldValue(latest().config, field, value)),
          submit,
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
            if (value.length > 0) onChange(nextProviderConfigWithFieldValue(latest().config, field, value));
          },
          submit,
        });
        if (configured) {
          result.push({
            kind: "buttons",
            buttons: [{ id: `${id}-clear`, label: `Clear ${field.label}`, tone: "danger", run: () => onChange(nextProviderConfigWithFieldValue(latest().config, field, "")) }],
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
          const outcome = commitTextField(latest().config, field, value);
          if (outcome.rejected) {
            dialog.rejected[id] = true;
            return;
          }
          delete dialog.rejected[id];
          onChange(outcome.config);
        },
        submit,
        error: dialog.rejected[id] ? REJECTED_FIELD_TEXT : undefined,
      });
    }
    return result;
  }

  /** ProviderCommandArguments: one literal argument per row, in launch order. */
  function commandArgumentItems(): Item[] {
    const config = view.draft.config;
    const result: Item[] = [
      { kind: "text", text: "Arguments", tone: "text", bold: true },
      { kind: "text", text: "One literal argument per row, in launch order.", tone: "muted" },
    ];
    configuredCommandArgs(config).forEach((argument, index) => {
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
          onChange: (value) => wizard.setConfig(editCommandArgument(latest().config, index, value)),
          submit,
        },
        {
          kind: "buttons",
          buttons: [{ id: `arg-remove-${index}`, label: `Remove argument ${index + 1}`, tone: "danger", run: () => wizard.setConfig(removeCommandArgument(latest().config, index)) }],
        },
      );
    });
    result.push({ kind: "buttons", buttons: [{ id: "arg-add", label: "Add argument", run: () => wizard.setConfig(addCommandArgument(latest().config)) }] });
    return result;
  }

  /** ProviderEnvironmentSection, for a local command. */
  function environmentItems(): Item[] {
    const rows = view.draft.environmentRows;
    const toggleSensitive = (row: EnvironmentDraftRow): Partial<EnvironmentDraftRow> => {
      const sensitive = !row.sensitive;
      return { sensitive, ...(sensitive && row.valueRedacted === undefined ? {} : { valueRedacted: sensitive ? row.valueRedacted : false }) };
    };
    const update = (index: number, patch: (row: EnvironmentDraftRow) => Partial<EnvironmentDraftRow>) =>
      wizard.setEnvironmentRows(latest().environmentRows.map((row, at) => (at === index ? patchEnvironmentRow(row, patch(row)) : row)));
    const result: Item[] = [
      { kind: "gap" },
      { kind: "text", text: "Environment variables", tone: "text", bold: true },
      { kind: "text", text: "Set each time this provider starts, for example an API key or a base URL.", tone: "muted" },
    ];
    rows.forEach((row, index) => {
      const unnamed = row.name.trim() === "";
      const problem = !environmentRowBlocksPublish(row)
        ? null
        : unnamed
          ? "Not saved yet. Enter a name."
          : environmentVariableIssueText("name", undefined);
      const hint =
        problem !== null
          ? null
          : unnamed
            ? "Not saved yet. Enter a name."
            : rows.some((other, at) => at !== index && other.name === row.name)
              ? "Another variable has this name. Only the last one is used."
              : null;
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
          onChange: (value) => update(index, () => ({ name: value.trim() })),
          submit,
          error: problem ?? undefined,
        },
        ...(hint === null ? [] : [{ kind: "text" as const, text: hint, tone: "muted" as const }]),
        {
          kind: "field",
          id: `env-value-${index}`,
          label: `Environment variable value ${index + 1}`,
          value: typeof row.value === "string" ? row.value : "",
          placeholder: typeof row.value === "string" ? "value" : "secret reference",
          secret: row.sensitive,
          disabled: false,
          mode: "draft",
          onChange: (value) => update(index, () => ({ value })),
          submit,
        },
        {
          kind: "buttons",
          buttons: [
            { id: `env-sensitive-${index}`, label: row.sensitive ? "Secret" : "Plain text", tone: "muted", run: () => update(index, toggleSensitive) },
            { id: `env-remove-${index}`, label: "Remove variable", tone: "danger", run: () => wizard.setEnvironmentRows(latest().environmentRows.filter((_, at) => at !== index)) },
          ],
        },
      );
    });
    result.push({ kind: "buttons", buttons: [{ id: "env-add", label: "Add variable", run: () => wizard.setEnvironmentRows([...latest().environmentRows, makeEnvironmentDraftRow()]) }] });
    if (rows.length > 1 && publishEnvironmentRows(rows) === null) {
      result.push({ kind: "text", text: "Changes to the other variables are saved once the marked one is fixed.", tone: "muted" });
    }
    return result;
  }

  function footerButtons(): Button[] {
    if (onChatGpt && accountId !== null) {
      return [{ id: "chatgpt-finish-later", label: "Finish later", tone: "muted", run: () => wizard.cancel() }];
    }
    if (onChatGpt) {
      const pending = wizardState.chatgpt.pending;
      return [
        { id: "chatgpt-cancel", label: "Cancel", tone: "muted", run: () => wizard.cancel() },
        {
          id: "chatgpt-add",
          label: pending ? "Adding…" : "Add provider",
          disabled: pending || wizardState.chatgpt.name.trim().length === 0 || !view.canManage,
          run: () => void wizard.createChatGptAccount(),
        },
      ];
    }
    return view.footer.map((button) => ({
      id: `footer-${button.id}`,
      label: button.label,
      tone: button.id === "back" || button.id === "cancel" ? "muted" : "accent",
      disabled: button.disabled,
      run: () => (button.id === "add" ? submit() : wizard.pressFooter(button.id)),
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
  const wrapped = (value: string, columns = innerColumns) => wrap(value, Math.max(1, columns));
  const noticeLines = notice === null ? [] : wrapped(notice);
  const viewport: Rect = { x: body.x, y: viewportTop, columns: body.columns, rows: Math.max(1, footerY - 1 - noticeLines.length - viewportTop) };

  const controls: Control[] = [];
  const hits: Array<{ id: string; area: Rect; label: string; onPress: () => void }> = [];
  const draws: Array<() => void> = [];
  let rowCounter = 0;

  const description = onChatGpt
    ? "T3 Code installs its own copy of Codex, then signs in with your browser."
    : `Add an account or configure a provider on ${environment.environmentLabel}.`;
  draws.push(() => text(frame, body.x + 1, body.y, truncate(description, innerColumns), palette.muted, body));

  const drawButtons = (
    buttons: readonly Button[],
    zone: Control["zone"],
    y: number,
    top: number,
    prefix: string | undefined,
    visible: boolean,
    suffix?: string,
  ) => {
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
    if (suffix !== undefined && visible) {
      const suffixX = x;
      draws.push(() => text(frame, suffixX, y, truncate(suffix, Math.max(1, right - suffixX)), palette.muted, zone === "body" ? viewport : body));
    }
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
  let virtualY = 0;
  for (const item of items) {
    let height = 1;
    if (item.kind === "text") height = wrapped(item.text).length;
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
    if (item.kind === "option" || item.kind === "select" || item.kind === "switch" || item.kind === "field") {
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
      drawButtons(item.buttons, "body", rowVisible(top) ? screenY(top) : -1, top, item.prefix, rowVisible(top), item.suffix);
      continue;
    }
    if (item.kind === "option" || item.kind === "select" || item.kind === "switch") {
      const row = rowCounter++;
      const label =
        item.kind === "option"
          ? `${item.selected ? "(●)" : "( )"} ${item.label}${item.badge ? ` [${item.badge}]` : ""}${item.note ? `  ${item.note}` : ""}`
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
        hits.push({ id: `t3-add-provider-${item.id}`, area, label: item.label, onPress: press });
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
    if (key.name === "escape" && key.alone) {
      // A sign-out confirmation or the account picker closes first, then the agent search empties; then the dialog.
      if (dialog.body.mode !== "main") {
        dialog.body.mode = "main";
        redraw();
      } else if (focused?.id === SEARCH_FIELD_ID && wizardState.registry.text !== "") {
        wizard.typeRegistryQuery("");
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
      noticeLines.forEach((line, offset) =>
        text(frame, body.x + 1, footerY - noticeLines.length + offset, truncate(line, innerColumns), view.saveError === null ? palette.muted : palette.danger, body),
      );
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
        focused?.kind === "field"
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
