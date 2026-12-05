import {
  createListNavigation,
  definePrimitive,
  drawBox,
  type Frame,
  Input,
  type Key,
  Listbox,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  scrollIntoView,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";
import type { T3Styles } from "./theme.ts";
import type { PendingApprovalItem, PendingUserInputItem, TuiAppActions, TuiAppState } from "./types.ts";

function drawPromptFrame(
  frame: Frame,
  rect: Rect,
  title: string,
  borderStyle: number,
  titleStyle: number,
  background: number,
): Rect {
  paint(frame, rect, background);
  return drawBox(frame.cells, rect, {
    border: "rounded",
    style: borderStyle,
    title,
    titleStyle,
  });
}

interface ApprovalProps extends RootProps {
  approval: PendingApprovalItem;
  styles: T3Styles;
  onRespond(approvalId: string, optionId: string): void;
}

const ApprovalPrompt = definePrimitive({
  name: "t3-approval",
  state: (_context: PrimitiveContext<ApprovalProps>) => ({ highlighted: 0 }),
  api: (context, state) => {
    function options() {
      return context.props().approval.options;
    }
    function current() {
      return Math.max(0, Math.min(options().length - 1, state.highlighted));
    }
    function respond(index: number) {
      const option = options()[index];
      if (!option) return;
      const props = context.props();
      props.onRespond(props.approval.id, option.id);
    }
    function navigate(key: {
      name: string;
      text: string;
      base: string;
      ctrl: boolean;
      alt: boolean;
      alone: boolean;
    }) {
      const count = options().length;
      if (!count) return false;
      if (key.name === "char" && !key.ctrl && !key.alt && key.alone) {
        const digit = Number(key.text);
        if (Number.isInteger(digit) && digit >= 1 && digit <= Math.min(9, count)) {
          respond(digit - 1);
          return true;
        }
      }
      if (key.name === "left" && !key.ctrl && !key.alt) {
        state.highlighted = Math.max(0, current() - 1);
        return true;
      }
      if (key.name === "right" && !key.ctrl && !key.alt) {
        state.highlighted = Math.min(count - 1, current() + 1);
        return true;
      }
      if (key.name === "home" && !key.ctrl) {
        state.highlighted = 0;
        return true;
      }
      if (key.name === "end" && !key.ctrl) {
        state.highlighted = count - 1;
        return true;
      }
      const pressed =
        key.name === "enter" ||
        ((key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt);
      if (pressed && key.alone) {
        respond(current());
        return true;
      }
      return false;
    }
    return { options, current, respond, navigate };
  },
  slots: (slot, Root) => {
    const Option = slot("option", {
      press: (option) => option.api.respond(Number(option.value)),
      draw: (option) => {
        const index = Number(option.value);
        const item = option.props.approval.options[index];
        if (!item) return;
        const label = ` ${index + 1} ${item.label} `;
        const style =
          option.api.current() === index && option.focusWithin
            ? option.props.styles.selected
            : option.props.styles.approval;
        text(option.frame, option.rect.x, option.rect.y, label, style, option.rect);
      },
    });
    const Content = slot("content", {
      focusable: true,
      keys: (key, content) => content.api.navigate(key),
      decorate: (content) =>
        drawPromptFrame(
          content.frame,
          content.rect,
          "Approval required",
          content.props.styles.approval,
          content.props.styles.modalTitle,
          content.props.styles.pane,
        ),
      draw: (content) => {
        const { x, y, columns, rows } = content.rect;
        if (rows <= 0) return;
        const approval = content.props.approval;
        let row = y;
        const description = approval.description ?? "T3 Code needs your approval to continue.";
        for (const line of wrap(description, Math.max(4, columns - 1)).slice(0, 2)) {
          if (row >= y + rows) break;
          text(content.frame, x, row, line, content.props.styles.text, content.rect);
          row++;
        }
        if (approval.command && row < y + rows) {
          const command = truncate(`$ ${approval.command}`, Math.max(0, columns - 1));
          text(content.frame, x, row, command, content.props.styles.toolDetail, content.rect);
          row++;
        }
        const optionY = y + rows - 1;
        let optionX = x;
        approval.options.slice(0, 9).forEach((option, index) => {
          const width = widthOf(` ${index + 1} ${option.label} `) + 1;
          if (optionX + width > x + columns) return;
          Option(
            content,
            { x: optionX, y: optionY, columns: width, rows: 1 },
            null,
            { value: `${index}`, label: option.label },
          );
          optionX += width + 1;
        });
      },
    });
    return { Root, Content, Option };
  },
});

interface MultiSelectChoicesProps extends RootProps {
  inputId: string;
  items: readonly { readonly value: string; readonly label: string }[];
  styles: T3Styles;
  onSubmit(values: readonly string[]): void;
}

const MultiSelectChoices = definePrimitive({
  name: "t3-multi-select-choices",
  state: (_context: PrimitiveContext<MultiSelectChoicesProps>) => ({
    inputId: "",
    highlighted: "",
    selected: [] as readonly string[],
    offset: 0,
  }),
  api: (context, state) => {
    const navigation = createListNavigation({ loop: true });
    function syncInput() {
      const inputId = context.props().inputId;
      if (state.inputId === inputId) return;
      state.inputId = inputId;
      state.highlighted = "";
      state.selected = [];
      state.offset = 0;
    }
    function items() {
      syncInput();
      return context.props().items;
    }
    function values() {
      return items().map((item) => item.value);
    }
    function current() {
      const all = values();
      return all.includes(state.highlighted) ? state.highlighted : (all[0] ?? "");
    }
    function toggle(value: string) {
      if (!value) return;
      syncInput();
      state.selected = state.selected.includes(value)
        ? state.selected.filter((candidate) => candidate !== value)
        : items()
            .map((item) => item.value)
            .filter((candidate) => candidate === value || state.selected.includes(candidate));
      context.redraw();
    }
    function submit() {
      syncInput();
      context.props().onSubmit(state.selected);
      return true;
    }
    function navigate(key: Key) {
      const all = values();
      if (!all.length) return false;
      const at = current();
      const moved = navigation.move(all, at, key);
      if (moved !== null) {
        state.highlighted = moved;
        context.redraw();
        return true;
      }
      if (key.name === "char" && !key.ctrl && !key.alt && key.alone) {
        const digit = Number(key.text);
        if (Number.isInteger(digit) && digit >= 1 && digit <= Math.min(9, all.length)) {
          state.highlighted = all[digit - 1] ?? at;
          toggle(state.highlighted);
          return true;
        }
      }
      const space = (key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt;
      if (space && key.alone) {
        toggle(at);
        return true;
      }
      if (key.name === "enter" && !key.ctrl && !key.alt && !key.shift && key.alone) {
        submit();
        return true;
      }
      return false;
    }
    return {
      items,
      current,
      selected: () => state.selected,
      checked: (value: string) => state.selected.includes(value),
      toggle,
      submit,
      navigate,
    };
  },
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      keys: (key, content) => content.api.navigate(key),
      mouse: (key, content) => {
        const mouse = key.mouse;
        if (mouse?.action !== "press" || mouse.button !== "left") return false;
        const index = content.state.offset + mouse.y - content.rect.y;
        const item = content.api.items()[index];
        if (!item) return false;
        content.state.highlighted = item.value;
        content.api.toggle(item.value);
        return true;
      },
      draw: (content) => {
        const items = content.api.items();
        const at = content.api.current();
        const index = Math.max(0, items.findIndex((item) => item.value === at));
        const { x, y, columns, rows } = content.rect;
        const offset = scrollIntoView(content.state.offset, index, rows, items.length);
        content.state.offset = offset;
        for (let row = 0; row < rows && offset + row < items.length; row++) {
          const item = items[offset + row];
          if (!item) continue;
          const checked = content.api.checked(item.value);
          const highlighted = item.value === at && content.focused;
          const rowRect = { x, y: y + row, columns, rows: 1 };
          if (highlighted) paint(content.frame, rowRect, content.props.styles.selected);
          const rowStyle = highlighted ? content.props.styles.selected : content.props.styles.text;
          const markStyle = highlighted
            ? content.props.styles.selected
            : checked
              ? content.props.styles.inputPrompt
              : content.props.styles.muted;
          text(content.frame, x, y + row, checked ? "[x]" : "[ ]", markStyle, rowRect);
          text(content.frame, x + 4, y + row, truncate(item.label, Math.max(0, columns - 4)), rowStyle, rowRect);
        }
      },
    });
    return { Root, Content };
  },
});

