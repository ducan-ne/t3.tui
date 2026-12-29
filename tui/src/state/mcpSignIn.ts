/**
 * MCP sign-in, as web's `McpSignInCard.tsx`, `McpSignInAction.tsx` and `McpSignInDialog.tsx` do it: an agent's
 * notice that a server needs a sign-in, `provider.mcpSignIn.start` for the page to approve on,
 * `provider.mcpSignIn.complete` with the address the browser landed on, and "Turn off" or "Don't ask again"
 * through `server.updateSettings`. The dialog's state machine is `useMcpSignInDialog`: starting, ready, finishing or
 * failed, with a counter of attempts so a result that lands after a Cancel or a restart changes nothing.
 */
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";

import {
  T3Shared,
  T3State,
  type EnvironmentId,
  type McpGatewayServers,
  type ProviderMcpSignInCompleteInput,
  type ProviderMcpSignInStartInput,
  type ProviderMcpSignInStartResult,
  type ProviderThreadId,
  type ServerSettings,
  type ServerSettingsPatch,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

/** The callback field's limit (`McpSignInDialog.tsx`: `maxLength={16_384}`). */
export const MCP_CALLBACK_URL_MAX_LENGTH = 16_384;

/** Which server to sign in to, for which thread and provider thread, on which environment. */
export interface McpSignInTarget {
  readonly environmentId: string;
  readonly threadId: string;
  readonly providerThreadId: string;
  readonly server: string;
}

/** A notice in the feed that offers a sign-in: its card or action, with what decides what shows. */
export interface McpNoticeView extends McpSignInTarget {
  /** An agent just added the server at the user's request, so the notice is a card (`mcpSignIn.requested`). */
  readonly requested: boolean;
  /** When the environment raised the notice, in epoch milliseconds. */
  readonly noticeAt: number;
  /** The session may start a sign-in (`mcpSignInStart.permissionAtom`). */
  readonly allowed: boolean;
  /** A sign-in made from this thread after the notice, or, for the card, one the Labs gateway holds. */
  readonly signedIn: boolean;
  /** The server's address from Settings → Tools; absent for a server only the agent configures. */
  readonly summary: string | undefined;
  /** "Turn off" is offered: the server is the agent's own, and the session may write settings. */
  readonly canTurnOff: boolean;
  /** T3's sessions skip the agent's own server, so there is nothing to sign in to. */
  readonly turnedOff: boolean;
  /** "Don't ask again" is offered instead: a server T3 gives agents, or one that cannot be turned off, not listed yet. */
  readonly dismissible: boolean;
}

/** What says whether a server is T3's own and whether T3's sessions skip it. */
export type McpToolSettings = Pick<ServerSettings, "disabledAgentMcpServers" | "mcpServers" | "projectSettingsOverrides">;

type VisibleRow = {
  readonly visibility: "local" | "inherited" | "synthetic";
  readonly item: { readonly type: string };
};

/** What the notices read from the runtime, per environment. */
export interface McpNoticeReads {
  readonly allowed: (environmentId: string) => boolean;
  /** `mcpSignedInAtom`. */
  readonly signedInHere: (environmentId: string, notice: { readonly threadId: string; readonly server: string; readonly noticeAt: number }) => boolean;
  /** `serverEnvironment.mcpGatewayServers`; null while it has not answered. */
  readonly gateway: (environmentId: string) => McpGatewayServers | null;
  /** The session may write settings (`AuthSettingsWriteScope`). */
  readonly canDismiss: (environmentId: string) => boolean;
  /** Undefined until settings load. */
  readonly tools: (environmentId: string) => McpToolSettings | undefined;
  /** `settings.dismissedMcpSignIns`; undefined until settings load. */
  readonly dismissed: (environmentId: string) => readonly string[] | undefined;
}

type SystemNoticeItem = {
  readonly type: "system_notice";
  readonly id: string;
  readonly threadId: string;
  readonly providerThreadId: string | null;
  readonly updatedAt: DateTime.Utc;
  readonly mcpSignIn?: { readonly server: string; readonly requested?: true };
};

/**
 * The sign-in notices of a thread by turn item id. A notice with no provider thread has none, as in web
 * (`providerThreadId !== null`).
 */
export function deriveMcpNotices(
  environmentId: string,
  rows: ReadonlyArray<VisibleRow>,
  reads: McpNoticeReads,
): Readonly<Record<string, McpNoticeView>> {
  const notices: Record<string, McpNoticeView> = {};
  for (const row of rows) {
    if (row.item.type !== "system_notice") continue;
    const item = row.item as SystemNoticeItem;
    if (item.mcpSignIn === undefined || item.providerThreadId === null) continue;
    const { server } = item.mcpSignIn;
    const requested = item.mcpSignIn.requested === true;
    const noticeAt = DateTime.toEpochMillis(item.updatedAt);
    const signedInHere = reads.signedInHere(environmentId, { threadId: item.threadId, server, noticeAt });
    const gateway = reads.gateway(environmentId);
    const listed = gateway?.servers.find((candidate) => candidate.name === server);
    const dismissed = reads.dismissed(environmentId);
    const tools = reads.tools(environmentId);
    // Codex config overrides split keys on every dot, so a dotted name cannot be turned off there.
    const canTurnOff =
      reads.canDismiss(environmentId) && tools !== undefined && !T3Shared.AgentTools.isT3McpServer(tools, server) && !server.includes(".");
    notices[item.id] = {
      environmentId,
      threadId: item.threadId,
      providerThreadId: item.providerThreadId,
      server,
      requested,
      noticeAt,
      allowed: reads.allowed(environmentId),
      // Another client may have signed T3 in. That grant serves this thread only through the gateway.
      signedIn: requested ? signedInHere || (gateway?.enabled === true && listed?.signIn === "signed-in") : signedInHere,
      summary: listed?.summary === "" ? undefined : listed?.summary,
      canTurnOff,
      turnedOff: tools !== undefined && T3Shared.AgentTools.isAgentMcpServerOff(tools, server),
      dismissible: !canTurnOff && reads.canDismiss(environmentId) && dismissed !== undefined && !dismissed.includes(server),
    };
  }
  return notices;
}

/** The dialog's state: web's `SignIn` plus the callback field. */
export interface McpSignInDialogView {
  readonly server: string;
  readonly phase: "starting" | "ready" | "finishing" | "failed";
  /** The page to approve on; null while starting, or when the start failed. */
  readonly url: string | null;
  /** Why it failed, while `phase` is "failed". */
  readonly message: string | null;
  readonly callbackUrl: string;
}

type StartRequest = { readonly environmentId: EnvironmentId; readonly input: ProviderMcpSignInStartInput };
type CompleteRequest = { readonly environmentId: EnvironmentId; readonly input: ProviderMcpSignInCompleteInput };

export interface McpSignInDeps {
  /** `commands.mcpSignInStart`. */
  readonly start: (request: StartRequest) => Promise<ProviderCommandResult<ProviderMcpSignInStartResult>>;
  /** `commands.mcpSignInComplete`. */
  readonly complete: (request: CompleteRequest) => Promise<ProviderCommandResult<unknown>>;
  /** `server.updateSettings`. */
  readonly updateSettings: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly patch: ServerSettingsPatch };
  }) => Promise<ProviderCommandResult<unknown>>;
  /** Whether the environment's session may start a sign-in. */
  readonly allowed: (environmentId: string) => boolean;
  readonly canDismiss: (environmentId: string) => boolean;
  /** `settings.disabledAgentMcpServers`; undefined until settings load. */
  readonly disabledServers: (environmentId: string) => readonly string[] | undefined;
  readonly dismissed: (environmentId: string) => readonly string[] | undefined;
  /** Opens a page in the system browser; the server only sends http(s) links (`SignInUrl`). */
  readonly openExternalUrl?: ((url: string) => void) | undefined;
  readonly copy: (text: string, label: string) => void;
  /** The toast: "Signed in to <server>", or why "Don't ask again" failed. */
  readonly notify: (message: string) => void;
  readonly publish: (view: McpSignInDialogView | null) => void;
  /** Shows or hides the dialog's modal. */
  readonly setDialogOpen: (open: boolean) => void;
}

