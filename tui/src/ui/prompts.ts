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
import type { PendingApprovalItem, PendingUserInputChoice, PendingUserInputItem, PendingUserInputQuestion, TuiAppActions, TuiAppState } from "./types.ts";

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

interface PromptPressButtonProps extends RootProps {
  readonly text: string;
  readonly style?: number;
  readonly onPress: () => void;
}

const PromptPressButton = definePrimitive({
  name: "t3-prompt-press-button",
  state: (_context: PrimitiveContext<PromptPressButtonProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Button = slot("button", {
      press: (part) => part.props.onPress(),
      draw: (part) => {
        text(part.frame, part.rect.x, part.rect.y, part.props.text, part.props.style ?? part.frame.theme.primary, part.rect);
      },
    });
    return { Root, Button };
  },
});

function renderPromptPressButton(
  frame: Frame,
  rect: Rect,
  id: string,
  label: string,
  onPress: () => void,
  style?: number,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  PromptPressButton.Root(
    frame,
    { id, text: label, onPress, ...(style === undefined ? {} : { style }) },
    (root) => PromptPressButton.Button(root, rect, null, { value: "press", label }),
  );
}

/** Approvals the provider session can no longer answer live (`message`, `not_resumable`) are shown, not answerable here. */
function approvalReadOnly(approval: PendingApprovalItem): boolean {
  const capability = approval.responseCapability;
  return capability !== undefined && capability !== "" && capability !== "live" && capability !== "feedback" && capability !== "always";
}

