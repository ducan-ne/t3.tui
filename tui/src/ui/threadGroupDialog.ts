/**
 * Web's `ThreadGroupDialog` as a form modal: "Add to group" / "New group" for threads (a Group name field, and the
 * existing groups to join, narrowed by what is typed) and "Edit group" (the name; a terminal has no icon picker, so
 * the group keeps its icon). Enter saves, Esc cancels. Typing the name of an existing group joins it. The state is the session in `state/threadGroupActions.ts`; Save writes through
 * `actions.submitThreadGroupDialog`, which sends `thread.group.set` for each thread.
 */
import { randomUUID } from "node:crypto";

import type { Frame } from "tui";

import type { ThreadGroupDialogSession } from "../state/threadGroupActions.ts";
import { dialogJoinList, listedThreadGroups, namedGroup, type ThreadGroup } from "../state/threadGroups.ts";
import { T3State } from "../t3-bridge/index.ts";
import { createFormView, renderFormDialog, type FormCell, type FormItem, type FormView } from "./formDialog.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

const views = new WeakMap<Frame, { readonly sessionId: number; readonly form: FormView }>();

function viewFor(frame: Frame, session: ThreadGroupDialogSession): FormView {
  const existing = views.get(frame);
  if (existing !== undefined && existing.sessionId === session.id) return existing.form;
  const created = { sessionId: session.id, form: createFormView("name") };
  views.set(frame, created);
  return created.form;
}

export function renderThreadGroupDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "thread-group-dialog") return;
  const session = state.modal.session;
  const view = viewFor(frame, session);
  const shells = state.rawThreadShells ?? [];
  const groups = listedThreadGroups(shells);
  const adding = session.kind === "add";
  const name = T3State.ThreadGroupsState.threadGroupName(session.name);
  const existing = adding && name !== null ? namedGroup(groups, name) : undefined;
  // The heading may miss the icon when the member that holds it is not listed.
  const icon = session.group?.icon ?? T3State.ThreadGroupsState.threadGroupIcons(shells).get(session.group?.id ?? "");
  const close = () => {
    if (!session.busy) actions.setModal({ kind: "none" });
  };
  const apply = (target: ThreadGroup) => {
    if (session.busy) return;
    void actions.submitThreadGroupDialog?.(session, target);
    frame.redraw();
  };
  const submit = () => {
    if (session.busy || name === null) return;
    // Typing an existing name joins that group; two groups with one name are hard to tell apart.
    apply(adding ? (existing ?? { id: randomUUID(), name }) : { id: session.group!.id, name, ...(icon ? { icon } : {}) });
  };

  const items: FormItem[] = [
    {
      kind: "row",
      indent: 0,
      cells: [
        { kind: "label", text: "Group name" },
        {
          kind: "field",
          id: "name",
          label: "Group name",
          value: session.name,
          placeholder: "Group name",
          onChange: (value) => {
            session.name = value.slice(0, 80);
          },
        },
      ],
    },
  ];
  if (adding) {
    const joinList = dialogJoinList(groups, session.threads, session.name);
    if (joinList.length > 0) items.push({ kind: "gap" });
    for (const group of joinList) {
      items.push({
        kind: "row",
        indent: 0,
        cells: [{ kind: "button", id: `join:${group.id}`, label: group.name, display: `≡ ${group.name}`, disabled: session.busy, run: () => apply(group) }],
      });
    }
  }
  const footer: FormCell[] = [
    { kind: "button", id: "cancel", label: "Cancel", tone: "muted", disabled: session.busy, run: close },
    {
      kind: "button",
      id: "save",
      label: adding ? (existing === undefined ? "Create group" : "Add to group") : "Save",
      disabled: session.busy || name === null,
      run: submit,
    },
  ];
  renderFormDialog({
    frame,
    styles,
    view,
    idPrefix: "t3-thread-group-dialog",
    title: adding ? "Add to group" : "Edit group",
    width: 60,
    height: 22,
    items,
    footer,
    error: null,
    defaultFocus: "name",
    onCancel: close,
    onSubmit: submit,
    hint: () => "Enter save · Tab next · Esc cancel",
  });
}
