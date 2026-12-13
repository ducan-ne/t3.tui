// Stand-ins for the React, atom and server-state imports of web's textGenerators.ts; only its pure
// helpers (display name, id, presets) are exercised.
export const useAtomValue = () => undefined;
export const appAtomRegistry = {};
export const serverEnvironment = {};
export const formatEnvironmentQueryError = () => "";
export const deriveProviderInstanceEntries = () => [];
export const providerInstanceEntriesFor = () => [];
export const msg = (text: string) => text;
export const useMessages = () => (text: string) => text;