function approvalReadOnlyNotice(approval: PendingApprovalItem): string | null {
  if (!approvalReadOnly(approval)) return null;
  return approval.responseCapability === "message"
    ? "Read-only · reply in the composer to continue"
    : "Read-only · this request can no longer be answered here";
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
      if (!option || approvalReadOnly(context.props().approval)) return;
      const props = context.props();
      props.onRespond(props.approval.requestId ?? props.approval.id, option.decision ?? option.id);
    }
    function navigate(key: {
      name: string;
      text: string;
      base: string;
      ctrl: boolean;
      alt: boolean;
      alone: boolean;
    }) {
      const count = approvalReadOnly(context.props().approval) ? 0 : options().length;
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
        const { styles } = content.props;
        let row = y;
        const description = approval.description ?? "T3 Code needs your approval to continue.";
        const line = (value: string, style: number) => {
          if (row >= y + rows - 1) return;
          text(content.frame, x, row, truncate(value, Math.max(0, columns - 1)), style, content.rect);
          row++;
        };
        for (const descriptionLine of wrap(description, Math.max(4, columns - 1)).slice(0, 2)) line(descriptionLine, styles.text);
        if (approval.command) line(`$ ${approval.command}`, styles.toolDetail);
        if (approval.reason && approval.reason !== description) line(`Reason: ${approval.reason}`, styles.muted);
        if (approval.appName) line(`App: ${approval.appName}`, styles.muted);
        if (approval.warning) line(`⚠ ${approval.warning}`, styles.approval);
        const optionY = y + rows - 1;
        const notice = approvalReadOnlyNotice(approval);
        if (notice !== null) {
          text(content.frame, x, optionY, truncate(notice, Math.max(0, columns - 1)), styles.muted, content.rect);
          return;
        }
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

/** Submitted answer for an option: explicit value, else the trimmed label, never the positional id. */
function choiceAnswer(choice: PendingUserInputChoice): string {
  return choice.value ?? (choice.label.trim() || choice.id);
}

type StructuredAnswerMap = Record<string, string | readonly string[]>;

interface StructuredUserInputProps extends RootProps {
  readonly inputId: string;
  readonly questions: readonly PendingUserInputQuestion[];
  readonly styles: T3Styles;
  readonly submitAnswers: (answers: StructuredAnswerMap) => void;
}

type StructuredRow =
  | { readonly kind: "question"; readonly questionIndex: number }
  | { readonly kind: "option"; readonly questionIndex: number; readonly optionIndex: number }
  | { readonly kind: "custom"; readonly questionIndex: number };

const StructuredUserInput = definePrimitive({
  name: "t3-structured-user-input",
  state: (_context: PrimitiveContext<StructuredUserInputProps>) => ({
    inputId: "",
    answers: {} as StructuredAnswerMap,
    /** Free-text "Other" answers by question id; they sit beside the options. */
    customs: {} as Record<string, string>,
    cursor: 0,
    offset: 0,
  }),
  api: (context, state) => {
    function syncInput() {
      const inputId = context.props().inputId;
      if (state.inputId === inputId) return;
      state.inputId = inputId;
      state.answers = {};
      state.customs = {};
      state.cursor = 0;
      state.offset = 0;
    }
    function questions() {
      syncInput();
      return context.props().questions;
    }
    function rows(): readonly StructuredRow[] {
      return questions().flatMap((question, questionIndex) => {
        const base: StructuredRow[] = [{ kind: "question", questionIndex }];
        if (question.options?.length) {
          return [
            ...base,
            ...question.options.map((_, optionIndex): StructuredRow => ({ kind: "option", questionIndex, optionIndex })),
            ...(question.allowCustomAnswer === false ? [] : [{ kind: "custom", questionIndex } satisfies StructuredRow]),
          ];
        }
        return [...base, { kind: "custom", questionIndex }];
      });
    }
    function answer(questionIndex: number): string | readonly string[] {
      const question = questions()[questionIndex];
      if (!question) return "";
      return state.answers[question.id] ?? (question.multiSelect === true ? [] : "");
    }
    function setAnswer(questionIndex: number, value: string | readonly string[]) {
      const question = questions()[questionIndex];
      if (!question) return;
      state.answers = { ...state.answers, [question.id]: value };
      context.redraw();
    }
    function custom(questionIndex: number): string {
      const question = questions()[questionIndex];
      return question === undefined ? "" : (state.customs[question.id] ?? "");
    }
    function setCustom(questionIndex: number, value: string) {
      const question = questions()[questionIndex];
      if (!question) return;
      state.customs = { ...state.customs, [question.id]: value };
      // A single-choice question has one answer: typing your own replaces the selected option.
      if (value.trim() && question.multiSelect !== true && question.options?.length) {
        state.answers = { ...state.answers, [question.id]: "" };
      }
      context.redraw();
    }
    function toggle(questionIndex: number, optionIndex: number) {
      const question = questions()[questionIndex];
      const option = question?.options?.[optionIndex];
      if (!question || !option) return false;
      const value = choiceAnswer(option);
      if (question.multiSelect === true) {
        const current = answer(questionIndex);
        const selected = Array.isArray(current) ? current : [];
        setAnswer(
          questionIndex,
          selected.includes(value) ? selected.filter((candidate) => candidate !== value) : [...selected, value],
        );
      } else {
        setAnswer(questionIndex, value);
        if (custom(questionIndex)) state.customs = { ...state.customs, [question.id]: "" };
      }
      return true;
    }
    function submit() {
      syncInput();
      const answers: StructuredAnswerMap = {};
      questions().forEach((question, index) => {
        const value = answer(index);
        const other = custom(index).trim();
        answers[question.id] = question.multiSelect === true
          ? [...(Array.isArray(value) ? value : []), ...(other ? [other] : [])]
          : other
            ? other
            : (Array.isArray(value) ? value.join(",") : value);
      });
      context.props().submitAnswers(answers);
      return true;
    }
    function navigate(key: Key) {
      const plan = rows();
      if (key.name === "enter" && key.alone && !key.ctrl && !key.alt) return submit();
      if (!plan.length) return false;
      if (key.name === "up" || key.name === "down") {
        const delta = key.name === "up" ? -1 : 1;
        state.cursor = (state.cursor + delta + plan.length) % plan.length;
        context.redraw();
        return true;
      }
      const space = (key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt;
      if (space && key.alone) {
        const row = plan[state.cursor];
        if (row?.kind === "option") return toggle(row.questionIndex, row.optionIndex);
      }
      return false;
    }
    return { questions, rows, answer, setAnswer, custom, setCustom, toggle, submit, navigate };
  },
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      keys: (key, content) => content.api.navigate(key),
      mouse: (key, content) => {
        const mouse = key.mouse;
        if (mouse?.action !== "press" || mouse.button !== "left") return false;
        const index = content.state.offset + mouse.y - content.rect.y;
        const row = content.api.rows()[index];
        if (row?.kind !== "option") return false;
        content.state.cursor = index;
        return content.api.toggle(row.questionIndex, row.optionIndex);
      },
      draw: (content) => {
        const plan = content.api.rows();
        const { x, y, columns, rows: height } = content.rect;
        const cursor = Math.max(0, Math.min(plan.length - 1, content.state.cursor));
        content.state.cursor = cursor;
        const offset = scrollIntoView(content.state.offset, cursor, height, plan.length);
        content.state.offset = offset;
        for (let rowIndex = offset; rowIndex < plan.length && y + rowIndex - offset < y + height; rowIndex += 1) {
          const row = plan[rowIndex];
          if (!row) continue;
          const question = content.api.questions()[row.questionIndex];
          if (!question) continue;
          const yy = y + rowIndex - offset;
          const lineRect = { x, y: yy, columns, rows: 1 };
          const highlighted = rowIndex === cursor && content.focused;
          if (highlighted && row.kind === "option") paint(content.frame, lineRect, content.props.styles.selected);
          if (row.kind === "question") {
            const label = question.header ? `${question.header} — ${question.question}` : question.question;
            text(content.frame, x, yy, truncate(label, columns), content.props.styles.inputPrompt, lineRect);
            continue;
          }
          if (row.kind === "custom") {
            const hasOptions = (question.options?.length ?? 0) > 0;
            const lead = hasOptions ? "Other: " : "";
            if (hasOptions) text(content.frame, x + 1, yy, lead, content.props.styles.muted, lineRect);
            Input.Root(
              content.frame,
              {
                id: `${content.core.id}-${question.id}`,
                label: hasOptions ? `${question.question} (other)` : question.question,
                value: content.api.custom(row.questionIndex),
                placeholder: hasOptions ? "Type your own answer…" : "Type your answer…",
                onValueChange: (next) => content.api.setCustom(row.questionIndex, next),
                onSubmit: () => content.api.submit(),
              },
              (input) =>
                Input.Field(input, {
                  x: x + 1 + widthOf(lead) + (hasOptions ? 0 : 1),
                  y: yy,
                  columns: Math.max(1, columns - 2 - widthOf(lead)),
                  rows: 1,
                }),
            );
            continue;
          }
          const option = question.options?.[row.optionIndex];
          if (!option) continue;
          const value = choiceAnswer(option);
          const answer = content.api.answer(row.questionIndex);
          const checked = Array.isArray(answer) ? answer.includes(value) : answer === value;
          const mark = question.multiSelect === true ? (checked ? "[x]" : "[ ]") : (checked ? "(●)" : "( )");
          const style = highlighted ? content.props.styles.selected : content.props.styles.text;
          text(content.frame, x + 1, yy, mark, style, lineRect);
          const labelText = truncate(option.label, Math.max(0, columns - 5));
          text(content.frame, x + 5, yy, labelText, style, lineRect);
          const extra = [
            option.description?.trim() ? `— ${option.description.trim().replace(/\s+/g, " ")}` : "",
            option.preview?.trim() ? `⟨${(option.preview.trim().split("\n", 1)[0] ?? "").slice(0, 60)}⟩` : "",
          ]
            .filter(Boolean)
            .join("  ");
          const extraX = x + 5 + widthOf(labelText) + 1;
          if (extra && extraX < x + columns - 3) {
            text(
              content.frame,
              extraX,
              yy,
              truncate(extra, Math.max(0, x + columns - extraX)),
              highlighted ? content.props.styles.selected : content.props.styles.muted,
              lineRect,
            );
          }
        }
      },
    });
    return { Root, Content };
  },
});

