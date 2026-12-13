/**
 * Provider sign-in for the TUI runtime: the commands and flow semantics of the web client's
 * ProviderAuthenticationSection.tsx (generic sign-in) and CodexSetupSection.tsx (managed ChatGPT
 * sign-in), over the same client-runtime atoms:
 * `providerAuthState` (provider.auth.subscribe), `startProviderAuth`, `respondProviderAuth`,
 * `completeProviderAuth`, `cancelProviderAuth`, `logoutProviderAuth`, `removeProviderAuthMethod`,
 * `providerInstallState`, `startProviderInstall`, `cancelProviderInstall` and `refreshProviders`.
 *
 * One sign-in session is open at a time (the sign-in dialog). While it is open the controller watches
 * the instance's auth state, install state, provider entry and session scopes and publishes a
 * `ProviderAuthView`; closing it unsubscribes, as the web query does on unmount.
 */
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity";

import {
  AuthProvidersManageScope,
  T3State,
  type AuthSessionState,
  type EnvironmentId,
  type ProviderAuthResponse,
  type ProviderAuthState,
  type ProviderInstanceId,
  type ProviderInstallState,
  type ServerProvider,
  type ServerSettings,
} from "../t3-bridge/index.ts";
import {
  isWebUrl,
  managedCodexStatus,
  readCodexSetupMode,
  readProviderAuthCallbackMode,
  settleAuthorizationPage,
  settleProviderInstall,
  chunkTerminalResponse,
  type ProviderAuthView,
} from "./providerAuthFlow.ts";
import { sessionHasScope } from "./settingsWrites.ts";

type ServerAtoms = ReturnType<typeof T3State.ServerState.createServerEnvironmentAtoms>;
type SessionAtoms = ReturnType<typeof T3State.SessionState.createEnvironmentSessionAtoms>;
type TerminalResponse = Extract<ProviderAuthResponse, { readonly type: "terminal" }>;

export interface ProviderAuthDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly server: ServerAtoms;
  readonly session: SessionAtoms;
  /** Opens a link in the system browser; the TUI only ever passes http(s) links. */
  readonly openExternalUrl?: ((url: string) => void) | undefined;
  readonly copy: (text: string, label: string) => void;
  readonly publish: (view: ProviderAuthView | null) => void;
}

/** What each button of the dialog calls. They act on the open session and resolve true on success. */
export interface ProviderAuthActions {
  /** ProviderAuthenticationSection: Sign in / Connect / Retry / Change account. */
  signIn(methodId?: string): Promise<boolean>;
  /** CodexSetupSection `setup`: install the runtime if needed, sign in, then open the page. */
  setupCodex(methodId?: string): Promise<boolean>;
  /** CodexSetupSection: Cancel while the runtime installs (`provider.install.cancel` with the running operation). */
  cancelInstall(): Promise<boolean>;
  /** CodexSetupSection: Update Codex (`provider.install.start` for a newer managed runtime). */
  updateCodex(): Promise<boolean>;
  /** ProviderAuthenticationSection: Open browser (accepting a consent request first). */
  openBrowser(): Promise<boolean>;
  /** CodexSetupSection: Open sign-in page. */
  openCodexPage(): Promise<boolean>;
  /** Copy the sign-in link; a consent request is accepted after the copy. */
  copyLink(): Promise<boolean>;
  /** `provider.auth.respond` for the current interaction (credentials, browser consent). */
  respond(response: ProviderAuthResponse): Promise<boolean>;
  /** Input of the provider's sign-in terminal, in order and in chunks of at most 4096 units. */
  sendTerminal(response: TerminalResponse): void;
  /** `provider.auth.complete` with the pasted callback URL or code. */
  complete(callbackUrl: string): Promise<boolean>;
  cancel(): Promise<boolean>;
  logout(): Promise<boolean>;
  removeMethod(methodId: string): Promise<boolean>;
  /** Retry setup status: reads the auth and install state again. */
  retryStatus(): void;
}

