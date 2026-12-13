/**
 * Web's project action editor (`ProjectScriptEditorDialog` in components/projectScriptEditor.tsx) as a form modal: Name
 * with an icon picker, a shortcut capture field, a multi-line Command, the optional Preview URL, and the switches for
 * worktree creation, settling and the automatic preview, with Delete (after its own confirmation), Cancel and Save.
 * The draft lives in the modal's session (`state/projectScripts.ts`); nothing is written until Save, and Cancel (Esc)
 * drops the draft. The shortcut field takes the next chord pressed: Backspace or Delete clears it, Tab and a bare
 * Esc leave it. Without orchestration:operate the form is read-only; without settings:write the shortcut is.
 */
import type { Frame } from "tui";

import { shortcutInputFromKey } from "../platform/keybindings.ts";
import { PROJECT_SCRIPT_ICONS, type ProjectScriptDraft, type ProjectScriptEditorSession } from "../state/projectScripts.ts";
import { createFormView, renderFormDialog, type FormCell, type FormItem, type FormView } from "./formDialog.ts";
import { scriptIconGlyph } from "./projectScriptIcons.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

interface EditorView {
  readonly sessionId: number;
  readonly form: FormView;
  /** The icon list is showing instead of the form. */
  picker: boolean;
}

const views = new WeakMap<Frame, EditorView>();

function viewFor(frame: Frame, session: ProjectScriptEditorSession): EditorView {
  let view = views.get(frame);
  if (view === undefined || view.sessionId !== session.id) {
    view = { sessionId: session.id, form: createFormView("name"), picker: false };
    views.set(frame, view);
  }
  return view;
}

const DESCRIPTION = "Actions are project-scoped commands you can run from the top bar or keybindings.";
const KEYBINDING_HELP = "Press a shortcut. Use Backspace to clear. Shortcuts are environment-wide. Projects using the same action share its shortcut.";
const PREVIEW_HELP = "Saved with the action. Web opens this URL in its in-app preview when the action runs; a terminal has no preview.";

const SWITCHES: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly field: "runOnWorktreeCreate" | "waitForSetup" | "runOnSettle" | "stopOnSettle" | "autoOpenPreview";
}> = [
  { id: "runOnWorktreeCreate", label: "Run automatically on worktree creation", field: "runOnWorktreeCreate" },
  { id: "waitForSetup", label: "Wait for it to finish before the agent starts", field: "waitForSetup" },
  { id: "runOnSettle", label: "Run in the thread's worktree when the thread settles", field: "runOnSettle" },
  { id: "stopOnSettle", label: "Stop this action when the thread settles", field: "stopOnSettle" },
  { id: "autoOpenPreview", label: "Open preview automatically when this action runs", field: "autoOpenPreview" },
];

function switchDisabled(field: (typeof SWITCHES)[number]["field"], draft: ProjectScriptDraft): boolean {
  if (field === "waitForSetup") return !draft.runOnWorktreeCreate;
  if (field === "autoOpenPreview") return draft.previewUrl.trim().length === 0;
  return false;
}