// ── Secret requests ─────────────────────────────────────────────────────────

type PendingSecretRequest = NonNullable<TuiAppState["pendingSecretRequest"]>;

const SECRET_MASK = "•";

interface SecretRequestProps extends RootProps {
  readonly request: PendingSecretRequest;
  readonly styles: T3Styles;
  readonly onRespond: (requestId: string, value: string | null) => void;
}

/** One masked line: typed characters show as `•`, Enter saves the secret, Esc declines. */
const SecretRequestPrompt = definePrimitive({
  name: "t3-secret-request",
  state: (_context: PrimitiveContext<SecretRequestProps>) => ({ requestId: "", value: "" }),
  api: (context, state) => {
    function sync() {
      const requestId = context.props().request.id;
      if (state.requestId === requestId) return;
      state.requestId = requestId;
      state.value = "";
    }
    function value() {
      sync();
      return state.value;
    }
    function submit() {
      sync();
      if (state.value.length === 0) return false;
      const { request, onRespond } = context.props();
      const secret = state.value;
      state.value = "";
      onRespond(request.id, secret);
      return true;
    }
    function cancel() {
      sync();
      const { request, onRespond } = context.props();
      state.value = "";
      onRespond(request.id, null);
      return true;
    }
    function navigate(key: Key) {
      sync();
      if (key.ctrl || key.alt) return false;
      if (key.name === "paste") {
        state.value += key.text.replace(/[\r\n]+/g, "");
        context.redraw();
        return true;
      }
      if (key.name === "char" && key.text.length > 0) {
        state.value += key.text;
        context.redraw();
        return true;
      }
      if (key.name === "backspace") {
        state.value = [...state.value].slice(0, -1).join("");
        context.redraw();
        return true;
      }
      if (key.name === "enter" && key.alone) return submit();
      if (key.name === "escape" && key.alone) return cancel();
      return false;
    }
    return { value, submit, cancel, navigate };
  },
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      keys: (key, content) => content.api.navigate(key),
      decorate: (content) =>
        drawPromptFrame(
          content.frame,
          content.rect,
          "Secret requested",
          content.props.styles.inputPrompt,
          content.props.styles.modalTitle,
          content.props.styles.pane,
        ),
      draw: (content) => {
        const { x, y, columns, rows } = content.rect;
        if (rows <= 0) return;
        const { request, styles } = content.props;
        const heading = request.description ?? request.title;
        text(content.frame, x, y, truncate(heading, Math.max(0, columns - 1)), styles.text, content.rect);
        if (rows < 2) return;
        const name = request.secretName ? `${request.secretName}: ` : "";
        const masked = SECRET_MASK.repeat([...content.api.value()].length);
        const field = truncate(`${name}${masked}`, Math.max(0, columns - 2));
        text(content.frame, x, y + 1, field, styles.inputPrompt, content.rect);
        if (content.focused) text(content.frame, x + widthOf(field), y + 1, "▌", styles.inputPrompt, content.rect);
        if (rows < 3) return;
        text(content.frame, x + 19, y + 2, truncate("Enter saves · Esc declines", Math.max(0, columns - 20)), styles.muted, content.rect);
      },
    });
    return { Root, Content };
  },
});

