export { isMacPlatform } from "@t3tools/shared/keybindings";
export const cn = (...inputs: unknown[]) => inputs.filter(Boolean).join(" ");
// Inert stand-ins for modules loaded only as a side effect of an import graph (e.g. `components/Sidebar.logic.ts`).
export const randomUUID = () => crypto.randomUUID();
export const normalizeSearchText = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