export function renderProjectScriptEditorDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "project-script-editor") return;
  const session = state.modal.session;
  const view = viewFor(frame, session);
  const draft = session.draft;
  const redraw = () => frame.redraw();
  const close = () => actions.setModal({ kind: "none" });
  const environment = state.environments?.find((entry) => entry.environmentId === session.environmentId);
  const canEdit = environment?.orchestrationOperateAllowed === true;
  const canWriteSettings = environment?.settingsWriteAllowed === true;
  const isEditing = session.scriptId !== null;

  // ---- The delete confirmation (web's AlertDialog) ----------------------------------------------------------------

  if (session.confirmingDelete) {
    const cancel = () => {
      session.confirmingDelete = false;
    };
    renderFormDialog({
      frame,
      styles,
      view: view.form,
      idPrefix: "t3-project-script-delete",
      title: `Delete action "${session.initial.name}"?`,
      width: 70,
      height: 9,
      items: [{ kind: "text", text: "This action cannot be undone.", tone: "muted" }],
      footer: [
        { kind: "button", id: "cancel", label: "Cancel", tone: "muted", run: cancel },
        {
          kind: "button",
          id: "delete",
          label: "Delete action",
          tone: "danger",
          disabled: !canEdit,
          run: () => {
            void actions.projectScripts?.remove(session).then(redraw);
          },
        },
      ],
      error: session.error,
      defaultFocus: "cancel",
      onCancel: () => {
        cancel();
        redraw();
      },
      hint: () => "Enter press · Tab next · Esc cancel",
    });
    return;
  }

  // ---- The icon picker (web's popover grid) -------------------------------------------------------------------------

  if (view.picker) {
    const items: FormItem[] = PROJECT_SCRIPT_ICONS.map((entry) => ({
      kind: "row",
      indent: 0,
      cells: [
        {
          kind: "button",
          id: `icon:${entry.id}`,
          label: entry.label,
          display: `${entry.id === draft.icon ? "●" : "○"} ${scriptIconGlyph(entry.id)} ${entry.label}`,
          run: () => {
            draft.icon = entry.id;
            view.picker = false;
            view.form.focus = "icon";
          },
        },
      ],
    }));
    renderFormDialog({
      frame,
      styles,
      view: view.form,
      idPrefix: "t3-project-script-icons",
      title: "Choose icon",
      width: 40,
      height: 14,
      items,
      footer: [{ kind: "button", id: "cancel", label: "Cancel", tone: "muted", run: () => { view.picker = false; view.form.focus = "icon"; } }],
      error: null,
      defaultFocus: `icon:${draft.icon}`,
      onCancel: () => {
        view.picker = false;
        view.form.focus = "icon";
        redraw();
      },
      hint: () => "Enter choose · ↑↓ move · Esc cancel",
    });
    return;
  }

  // ---- The form -------------------------------------------------------------------------------------------------------

  const save = () => {
    if (session.saving || !canEdit) return;
    void actions.projectScripts?.submit(session).then(redraw);
    redraw();
  };
  const field = (id: string, label: string, value: string, placeholder: string, onChange: (value: string) => void, rows?: number): FormCell =>
    canEdit
      ? { kind: "field", id, label, value, placeholder, onChange, ...(rows === undefined ? {} : { rows }) }
      : { kind: "label", text: value.length > 0 ? value : placeholder, tone: "muted" };

  const items: FormItem[] = [{ kind: "text", text: DESCRIPTION, tone: "muted" }, { kind: "gap" }];
  items.push({
    kind: "row",
    indent: 0,
    cells: [
      { kind: "label", text: "Name" },
      {
        kind: "button",
        id: "icon",
        label: "Choose icon",
        display: `[${scriptIconGlyph(draft.icon)}]`,
        disabled: !canEdit,
        run: () => {
          view.picker = true;
        },
      },
      field("name", "Name", draft.name, "Test", (value) => { draft.name = value; }),
    ],
  });
  items.push({
    kind: "row",
    indent: 0,
    cells: [
      { kind: "label", text: "Keybinding" },
      {
        kind: "button",
        id: "keybinding",
        label: "Press shortcut",
        display: `[${draft.keybinding.length > 0 ? draft.keybinding : "Press shortcut"}]`,
        disabled: !canEdit || !canWriteSettings,
        run: () => undefined,
      },
    ],
  });
  items.push({ kind: "text", text: KEYBINDING_HELP, tone: "muted" });
  items.push({
    kind: "row",
    indent: 0,
    cells: [{ kind: "label", text: "Command" }, field("command", "Command", draft.command, "bun test", (value) => { draft.command = value; }, 4)],
  });
  items.push({
    kind: "row",
    indent: 0,
    cells: [{ kind: "label", text: "Preview URL (optional)" }, field("previewUrl", "Preview URL", draft.previewUrl, "http://localhost:5173", (value) => { draft.previewUrl = value; })],
  });
  items.push({ kind: "text", text: PREVIEW_HELP, tone: "muted" });
  for (const entry of SWITCHES) {
    const checked = draft[entry.field];
    const disabled = !canEdit || switchDisabled(entry.field, draft);
    items.push({
      kind: "row",
      indent: 0,
      cells: [
        {
          kind: "button",
          id: entry.id,
          label: entry.label,
          display: `[${checked ? "✓" : " "}] ${entry.label}`,
          disabled,
          run: () => {
            draft[entry.field] = !draft[entry.field];
          },
        },
      ],
    });
  }

  renderFormDialog({
    frame,
    styles,
    view: view.form,
    idPrefix: "t3-project-script-editor",
    title: isEditing ? "Edit Action" : "Add Action",
    keepOnOutsideClick: true,
    width: 92,
    height: 34,
    items,
    footer: [
      ...(isEditing
        ? ([
            {
              kind: "button",
              id: "delete",
              label: "Delete",
              tone: "danger",
              disabled: session.saving || !canEdit,
              run: () => {
                session.confirmingDelete = true;
              },
            },
          ] satisfies FormCell[])
        : []),
      { kind: "button", id: "cancel", label: "Cancel", tone: "muted", run: close },
      {
        kind: "button",
        id: "save",
        label: "Save",
        display: session.saving ? "[Saving…]" : isEditing ? "[Save changes]" : "[Save action]",
        disabled: session.saving || !canEdit,
        run: save,
      },
    ],
    error: session.error,
    defaultFocus: "name",
    onCancel: close,
    onSubmit: save,
    // Web's `captureKeybinding`: the shortcut field takes the chord; Tab and a bare Esc leave it, Backspace and Delete clear it.
    handleKey: (key, focusedId) => {
      if (focusedId !== "keybinding" || !canEdit || !canWriteSettings) return false;
      if (key.name === "tab") return false;
      const hasModifier = key.shift || key.alt || key.ctrl;
      if (key.name === "escape" && !hasModifier) return false;
      if ((key.name === "backspace" || key.name === "delete") && !hasModifier) {
        draft.keybinding = "";
        return true;
      }
      const chord = shortcutInputFromKey(key);
      if (chord !== null) draft.keybinding = chord;
      return true;
    },
    hint: (kind) =>
      view.form.focus === "keybinding"
        ? "Press the shortcut · Backspace clears · Tab next · Esc cancel"
        : view.form.focus === "command"
          ? "Enter new line · Tab next · Esc cancel"
          : kind === "field"
            ? "Type · Enter save · Tab next · Esc cancel"
            : "Enter press · Tab next · ↑↓ move · Esc cancel",
  });
}
