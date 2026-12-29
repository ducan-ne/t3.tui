/**
 * The body of provider sign-in: web's ProviderAuthenticationSection (generic sign-in: method select, open
 * link, copy link, pasted callback, credentials form, embedded sign-in terminal, cancel, sign out) and
 * CodexSetupSection's managed ChatGPT card (continue, open page, paste the final localhost URL, cancel,
 * disconnect, change account, use a different account), as a list of items over the live state in
 * `ProviderAuthView` that runs `ProviderAuthActions`. The sign-in dialog (providerAuthDialog.ts) and the Add
 * provider dialog's ChatGPT account screen (addProviderDialog.ts) each lay the same items out in their own frame.
 */
import { type Frame, paint, type Rect, text, truncate, widthOf } from "tui";

import { createTerminalEmulator, type TerminalEmulator, type TerminalSpanStyle } from "../terminal/index.ts";
import {
  managedCodexStatus,
  providerAuthStatus,
  providerSignInLabel,
  redactedPlaceholder,
  terminalOutputUpdate,
  type ProviderAuthView,
} from "../state/providerAuthFlow.ts";
import type { ProviderAuthActions } from "../state/providerAuth.ts";
import { mSource } from "gt-i18n";

import { T3Providers, T3Shared } from "../t3-bridge/index.ts";
import type { T3Styles } from "./theme.ts";

export type BodyTone = "text" | "muted" | "danger" | "warning" | "success";

export interface BodyButton {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean;
  readonly tone?: "accent" | "danger" | "muted";
}

export type BodyItem =
  | { readonly kind: "text"; readonly text: string; readonly tone: BodyTone }
  | { readonly kind: "buttons"; readonly prefix?: string; readonly buttons: readonly BodyButton[] }
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly disabled: boolean;
      readonly cycle: (delta: 1 | -1) => void;
    }
  | {
      readonly kind: "field";
      readonly id: string;
      readonly label: string;
      readonly secret: boolean;
      readonly placeholder: string;
      readonly disabled: boolean;
      readonly submit: () => void;
    }
  | { readonly kind: "terminal"; readonly id: string; readonly disabled: boolean }
  | { readonly kind: "gap" };

/** What the body remembers between draws; a frame keeps one per open session. */
export interface AuthBodyState {
  mode: "main" | "confirm-logout" | "account-picker";
  /** Managed Codex: the "Having trouble signing in?" help is open. */
  troubleOpen: boolean;
  methodId: string;
  pickerSelection: string | null;
  emailRevealed: boolean;
  draftKey: string;
  values: Record<string, string>;
  terminal: {
    readonly key: string;
    emulator: TerminalEmulator;
    written: number;
    sentSize: string;
  } | null;
}

export function freshAuthBodyState(): AuthBodyState {
  return {
    mode: "main",
    troubleOpen: false,
    methodId: "",
    pickerSelection: null,
    emailRevealed: false,
    draftKey: "",
    values: {},
    terminal: null,
  };
}

function terminalStyle(style: TerminalSpanStyle | undefined) {
  return style === undefined ? {} : { ...style };
}

export interface AuthBodyContext {
  readonly view: ProviderAuthView;
  readonly body: AuthBodyState;
  readonly actions: ProviderAuthActions;
  readonly environmentLabel: string;
  /** The environment to name in the account row (`signInPlace`). */
  readonly signInPlace: string | null;
  readonly open: (url: string) => void;
  readonly redraw: () => void;
  /** Web's `onSignInCancelled`: the Add ChatGPT account dialog closes when its sign-in is cancelled. */
  readonly onSignInCancelled?: () => void;
}

export const draftKeyOf = (view: ProviderAuthView) => `${view.auth?.flowId ?? ""}:${view.auth?.interaction?.id ?? ""}`;

function setValue(body: AuthBodyState, id: string, value: string): void {
  body.values = { ...body.values, [id]: value };
}

/** A new flow or interaction starts its inputs empty. */
export function syncAuthDrafts(body: AuthBodyState, view: ProviderAuthView): void {
  if (body.draftKey !== draftKeyOf(view)) {
    body.draftKey = draftKeyOf(view);
    body.values = {};
  }
}

/** The items of the sign-in body and its title. */
export function providerAuthPlan(context: AuthBodyContext): { readonly title: string; readonly items: BodyItem[] } {
  return context.view.managedCodex ? managedPlan(context) : genericPlan(context);
}