/**
 * Managed Codex: CodexSetupSection's `setup(methodId)`, run by the session as soon as it knows the
 * runtime's install state (web's `autoStart` guard). The Settings card's Continue with ChatGPT and Use a
 * different account open the sign-in with it, as the Add ChatGPT account dialog does (`autoStart`).
 */
export interface ProviderAuthAutoStart {
  /** The sign-in method; web's `setup()` default, "chatgpt", when unset. */
  readonly methodId?: string;
}

export interface ProviderAuthController {
  open(environmentId: string, instanceId: string, options?: { readonly autoStart?: ProviderAuthAutoStart }): void;
  close(): void;
  readonly view: () => ProviderAuthView | null;
  readonly actions: ProviderAuthActions;
}

const GENERIC_FAILURE = "Provider sign-in failed. Try again.";
const CODEX_FAILURE = "Codex setup failed. Try again.";

interface Session {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly operations: Set<AbortController>;
  readonly disposers: Array<() => void>;
  provider: ServerProvider | null;
  settings: ServerSettings | null;
  readOnly: boolean;
  auth: ProviderAuthState | null;
  authError: string | null;
  install: ProviderInstallState | null;
  installError: string | null;
  installDisposer: (() => void) | null;
  pending: boolean;
  error: string | null;
  awaitingSignIn: boolean;
  refreshedFlowId: string | null;
  requestedMethodId: string;
  /** The setup the session was opened to run, until it runs. */
  autoStart: ProviderAuthAutoStart | null;
  terminalQueue: Array<{ readonly flowId: string; readonly interactionId: string; readonly response: ProviderAuthResponse }>;
  terminalSending: boolean;
}

function queryError(result: AsyncResult.AsyncResult<unknown, unknown>): string | null {
  if (result._tag !== "Failure") return null;
  const error = Cause.squash(result.cause);
  return (
    (error instanceof Error ? T3State.ClientErrors.errorDisplayMessage(error) : null) ??
    "The environment request failed."
  );
}

