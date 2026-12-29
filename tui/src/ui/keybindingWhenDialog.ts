/**
 * Web's when-clause popover (KeybindingsSettings.tsx: WhenExpressionBuilder, WhenExpressionNodeEditor) as a modal:
 * the expression as text, parsed as it is typed (an invalid expression shows its error and freezes the tree),
 * and the same clause as a tree. Every change goes straight into the editor's draft, as web's popover does; Done
 * (Esc) returns to the editor. Each condition has Not, a variable select (`buildWhenVariableOptions`, with an
 * unknown current variable kept and warned about) and a remove button labeled by `whenNodeRemoveLabel`; each group
 * an and/or select and Condition and Group buttons. The rules live in state/keybindingsSettings.ts.
 */
import type { Frame } from "tui";

import { createFormView, renderFormDialog, type FormCell, type FormItem, type FormView } from "./formDialog.ts";
import {
  addRootCondition,
  addRootGroup,
  addWhenCondition,
  addWhenGroup,
  buildWhenVariableOptions,
  draftWhenExpression,
  flattenWhenChildren,
  groupOperator,
  isKnownWhenVariable,
  parseWhenExpressionDraft,
  removeWhenChild,
  setConditionIdentifier,
  setConditionNegated,
  setWhenGroupOperator,
  unknownWhenVariables,
  updateWhenChild,
  whenConditionParts,
  whenNodeRemoveLabel,
  type KeybindingEditSession,
} from "../state/keybindingsSettings.ts";
import type { KeybindingWhenNode } from "../t3-bridge/index.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

interface WhenView {
  readonly sessionId: number;
  readonly form: FormView;
  /** The expression text, which can be ahead of (invalid) the draft's clause. */
  expression: string;
}

const views = new WeakMap<Frame, WhenView>();

function viewFor(frame: Frame, session: KeybindingEditSession): WhenView {
  let view = views.get(frame);
  if (view === undefined || view.sessionId !== session.id) {
    view = { sessionId: session.id, form: createFormView(), expression: draftWhenExpression(session.draft) };
    views.set(frame, view);
  }
  return view;
}

function nextVariable(variables: readonly string[], current: string, delta: 1 | -1): string {
  // An unknown current variable stays in the list, first; a condition with no variable yet starts from either end.
  const options = current === "" || variables.includes(current) ? variables : [current, ...variables];
  const at = current === "" && delta === -1 ? 0 : options.indexOf(current);
  return options[(at + delta + options.length) % options.length] ?? current;
}

