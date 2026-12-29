/**
 * zustand's `create` with real behavior, for web modules that keep their state in its stores and tests that read
 * it back: get/set/getState/setState/subscribe, and the curried `create<T>()(initializer)` form.
 */
type Initializer<T> = (set: (partial: any) => void, get: () => T) => T;

export function create<T>(): (initializer: Initializer<T>) => ReturnType<typeof store<T>>;
export function create<T>(initializer: Initializer<T>): ReturnType<typeof store<T>>;
export function create<T>(initializer?: Initializer<T>) {
  return initializer === undefined ? (next: Initializer<T>) => store(next) : store(initializer);
}

function store<T>(initializer: Initializer<T>) {
  let state: T;
  const listeners = new Set<(value: T) => void>();
  const setState = (partial: any) => {
    const next = typeof partial === "function" ? partial(state) : partial;
    if (next === state) return;
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };
  const getState = () => state;
  state = initializer(setState, getState);
  const hook = ((selector?: (value: T) => unknown) => (selector ? selector(state) : state)) as unknown as {
    getState: () => T;
    setState: (partial: any) => void;
    subscribe: (listener: (value: T) => void) => () => void;
  };
  hook.getState = getState;
  hook.setState = setState;
  hook.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return hook;
}

/** Vanilla stores, as `createStore` and `useStore` of zustand: the same store, read through a selector. */
export const createStore = create;
export const useStore = <T, U = T>(source: { getState: () => T }, selector: (value: T) => U = (value) => value as unknown as U): U =>
  selector(source.getState());
