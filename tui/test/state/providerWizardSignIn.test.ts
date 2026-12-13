/**
 * The Add provider wizard's sign-in step: which of web's three branches it draws and when it counts as signed
 * in (ProviderWizardAuthenticationStep.tsx derives both inline in the component, so there is no web module
 * to run next to it: each case below cites the line of the component it follows), and how the wizard moves
 * through it (AddProviderInstanceDialog.tsx `handleSave`, `onFinish`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import { createAddProviderWizard, type AddProviderDeps, type AddProviderWizard } from "../../src/state/addProviderWizard.ts";
import {
  deriveSignInStep,
  DISCOVERING_SIGN_IN,
  NO_IN_APP_SIGN_IN,
  providerForAuthentication,
  type SignInSource,
} from "../../src/state/providerWizardSignIn.ts";
import type { ProviderAuthState, ServerProvider } from "../../src/t3-bridge/index.ts";

const provider = (overrides: Record<string, unknown> = {}): ServerProvider =>
  ({
    instanceId: "codex_2",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    auth: { status: "unauthenticated" },
    setup: { canInstall: false, canAuthenticate: true },
    ...overrides,
  }) as unknown as ServerProvider;

const auth = (overrides: Record<string, unknown> = {}): ProviderAuthState =>
  ({ instanceId: "codex_2", phase: "idle", flowId: null, authorizationUrl: null, expiresAt: null, message: null, ...overrides }) as unknown as ProviderAuthState;

const source = (overrides: Partial<SignInSource> = {}): SignInSource => ({
  provider: provider(),
  auth: auth({ methods: [{ id: "browser", name: "Browser" }] }),
  authError: null,
  ...overrides,
});

describe("sign-in step branches (ProviderWizardAuthenticationStep.tsx)", () => {
  test("a provider that can install itself gets the Setup section, before anything else", () => {
    // `provider?.setup?.canInstall ? <ProviderSetupSection/>` is the first branch of the ternary.
    const step = deriveSignInStep(source({ provider: provider({ setup: { canInstall: true, canAuthenticate: true } }) }));
    expect(step.branch).toBe("setup");
  });

  test("advertised methods, or being signed in, give the authentication section", () => {
    expect(deriveSignInStep(source()).branch).toBe("authentication");
    const signedIn = deriveSignInStep(source({ provider: provider({ auth: { status: "authenticated" } }), auth: auth({ methods: [] }) }));
    expect(signedIn.branch).toBe("authentication");
    expect(signedIn.canAuthenticate).toBe(false);
  });

  test("no methods and not signed in, or no provider at all, give the Account row", () => {
    expect(deriveSignInStep(source({ auth: auth({ methods: [] }) })).branch).toBe("account");
    expect(deriveSignInStep(source({ provider: undefined })).branch).toBe("account");
  });

  test("signed in is `authenticated`, or `unknown` once a flow succeeded", () => {
    expect(deriveSignInStep(source({ provider: provider({ auth: { status: "authenticated" } }) })).signedIn).toBe(true);
    const unknown = provider({ auth: { status: "unknown" } });
    expect(deriveSignInStep(source({ provider: unknown, auth: auth({ phase: "succeeded", methods: [] }) })).signedIn).toBe(true);
    expect(deriveSignInStep(source({ provider: unknown, auth: auth({ phase: "idle", methods: [] }) })).signedIn).toBe(false);
    expect(deriveSignInStep(source({ auth: auth({ phase: "succeeded", methods: [] }) })).signedIn).toBe(false);
  });

  test("a flow that is starting, waiting or verifying is active", () => {
    for (const phase of ["starting", "waiting", "verifying"]) {
      expect(deriveSignInStep(source({ auth: auth({ phase, methods: [] }) })).active).toBe(true);
    }
    for (const phase of ["idle", "succeeded", "failed", "cancelled"]) {
      expect(deriveSignInStep(source({ auth: auth({ phase, methods: [] }) })).active).toBe(false);
    }
  });

  test("methods are discovered until the first value, an error or sign-in", () => {
    expect(deriveSignInStep(source({ auth: null })).isDiscovering).toBe(true);
    expect(deriveSignInStep(source({ auth: auth() })).isDiscovering).toBe(true);
    expect(deriveSignInStep(source({ auth: auth({ methods: [] }) })).isDiscovering).toBe(false);
    expect(deriveSignInStep(source({ auth: null, authError: "offline" })).isDiscovering).toBe(false);
    expect(deriveSignInStep(source({ auth: null, provider: provider({ auth: { status: "authenticated" } }) })).isDiscovering).toBe(false);
  });

  test("the Account row says discovering, then the query error, then the flow message, then the docs hint", () => {
    expect(deriveSignInStep(source({ auth: null })).accountDescription).toBe(DISCOVERING_SIGN_IN);
    expect(deriveSignInStep(source({ auth: auth({ methods: [], message: "Run codex login" }), authError: "offline" })).accountDescription).toBe("offline");
    expect(deriveSignInStep(source({ auth: auth({ methods: [], message: "Run codex login" }) })).accountDescription).toBe("Run codex login");
    expect(deriveSignInStep(source({ auth: auth({ methods: [] }) })).accountDescription).toBe(NO_IN_APP_SIGN_IN);
  });

  test("Open docs is offered for a web link only", () => {
    const withDocs = (documentationUrl: string | undefined) =>
      deriveSignInStep(source({ provider: provider({ setup: { canInstall: false, canAuthenticate: false, documentationUrl } }), auth: auth({ methods: [] }) })).docsUrl;
    expect(withDocs("https://example.test/docs")).toBe("https://example.test/docs");
    expect(withDocs("file:///etc/passwd")).toBeNull();
    expect(withDocs(undefined)).toBeNull();
  });

  test("the authentication section gets `canAuthenticate` from the advertised methods and `canInstall` defaulted", () => {
    const given = providerForAuthentication(provider({ setup: { canAuthenticate: false, documentationUrl: "https://example.test" } }), true);
    expect(given.setup).toEqual({ canAuthenticate: true, canInstall: false, documentationUrl: "https://example.test" });
  });
});

const wizards: AddProviderWizard[] = [];
afterEach(() => {
  for (const wizard of wizards.splice(0)) wizard.dispose();
});

function setup(initial: SignInSource = source()) {
  let current = initial;
  const calls = { created: [] as string[], watched: [] as Array<string | null>, close: 0 };
  const deps: AddProviderDeps = {
    environment: () => ({ environmentLabel: "Laptop", providerInstances: {}, managedPolicy: undefined, canManage: true }),
    create: async () => true,
    addChatGptAccount: async () => true,
    created: (instanceId) => calls.created.push(instanceId),
    watchSignIn: (instanceId) => calls.watched.push(instanceId),
    signInSource: () => current,
    close: () => {
      calls.close += 1;
    },
    randomUUID: () => "uuid",
    changed: () => undefined,
  };
  const wizard = createAddProviderWizard(deps);
  wizards.push(wizard);
  return { wizard, calls, setSource: (next: SignInSource) => (current = next) };
}

describe("the wizard on its sign-in step", () => {
  test("a create that continues to sign-in keeps the wizard open on step 2 with the new instance", async () => {
    // handleSave: `onCreated`, then `setCreatedInstanceId` + `setWizardStep(2)`; the dialog does not close.
    const { wizard, calls } = setup();
    wizard.pressFooter("sign-in-codex");
    await Bun.sleep(0);
    expect(wizard.state()).toMatchObject({ createdInstanceId: "codex_2", step: 2, saving: false });
    expect(calls.created).toEqual(["codex_2"]);
    expect(calls.watched).toEqual(["codex_2"]);
    expect(calls.close).toBe(0);
  });

  test("a create that does not continue to sign-in closes and starts no sign-in", async () => {
    const { wizard, calls } = setup();
    wizard.navigateToStep(1);
    wizard.navigateToStep(2);
    await wizard.save();
    expect(calls.created).toEqual(["codex_2"]);
    expect(calls.watched).toEqual([]);
    expect(calls.close).toBe(1);
  });

  test("the footer is Skip for now until signed in, then Done", async () => {
    const { wizard, setSource } = setup();
    await wizard.save({ signIn: true });
    expect(wizard.view().footer).toEqual([{ id: "finish", label: "Skip for now", disabled: false, primary: false }]);
    setSource(source({ provider: provider({ auth: { status: "authenticated" } }) }));
    expect(wizard.view().footer).toEqual([{ id: "finish", label: "Done", disabled: false, primary: true }]);
  });

  test("the footer is disabled while a flow runs, and pressing it does nothing", async () => {
    const { wizard, calls, setSource } = setup();
    await wizard.save({ signIn: true });
    for (const phase of ["starting", "waiting", "verifying"]) {
      setSource(source({ auth: auth({ phase, methods: [{ id: "browser", name: "Browser" }] }) }));
      expect(wizard.view().footer[0]).toMatchObject({ id: "finish", disabled: true });
      wizard.pressFooter("finish");
    }
    expect(calls.close).toBe(0);
    setSource(source());
    wizard.pressFooter("finish");
    expect(calls.close).toBe(1);
  });

  test("Cancel (Esc, the close button) closes even while a flow runs, as web's dialog close does", async () => {
    const { wizard, calls, setSource } = setup();
    await wizard.save({ signIn: true });
    setSource(source({ auth: auth({ phase: "waiting", methods: [] }) }));
    wizard.cancel();
    expect(calls.close).toBe(1);
  });

  test("the step list and Back are inert once the instance exists", async () => {
    const { wizard } = setup();
    await wizard.save({ signIn: true });
    wizard.navigateToStep(0);
    wizard.back();
    expect(wizard.state().step).toBe(2);
    expect(wizard.state().createdInstanceId).toBe("codex_2");
  });

  test("a second create is refused", async () => {
    const { wizard, calls } = setup();
    await wizard.save({ signIn: true });
    await wizard.save({ signIn: true });
    expect(calls.created).toEqual(["codex_2"]);
  });
});