export function createProviderAuth(deps: ProviderAuthDeps): ProviderAuthController {
  const { registry } = deps;
  let current: Session | null = null;

  const target = (session: Session) => ({ environmentId: session.environmentId, input: { instanceId: session.instanceId } });

  const viewOf = (session: Session): ProviderAuthView => ({
    environmentId: session.environmentId,
    instanceId: session.instanceId,
    provider: session.provider,
    managedCodex:
      session.provider?.driver === "codex" &&
      readCodexSetupMode(session.settings?.providerInstances?.[session.instanceId]?.config) === "managed",
    readOnly: session.readOnly,
    callbackMode: readProviderAuthCallbackMode(readConnection(session.environmentId)),
    auth: session.auth,
    authError: session.authError,
    install: session.install,
    installError: session.installError,
    pending: session.pending,
    error: session.error,
    awaitingSignIn: session.awaitingSignIn,
    requestedMethodId: session.requestedMethodId,
    startingAutomatically: session.autoStart !== null,
  });

  const emit = (session: Session) => {
    if (current !== session) return;
    deps.publish(viewOf(session));
    runAutoStart(session);
  };

  /** web's autoStart guard: the setup runs once, when the runtime's install state is known and nothing runs. */
  const runAutoStart = (session: Session) => {
    const start = session.autoStart;
    if (start === null) return;
    const view = viewOf(session);
    if (!view.managedCodex || view.install === null || session.provider?.setup?.canInstall !== true) return;
    const status = managedCodexStatus(view);
    if (status.unavailable || status.busy) return;
    session.autoStart = null;
    void actions.setupCodex(start.methodId);
  };

  const watch = <A>(atom: Atom.Atom<A>, listener: (value: A) => void) =>
    registry.subscribe(atom, listener, { immediate: true });

  const refreshProviders = (session: Session) => {
    void Effect.runPromiseExit(deps.server.refreshProviders.run(registry, target(session) as never));
  };

  /** Settles the flow bookkeeping CodexSetupSection derives while rendering and in its effects. */
  const settleManagedCodex = (session: Session) => {
    if (!viewOf(session).managedCodex) return;
    const authenticated = session.provider?.auth.status === "authenticated";
    const phase = session.auth?.phase;
    if (session.awaitingSignIn && (authenticated || phase === "failed" || phase === "cancelled")) {
      session.awaitingSignIn = false;
    }
    // The server does not refresh the provider snapshot when a sign-in flow succeeds, and the flow can
    // finish elsewhere (callback, pasted redirect URL).
    if (session.awaitingSignIn && phase === "succeeded" && session.refreshedFlowId !== session.auth?.flowId) {
      session.refreshedFlowId = session.auth?.flowId ?? null;
      refreshProviders(session);
    }
  };

  const syncInstallWatch = (session: Session) => {
    const managed = viewOf(session).managedCodex;
    if (managed && session.installDisposer === null) {
      const atom = deps.server.providerInstallState(target(session) as never);
      session.installDisposer = watch(atom, (result: AsyncResult.AsyncResult<ProviderInstallState, unknown>) => {
        session.install = AsyncResult.getOrElse(result, () => null);
        session.installError = queryError(result);
        settleManagedCodex(session);
        emit(session);
      });
    } else if (!managed && session.installDisposer !== null) {
      session.installDisposer();
      session.installDisposer = null;
      session.install = null;
      session.installError = null;
    }
  };

  /**
   * Resolves with the first value `settle` accepts, or null once `signal` aborts. The watched atom is
   * subscribed only while waiting.
   */
  const waitForSettled = <A, B>(
    atom: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
    settle: (value: A | null) => B | undefined,
    signal: AbortSignal,
  ): Promise<B | null> =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve(null);
        return;
      }
      let stop: (() => void) | null = null;
      let done = false;
      const finish = (value: B | null) => {
        if (done) return;
        done = true;
        signal.removeEventListener("abort", onAbort);
        // The subscription callback may run before `stop` is assigned (immediate emission).
        queueMicrotask(() => stop?.());
        resolve(value);
      };
      const onAbort = () => finish(null);
      signal.addEventListener("abort", onAbort);
      stop = watch(atom, (result) => {
        if (done) return;
        const settled = settle(AsyncResult.getOrElse(result, () => null));
        if (settled !== undefined) finish(settled);
      });
      if (done) queueMicrotask(() => stop?.());
    });

  const beginOperation = (session: Session): AbortSignal => {
    for (const operation of session.operations) operation.abort();
    session.operations.clear();
    const controller = new AbortController();
    session.operations.add(controller);
    return controller.signal;
  };
  const abortOperations = (session: Session) => {
    for (const operation of session.operations) operation.abort();
    session.operations.clear();
  };

  const failureText = (cause: Cause.Cause<unknown>, generic: string) => {
    const failure = Cause.squash(cause);
    return failure instanceof Error ? (T3State.ClientErrors.thrownErrorMessage(failure) ?? failure.message) : generic;
  };

  /** One command at a time; a failure is shown under the flow, an interrupt is silent. */
  const run = async <A>(
    session: Session,
    generic: string,
    request: () => Effect.Effect<A, unknown>,
    onSuccess?: (value: A) => void,
  ): Promise<boolean> => {
    if (session.pending) return false;
    session.pending = true;
    session.error = null;
    emit(session);
    let succeeded = false;
    try {
      const exit = await Effect.runPromiseExit(request());
      if (Exit.isSuccess(exit)) {
        succeeded = true;
        onSuccess?.(exit.value);
      } else if (!Cause.hasInterruptsOnly(exit.cause)) {
        session.error = failureText(exit.cause, generic);
      }
    } catch {
      session.error = generic;
    }
    session.pending = false;
    emit(session);
    return succeeded;
  };

  const setError = (session: Session, message: string | null) => {
    session.error = message;
    emit(session);
  };

  const openUrl = (url: string) => deps.openExternalUrl?.(url);

  const signInUrl = (session: Session): string | null => {
    const interaction = session.auth?.interaction;
    return interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : (session.auth?.authorizationUrl ?? null);
  };

  const respond = (session: Session, response: ProviderAuthResponse): Promise<boolean> => {
    const flowId = session.auth?.flowId;
    const interaction = session.auth?.interaction;
    if (!flowId || !interaction) return Promise.resolve(false);
    return run(session, GENERIC_FAILURE, () =>
      deps.server.respondProviderAuth.run(registry, {
        environmentId: session.environmentId,
        input: { instanceId: session.instanceId, flowId, interactionId: interaction.id, response },
      } as never),
    );
  };

  const complete = (session: Session, callbackUrl: string, generic: string): Promise<boolean> => {
    const flowId = session.auth?.flowId;
    if (!flowId) return Promise.resolve(false);
    return run(session, generic, () =>
      deps.server.completeProviderAuth.run(registry, {
        environmentId: session.environmentId,
        input: { instanceId: session.instanceId, flowId, callbackUrl },
      } as never),
    );
  };

  const cancelFlow = (session: Session, generic: string): Promise<boolean> => {
    const flowId = session.auth?.flowId;
    if (!flowId) return Promise.resolve(false);
    return run(session, generic, () =>
      deps.server.cancelProviderAuth.run(registry, {
        environmentId: session.environmentId,
        input: { instanceId: session.instanceId, flowId },
      } as never),
    );
  };

  /** CodexSetupSection `openPage`: the authorization page in the system browser. */
  const openPage = (session: Session, url: string) => {
    if (!isWebUrl(url)) {
      setError(session, "This sign-in link is not a web address, so it was not opened.");
      return false;
    }
    try {
      openUrl(url);
      return true;
    } catch {
      setError(session, "Could not finish sign-in on this computer. Try again.");
      return false;
    }
  };

  /** CodexSetupSection `signIn` for a client that can open the page and receive a pasted callback. */
  const codexSignIn = async (session: Session, methodId: string, signal: AbortSignal): Promise<boolean> => {
    if (session.pending) return false;
    session.requestedMethodId = methodId;
    const callbackMode = readProviderAuthCallbackMode(readConnection(session.environmentId));
    let flowId: string | null = null;
    let started: ProviderAuthState | null = null;
    const ok = await run(
      session,
      CODEX_FAILURE,
      () =>
        deps.server.startProviderAuth.run(registry, {
          environmentId: session.environmentId,
          input: { instanceId: session.instanceId, methodId, callbackMode },
        } as never),
      (value) => {
        started = value as ProviderAuthState;
        flowId = started.flowId;
        session.awaitingSignIn = true;
      },
    );
    if (!ok) return false;
    // A remote server cannot reach this machine's localhost, so the user opens the page and pastes the
    // final URL (the `remoteWeb` branch of the web card).
    if (callbackMode === "client" || flowId === null) return true;
    const startedFlow = flowId;
    const startedPage = settleAuthorizationPage(started, startedFlow);
    const page =
      startedPage !== undefined
        ? startedPage
        : await waitForSettled(
            deps.server.providerAuthState(target(session) as never) as Atom.Atom<
              AsyncResult.AsyncResult<ProviderAuthState, unknown>
            >,
            (state) => settleAuthorizationPage(state, startedFlow),
            signal,
          );
    if (page && !signal.aborted) openPage(session, page);
    return true;
  };

  const readConnection = (environmentId: EnvironmentId) =>
    Option.getOrNull(registry.get(deps.session.preparedConnectionValueAtom(environmentId)));

  const actions: ProviderAuthActions = {
    async signIn(methodId) {
      const session = current;
      if (session === null || session.readOnly) return false;
      const auth = session.auth;
      return run(session, GENERIC_FAILURE, () =>
        deps.server.startProviderAuth.run(registry, {
          environmentId: session.environmentId,
          input: {
            instanceId: session.instanceId,
            callbackMode: readProviderAuthCallbackMode(readConnection(session.environmentId)),
            ...(methodId && auth?.methods?.some((method) => method.id === methodId) ? { methodId } : {}),
          },
        } as never),
      );
    },

    async setupCodex(methodId = "chatgpt") {
      const session = current;
      if (session === null) return false;
      const status = managedCodexStatus(viewOf(session));
      if (status.unavailable || status.busy) return false;
      const signal = beginOperation(session);
      if (status.installed && !status.updateAvailable) return codexSignIn(session, methodId, signal);
      let installed: ProviderInstallState | null = null;
      const ok = await run(
        session,
        CODEX_FAILURE,
        () => deps.server.startProviderInstall.run(registry, target(session) as never),
        (value) => {
          installed = value as ProviderInstallState;
        },
      );
      if (!ok || installed === null) return false;
      const started: ProviderInstallState = installed;
      const ready = await waitForSettled(
        deps.server.providerInstallState(target(session) as never) as Atom.Atom<
          AsyncResult.AsyncResult<ProviderInstallState, unknown>
        >,
        (state) => settleProviderInstall(started, state),
        signal,
      );
      if (!ready || signal.aborted) return false;
      return codexSignIn(session, methodId, signal);
    },

    async cancelInstall() {
      const session = current;
      const operationId = session?.install?.operationId;
      if (session === null || session.readOnly || !operationId) return false;
      abortOperations(session);
      return run(session, CODEX_FAILURE, () =>
        deps.server.cancelProviderInstall.run(registry, {
          environmentId: session.environmentId,
          input: { instanceId: session.instanceId, operationId },
        } as never),
      );
    },

    async updateCodex() {
      const session = current;
      if (session === null) return false;
      const status = managedCodexStatus(viewOf(session));
      if (status.unavailable || status.busy) return false;
      return run(session, CODEX_FAILURE, () => deps.server.startProviderInstall.run(registry, target(session) as never));
    },

    async openBrowser() {
      const session = current;
      if (session === null || session.readOnly) return false;
      const url = signInUrl(session);
      if (!url) return false;
      if (!isWebUrl(url)) {
        setError(session, "This sign-in link is not a web address, so it was not opened.");
        return false;
      }
      const interaction = session.auth?.interaction;
      const requiresConsent = interaction?.type === "browser" && interaction.requiresConsent;
      if (requiresConsent && !(await respond(session, { type: "browser", action: "accept" }))) return false;
      try {
        openUrl(url);
        setError(session, null);
        return true;
      } catch {
        setError(session, "Could not open the sign-in page. Copy the link and open it in your browser.");
        return false;
      }
    },

    async openCodexPage() {
      const session = current;
      if (session === null || session.readOnly) return false;
      const url = session.auth?.interaction?.type === "browser" ? session.auth.interaction.url : session.auth?.authorizationUrl;
      return url ? openPage(session, url) : false;
    },

    async copyLink() {
      const session = current;
      if (session === null || session.readOnly) return false;
      const url = signInUrl(session);
      if (!url) return false;
      try {
        deps.copy(url, "sign-in link");
        const interaction = session.auth?.interaction;
        if (interaction?.type === "browser" && interaction.requiresConsent) {
          await respond(session, { type: "browser", action: "accept" });
        }
        return true;
      } catch {
        setError(session, "Could not copy the sign-in link.");
        return false;
      }
    },

    respond(response) {
      return current === null ? Promise.resolve(false) : respond(current, response);
    },

    sendTerminal(response) {
      const session = current;
      const flowId = session?.auth?.flowId;
      const interaction = session?.auth?.interaction;
      if (session === null || session.readOnly || !flowId || !interaction) return;
      for (const chunk of chunkTerminalResponse(response)) {
        session.terminalQueue.push({ flowId, interactionId: interaction.id, response: chunk });
      }
      void drainTerminal(session);
    },

    complete(callbackUrl) {
      return current === null ? Promise.resolve(false) : complete(current, callbackUrl, current.provider?.driver === "codex" && viewOf(current).managedCodex ? CODEX_FAILURE : GENERIC_FAILURE);
    },

    async cancel() {
      const session = current;
      if (session === null || session.readOnly) return false;
      const managed = viewOf(session).managedCodex;
      if (managed) {
        abortOperations(session);
        session.awaitingSignIn = false;
      }
      return cancelFlow(session, managed ? CODEX_FAILURE : GENERIC_FAILURE);
    },

    async logout() {
      const session = current;
      if (session === null || session.readOnly) return false;
      return run(
        session,
        viewOf(session).managedCodex ? CODEX_FAILURE : GENERIC_FAILURE,
        () => deps.server.logoutProviderAuth.run(registry, target(session) as never),
      );
    },

    async removeMethod(methodId) {
      const session = current;
      if (session === null || session.readOnly) return false;
      return run(session, CODEX_FAILURE, () =>
        deps.server.removeProviderAuthMethod.run(registry, {
          environmentId: session.environmentId,
          input: { instanceId: session.instanceId, methodId },
        } as never),
      );
    },

    retryStatus() {
      const session = current;
      if (session === null) return;
      registry.refresh(deps.server.providerAuthState(target(session) as never));
      if (session.installDisposer !== null) registry.refresh(deps.server.providerInstallState(target(session) as never));
    },
  };

  /** Terminal input is sent one response at a time so the provider sees the keystrokes in order. */
  const drainTerminal = async (session: Session) => {
    if (session.terminalSending) return;
    session.terminalSending = true;
    try {
      while (session.terminalQueue.length > 0) {
        const { flowId, interactionId, response } = session.terminalQueue.shift()!;
        const exit = await Effect.runPromiseExit(
          deps.server.respondProviderAuth.run(registry, {
            environmentId: session.environmentId,
            input: { instanceId: session.instanceId, flowId, interactionId, response },
          } as never),
        );
        if (Exit.isFailure(exit)) {
          session.terminalQueue = [];
          if (!Cause.hasInterruptsOnly(exit.cause)) setError(session, "The provider sign-in terminal is no longer available.");
          break;
        }
      }
    } catch {
      session.terminalQueue = [];
      setError(session, "Could not send input to the provider sign-in terminal.");
    } finally {
      session.terminalSending = false;
    }
  };

  const close = () => {
    const session = current;
    if (session === null) return;
    current = null;
    abortOperations(session);
    for (const dispose of session.disposers) dispose();
    session.installDisposer?.();
    deps.publish(null);
  };

  return {
    open(environmentId, instanceId, options) {
      close();
      const session: Session = {
        environmentId: environmentId as EnvironmentId,
        instanceId: instanceId as ProviderInstanceId,
        operations: new Set(),
        disposers: [],
        provider: null,
        settings: null,
        readOnly: true,
        auth: null,
        authError: null,
        install: null,
        installError: null,
        installDisposer: null,
        pending: false,
        error: null,
        awaitingSignIn: false,
        refreshedFlowId: null,
        requestedMethodId: "chatgpt",
        autoStart: null,
        terminalQueue: [],
        terminalSending: false,
      };
      current = session;
      session.disposers.push(
        watch(deps.server.providersValueAtom(session.environmentId), (providers) => {
          session.provider = providers?.find((provider) => provider.instanceId === session.instanceId) ?? null;
          // A new instance can reach the provider list after its settings do.
          syncInstallWatch(session);
          settleManagedCodex(session);
          emit(session);
        }),
        watch(deps.server.settingsValueAtom(session.environmentId), (settings) => {
          session.settings = settings;
          syncInstallWatch(session);
          emit(session);
        }),
        watch(deps.session.sessionStateAtom(session.environmentId), (state: AsyncResult.AsyncResult<AuthSessionState, unknown>) => {
          session.readOnly = !sessionHasScope(state, AuthProvidersManageScope);
          emit(session);
        }),
        watch(
          deps.server.providerAuthState(target(session) as never) as Atom.Atom<AsyncResult.AsyncResult<ProviderAuthState, unknown>>,
          (result) => {
            session.auth = AsyncResult.getOrElse(result, () => null);
            session.authError = queryError(result);
            settleManagedCodex(session);
            emit(session);
          },
        ),
      );
      // Set once every watch has read its first value, so the guard sees the whole state.
      session.autoStart = options?.autoStart ?? null;
      emit(session);
    },
    close,
    view: () => (current === null ? null : viewOf(current)),
    actions,
  };
}