/** The Account row of ProviderAuthenticationSection.tsx. */
function genericPlan(context: AuthBodyContext): { readonly title: string; readonly items: BodyItem[] } {
  const { view, body, actions } = context;
  const provider = view.provider;
  const name = provider?.displayName ?? provider?.driver ?? view.instanceId;
  if (provider === null) {
    return { title: `Sign in · ${name}`, items: [{ kind: "text", text: "Loading the provider…", tone: "muted" }] };
  }
  const auth = view.auth;
  const interaction = auth?.interaction;
  const status = providerAuthStatus({
    provider,
    auth,
    queryError: view.authError,
    environment: context.signInPlace,
    readOnly: view.readOnly,
    pending: view.pending,
  });
  const { active, signedIn, needsExternalSetup, disabled } = status;
  const url = status.url;
  const items: BodyItem[] = [];
  const email = provider.auth.email?.trim();

  if (body.mode === "confirm-logout") return signOutPlan(context, name, provider);

  items.push({ kind: "text", text: `Environment: ${context.environmentLabel}`, tone: "muted" });
  if (signedIn && !active && email) {
    items.push({
      kind: "buttons",
      prefix: "Signed in as ",
      buttons: [
        {
          id: "email",
          label: body.emailRevealed ? email : redactedPlaceholder(email),
          tone: "muted",
          run: () => (body.emailRevealed = !body.emailRevealed),
        },
      ],
    });
  } else {
    items.push({ kind: "text", text: status.description, tone: "text" });
  }
  if (status.statusMessage) items.push({ kind: "text", text: status.statusMessage, tone: "warning" });

  // Controls row.
  const methods = T3Providers.ChatGptAccounts.signInChoices(auth?.methods ?? []);
  if (!active && methods.length > 1) {
    const selected = methods.some((method) => method.id === body.methodId) ? body.methodId : "";
    const ids = ["", ...methods.map((method) => method.id)];
    items.push({
      kind: "select",
      id: "method",
      label: "Sign-in method",
      value: methods.find((method) => method.id === selected)?.name ?? "Provider default",
      disabled,
      cycle: (delta) => {
        const at = ids.indexOf(selected);
        body.methodId = ids[(at + delta + ids.length) % ids.length] ?? "";
      },
    });
  }
  const buttons: BodyButton[] = [];
  if (url) {
    buttons.push({ id: "open-browser", label: "Open browser", disabled, run: () => void actions.openBrowser() });
    buttons.push({ id: "copy-link", label: "Copy link", disabled, run: () => void actions.copyLink() });
  }
  if (needsExternalSetup && provider.setup?.documentationUrl) {
    const docs = provider.setup.documentationUrl;
    buttons.push({ id: "open-docs", label: "Open docs", run: () => context.open(docs) });
  } else if (active && auth?.flowId) {
    buttons.push({ id: "cancel", label: "Cancel", tone: "muted", disabled, run: () => void actions.cancel() });
  } else if (!active && !needsExternalSetup && provider.setup?.canAuthenticate !== false) {
    buttons.push({
      id: "sign-in",
      label: providerSignInLabel(status, auth),
      disabled: disabled || !provider.enabled || !provider.installed || auth === null,
      run: () => void actions.signIn(body.methodId),
    });
  }
  const signOutBlocked = T3Providers.ProviderSignIn.providerSignOutBlocked(provider);
  if (!active && signedIn && signOutBlocked) items.push({ kind: "text", text: mSource(signOutBlocked), tone: "muted" });
  if (!active && signedIn && !signOutBlocked && (provider.auth.canLogout ?? provider.setup?.canAuthenticate)) {
    buttons.push({
      id: "sign-out",
      label: "Sign out",
      tone: "muted",
      disabled: disabled || auth === null,
      run: () => (body.mode = "confirm-logout"),
    });
  }
  if (view.authError !== null) {
    buttons.push({ id: "retry-status", label: "Retry setup status", run: () => actions.retryStatus() });
  }
  if (buttons.length > 0) items.push({ kind: "buttons", buttons });

  // Body of the row.
  if (url) items.push({ kind: "text", text: `Link: ${url}`, tone: "muted" });
  if (interaction?.type === "deviceCode") {
    items.push({ kind: "text", text: `Enter code ${interaction.userCode} in your browser.`, tone: "text" });
  }
  if (interaction?.type === "terminal") {
    items.push({ kind: "terminal", id: "terminal", disabled: view.readOnly });
  }
  if (interaction?.type === "credentials") {
    for (const field of interaction.fields) {
      items.push({
        kind: "field",
        id: `credential:${field.name}`,
        label: field.label,
        secret: field.secret,
        placeholder: "",
        disabled,
        submit: () => void submitCredentials(context, interaction.fields.map((candidate) => candidate.name)),
      });
    }
    items.push({
      kind: "buttons",
      buttons: [
        {
          id: "credentials-submit",
          label: "Connect",
          disabled,
          run: () => void submitCredentials(context, interaction.fields.map((candidate) => candidate.name)),
        },
      ],
    });
  }
  if (url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction)) {
    // Claude Code's remote sign-in ends on claude.ai's code page, not a localhost URL.
    const claude = provider.driver === "claudeAgent";
    items.push({
      kind: "field",
      id: "callback",
      label: claude ? "Paste the code" : "If the final localhost page does not load, paste its full URL here.",
      secret: claude,
      placeholder: "",
      disabled,
      submit: () => void submitCallback(context),
    });
    items.push({
      kind: "buttons",
      buttons: [
        {
          id: "callback-continue",
          label: "Continue",
          disabled: disabled || !(body.values.callback ?? "").trim(),
          run: () => void submitCallback(context),
        },
      ],
    });
  }
  const error = view.error ?? view.authError;
  if (error) items.push({ kind: "text", text: error, tone: "danger" });
  return { title: `Sign in · ${name}`, items };
}

