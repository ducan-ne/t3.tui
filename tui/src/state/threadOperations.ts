import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  T3State,
  type EnvironmentId,
  type ProjectId,
  type SnoozePresetSetting,
} from "../t3-bridge/index.ts";

export interface SnoozePresetSettings {
  readonly snoozePresets?: ReadonlyArray<SnoozePresetSetting>;
}
export type ThreadSnoozeShell = T3State.ThreadSettledState.ThreadSnoozeShell;
export type SnoozePreset = T3State.ThreadSettledState.SnoozePreset;
export type CustomSnoozeInput = T3State.ThreadSettledState.CustomSnoozeInput;

export class InvalidCustomSnoozeError extends Schema.TaggedError<InvalidCustomSnoozeError>()(
  "InvalidCustomSnoozeError",
  {
    input: Schema.Unknown,
  },
) {
  override get message(): string {
    return "Choose a valid snooze date/time or positive duration in the future.";
  }
}

export function resolveSnoozePresetsEffect(
  clientSettings: SnoozePresetSettings,
  now: Date,
  options: Omit<T3State.ThreadSettledState.SnoozePresetOptions, "presets"> = {},
): Effect.Effect<ReadonlyArray<SnoozePreset>> {
  return Effect.sync(() =>
    T3State.ThreadSettledState.resolveSnoozePresets(now, {
      ...options,
      presets: clientSettings.snoozePresets,
    }),
  );
}

export function pickSnoozePresetEffect(input: {
  readonly clientSettings: SnoozePresetSettings;
  readonly shown: ReadonlyArray<SnoozePreset>;
  readonly id: string;
  readonly now: Date;
  readonly formatTime?: (date: Date) => string;
  readonly locale?: string | undefined;
}): Effect.Effect<SnoozePreset | undefined> {
  return Effect.sync(() =>
    T3State.ThreadSettledState.pickSnoozePreset({
      shown: input.shown,
      id: input.id,
      now: input.now,
      presets: input.clientSettings.snoozePresets,
      ...(input.formatTime === undefined ? {} : { formatTime: input.formatTime }),
      ...(input.locale === undefined ? {} : { locale: input.locale }),
    }),
  );
}

export function resolveCustomSnoozeEffect(
  input: CustomSnoozeInput,
  now: Date,
): Effect.Effect<string, InvalidCustomSnoozeError> {
  const snoozedUntil = T3State.ThreadSettledState.resolveCustomSnooze(input, now);
  return snoozedUntil === null
    ? Effect.fail(new InvalidCustomSnoozeError({ input }))
    : Effect.succeed(snoozedUntil);
}

export function snoozeWakeLabelEffect(
  snoozedUntil: string,
  now: string,
): Effect.Effect<string> {
  return Effect.sync(() => T3State.ThreadSettledState.snoozeWakeLabel(snoozedUntil, { now }));
}

export function canSnoozeEffect(
  shell: Parameters<typeof T3State.ThreadSettledState.canSnooze>[0],
  now: string,
): Effect.Effect<boolean> {
  return Effect.sync(() => T3State.ThreadSettledState.canSnooze(shell, { now }));
}

export const canThreadSnooze = T3State.ThreadSettledState.canSnooze;
export const effectiveThreadSnoozed = T3State.ThreadSettledState.effectiveSnoozed;
export const threadWokeAt = T3State.ThreadSettledState.threadWokeAt;
export const isThreadWokeUnseen = T3State.ThreadSettledState.isThreadWokeUnseen;

export type ConfirmationGatedThreadOperation = "delete" | "archive" | "unpin";
export interface ThreadOperationConfirmationSettings {
  readonly confirmThreadDelete?: boolean;
  readonly confirmThreadArchive?: boolean;
  readonly confirmThreadUnpin?: boolean;
}

export function threadOperationRequiresConfirmation(
  settings: ThreadOperationConfirmationSettings,
  operation: ConfirmationGatedThreadOperation,
): boolean {
  if (operation === "delete") return settings.confirmThreadDelete === true;
  if (operation === "archive") return settings.confirmThreadArchive === true;
  return settings.confirmThreadUnpin === true;
}

export class ThreadOperationConfirmationRequiredError extends Schema.TaggedError<ThreadOperationConfirmationRequiredError>()(
  "ThreadOperationConfirmationRequiredError",
  {
    operation: Schema.Literals(["delete", "archive", "unpin"]),
    threadId: Schema.String,
  },
) {
  override get message(): string {
    return `Confirm before running ${this.operation} on thread ${this.threadId}.`;
  }
}

export interface ThreadOperationConfirmationRequest {
  readonly operation: ConfirmationGatedThreadOperation;
  readonly threadId: string;
  readonly title?: string | null;
  readonly destructive: boolean;
  readonly message: string;
}

export type ThreadOperationConfirmation<E = never> = (
  request: ThreadOperationConfirmationRequest,
) => Effect.Effect<boolean, E>;

export type ThreadOperationOutcome<A> =
  | { readonly _tag: "completed"; readonly value: A }
  | { readonly _tag: "cancelled" };

function confirmationMessage(request: Omit<ThreadOperationConfirmationRequest, "message">): string {
  const title = request.title == null ? "this thread" : `"${request.title}"`;
  if (request.operation === "delete") {
    return `Delete thread ${title}? This permanently clears conversation history for this thread.`;
  }
  if (request.operation === "archive") return `Archive thread ${title}?`;
  return `Unpin thread ${title}? This will move the thread out of your pinned section.`;
}

