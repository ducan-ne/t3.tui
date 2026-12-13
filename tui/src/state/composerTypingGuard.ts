/**
 * Web's composer typing guard (`composerTypingGuard.ts`, `useComposerTypingGuard.ts`). A request that arrives
 * while the user is typing is held unseen until typing has been idle for `COMPOSER_TYPING_IDLE_MS`; without
 * it, an Enter meant for a message would answer a request the user never saw.
 */
export const COMPOSER_TYPING_IDLE_MS = 1500;

export interface ComposerTypingGuardState {
  readonly seen: ReadonlySet<string>;
  readonly held: ReadonlySet<string>;
  readonly focused: boolean;
  readonly lastTypedAt: number;
}

export function createComposerTypingGuardState(): ComposerTypingGuardState {
  return { seen: new Set<string>(), held: new Set<string>(), focused: false, lastTypedAt: Number.NEGATIVE_INFINITY };
}

export type TypingGuardEvent =
  | { readonly type: "requests"; readonly requestIds: readonly string[]; readonly now: number }
  | { readonly type: "type"; readonly now: number }
  | { readonly type: "focus" | "blur" | "send" | "idle" };

export function updateComposerTypingGuard(state: ComposerTypingGuardState, event: TypingGuardEvent): ComposerTypingGuardState {
  switch (event.type) {
    case "requests": {
      const seen = new Set(state.seen);
      const held = new Set([...state.held].filter((id) => event.requestIds.includes(id)));
      for (const id of event.requestIds) {
        if (!seen.has(id) && state.focused && event.now - state.lastTypedAt < COMPOSER_TYPING_IDLE_MS) held.add(id);
        seen.add(id);
      }
      return {
        ...state,
        seen,
        held: held.size === state.held.size && [...held].every((id) => state.held.has(id)) ? state.held : held,
      };
    }
    case "type":
      return { ...state, lastTypedAt: event.now };
    case "focus":
      return { ...state, focused: true };
    case "blur":
    case "send":
    case "idle":
      return {
        ...state,
        held: state.held.size === 0 ? state.held : new Set<string>(),
        lastTypedAt: Number.NEGATIVE_INFINITY,
        focused: event.type === "blur" ? false : state.focused,
      };
  }
}

export interface ComposerTypingGuardDeps {
  readonly now: () => number;
  /** Runs `run` after `ms`; returns what cancels it. */
  readonly schedule: (run: () => void, ms: number) => () => void;
  /** The held requests changed. */
  readonly onHeldChange: (held: ReadonlySet<string>) => void;
}

/**
 * The guard over one composer: `observe` is web's `useComposerTypingGuard(scope, requestIds)` (it takes the
 * request ids as they are now and is idempotent for the same scope and ids; a scope change resets the guard
 * but keeps `focused`), the other methods are its events, and a timer sends `idle` at
 * `lastTypedAt + COMPOSER_TYPING_IDLE_MS` while a request is held.
 */
export function createComposerTypingGuard(deps: ComposerTypingGuardDeps) {
  let state = createComposerTypingGuardState();
  let observed: { readonly scope: string; readonly key: string } | null = null;
  let cancelTimer: (() => void) | null = null;

  const apply = (next: ComposerTypingGuardState) => {
    const heldChanged = next.held !== state.held;
    state = next;
    arm();
    if (heldChanged) deps.onHeldChange(state.held);
  };
  const arm = () => {
    cancelTimer?.();
    cancelTimer = null;
    if (state.held.size === 0) return;
    cancelTimer = deps.schedule(() => dispatch({ type: "idle" }), Math.max(0, state.lastTypedAt + COMPOSER_TYPING_IDLE_MS - deps.now()));
  };
  const dispatch = (event: TypingGuardEvent) => apply(updateComposerTypingGuard(state, event));

  return {
    held: (): ReadonlySet<string> => state.held,
    observe(scope: string, requestIds: readonly string[]): ReadonlySet<string> {
      const key = JSON.stringify(requestIds);
      if (observed?.scope === scope && observed.key === key) return state.held;
      const base = observed === null || observed.scope === scope ? state : { ...createComposerTypingGuardState(), focused: state.focused };
      observed = { scope, key };
      // A derivation calls this, so the change is applied without notifying: the caller already reads the result.
      const next = updateComposerTypingGuard(base, { type: "requests", requestIds, now: deps.now() });
      state = next;
      arm();
      return state.held;
    },
    type: () => dispatch({ type: "type", now: deps.now() }),
    focus: () => dispatch({ type: "focus" }),
    blur: () => dispatch({ type: "blur" }),
    send: () => dispatch({ type: "send" }),
    dispose: () => {
      cancelTimer?.();
      cancelTimer = null;
    },
  };
}

export type ComposerTypingGuard = ReturnType<typeof createComposerTypingGuard>;
