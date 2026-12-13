// Stand-ins for the React, tooltip and class-name imports of RedactedSensitiveText.tsx; only its
// `redactedPlaceholder` function is exercised.
export const useState = () => [undefined, () => undefined];
export const flushSync = (run: () => void) => run();
export const cn = (...parts: unknown[]) => parts.join(" ");
export const SharedTooltipTrigger = () => null;
export const jsxDEV = () => null;
export const jsx = () => null;
export const jsxs = () => null;
export const Fragment = null;
