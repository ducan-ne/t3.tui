/**
 * API keys pasted into the composer, web's `pendingKeys.ts` and the key handlers of `ChatComposer.tsx`: a
 * recognized key is taken out of the draft before it lands there, waits as a chip, and `secrets.storePasted`
 * turns it into a file reference. The values stay in this module's closure. No atom, view, draft, history,
 * notice or log ever holds one; the draft gets the text back only through `pastePlain`.
 */
import { randomUUID } from "node:crypto";

import { Atom, type AtomRegistry } from "effect/reactivity";

import { T3Features, type EnvironmentId, type ThreadId } from "../t3-bridge/index.ts";
import type { TuiAppState } from "../ui/types.ts";
import { answerComposerKey, NO_USER_INPUT_ANSWERS, userInputProgress } from "./composerRequests.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import { queuedRunEditComposerKey } from "./queuedRuns.ts";

export const PASTED_SECRETS_PENDING = "Secure or remove pending keys before sending.";
export const PASTED_SECRETS_DUPLICATE = "Resolve duplicate key names before sending.";
export const PASTED_SECRETS_FAILED = "Could not secure all keys. Try again.";
export const PASTED_SECRETS_SELECTION = "This answer requires a selection. Review the pasted keys in your draft after answering.";

/** What the chips and their dialog show of one pending key: never the key itself. */
export interface PastedSecretView {
  readonly id: number;
  readonly name: string;
  /** The key's last four characters, for web's `•••• •••• abcd`. */
  readonly ending: string;
  /** Another pending key or a saved reference in the draft already has this name. */
  readonly duplicate: boolean;
}

interface PendingKey {
  readonly id: number;
  readonly name: string;
  readonly value: string;
  /** The pasted line as it was, for "Paste as is". */
  readonly text: string;
}

type DraftState = Pick<TuiAppState, "activeDraft" | "activeThreadId" | "queuedRunEdit" | "pendingUserInput" | "userInputAnswers">;

/** The thread's (or new thread's) own composer draft, under any queued edit or open question. */
const threadDraftKey = (state: Pick<TuiAppState, "activeDraft" | "activeThreadId">): string =>
  state.activeDraft?.draftId != null ? `draft:${state.activeDraft.draftId}` : (state.activeThreadId ?? "__default__");

/** The key the composer's draft lives under, as `composerKeyOf` in `app.ts` has it. */
export function pastedSecretsKey(state: DraftState): string {
  const threadKey = threadDraftKey(state);
  const edit = state.queuedRunEdit;
  return answerComposerKey(
    state,
    edit == null || state.activeThreadId == null ? threadKey : queuedRunEditComposerKey(state.activeThreadId, edit.runId),
  );
}

const savedNames = (draft: string) => T3Features.SecretRequest.pastedSecretReferenceFiles(draft).map((reference) => reference.name);

/** Text added at the end of a draft, a space apart (web `insertComposerTextAtEnd` with `ensureLeadingBoundary`). */
const appended = (draft: string, text: string) => `${draft}${draft === "" || /\s$/.test(draft) ? "" : " "}${text}`;

export interface PastedSecretsDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly state: () => TuiAppState;
  /** The server advertises `pastedSecretFiles` and this session may operate threads. */
  readonly canStore: (environmentId: EnvironmentId) => boolean;
  /** `server.storePastedSecret`. */
  readonly store: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId; readonly value: string };
  }) => Promise<ProviderCommandResult<{ readonly file: string }>>;
  /** Writes the composer on screen: the draft, or the open question's answer. */
  readonly write: (text: string) => void;
  readonly notify: (message: string) => void;
  /** Takes `message` back, if it is still the one showing. */
  readonly withdraw: (message: string) => void;
}