export function approvalPromptRows(approval: PendingApprovalItem): number {
  let rows = 4;
  if (approval.description) rows += Math.min(1, approval.description.length > 0 ? 1 : 0);
  if (approval.command) rows += 1;
  return Math.min(7, rows);
}

export function userInputPromptRows(input: PendingUserInputItem): number {
  if (input.choices?.length) {
    return Math.min(8, 4 + Math.min(4, input.choices.length));
  }
  return 5;
}

export function pendingPromptRows(state: TuiAppState): number {
  let rows = 0;
  if (state.pendingApproval) rows += approvalPromptRows(state.pendingApproval);
  if (state.pendingUserInput) rows += userInputPromptRows(state.pendingUserInput);
  return rows;
}

export function renderApprovalPrompt(
  frame: Frame,
  rect: Rect,
  approval: PendingApprovalItem,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (rect.rows <= 0) return;
  ApprovalPrompt.Root(
    frame,
    {
      id: "t3-approval",
      label: "Pending approval",
      approval,
      styles,
      onRespond: (approvalId, optionId) => actions.respondApproval(approvalId, optionId),
    },
    (prompt) => ApprovalPrompt.Content(prompt, rect),
  );
}

export function renderUserInputPrompt(
  frame: Frame,
  rect: Rect,
  input: PendingUserInputItem,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (rect.rows < 3) return;
  const inner = drawPromptFrame(frame, rect, "Input required", styles.inputPrompt, styles.modalTitle, styles.pane);
  if (inner.rows <= 0) return;
  const promptLines = wrap(input.prompt, Math.max(4, inner.columns - 1));
  text(frame, inner.x, inner.y, promptLines[0] ?? input.prompt, styles.text, inner);
  const control = {
    x: inner.x,
    y: inner.y + 1,
    columns: inner.columns,
    rows: Math.max(0, inner.rows - 1),
  };
  if (control.rows <= 0) return;

  if (input.choices?.length) {
    const items = input.choices.map((choice, index) => ({
      value: choice.id,
      label: `${index + 1} ${choice.label}${choice.description ? ` — ${choice.description}` : ""}`,
    }));
    if (input.multiSelect) {
      MultiSelectChoices.Root(
        frame,
        {
          id: "t3-user-input-choices",
          label: "User input choices",
          inputId: input.id,
          items,
          styles,
          onSubmit: (values) => actions.respondUserInput(input.id, values.join(",")),
        },
        (group) => MultiSelectChoices.Content(group, control),
      );
    } else {
      Listbox.Root(
        frame,
        {
          id: "t3-user-input-choices",
          label: "User input choices",
          items,
          onHighlight: (value, details) => {
            const key = details.key;
            if (key?.name !== "char" || key.ctrl || key.alt || !key.alone) return;
            const index = Number(key.text) - 1;
            if (index >= 0 && index < 9 && input.choices?.[index]?.id === value) {
              actions.respondUserInput(input.id, value);
            }
          },
          onValueChange: (value) => actions.respondUserInput(input.id, value),
        },
        (list) => Listbox.Content(list, control),
      );
    }
    return;
  }

  Input.Root(
    frame,
    {
      id: "t3-user-input-field",
      label: "User input",
      placeholder: "Type your answer…",
      onSubmit: (value) => actions.respondUserInput(input.id, value),
    },
    (field) => Input.Field(field, { x: control.x, y: control.y, columns: control.columns, rows: 1 }),
  );
}

export function renderPendingPrompts(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  let y = rect.y;
  if (state.pendingApproval) {
    const rows = Math.min(approvalPromptRows(state.pendingApproval), Math.max(0, rect.y + rect.rows - y));
    renderApprovalPrompt(
      frame,
      { x: rect.x, y, columns: rect.columns, rows },
      state.pendingApproval,
      actions,
      styles,
    );
    y += rows;
  }
  if (state.pendingUserInput && y < rect.y + rect.rows) {
    const rows = Math.min(userInputPromptRows(state.pendingUserInput), rect.y + rect.rows - y);
    renderUserInputPrompt(
      frame,
      { x: rect.x, y, columns: rect.columns, rows },
      state.pendingUserInput,
      actions,
      styles,
    );
  }
}
