/** The part of zustand's `create` that web's `threadSelectionStore.ts` uses: a store with get/set/getState/setState. */
export function create<T>(initializer: (set: (partial: any) => void, get: () => T) => T) {
  let state: T;
  const setState = (partial: any) => {
    const next = typeof partial === "function" ? partial(state) : partial;
    if (next !== state) state = { ...state, ...next };
  };
  const getState = () => state;
  state = initializer(setState, getState);
  const hook = ((selector?: (value: T) => unknown) => (selector ? selector(state) : state)) as unknown as {
    getState: () => T;
    setState: (partial: any) => void;
  };
  hook.getState = getState;
  hook.setState = setState;
  return hook;
}