export function runConfirmationGatedThreadOperation<A, E, CE>(
  input: {
    readonly operation: ConfirmationGatedThreadOperation;
    readonly threadId: string;
    readonly title?: string | null;
    readonly settings: ThreadOperationConfirmationSettings;
    readonly confirm?: ThreadOperationConfirmation<CE>;
    readonly run: () => Effect.Effect<A, E>;
  },
): Effect.Effect<
  ThreadOperationOutcome<A>,
  ThreadOperationConfirmationRequiredError | E | CE
> {
  return Effect.gen(function* () {
    const requestWithoutMessage = {
      operation: input.operation,
      threadId: input.threadId,
      ...(input.title === undefined ? {} : { title: input.title }),
      destructive: input.operation === "delete",
    } as const;
    if (threadOperationRequiresConfirmation(input.settings, input.operation)) {
      if (input.confirm === undefined) {
        return yield* new ThreadOperationConfirmationRequiredError({
          operation: input.operation,
          threadId: input.threadId,
        });
      }
      const approved = yield* input.confirm({
        ...requestWithoutMessage,
        message: confirmationMessage(requestWithoutMessage),
      });
      if (!approved) return { _tag: "cancelled" as const };
    }
    return { _tag: "completed" as const, value: yield* input.run() };
  });
}

export interface AtomCommandLike<W, A, E> {
  readonly run: (registry: AtomRegistry.AtomRegistry, input: W) => Effect.Effect<A, E>;
}

export function runConfirmationGatedAtomCommand<W, A, E, CE>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly command: AtomCommandLike<W, A, E>;
  readonly target: W;
  readonly operation: ConfirmationGatedThreadOperation;
  readonly threadId: string;
  readonly title?: string | null;
  readonly settings: ThreadOperationConfirmationSettings;
  readonly confirm?: ThreadOperationConfirmation<CE>;
}): Effect.Effect<
  ThreadOperationOutcome<A>,
  ThreadOperationConfirmationRequiredError | E | CE
> {
  return runConfirmationGatedThreadOperation({
    operation: input.operation,
    threadId: input.threadId,
    ...(input.title === undefined ? {} : { title: input.title }),
    settings: input.settings,
    ...(input.confirm === undefined ? {} : { confirm: input.confirm }),
    run: () => input.command.run(input.registry, input.target),
  });
}

export type ScopedProjectKey = string;

/** Matches `@t3tools/client-runtime/environment`'s scoped project key encoding. */
export function makeScopedProjectKey(ref: {
  readonly environmentId: EnvironmentId | string;
  readonly projectId: ProjectId | string;
}): ScopedProjectKey {
  return `${ref.environmentId}:${ref.projectId}`;
}

function validScopedProjectKey(key: ScopedProjectKey): boolean {
  const separator = key.indexOf(":");
  return separator > 0 && separator < key.length - 1;
}

export class InvalidProjectScopeKeyError extends Schema.TaggedError<InvalidProjectScopeKeyError>()(
  "InvalidProjectScopeKeyError",
  { key: Schema.String },
) {
  override get message(): string {
    return `Invalid scoped project key: ${JSON.stringify(this.key)}.`;
  }
}

const EMPTY_PROJECT_SCOPE: ReadonlySet<ScopedProjectKey> = new Set();

/** Multi-select project scope shared by sidebar filtering and server-backed search. Empty means unscoped. */
export const scopedProjectKeysAtom = Atom.make<ReadonlySet<ScopedProjectKey>>(
  EMPTY_PROJECT_SCOPE,
).pipe(Atom.keepAlive, Atom.withLabel("tui:thread-operations:scoped-project-keys"));

/** Derived form used by filters: `null` is unscoped; otherwise membership is exact. */
export const activeProjectScopeAtom = Atom.make((get) => {
  const keys = get(scopedProjectKeysAtom);
  return keys.size === 0 ? null : keys;
}).pipe(Atom.withLabel("tui:thread-operations:active-project-scope"));

export function toggleProjectScope(
  registry: AtomRegistry.AtomRegistry,
  key: ScopedProjectKey,
): Effect.Effect<ReadonlySet<ScopedProjectKey>, InvalidProjectScopeKeyError> {
  if (!validScopedProjectKey(key)) {
    return Effect.fail(new InvalidProjectScopeKeyError({ key }));
  }
  return Effect.sync(() => {
    let nextKeys: ReadonlySet<ScopedProjectKey> = EMPTY_PROJECT_SCOPE;
    registry.update(scopedProjectKeysAtom, (current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      nextKeys = next;
      return next;
    });
    return nextKeys;
  });
}

export function clearProjectScope(
  registry: AtomRegistry.AtomRegistry,
): Effect.Effect<void> {
  return Effect.sync(() => {
    registry.set(scopedProjectKeysAtom, EMPTY_PROJECT_SCOPE);
  });
}

/** Empty scope means every project is visible; otherwise only selected scoped projects pass. */
export function projectKeyInScope(
  key: ScopedProjectKey,
  scopedKeys: ReadonlySet<ScopedProjectKey> | null | undefined,
): boolean {
  return scopedKeys == null || scopedKeys.size === 0 || scopedKeys.has(key);
}

export function filterProjectsByScope<T extends {
  readonly environmentId: EnvironmentId | string;
  readonly projectId: ProjectId | string;
}>(
  rows: ReadonlyArray<T>,
  scopedKeys: ReadonlySet<ScopedProjectKey> | null | undefined,
): T[] {
  return rows.filter((row) => projectKeyInScope(makeScopedProjectKey(row), scopedKeys));
}