/** The question before signing out: it stops the threads that share the sign-in. */
function signOutPlan(
  context: AuthBodyContext,
  name: string,
  provider: Parameters<typeof T3Providers.ProviderSignIn.providerSignOutNote>[0],
): { readonly title: string; readonly items: BodyItem[] } {
  const { body, actions, environmentLabel } = context;
  const question = `Sign out of ${name} on ${environmentLabel}? This stops running threads that share this sign-in. Thread history is kept.`;
  return {
    title: `Sign out · ${name}`,
    items: [
      { kind: "text", text: [question, signOutNote(provider, environmentLabel)].filter(Boolean).join(" "), tone: "text" },
      { kind: "gap" },
      {
        kind: "buttons",
        buttons: [
          {
            id: "logout-confirm",
            label: "Sign out",
            tone: "danger",
            run: () => {
              body.mode = "main";
              void actions.logout();
            },
          },
          { id: "logout-back", label: "Cancel", tone: "muted", run: () => (body.mode = "main") },
        ],
      },
    ],
  };
}

/** The managed ChatGPT card of CodexSetupSection.tsx. */
function managedPlan(context: AuthBodyContext): { readonly title: string; readonly items: BodyItem[] } {
  const { view, body, actions } = context;
  const provider = view.provider;
  const name = provider?.displayName ?? "Codex";
  const title = `ChatGPT account · ${name}`;
  if (provider?.setup?.canAuthenticate !== true) {
    return { title, items: [{ kind: "text", text: "Preparing sign-in…", tone: "muted" }] };
  }
  const status = managedCodexStatus(view, context.signInPlace);
  const auth = view.auth;
  const items: BodyItem[] = [];
  const profiles = T3Providers.ChatGptAccounts.savedChatGptAccounts(auth?.methods);

  if (body.mode === "confirm-logout" && view.provider !== null) return signOutPlan(context, name, view.provider);
  if (body.mode === "account-picker") {
    const selected =
      body.pickerSelection === "chatgpt-change-account"
        ? body.pickerSelection
        : (profiles.find((profile) => profile.id === body.pickerSelection)?.id ?? profiles[0]?.id ?? "chatgpt-change-account");
    const disabled = status.unavailable || status.busy;
    items.push({ kind: "text", text: "On OpenAI, sign in with the account you choose here.", tone: "muted" });
    for (const profile of profiles) {
      items.push({
        kind: "buttons",
        buttons: [
          {
            id: `account:${profile.id}`,
            label: `${selected === profile.id ? "(•)" : "( )"} ${profile.name}`,
            disabled,
            run: () => (body.pickerSelection = profile.id),
          },
        ],
      });
    }
    items.push({
      kind: "buttons",
      buttons: [
        {
          id: "account:chatgpt-change-account",
          label: `${selected === "chatgpt-change-account" ? "(•)" : "( )"} Use a different account`,
          disabled,
          run: () => (body.pickerSelection = "chatgpt-change-account"),
        },
      ],
    });
    const picked = profiles.find((profile) => profile.id === selected);
    items.push({
      kind: "buttons",
      buttons: [
        {
          id: "account-connect",
          label: "Continue with ChatGPT",
          disabled,
          run: () => {
            body.mode = "main";
            void actions.setupCodex(auth?.methods?.some((method) => method.id === selected) ? selected : "chatgpt-change-account");
          },
        },
        ...(picked?.canRemove
          ? [
              {
                id: "account-remove",
                label: "Remove connection",
                tone: "danger" as const,
                disabled: disabled || view.readOnly,
                run: () => void actions.removeMethod(picked.id),
              },
            ]
          : []),
        { id: "account-back", label: "Back", tone: "muted" as const, run: () => (body.mode = "main") },
      ],
    });
    if (view.error) items.push({ kind: "text", text: view.error, tone: "danger" });
    return { title: status.authenticated ? "Switch ChatGPT account" : "Reconnect ChatGPT", items };
  }

  const url = auth?.interaction?.type === "browser" ? auth.interaction.url : auth?.authorizationUrl;
  const waiting = auth?.phase === "waiting" && url;
  items.push({ kind: "text", text: `Environment: ${context.environmentLabel}`, tone: "muted" });
  items.push({ kind: "text", text: status.description, tone: "text" });
  const buttons: BodyButton[] = [];
  const unavailable = status.unavailable;
  const setup = (methodId?: string) => void actions.setupCodex(methodId);
  if (status.authActive) {
    buttons.push({
      id: "open-page",
      label: status.finishingSignIn
        ? "Finishing sign-in..."
        : auth?.phase === "waiting"
          ? view.callbackMode === "client"
            ? "Open ChatGPT sign-in"
            : "Open sign-in page"
          : "Signing in...",
      disabled: !url || auth?.phase !== "waiting",
      run: () => void actions.openCodexPage(),
    });
    if (!status.finishingSignIn) {
      buttons.push({
        id: "cancel",
        label: "Cancel",
        tone: "muted",
        disabled: view.pending || view.readOnly || !auth?.flowId,
        run: () => {
          void actions.cancel();
          context.onSignInCancelled?.();
        },
      });
    }
  } else if (status.installActive) {
    buttons.push({
      id: "cancel-install",
      label: "Cancel",
      tone: "muted",
      disabled: view.pending || view.readOnly || !view.install?.operationId,
      run: () => void actions.cancelInstall(),
    });
  } else if (status.authenticated) {
    if (status.updateAvailable) {
      buttons.push({
        id: "update-codex",
        label: "Update Codex",
        disabled: unavailable || status.busy,
        run: () => void actions.updateCodex(),
      });
    }
    buttons.push({
      id: "change-account",
      label: "Switch account",
      disabled: unavailable || status.busy,
      run: () => (body.mode = "account-picker"),
    });
    buttons.push({
      id: "disconnect",
      label: "Sign out",
      tone: "muted",
      disabled: unavailable || status.busy,
      run: () => (body.mode = "confirm-logout"),
    });
  } else {
    buttons.push({
      id: "continue",
      label: view.pending ? "Setting up..." : status.hasSavedAccount ? "Reconnect account" : "Continue with ChatGPT",
      disabled: unavailable || status.busy || (!status.installed ? !provider.setup.canInstall : !provider.setup.canAuthenticate),
      run: () => (status.hasSavedAccount ? (body.mode = "account-picker") : setup()),
    });
    if (status.hasSavedAccount) {
      buttons.push({
        id: "different-account",
        label: "Use a different account",
        tone: "muted",
        disabled: unavailable || status.busy,
        run: () => setup("chatgpt-change-account"),
      });
    }
  }
  items.push({ kind: "buttons", buttons });
  if (status.authenticated && !status.authActive) {
    // web's ChatGptUsageButton under the account row.
    items.push({
      kind: "buttons",
      buttons: [{ id: "manage-usage", label: "ChatGPT usage ↗", tone: "muted", run: () => context.open(T3Shared.UsageLimits.CHATGPT_USAGE_URL) }],
    });
  }
  if (auth?.phase === "idle" && auth.message?.startsWith("Signed out locally.")) {
    items.push({ kind: "text", text: auth.message, tone: "warning" });
  }
  if (waiting) {
    items.push({ kind: "text", text: `Link: ${url}`, tone: "muted" });
    // A remote server's callback cannot reach this machine, so the paste is the way back (web's
    // `needsManualCallback`); on this machine it hides behind "Having trouble signing in?".
    const remote = view.callbackMode === "client";
    if (!remote) {
      items.push({
        kind: "buttons",
        buttons: [
          {
            id: "trouble",
            label: `Having trouble signing in? ${body.troubleOpen ? "▾" : "▸"}`,
            tone: "muted",
            run: () => (body.troubleOpen = !body.troubleOpen),
          },
        ],
      });
    }
    if (remote || body.troubleOpen) {
      items.push({
        kind: "field",
        id: "callback",
        label: "If sign-in doesn't return to T3 Code, paste the URL from the final localhost page.",
        secret: true,
        placeholder: "Paste the URL from the sign-in tab",
        disabled: view.pending || view.readOnly,
        submit: () => void submitCallback(context),
      });
      items.push({
        kind: "buttons",
        buttons: [
          {
            id: "callback-connect",
            label: "Connect",
            disabled: view.pending || view.readOnly || !(body.values.callback ?? "").trim(),
            run: () => void submitCallback(context),
          },
          ...(remote
            ? []
            : [
                {
                  id: "try-browser",
                  label: "Try sign-in in your browser",
                  tone: "muted" as const,
                  run: () => void actions.openCodexPage(),
                },
              ]),
        ],
      });
    }
  }
  const error =
    view.error ??
    (view.installError !== null || view.authError !== null
      ? "Could not read Codex setup status. Reconnect and try again."
      : view.install?.phase === "failed"
        ? view.install.message
        : null);
  if (error) items.push({ kind: "text", text: error, tone: "danger" });
  if (view.authError !== null || view.installError !== null) {
    items.push({ kind: "buttons", buttons: [{ id: "retry-status", label: "Retry setup status", run: () => actions.retryStatus() }] });
  }
  return { title, items };
}

