/**
 * What the Add provider wizard's last step shows, as web's ProviderWizardAuthenticationStep.tsx derives it
 * inline: which of its three branches draws (the Setup section for a provider that can install itself, the
 * authentication section, or the bare Account row), whether the instance is signed in, whether a flow is
 * running, and the footer's Done / Skip for now. The step's text and controls are drawn from this in
 * ui/providerWizardSignIn.ts.
 */
import type { ProviderAuthState, ServerProvider } from "../t3-bridge/index.ts";
import { isWebUrl } from "./providerAuthFlow.ts";

/** The live inputs of the step: the created instance's entry in the provider list and its sign-in flow state. */
export interface SignInSource {
  readonly provider: ServerProvider | undefined;
  /** `provider.auth.subscribe` of the instance; null before its first value. */
  readonly auth: ProviderAuthState | null;
  readonly authError: string | null;
}

export type SignInBranch = "setup" | "authentication" | "account";

export interface SignInStep {
  readonly branch: SignInBranch;
  /** `Done` instead of `Skip for now`. */
  readonly signedIn: boolean;
  /** A flow is starting, waiting or verifying: the footer button is disabled. */
  readonly active: boolean;
  /** Methods are not known yet. */
  readonly isDiscovering: boolean;
  /** The provider advertises sign-in methods. */
  readonly canAuthenticate: boolean;
  /** The Account row's description. */
  readonly accountDescription: string;
  /** The provider's docs when they are a web link. */
  readonly docsUrl: string | null;
}

export const DISCOVERING_SIGN_IN = "Discovering sign-in methods…";
export const NO_IN_APP_SIGN_IN = "No in-app sign-in advertised. Follow the provider's docs to finish setup.";

export function deriveSignInStep(source: SignInSource): SignInStep {
  const { provider, auth, authError } = source;
  const active = auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const signedIn =
    provider?.auth.status === "authenticated" || (provider?.auth.status === "unknown" && auth?.phase === "succeeded");
  const isDiscovering = !signedIn && authError === null && auth?.methods === undefined;
  const canAuthenticate = (auth?.methods?.length ?? 0) > 0;
  const branch: SignInBranch =
    provider?.setup?.canInstall === true
      ? "setup"
      : provider !== undefined && (canAuthenticate || signedIn)
        ? "authentication"
        : "account";
  const documentationUrl = provider?.setup?.documentationUrl;
  return {
    branch,
    signedIn,
    active,
    isDiscovering,
    canAuthenticate,
    accountDescription: isDiscovering ? DISCOVERING_SIGN_IN : (authError ?? auth?.message ?? NO_IN_APP_SIGN_IN),
    docsUrl: documentationUrl !== undefined && documentationUrl !== null && isWebUrl(documentationUrl) ? documentationUrl : null,
  };
}

/** The provider as the step hands it to the authentication section: `setup.canAuthenticate` follows the advertised methods. */
export function providerForAuthentication(provider: ServerProvider, canAuthenticate: boolean): ServerProvider {
  return {
    ...provider,
    setup: { ...provider.setup, canInstall: provider.setup?.canInstall ?? false, canAuthenticate },
  } as ServerProvider;
}
