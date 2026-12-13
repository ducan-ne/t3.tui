/**
 * Web's keybinding row editor and new-keybinding row (KeybindingsSettings.tsx: useKeybindingRowEditor,
 * useNewKeybindingDraft) as a modal. A rule's key is edited as text, or recorded by pressing the chord
 * ([Press shortcut]; Esc puts the old key back); the when clause opens its own dialog; nothing is written until
 * Save, and Cancel (Esc) drops the draft. A new binding starts with a searchable command picker over
 * `buildKeybindingCommandOptions`. Conflicts show under the key as web's warning icon would. The rules live in
 * state/keybindingsSettings.ts; the draft belongs to the modal's session, which the when dialog shares.
 */
import { createFormView, renderFormDialog, type FormCell, type FormItem, type FormView } from "./formDialog.ts";
import {
  CONFLICT_PRECEDENCE_NOTE,
  canSaveKeybindingDraft,
  cancelDraftRecording,
  commandLabel,
  commandMatchesQuery,
  commandShortcutHints,
  conflictWarningText,
  isKeybindingDraftDirty,
  keybindingConflictLabels,
  newBindingSaveInput,
  rowSaveInput,
  setDraftKey,
  type KeybindingEditSession,
} from "../state/keybindingsSettings.ts";
import { formatTuiShortcutLabel, shortcutInputFromKey, whenAstToExpression } from "../platform/keybindings.ts";
import type { KeybindingCommand } from "../t3-bridge/index.ts";
import { keybindingsCatalog } from "./settings/keybindings.ts";
import { settingsNoticeText } from "./settings/shared.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";
import type { Frame } from "tui";

interface PickerState {
  query: string;
}

interface EditorView {
  readonly sessionId: number;
  readonly form: FormView;
  /** The command picker, while it is open (a new binding starts in it). */
  picker: PickerState | null;
}

const views = new WeakMap<Frame, EditorView>();

function viewFor(frame: Frame, session: KeybindingEditSession): EditorView {
  let view = views.get(frame);
  if (view === undefined || view.sessionId !== session.id) {
    view = { sessionId: session.id, form: createFormView(), picker: session.rowId === null && session.command === null ? { query: "" } : null };
    views.set(frame, view);
  }
  return view;
}

const MAX_PICKER_ROWS = 200;