/** Web's `formatEnvironmentQueryError`. */
function failureMessage(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return (
    (error instanceof Error ? T3State.ClientErrors.errorDisplayMessage(error) : null) ?? "The environment request failed."
  );
}

export function createMcpSignIn(deps: McpSignInDeps) {
  let view: McpSignInDialogView | null = null;
  let target: McpSignInTarget | null = null;
  // Counts attempts, so a result that lands after a close or a restart changes nothing.
  let attempt = 0;
  const publish = (next: McpSignInDialogView | null) => {
    view = next;
    deps.publish(next);
  };
  const discard = () => {
    attempt += 1;
    target = null;
    publish(null);
  };
  const close = () => {
    discard();
    deps.setDialogOpen(false);
  };
  const done = (server: string) => {
    close();
    deps.notify(`Signed in to ${server}`);
  };
  const begin = async (next: McpSignInTarget): Promise<void> => {
    if (!deps.allowed(next.environmentId)) return;
    const current = ++attempt;
    target = next;
    // The modal first: a dialog state with no modal behind it is dropped (the runtime watches for that).
    deps.setDialogOpen(true);
    publish({ server: next.server, phase: "starting", url: null, message: null, callbackUrl: "" });
    const result = await deps.start({
      environmentId: next.environmentId as EnvironmentId,
      input: { threadId: next.threadId as ThreadId, providerThreadId: next.providerThreadId as ProviderThreadId, server: next.server },
    });
    if (current !== attempt) return;
    if (result._tag === "Failure") {
      publish({ server: next.server, phase: "failed", url: null, message: failureMessage(result.cause), callbackUrl: "" });
    } else if (result.value.authorizationUrl === null) {
      done(next.server);
    } else {
      publish({ server: next.server, phase: "ready", url: result.value.authorizationUrl, message: null, callbackUrl: "" });
    }
  };
  return {
    view: () => view,
    begin,
    /** Web's Try again: the start again, for the same server. */
    async retry(): Promise<void> {
      if (target === null || view === null || view.url !== null || view.phase !== "failed") return;
      await begin(target);
    },
    /** Web's Cancel, Escape and outside press: whatever lands later is dropped. */
    cancel: close,
    /** The dialog's modal went away behind it: drop it without touching the modal. */
    discard() {
      if (view !== null) discard();
    },
    /** The callback field, which holds at most `MCP_CALLBACK_URL_MAX_LENGTH` characters and is disabled while finishing. */
    setCallbackUrl(value: string): void {
      if (view === null || view.url === null || view.phase === "finishing") return;
      publish({ ...view, callbackUrl: value.slice(0, MCP_CALLBACK_URL_MAX_LENGTH) });
    },
    /** Web's Finish sign-in; true when the server completed it. */
    async finish(): Promise<boolean> {
      if (view === null || target === null || view.url === null || view.phase === "finishing") return false;
      const callbackUrl = view.callbackUrl.trim();
      if (callbackUrl.length === 0) return false;
      const { url, server } = { url: view.url, server: view.server };
      const current = attempt;
      const signIn = target;
      publish({ ...view, phase: "finishing", message: null });
      const result = await deps.complete({
        environmentId: signIn.environmentId as EnvironmentId,
        input: {
          threadId: signIn.threadId as ThreadId,
          providerThreadId: signIn.providerThreadId as ProviderThreadId,
          server: signIn.server,
          callbackUrl,
        } as ProviderMcpSignInCompleteInput,
      });
      if (current !== attempt) return false;
      if (result._tag === "Failure") {
        publish({ server, phase: "failed", url, message: failureMessage(result.cause), callbackUrl: view?.callbackUrl ?? "" });
        return false;
      }
      done(server);
      return true;
    },
    openPage(): void {
      if (view?.url != null) deps.openExternalUrl?.(view.url);
    },
    copyLink(): void {
      if (view?.url != null) deps.copy(view.url, "sign-in link");
    },
    /** "Turn off": T3's sessions skip the agent's own server, without editing the agent's config. */
    async turnOff(request: { readonly environmentId: string; readonly server: string }): Promise<void> {
      const current = deps.disabledServers(request.environmentId);
      if (!deps.canDismiss(request.environmentId) || current === undefined) return;
      const result = await T3State.ServerState.writeAgentMcpServerOff(
        request.environmentId as EnvironmentId,
        current,
        { server: request.server, off: true },
        (disabledAgentMcpServers) =>
          deps.updateSettings({ environmentId: request.environmentId as EnvironmentId, input: { patch: { disabledAgentMcpServers } } }),
      );
      if (result._tag === "Failure" && result.interrupted !== true) deps.notify(failureMessage(result.cause));
    },
    /** "Don't ask again": the latest list plus the server, through the settings write web makes. */
    async dismiss(request: { readonly environmentId: string; readonly server: string }): Promise<void> {
      const dismissed = deps.dismissed(request.environmentId);
      if (!deps.canDismiss(request.environmentId) || dismissed === undefined || dismissed.includes(request.server)) return;
      const result = await deps.updateSettings({
        environmentId: request.environmentId as EnvironmentId,
        input: { patch: { dismissedMcpSignIns: [...dismissed, request.server] } },
      });
      if (result._tag === "Failure" && result.interrupted !== true) deps.notify(failureMessage(result.cause));
    },
  };
}

export type McpSignIn = ReturnType<typeof createMcpSignIn>;