export function secretRequestPromptRows(_request: PendingSecretRequest): number {
  return 5;
}

export function renderSecretRequestPrompt(
  frame: Frame,
  rect: Rect,
  request: PendingSecretRequest,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (rect.rows < 3) return;
  SecretRequestPrompt.Root(
    frame,
    {
      id: "t3-secret-request",
      label: "Secret request",
      request,
      styles,
      onRespond: (requestId, value) => actions.respondSecretRequest?.(requestId, value),
    },
    (prompt) => {
      SecretRequestPrompt.Content(prompt, rect);
      const inner = { x: rect.x + 1, y: rect.y + 1, columns: Math.max(0, rect.columns - 2), rows: Math.max(0, rect.rows - 2) };
      if (inner.rows >= 3) {
        renderPromptPressButton(
          frame,
          { x: inner.x, y: inner.y + 2, columns: Math.min(8, inner.columns), rows: 1 },
          "t3-secret-request-submit",
          "[Submit]",
          () => prompt.api.submit(),
          styles.inputPrompt,
        );
        renderPromptPressButton(
          frame,
          { x: inner.x + 9, y: inner.y + 2, columns: Math.min(8, Math.max(0, inner.columns - 9)), rows: 1 },
          "t3-secret-request-cancel",
          "[Cancel]",
          () => prompt.api.cancel(),
          styles.muted,
        );
      }
    },
  );
}

function structuredQuestions(input: PendingUserInputItem): readonly PendingUserInputQuestion[] {
  return input.questions ?? [];
}