export function renderKeybindingEditorDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "keybinding-editor") return;
  const modal = state.modal;
  const session = modal.session;
  const view = viewFor(frame, session);
  const redraw = () => frame.redraw();
  const close = () => actions.setModal(modal.returnTo === undefined ? { kind: "none" } : { kind: modal.returnTo });

  const { allRows, commandOptions } = keybindingsCatalog(state);
  const row = session.rowId === null ? null : (allRows.find((candidate) => candidate.id === session.rowId) ?? null);
  const missing = session.rowId !== null && row === null;
  const isNew = session.rowId === null;
  const draft = session.draft;
  const setDraft = (next: typeof draft) => {
    session.draft = next;
  };

  const whenExpression = whenAstToExpression(draft.whenDraft);
  const dirty = row === null ? true : isKeybindingDraftDirty(row, draft);
  const canSave = !session.saving && !missing && canSaveKeybindingDraft(draft, session.command, isNew) && dirty;
  const conflicts = keybindingConflictLabels(allRows, { rowId: row?.id ?? "new", key: draft.keyDraft, when: whenExpression });
  const title = isNew ? "New keybinding" : `Edit keybinding · ${row === null ? "" : commandLabel(row.command)}`;

  const save = () => {
    if (!canSave || actions.keybindings === undefined) return;
    const input = row === null ? (session.command === null ? null : newBindingSaveInput(session.command, draft)) : rowSaveInput(row, draft);
    if (input === null) return;
    session.saving = true;
    redraw();
    void actions.keybindings.save(input).then((saved) => {
      session.saving = false;
      if (saved) close();
      redraw();
    });
  };

  const notice = state.settingsNotice;
  const error = notice?.level === "error" ? settingsNoticeText(notice) : null;

  // ---- The command picker ------------------------------------------------------------------------------------

  if (view.picker !== null && isNew) {
    const picker = view.picker;
    const hints = commandShortcutHints(allRows, (rule) => formatTuiShortcutLabel(rule.binding.shortcut));
    const matches = commandOptions.filter((command) => commandMatchesQuery(command, picker.query));
    const choose = (command: KeybindingCommand) => {
      session.command = command;
      view.picker = null;
      view.form.focus = "key";
    };
    const items: FormItem[] = [
      { kind: "row", indent: 0, cells: [{ kind: "label", text: "Command" }, { kind: "field", id: "search", label: "Search", value: picker.query, placeholder: "Search", onChange: (value) => { picker.query = value; } }] },
      { kind: "gap" },
    ];
    if (matches.length === 0) items.push({ kind: "text", text: "No results found.", tone: "muted" });
    for (const command of matches.slice(0, MAX_PICKER_ROWS)) {
      const chords = (hints.get(command) ?? []).map((hint) => (hint.when.length > 0 ? `${hint.label} (${hint.when})` : hint.label)).join(" · ");
      items.push({
        kind: "row",
        indent: 0,
        cells: [{ kind: "button", id: `pick:${command}`, label: commandLabel(command), display: chords.length > 0 ? `${commandLabel(command)}  ${chords}` : commandLabel(command), run: () => choose(command) }],
      });
    }
    renderFormDialog({
      frame,
      styles,
      view: view.form,
      idPrefix: "t3-keybinding-editor",
      title: "New keybinding · Choose a command",
      width: 90,
      height: 30,
      items,
      footer: [{ kind: "button", id: "cancel", label: "Cancel", tone: "muted", run: close }],
      error: null,
      defaultFocus: "search",
      onCancel: () => {
        // Esc leaves the picker; with no command chosen there is nothing to edit, so it closes the dialog.
        if (session.command === null) close();
        else {
          view.picker = null;
          redraw();
        }
      },
      onSubmit: () => {
        const first = matches[0];
        if (first !== undefined) choose(first);
      },
      hint: (kind) => (kind === "field" ? "Type to search · Enter choose first · ↓ list · Esc cancel" : "Enter choose · ↑↓ move · Esc cancel"),
    });
    return;
  }

  // ---- The editor --------------------------------------------------------------------------------------------

  const items: FormItem[] = [];
  if (missing) {
    items.push({ kind: "text", text: "This keybinding no longer exists.", tone: "muted" });
  } else {
    if (isNew) {
      items.push({
        kind: "row",
        indent: 0,
        cells: [
          { kind: "label", text: "Command" },
          {
            kind: "button",
            id: "command",
            label: "Command",
            display: `[${session.command === null ? "Choose command" : commandLabel(session.command)}]`,
            run: () => {
              view.picker = { query: "" };
              view.form.focus = "search";
            },
          },
        ],
      });
    } else if (row !== null) {
      items.push({ kind: "row", indent: 0, cells: [{ kind: "label", text: "Command" }, { kind: "label", text: `${commandLabel(row.command)} · ${String(row.command)}`, tone: "muted" }] });
    }
    const keyCells: FormCell[] = [
      { kind: "label", text: "Key" },
      {
        kind: "field",
        id: "key",
        label: "Keybinding",
        value: draft.isRecording ? "" : draft.keyDraft,
        placeholder: draft.isRecording ? "Press shortcut" : "Unassigned",
        onChange: (value) => setDraft(setDraftKey(row, draft, value)),
      },
      {
        kind: "button",
        id: "record",
        label: "Press shortcut",
        display: draft.isRecording ? "[Recording…]" : "[Press shortcut]",
        run: () => setDraft({ ...draft, isRecording: true }),
      },
    ];
    items.push({ kind: "row", indent: 0, cells: keyCells });
    const warning = conflictWarningText(conflicts);
    if (warning !== null) items.push({ kind: "text", text: `⚠ ${warning} ${CONFLICT_PRECEDENCE_NOTE}`, tone: "danger" });
    if (row?.isUnassigned === true && !dirty) items.push({ kind: "text", text: "No keyboard shortcut assigned. Type a key or press a shortcut to set one.", tone: "muted" });
    items.push({
      kind: "row",
      indent: 0,
      cells: [
        { kind: "label", text: "When" },
        {
          kind: "button",
          id: "when",
          label: "Edit when clause",
          display: `[${whenExpression.length > 0 ? whenExpression : "Always"}]`,
          run: () => actions.setModal({ kind: "keybinding-when", session, ...(modal.returnTo === undefined ? {} : { returnTo: modal.returnTo }) }),
        },
      ],
    });
  }

  renderFormDialog({
    frame,
    styles,
    view: view.form,
    idPrefix: "t3-keybinding-editor",
    title,
    width: 84,
    height: 13,
    items,
    footer: [
      { kind: "button", id: "save", label: session.saving ? "Saving" : "Save", display: session.saving ? "[Saving…]" : "[Save]", run: save, disabled: !canSave },
      { kind: "button", id: "cancel", label: "Cancel", tone: "muted", run: close },
    ],
    error,
    defaultFocus: "key",
    onCancel: close,
    onSubmit: save,
    handleKey: (key) => {
      if (!draft.isRecording) return false;
      // Esc stops recording and puts the old key back; anything else is the chord.
      if (key.name === "escape") {
        setDraft(row === null ? { ...draft, keyDraft: "", isRecording: false } : cancelDraftRecording(row, draft));
        return true;
      }
      const chord = shortcutInputFromKey(key);
      if (chord !== null) setDraft(setDraftKey(row, draft, chord, { isRecording: false }));
      return true;
    },
    hint: (kind) =>
      draft.isRecording
        ? "Press the shortcut · Esc puts the old key back"
        : kind === "field"
          ? "Type a key such as mod+k · Enter save · Tab next · Esc cancel"
          : "Enter press · Tab next · ↑↓ move · Esc cancel",
  });
}
