// Stand-in for the web app's atom registry, presentation, primary-environment and session modules, which
// providerSignInRouting.ts imports but its `isLocalConnection` never touches.
export const appAtomRegistry = { get: () => null };
export const environmentPresentations = { presentationAtom: () => null };
export const primaryEnvironmentIdAtom = null;
export const readPreparedConnection = () => null;
