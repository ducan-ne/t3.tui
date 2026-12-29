/**
 * One pasted key's details, opened from its chip: web's `PastedSecretChips.tsx` popover as a form modal. The key
 * is masked until revealed, and read from the runtime only to draw it then.
 */
import type { Frame } from "tui";

import { T3Features } from "../t3-bridge/index.ts";
import { createFormView, renderFormDialog, type FormCell, type FormItem, type FormView } from "./formDialog.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

interface DialogSession {
  readonly secretId: number;
  readonly form: FormView;
  name: string;
  revealed: boolean;
  confirming: boolean;
}

const sessions = new WeakMap<Frame, DialogSession>();

export function renderPastedSecretDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "pasted-secret") return;
  const id = state.modal.secretId;
  const secrets = actions.composerSecrets;
  const item = state.composerSecrets?.keys.find((entry) => entry.id === id);
  if (secrets === undefined || item === undefined) {
    sessions.delete(frame);
    actions.setModal({ kind: "none" });
    return;
  }
  let session = sessions.get(frame);
  if (session === undefined || session.secretId !== id) {
    session = { secretId: id, form: createFormView("name"), name: item.name, revealed: false, confirming: false };
    sessions.set(frame, session);
  }
  const dialog = session;
  const busy = state.composerSecrets?.saving === true;
  const close = () => {
    sessions.delete(frame);
    actions.setModal({ kind: "none" });
    frame.redraw();
  };
  const name = dialog.name.trim();
  const rename = () => {
    if (name !== item.name && secrets.rename(id, name)) frame.redraw();
  };

  let items: FormItem[];
  let footer: FormCell[];
  if (dialog.confirming) {
    items = [{ kind: "text", text: "The full key will appear in your draft and chat history if you send it.", tone: "text" }];
    footer = [
      {
        kind: "button",
        id: "keep",
        label: "Cancel",
        tone: "muted",
        run: () => {
          dialog.confirming = false;
        },
      },
      {
        kind: "button",
        id: "paste",
        label: "Paste as is",
        tone: "danger",
        disabled: busy,
        run: () => {
          secrets.pastePlain(id);
          close();
        },
      },
    ];
  } else {
    const value = dialog.revealed ? secrets.reveal(id) : null;
    items = [
      {
        kind: "row",
        indent: 0,
        cells: [
          { kind: "label", text: "Key name" },
          {
            kind: "field",
            id: "name",
            label: "Key name",
            value: dialog.name,
            placeholder: item.name,
            onChange: (next) => {
              if (!busy) dialog.name = next;
            },
          },
          ...(name === item.name ? [] : [{ kind: "button" as const, id: "rename", label: "Rename", disabled: busy, run: rename }]),
        ],
      },
      {
        kind: "row",
        indent: 0,
        cells: [
          {
            kind: "button",
            id: "reveal",
            label: `Show ${item.name}`,
            display: dialog.revealed ? "[Hide]" : "[Show]",
            run: () => {
              dialog.revealed = !dialog.revealed;
            },
          },
          ...(value === null ? [{ kind: "label" as const, text: `•••• •••• ${item.ending}` }] : []),
        ],
      },
      // A revealed key wraps over as many lines as it needs.
      ...(value === null ? [] : [{ kind: "text" as const, text: value, tone: "text" as const }]),
      ...(item.duplicate
        ? [
            {
              kind: "row" as const,
              indent: 0,
              cells: [
                { kind: "label" as const, text: "Duplicate key name", tone: "danger" as const },
                { kind: "button" as const, id: "replace", label: "Replace existing", disabled: busy, run: () => secrets.replaceExisting(id) },
              ],
            },
          ]
        : []),
      { kind: "gap" },
      { kind: "text", text: T3Features.SecretRequest.secretRequestPrivacyNote({ delivery: "file" }), tone: "muted" },
    ];
    footer = [
      {
        kind: "button",
        id: "remove",
        label: "Remove",
        tone: "danger",
        disabled: busy,
        run: () => {
          secrets.remove(id);
          close();
        },
      },
      {
        kind: "button",
        id: "plain",
        label: "Paste as is",
        tone: "muted",
        disabled: busy,
        run: () => {
          dialog.confirming = true;
        },
      },
      { kind: "button", id: "close", label: "Close", tone: "muted", run: close },
    ];
  }

  renderFormDialog({
    frame,
    styles,
    view: dialog.form,
    idPrefix: "t3-pasted-secret",
    title: item.name,
    width: 64,
    height: 16,
    items,
    footer,
    error: null,
    defaultFocus: dialog.confirming ? "keep" : "name",
    onCancel: close,
    onSubmit: rename,
    hint: () => "Tab next · Enter press · Esc close",
  });
}