export function createPastedSecrets(deps: PastedSecretsDeps) {
  const drafts = new Map<string, readonly PendingKey[]>();
  const saving = new Set<string>();
  let insertion = 0;
  let notice: string | null = null;
  const notify = (message: string) => {
    notice = message;
    deps.notify(message);
  };
  /** Bumped on every change, so state built from `viewOf` is recomputed. */
  const revisionAtom = Atom.make(0).pipe(Atom.keepAlive);
  const publish = () => deps.registry.update(revisionAtom, (revision) => revision + 1);

  const keysOf = (key: string) => drafts.get(key) ?? [];
  const set = (key: string, keys: readonly PendingKey[]) => {
    if (keys.length === 0) {
      drafts.delete(key);
      // The last key is gone, so nothing holds the send any more.
      if (notice !== null) deps.withdraw(notice);
      notice = null;
    } else drafts.set(key, keys);
    publish();
  };
  const append = (key: string, incoming: readonly Omit<PendingKey, "id">[]) => {
    const first = (keysOf(key).at(-1)?.id ?? 0) + 1;
    set(key, [...keysOf(key), ...incoming.map((entry, index) => ({ ...entry, id: first + index }))]);
  };

  /** The draft or thread the composer is on, and the environment that would keep its keys. */
  const current = () => {
    const state = deps.state();
    const environmentId = (state.activeDraft?.environmentId ??
      state.threads.find((thread) => thread.id === state.activeThreadId)?.environmentId) as EnvironmentId | undefined;
    if (environmentId === undefined) return null;
    return { state, key: pastedSecretsKey(state), environmentId };
  };

  const hasDuplicates = (keys: readonly PendingKey[], draft: string) => {
    const names = new Set(savedNames(draft));
    return keys.some((entry) => names.size === names.add(entry.name).size);
  };

  /** The pending key `id` of the draft on screen; null while its draft is being saved, when chips take no edits. */
  const editable = (id: number) => {
    const state = deps.state();
    const key = pastedSecretsKey(state);
    if (saving.has(key)) return null;
    const entry = keysOf(key).find((candidate) => candidate.id === id);
    return entry === undefined ? null : { state, key, entry };
  };
  const drop = (key: string, id: number) => set(key, keysOf(key).filter((entry) => entry.id !== id));
  const insert = (text: string) => {
    insertion += 1;
    deps.write(text);
  };

  return {
    revisionAtom,

    viewOf(key: string, draft: string): { readonly keys: readonly PastedSecretView[]; readonly saving: boolean; readonly insertion: number } {
      const names = new Set(savedNames(draft));
      return {
        keys: keysOf(key).map((entry) => ({
          id: entry.id,
          name: entry.name,
          ending: entry.value.slice(-4),
          duplicate: names.size === names.add(entry.name).size,
        })),
        saving: saving.has(key),
        insertion,
      };
    },

    /**
     * Takes the keys out of a paste (web `offerToStorePastedSecret`): the text left to insert, or null when the
     * paste holds no key or this environment cannot keep one, and it goes in as it is.
     */
    paste(text: string): string | null {
      const at = current();
      if (at === null || !deps.canStore(at.environmentId)) return null;
      const paste = T3Features.SecretRequest.detectPastedSecrets(text);
      if (paste === null) return null;
      // A multi-select answer that must hold options cannot carry a key, so it waits in the thread's draft.
      const question = paste.secrets.length > 0 ? activeQuestion(at.state) : null;
      const requiresSelections = question?.multiSelect === true && question.required === true && question.minSelections !== undefined;
      append(requiresSelections ? threadDraftKey(at.state) : at.key, paste.secrets);
      if (requiresSelections) notify(PASTED_SECRETS_SELECTION);
      return paste.text;
    },

    /** True, saying why, while the composer on screen still holds a key: nothing may be sent. */
    holdSend(): boolean {
      const state = deps.state();
      const keys = keysOf(pastedSecretsKey(state));
      if (keys.length === 0) return false;
      notify(hasDuplicates(keys, state.composerDraft) ? PASTED_SECRETS_DUPLICATE : PASTED_SECRETS_PENDING);
      return true;
    },

    has: (key: string) => drafts.has(key),

    /** Web `secureKeys`: stores each key and puts its reference at the end of the draft. A failed key stays. */
    async secure(): Promise<void> {
      const at = current();
      if (at === null) return;
      const { key, environmentId } = at;
      const pending = keysOf(key);
      if (pending.length === 0 || saving.has(key) || hasDuplicates(pending, at.state.composerDraft)) return;
      if (!deps.canStore(environmentId)) {
        notify(PASTED_SECRETS_FAILED);
        return;
      }
      // A new thread has no id yet, and the id only names the stored file.
      const threadId = (at.state.activeDraft == null ? at.state.activeThreadId : randomUUID()) as ThreadId;
      saving.add(key);
      publish();
      try {
        const saved: Array<{ readonly entry: PendingKey; readonly file: string }> = [];
        for (const entry of pending) {
          const result = await deps.store({ environmentId, input: { threadId, value: entry.value } });
          // The draft was discarded while this was in flight.
          if (!keysOf(key).includes(entry)) return;
          // The cause can hold the key, so only web's fixed message is shown.
          if (result._tag !== "Success") {
            notify(PASTED_SECRETS_FAILED);
            break;
          }
          saved.push({ entry, file: result.value.file });
        }
        const state = deps.state();
        // The composer moved on: the keys stay with their draft until it is back.
        if (pastedSecretsKey(state) !== key) return;
        const taken = new Set(savedNames(state.composerDraft));
        const ready = saved.filter(({ entry }) => !taken.has(entry.name));
        if (ready.length === 0) return;
        const references = ready.map(({ entry, file }) => T3Features.SecretRequest.pastedSecretReference(entry.name, file));
        const inserted = new Set(ready.map(({ entry }) => entry));
        set(key, keysOf(key).filter((entry) => !inserted.has(entry)));
        insert(appended(state.composerDraft, `${references.join(" ")} `));
      } catch {
        notify(PASTED_SECRETS_FAILED);
      } finally {
        saving.delete(key);
        publish();
      }
    },

    remove(id: number): void {
      const found = editable(id);
      if (found !== null) drop(found.key, id);
    },

    /** False for a name web refuses: not an env var name, itself a key, or taken. */
    rename(id: number, name: string): boolean {
      const found = editable(id);
      if (found === null) return false;
      const taken = [...savedNames(found.state.composerDraft), ...keysOf(found.key).map((entry) => entry.name)];
      if (T3Features.SecretRequest.pastedSecretNameProblem(name, taken) !== null) return false;
      set(found.key, keysOf(found.key).map((entry) => (entry.id === id ? { ...entry, name } : entry)));
      return true;
    },

    /** The key on screen, while its chip's dialog is open and revealing it. */
    reveal(id: number): string | null {
      return keysOf(pastedSecretsKey(deps.state())).find((entry) => entry.id === id)?.value ?? null;
    },

    /** Web `pastePlainKey`, after its confirm: the pasted line goes into the draft. */
    pastePlain(id: number): void {
      const found = editable(id);
      if (found === null) return;
      drop(found.key, id);
      insert(appended(found.state.composerDraft, found.entry.text));
    },

    /** Web `replaceKey`: the saved reference, or the earlier pending key, with this key's name goes. */
    replaceExisting(id: number): void {
      const found = editable(id);
      if (found === null) return;
      const draft = found.state.composerDraft;
      const saved = T3Features.SecretRequest.pastedSecretReferenceFiles(draft).find((reference) => reference.name === found.entry.name);
      if (saved !== undefined) {
        insert(`${draft.slice(0, saved.start)}${draft.slice(saved.end)}`);
        return;
      }
      const original = keysOf(found.key).find((entry) => entry.name === found.entry.name);
      if (original !== undefined && original.id !== id) drop(found.key, original.id);
    },

    /**
     * Web `movePendingKeys`: keys left on a queued edit that ended, or on a question that was resolved, join the
     * thread's draft, so they never wait where no composer shows them.
     */
    adopt(state: DraftState): void {
      if (drafts.size === 0) return;
      const threadKey = threadDraftKey(state);
      const edit = state.queuedRunEdit;
      const editKey = edit == null || state.activeThreadId == null ? null : queuedRunEditComposerKey(state.activeThreadId, edit.runId);
      const requestId = state.pendingUserInput == null ? null : (state.pendingUserInput.requestId ?? state.pendingUserInput.id);
      for (const [key, keys] of [...drafts]) {
        const orphanedEdit = key.startsWith(`${threadKey}#queued-edit:`) && key !== editKey;
        const answer = key.startsWith(`answer:${threadKey}:`) || key.startsWith(`answer:${threadKey}#`);
        const orphanedAnswer = answer && (requestId === null || !key.includes(`:${requestId}:`));
        if (!orphanedEdit && !orphanedAnswer) continue;
        drafts.delete(key);
        append(threadKey, keys);
      }
    },

    clear(key: string): void {
      if (drafts.delete(key)) publish();
    },
  };
}

function activeQuestion(state: DraftState) {
  const input = state.pendingUserInput;
  if (input === null || input === undefined) return null;
  return userInputProgress(input, state.userInputAnswers ?? NO_USER_INPUT_ANSWERS).progress.activeQuestion;
}

/** The pending keys of the composer on screen, as `TuiAppState.composerSecrets`. */
export type ComposerSecretsView = ReturnType<ReturnType<typeof createPastedSecrets>["viewOf"]>;

/** `TuiAppActions.composerSecrets`. */
export type ComposerSecretActions = Pick<
  ReturnType<typeof createPastedSecrets>,
  "paste" | "holdSend" | "has" | "secure" | "remove" | "rename" | "reveal" | "pastePlain" | "replaceExisting"
>;
