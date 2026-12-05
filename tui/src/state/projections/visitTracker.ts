import type { ScopedThreadRef } from "../../t3-bridge/index.ts";

export function createThreadVisitDispatcher(
  track: (ref: ScopedThreadRef) => void,
): {
  readonly selectThread: (ref: ScopedThreadRef) => void;
  readonly active: () => ScopedThreadRef | null;
} {
  let current: ScopedThreadRef | null = null;
  return {
    selectThread(ref) {
      current = ref;
      track(ref);
    },
    active: () => current,
  };
}
