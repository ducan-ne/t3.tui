/** `hooks/useOrderWhileOpen.ts` imports `useState`; its pure `keepOrder` never calls it, and react is not installed. */
export const useState = (): never => {
  throw new Error("react is stubbed");
};

/** Inert names for web modules that only import them (e.g. `hooks/showThreadUndoNotice.ts`'s import graph); never called by the pure logic under test. */
const inert: any = new Proxy(function () {}, { get: (_t, p) => (p === "then" ? undefined : inert), apply: () => inert, construct: () => inert });
export default inert;
export const Children: any = inert;
export const Component: any = inert;
export const Fragment: any = inert;
export const Profiler: any = inert;
export const StrictMode: any = inert;
export const Suspense: any = inert;
export const cloneElement: any = inert;
export const createContext: any = inert;
export const createElement: any = inert;
export const createRef: any = inert;
export const isValidElement: any = inert;
export const lazy: any = inert;
export const memo: any = inert;
export const startTransition: any = inert;
export const use: any = inert;
export const useContext: any = inert;
export const useDeferredValue: any = inert;
export const useEffect: any = inert;
export const useEffectEvent: any = inert;
export const useId: any = inert;
export const useImperativeHandle: any = inert;
export const useInsertionEffect: any = inert;
export const useLayoutEffect: any = inert;
export const useRef: any = inert;
export const useSyncExternalStore: any = inert;