export function approvalPromptRows(approval: PendingApprovalItem): number {
  // Border (2), the description, and the options row (or the read-only notice) are always there.
  let rows = 4;
  if (approval.command) rows += 1;
  if (approval.reason && approval.reason !== approval.description) rows += 1;
  if (approval.appName) rows += 1;
  if (approval.warning) rows += 1;
  return Math.min(10, rows);
}

export function userInputPromptRows(input: PendingUserInputItem): number {
  if (input.questions?.length) {
    const questionRows = input.questions.reduce((sum, question) => {
      const options = question.options?.length ?? 0;
      const custom = options === 0 || question.allowCustomAnswer !== false ? 1 : 0;
      return sum + 1 + Math.min(5, Math.max(1, options + custom));
    }, 0);
    return Math.min(16, 4 + questionRows);
  }
  if (input.choices?.length) {
    return Math.min(8, 4 + Math.min(4, input.choices.length));
  }
  return 5;
}

export function pendingPromptRows(state: TuiAppState): number {
  let rows = 0;
  if (state.pendingApproval) rows += approvalPromptRows(state.pendingApproval);
  if (state.pendingUserInput) rows += userInputPromptRows(state.pendingUserInput);
  if (state.pendingSecretRequest) rows += secretRequestPromptRows(state.pendingSecretRequest);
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

  const questions = structuredQuestions(input);
  if (questions.length > 0) {
    const buttonY = control.y + control.rows - 1;
    StructuredUserInput.Root(
      frame,
      {
        id: "t3-user-input-questions",
        label: "User input questions",
        inputId: input.id,
        questions,
        styles,
        submitAnswers: (answers) => actions.respondUserInput(input.id, answers),
      },
      (group) => {
        StructuredUserInput.Content(group, { ...control, rows: Math.max(1, control.rows - 1) });
        renderPromptPressButton(
          frame,
          { x: control.x, y: buttonY, columns: Math.min(9, control.columns), rows: 1 },
          "t3-user-input-submit",
          "[Submit]",
          () => group.api.submit(),
          styles.inputPrompt,
        );
      },
    );
    return;
  }

  if (input.choices?.length) {
    const items = input.choices.map((choice, index) => ({
      value: choiceAnswer(choice),
      label: `${index + 1} ${choice.label}${choice.description ? ` — ${choice.description}` : ""}`,
    }));
    const buttonY = control.y + control.rows - 1;
    const choicesControl = { ...control, rows: Math.max(1, control.rows - 1) };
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
        (group) => {
          MultiSelectChoices.Content(group, choicesControl);
          renderPromptPressButton(
            frame,
            { x: control.x, y: buttonY, columns: Math.min(9, control.columns), rows: 1 },
            "t3-user-input-submit",
            "[Submit]",
            () => group.api.submit(),
            styles.inputPrompt,
          );
        },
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
            const choice = input.choices?.[index];
            if (index >= 0 && index < 9 && choice !== undefined && choiceAnswer(choice) === value) {
              actions.respondUserInput(input.id, value);
            }
          },
          onValueChange: (value) => actions.respondUserInput(input.id, value),
        },
        (list) => {
          Listbox.Content(list, choicesControl);
          renderPromptPressButton(
            frame,
            { x: control.x, y: buttonY, columns: Math.min(9, control.columns), rows: 1 },
            "t3-user-input-submit",
            "[Submit]",
            () => list.api.select(list.api.current(), null),
            styles.inputPrompt,
          );
        },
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
    (field) => {
      Input.Field(field, { x: control.x, y: control.y, columns: control.columns, rows: 1 });
      if (control.rows > 1) {
        renderPromptPressButton(
          frame,
          { x: control.x, y: control.y + control.rows - 1, columns: Math.min(9, control.columns), rows: 1 },
          "t3-user-input-submit",
          "[Submit]",
          () => field.api.submit(),
          styles.inputPrompt,
        );
      }
    },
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
    y += rows;
  }
  if (state.pendingSecretRequest && y < rect.y + rect.rows) {
    const rows = Math.min(secretRequestPromptRows(state.pendingSecretRequest), rect.y + rect.rows - y);
    renderSecretRequestPrompt(frame, { x: rect.x, y, columns: rect.columns, rows }, state.pendingSecretRequest, actions, styles);
  }
}