async function submitCallback(context: AuthBodyContext): Promise<void> {
  const value = (context.body.values.callback ?? "").trim();
  if (!context.view.auth?.flowId || !value) return;
  if (await context.actions.complete(value)) setValue(context.body, "callback", "");
  context.redraw();
}

async function submitCredentials(context: AuthBodyContext, names: readonly string[]): Promise<void> {
  const values: Record<string, string> = {};
  for (const name of names) {
    const typed = context.body.values[`credential:${name}`];
    if (typed !== undefined) values[name] = typed;
  }
  if (await context.actions.respond({ type: "credentials", values })) {
    for (const name of names) setValue(context.body, `credential:${name}`, "");
  }
  context.redraw();
}

/** Draws the provider's sign-in terminal and keeps its emulator and size in step with the flow. */
export function drawAuthTerminal(
  frame: Frame,
  body: AuthBodyState,
  view: ProviderAuthView,
  actions: ProviderAuthActions,
  area: Rect,
  focused: boolean,
  styles: T3Styles,
): void {
  const interaction = view.auth?.interaction;
  if (interaction?.type !== "terminal") return;
  const key = `${view.auth?.flowId}:${interaction.id}`;
  if (body.terminal === null || body.terminal.key !== key) {
    body.terminal?.emulator.dispose();
    body.terminal = {
      key,
      emulator: createTerminalEmulator({ cols: area.columns, rows: area.rows, scrollbackLines: 0, preferNative: false }),
      written: 0,
      sentSize: "",
    };
  }
  const terminal = body.terminal;
  if (terminal.emulator.cols !== area.columns || terminal.emulator.rows !== area.rows) {
    terminal.emulator.resize(area.columns, area.rows);
  }
  const update = terminalOutputUpdate(terminal.written, interaction.output, interaction.outputOffset);
  if (update.kind === "append") terminal.emulator.write(update.chunk);
  else if (update.kind === "reset") {
    terminal.emulator.dispose();
    terminal.emulator = createTerminalEmulator({ cols: area.columns, rows: area.rows, scrollbackLines: 0, preferNative: false });
    terminal.emulator.write(update.output);
  }
  terminal.written = update.written;
  const size = `${area.columns}x${area.rows}`;
  if (terminal.sentSize !== size && !view.readOnly) {
    terminal.sentSize = size;
    actions.sendTerminal({ type: "terminal", data: "", size: { cols: area.columns, rows: area.rows } });
  }
  paint(frame, area, styles.modalFrame);
  const snapshot = terminal.emulator.snapshot();
  for (let row = 0; row < area.rows; row += 1) {
    let column = area.x;
    const right = area.x + area.columns;
    for (const span of snapshot.lines[row] ?? []) {
      if (column >= right) break;
      const value = truncate(span.text, right - column, "");
      if (value.length === 0) break;
      text(frame, column, area.y + row, value, terminalStyle(span.style), area);
      column += widthOf(value);
    }
  }
  if (focused && snapshot.cursor.visible && snapshot.cursor.y < area.rows && snapshot.cursor.x < area.columns) {
    frame.cursor = { x: area.x + snapshot.cursor.x, y: area.y + snapshot.cursor.y };
  }
}

/** What signing out reaches beyond T3 Code, for a login the provider shares with its own CLI. */
function signOutNote(provider: Parameters<typeof T3Providers.ProviderSignIn.providerSignOutNote>[0], environment: string): string | null {
  const note = T3Providers.ProviderSignIn.providerSignOutNote(provider, environment);
  return note === null || typeof note === "string" ? note : mSource(note);
}