export function renderKeybindingWhenDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "keybinding-when") return;
  const modal = state.modal;
  const session = modal.session;
  const view = viewFor(frame, session);
  const back = () => actions.setModal({ kind: "keybinding-editor", session, ...(modal.returnTo === undefined ? {} : { returnTo: modal.returnTo }) });

  const value = session.draft.whenDraft;
  const parsed = parseWhenExpressionDraft(view.expression);
  const parseError = parsed.ok ? null : parsed.message;
  const unknown = parsed.ok ? unknownWhenVariables(parsed.value) : [];
  const variables = buildWhenVariableOptions();

  /** Web's `updateExpressionValue`: a tree edit rewrites the text and the draft. */
  const setWhen = (next: KeybindingWhenNode | undefined) => {
    session.draft = { ...session.draft, whenDraft: next };
    view.expression = draftWhenExpression(session.draft);
  };
  /** Web's `updateExpressionDraft`: typing keeps the text, and the draft follows while it parses. */
  const typeExpression = (text: string) => {
    view.expression = text;
    const result = parseWhenExpressionDraft(text);
    if (result.ok) session.draft = { ...session.draft, whenDraft: result.value };
  };

  const items: FormItem[] = [];
  const addCells = (indent: number, ...cells: FormCell[]) => items.push({ kind: "row", indent, cells });

  addCells(0, {
    kind: "button",
    id: "root-condition",
    label: "Add condition",
    display: "[+ Condition]",
    disabled: parseError !== null,
    run: () => setWhen(addRootCondition(value)),
  }, {
    kind: "button",
    id: "root-group",
    label: "Add group",
    display: "[+ Group]",
    disabled: parseError !== null,
    run: () => setWhen(addRootGroup(value)),
  });
  addCells(0, { kind: "label", text: "When" }, { kind: "field", id: "expression", label: "When expression", value: view.expression, placeholder: "Always", onChange: typeExpression });
  if (parseError !== null) items.push({ kind: "text", text: `✗ ${parseError}`, tone: "danger" });
  if (unknown.length > 0) {
    items.push({
      kind: "text",
      text: `⚠ ${unknown.length === 1 ? `Unknown condition: ${unknown[0]}` : `Unknown conditions: ${unknown.join(", ")}`}. T3 Code does not recognize this condition yet. It can still be saved, but it may not match unless the runtime provides it.`,
      tone: "muted",
    });
  }
  items.push({ kind: "gap" });

  const nodeItems = (
    node: KeybindingWhenNode,
    path: string,
    depth: number,
    onChange: (next: KeybindingWhenNode) => void,
    onRemove: (() => void) | undefined,
  ): void => {
    const indent = depth * 2;
    const removeCell = (): FormCell[] =>
      onRemove === undefined
        ? []
        : [{ kind: "button", id: `${path}:remove`, label: whenNodeRemoveLabel(node, depth), display: `[− ${whenNodeRemoveLabel(node, depth)}]`, tone: "danger", run: onRemove }];
    const condition = whenConditionParts(node);
    if (condition !== null) {
      const known = isKnownWhenVariable(condition.identifier);
      addCells(
        indent,
        {
          kind: "button",
          id: `${path}:not`,
          label: condition.identifier === "" ? "Negate condition" : `Negate ${condition.identifier}`,
          display: condition.negated ? "[✓ Not]" : "[  Not]",
          run: () => onChange(setConditionNegated(node, !condition.negated)),
        },
        {
          kind: "select",
          id: `${path}:variable`,
          label: "Condition",
          value: condition.identifier === "" ? "—" : known ? condition.identifier : `${condition.identifier} ⚠`,
          cycle: (delta) => onChange(setConditionIdentifier(node, nextVariable(variables, condition.identifier, delta))),
        },
        ...removeCell(),
      );
      return;
    }
    if (node.type === "not") {
      addCells(indent, { kind: "button", id: `${path}:not`, label: "Negate group", display: "[✓ Not]", run: () => onChange(node.node) }, ...removeCell());
      nodeItems(node.node, `${path}.0`, depth + 1, (next) => onChange({ type: "not", node: next }), undefined);
      return;
    }
    const operator = groupOperator(node);
    const children = flattenWhenChildren(node, operator);
    addCells(
      indent,
      {
        kind: "select",
        id: `${path}:operator`,
        label: "Operator",
        value: operator,
        cycle: () => {
          const next = setWhenGroupOperator(node, operator === "and" ? "or" : "and");
          if (next !== undefined) onChange(next);
        },
      },
      {
        kind: "button",
        id: `${path}:add-condition`,
        label: "Add condition",
        display: "[+ Condition]",
        run: () => {
          const next = addWhenCondition(node);
          if (next !== undefined) onChange(next);
        },
      },
      {
        kind: "button",
        id: `${path}:add-group`,
        label: "Add group",
        display: "[+ Group]",
        run: () => {
          const next = addWhenGroup(node);
          if (next !== undefined) onChange(next);
        },
      },
      ...removeCell(),
    );
    children.forEach((child, index) =>
      nodeItems(
        child,
        `${path}.${index}`,
        depth + 1,
        (next) => {
          const rebuilt = updateWhenChild(node, child, next);
          if (rebuilt !== undefined) onChange(rebuilt);
        },
        () => onChange(removeWhenChild(node, child)),
      ),
    );
  };

  if (value === undefined) {
    items.push({ kind: "text", text: "Always: no conditions.", tone: "muted" });
  } else if (parseError !== null) {
    items.push({ kind: "text", text: "Fix the expression above to continue editing visually.", tone: "danger" });
  } else {
    nodeItems(value, "root", 0, (next) => setWhen(next), () => setWhen(undefined));
  }

  renderFormDialog({
    frame,
    styles,
    view: view.form,
    idPrefix: "t3-keybinding-when",
    title: "When",
    width: 96,
    height: 30,
    items,
    footer: [{ kind: "button", id: "done", label: "Done", run: back }],
    error: null,
    defaultFocus: "expression",
    onCancel: back,
    onSubmit: back,
    hint: (kind) =>
      kind === "field"
        ? "Type an expression such as !terminalFocus && composerFocus · Enter done · Esc done"
        : kind === "select"
          ? "←/→ change · Tab next · ↑↓ move · Esc done"
          : "Enter press · Tab next · ↑↓ move · Esc done",
  });
}
