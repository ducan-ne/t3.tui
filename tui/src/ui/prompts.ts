import {
  definePrimitive,
  drawBox,
  type Frame,
  type Key,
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
import { formatMarkedText } from "../platform/i18n.ts";
import { shortcuts } from "../platform/shortcutDispatcher.ts";
import type { SecretRequestReply } from "../state/secretRequests.ts";
import {
  NO_USER_INPUT_ANSWERS,
  userInputProgress,
  type UserInputAnswers,
} from "../state/composerRequests.ts";
import type { ThreadRequestsView } from "../state/threadRequests.ts";
import { T3Features, T3State } from "../t3-bridge/index.ts";
import type { T3Styles } from "./theme.ts";
import type {
  ChildThreadApprovalItem,
  PendingApprovalItem,
  PendingApprovalOption,
  PendingUserInputItem,
  TuiAppActions,
  TuiAppState,
} from "./types.ts";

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
  readonly textStyle?: number;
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
        text(part.frame, part.rect.x, part.rect.y, part.props.text, part.props.textStyle ?? part.frame.theme.primary, part.rect);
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
    { id, text: label, onPress, ...(style === undefined ? {} : { textStyle: style }) },
    (root) => PromptPressButton.Button(root, rect, null, { value: "press", label }),
  );
}

// ── Approvals ───────────────────────────────────────────────────────────────

/** Web's `ComposerPendingApprovalActions`: decline and approve are buttons, every other decision is under More. */
const PRIMARY_DECISIONS: ReadonlySet<string> = new Set(["decline", "accept"]);

export interface ApprovalOptionRows {
  readonly primary: readonly PendingApprovalOption[];
  readonly more: readonly PendingApprovalOption[];
  /** Digit order: the buttons, then More. */
  readonly all: readonly PendingApprovalOption[];
}

export function approvalOptionRows(approval: PendingApprovalItem): ApprovalOptionRows {
  const decisionOf = (option: PendingApprovalOption) => option.decision ?? option.id;
  const primary = approval.options.filter((option) => PRIMARY_DECISIONS.has(decisionOf(option)));
  // Without a decline or approve button there is nothing to put More under.
  if (primary.length === 0) return { primary: approval.options, more: [], all: approval.options };
  const more = approval.options.filter((option) => !PRIMARY_DECISIONS.has(decisionOf(option)));
  return { primary, more, all: [...primary, ...more] };
}

/** Why the approval cannot be answered here, or null when it can. */
function approvalReadOnlyNotice(approval: PendingApprovalItem): string | null {
  if (approval.canRespond === false) return "Read-only · this session may not respond to requests";
  const capability = approval.responseCapability;
  if (capability === undefined || capability === "" || capability === "live") return null;
  return capability === "message"
    ? "Read-only · reply in the composer to continue"
    : "Read-only · this request can no longer be answered here";
}

type BodyTone = "text" | "detail" | "muted" | "warning";

/** The lines above the options. Width-independent counts keep the prompt's height known before it draws. */
function approvalBodyLines(approval: PendingApprovalItem, columns: number): ReadonlyArray<readonly [string, BodyTone]> {
  const lines: Array<readonly [string, BodyTone]> = [];
  const width = Math.max(4, columns - 1);
  if (approval.pushHooks !== undefined) {
    lines.push([formatMarkedText(T3State.ThreadRequestsState.PUSH_HOOKS_APPROVAL_QUESTION), "text"]);
    const rows = T3State.ThreadRequestsState.pushHooksApprovalRows(approval.pushHooks);
    for (const row of rows.slice(0, 3)) {
      lines.push([`${row.label}: ${row.name === undefined ? "" : `${row.name} · `}${row.code}`, "detail"]);
    }
    if (rows.length > 3) lines.push([`+${rows.length - 3} more`, "muted"]);
  } else {
    const description = approval.description ?? "T3 Code needs your approval to continue.";
    for (const line of wrap(description, width).slice(0, 2)) lines.push([line, "text"]);
  }
  if (approval.command) lines.push([`$ ${approval.command}`, "detail"]);
  if (approval.reason && approval.reason !== approval.description) lines.push([`Reason: ${approval.reason}`, "muted"]);
  if (approval.appName) lines.push([`App: ${approval.appName}`, "muted"]);
  if (approval.fullAccessOverride !== undefined) {
    const explanation = T3State.ThreadRequestsState.fullAccessOverrideExplanation(approval.fullAccessOverride);
    for (const line of wrap(explanation, width).slice(0, 2)) lines.push([line, "muted"]);
  }
  if (approval.warning) lines.push([`⚠ ${approval.warning}`, "warning"]);
  return lines;
}

/** Rows for a width of 100 columns: the border, the body, the options (and More), and what can sit under them. */
export function approvalPromptRows(approval: PendingApprovalItem, error?: string): number {
  const optionRows = approvalOptionRows(approval);
  let rows = 2 + approvalBodyLines(approval, 100).length;
  rows += 1; // options
  if (optionRows.more.length > 0) rows += 1;
  if (approval.options.some((option) => option.warning !== undefined)) rows += 1;
  if (error !== undefined) rows += 1;
  return Math.min(16, Math.max(4, rows));
}

interface ApprovalProps extends RootProps {
  approval: PendingApprovalItem;
  title: string;
  styles: T3Styles;
  /** An answer to this request is in flight. */
  responding: boolean;
  error: string | undefined;
  /** Replaces the read-only notice for a request the provider can no longer answer. */
  goneNotice?: string;
  onRespond(approvalId: string, optionId: string): void;
}

const ApprovalPrompt = definePrimitive({
  name: "t3-approval",
  state: (_context: PrimitiveContext<ApprovalProps>) => ({ highlighted: 0 }),
  api: (context, state) => {
    function options() {
      return approvalOptionRows(context.props().approval).all;
    }
    function notice() {
      const props = context.props();
      const base = approvalReadOnlyNotice(props.approval);
      return base !== null && props.goneNotice !== undefined && props.approval.canRespond !== false ? props.goneNotice : base;
    }
    function current() {
      return Math.max(0, Math.min(options().length - 1, state.highlighted));
    }
    function respond(index: number) {
      const option = options()[index];
      const props = context.props();
      if (!option || notice() !== null || props.responding) return;
      props.onRespond(props.approval.requestId ?? props.approval.id, option.decision ?? option.id);
    }
    /** A bare digit answers with that option, in the order the options are shown. */
    function digit(key: Key) {
      if (key.name !== "char" || key.ctrl || key.alt || !key.alone) return false;
      const number = Number(key.text);
      if (!Number.isInteger(number) || number < 1 || number > Math.min(9, options().length) || notice() !== null) return false;
      respond(number - 1);
      return true;
    }
    function navigate(key: Key) {
      const count = notice() !== null ? 0 : options().length;
      if (!count) return false;
      if (digit(key)) return true;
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
    return { options, notice, current, respond, digit, navigate };
  },
  slots: (slot, Root) => {
    const Option = slot("option", {
      press: (option) => option.api.respond(Number(option.value)),
      draw: (option) => {
        const index = Number(option.value);
        const item = option.api.options()[index];
        if (!item) return;
        const label = ` ${index + 1} ${item.warning === undefined ? "" : "⚠ "}${item.label} `;
        const style =
          option.api.current() === index && option.focusWithin
            ? option.props.styles.selected
            : option.props.responding
              ? option.props.styles.muted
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
          content.props.title,
          content.props.styles.approval,
          content.props.styles.modalTitle,
          content.props.styles.pane,
        ),
      draw: (content) => {
        const { x, y, columns, rows } = content.rect;
        if (rows <= 0) return;
        const { approval, styles, error } = content.props;
        const optionRows = approvalOptionRows(approval);
        const notice = content.api.notice();
        // The rows the bottom of the prompt needs, counted from the last one.
        let bottom = 1;
        if (optionRows.more.length > 0 && notice === null) bottom += 1;
        if (error !== undefined) bottom += 1;
        const warned = approval.options.some((option) => option.warning !== undefined) && notice === null;
        if (warned) bottom += 1;

        const bodyLimit = y + rows - bottom;
        let row = y;
        const tones: Record<BodyTone, number> = {
          text: styles.text,
          detail: styles.toolDetail,
          muted: styles.muted,
          warning: styles.approval,
        };
        for (const [value, tone] of approvalBodyLines(approval, columns)) {
          if (row >= bodyLimit) break;
          text(content.frame, x, row, truncate(value, Math.max(0, columns - 1)), tones[tone], content.rect);
          row++;
        }
        let at = y + rows - bottom;
        if (warned) {
          const highlighted = content.api.options()[content.api.current()];
          if (highlighted?.warning !== undefined) {
            text(content.frame, x, at, truncate(`⚠ ${highlighted.warning}`, Math.max(0, columns - 1)), styles.approval, content.rect);
          }
          at++;
        }
        const line = (value: string, style: number) => {
          text(content.frame, x, at, truncate(value, Math.max(0, columns - 1)), style, content.rect);
          at++;
        };
        if (notice !== null) {
          line(notice, styles.muted);
          return;
        }
        const drawOptions = (group: readonly PendingApprovalOption[], offset: number, lead: string) => {
          let optionX = x;
          if (lead) {
            text(content.frame, x, at, lead, styles.muted, content.rect);
            optionX += widthOf(lead);
          }
          group.slice(0, Math.max(0, 9 - offset)).forEach((option, index) => {
            const label = ` ${offset + index + 1} ${option.warning === undefined ? "" : "⚠ "}${option.label} `;
            const width = widthOf(label) + 1;
            if (optionX + width > x + columns) return;
            Option(
              content,
              { x: optionX, y: at, columns: width, rows: 1 },
              null,
              { value: `${offset + index}`, label: option.label },
            );
            optionX += width + 1;
          });
          at++;
        };
        drawOptions(optionRows.primary, 0, "");
        if (optionRows.more.length > 0) drawOptions(optionRows.more, optionRows.primary.length, "More: ");
        if (error !== undefined) line(error, styles.approval);
      },
    });
    return { Root, Content, Option };
  },
});

export function renderApprovalPrompt(
  frame: Frame,
  rect: Rect,
  approval: PendingApprovalItem,
  actions: TuiAppActions,
  styles: T3Styles,
  view?: ThreadRequestsView,
): void {
  if (rect.rows <= 0) return;
  const requestId = approval.requestId ?? approval.id;
  ApprovalPrompt.Root(
    frame,
    {
      id: "t3-approval",
      label: "Pending approval",
      approval,
      title: "Approval required",
      styles,
      responding: view?.responding.includes(requestId) === true,
      error: view?.errors[requestId],
      onRespond: (approvalId, optionId) => actions.respondApproval(approvalId, optionId),
    },
    (prompt) => {
      // A bare digit answers while no field has the keyboard, as web's does outside the composer.
      shortcuts.registerDrawn(frame, {}, { onKeyDown: (key) => prompt.api.digit(key) });
      ApprovalPrompt.Content(prompt, rect);
    },
  );
}

const CHILD_APPROVALS_SHOWN = 3;

function childApprovalsShown(state: TuiAppState): readonly ChildThreadApprovalItem[] {
  return (state.childThreadApprovals ?? []).slice(0, CHILD_APPROVALS_SHOWN);
}

function childApprovalRows(entry: ChildThreadApprovalItem, view: ThreadRequestsView | undefined): number {
  return approvalPromptRows(entry.approval, view?.errors[entry.approval.requestId ?? entry.approval.id]);
}

/** Web's `ChildApproval`: the approval a child thread is blocked on, answered here. */
function renderChildApproval(
  frame: Frame,
  rect: Rect,
  entry: ChildThreadApprovalItem,
  actions: TuiAppActions,
  styles: T3Styles,
  view: ThreadRequestsView | undefined,
): void {
  if (rect.rows <= 0) return;
  const requestId = entry.approval.requestId ?? entry.approval.id;
  ApprovalPrompt.Root(
    frame,
    {
      id: `t3-child-approval-${entry.threadId}-${requestId}`,
      label: `Approval from ${entry.title}`,
      approval: entry.approval,
      title: `Approval needed from ${entry.title}`,
      styles,
      responding: view?.responding.includes(requestId) === true,
      error: view?.errors[requestId],
      goneNotice: "Provider process is gone. Interrupt or restart the child thread to respond.",
      onRespond: (approvalId, optionId) => actions.respondChildThreadApproval?.(entry.threadId, approvalId, optionId),
    },
    (prompt) => ApprovalPrompt.Content(prompt, rect),
  );
  // Web's title names the child thread as a link to it. The box draws its title one cell in, behind a space.
  const nameX = rect.x + 2 + widthOf("Approval needed from ");
  renderPromptPressButton(
    frame,
    { x: nameX, y: rect.y, columns: Math.min(widthOf(entry.title), Math.max(0, rect.x + rect.columns - 2 - nameX)), rows: 1 },
    `t3-child-approval-open-${entry.threadId}-${requestId}`,
    entry.title,
    () => actions.selectThread(entry.threadId),
    frame.styles.style({ bold: true, underline: true }),
  );
}

// ── User input ──────────────────────────────────────────────────────────────

function userInputNotice(input: PendingUserInputItem): string | null {
  if (input.canRespond === false) return "Read-only · this session may not respond to requests";
  return input.responseCapability === "not_resumable"
    ? "Read-only · this request can no longer be answered here"
    : null;
}

const QUESTION_ROWS_SHOWN = 6;

/** The prompt shows the options; the answer is typed in the composer, as web's does. */
export function userInputPromptRows(input: PendingUserInputItem, error?: string): number {
  const widest = (input.questions ?? []).reduce((most, question) => Math.max(most, question.options?.length ?? 0), 0);
  // Border (2), the header and question (2), the options, the buttons, and a failure.
  return 2 + 2 + Math.min(QUESTION_ROWS_SHOWN, widest) + 1 + (error === undefined ? 0 : 1) + (userInputNotice(input) === null ? 0 : 1);
}

interface QuestionPromptProps extends RootProps {
  readonly input: PendingUserInputItem;
  readonly styles: T3Styles;
  /** The open question's answers, which the runtime keeps. */
  readonly answers: UserInputAnswers;
  readonly responding: boolean;
  readonly error: string | undefined;
  /** An option of the active question: the typed answer it replaces goes back to the thread draft, and a single choice answers at once. */
  readonly onChoose: (optionIndex: number) => void;
  /** The next question, or every answer on the last. */
  readonly onAdvance: () => void;
  readonly onPrevious: () => void;
  readonly onDismiss: () => void;
}

/**
 * One question at a time, as web's `ComposerPendingUserInputPanel`: Previous and Next walk the questions, the
 * last one's Submit sends every answer, Dismiss closes a dismissible request. The answers are the runtime's:
 * an option is picked here, a custom answer is typed in the composer.
 */
const QuestionPrompt = definePrimitive({
  name: "t3-user-input",
  state: (_context: PrimitiveContext<QuestionPromptProps>) => ({
    /** The question the cursor and scroll belong to. */
    at: "",
    cursor: 0,
    offset: 0,
  }),
  api: (context, state) => {
    function view() {
      const props = context.props();
      const shown = userInputProgress(props.input, props.answers);
      const at = `${props.input.id}:${shown.progress.questionIndex}`;
      if (state.at !== at) {
        state.at = at;
        state.cursor = 0;
        state.offset = 0;
      }
      return shown;
    }
    function questions() {
      return view().questions;
    }
    function progress() {
      return view().progress;
    }
    function locked() {
      const props = context.props();
      return props.responding || userInputNotice(props.input) !== null;
    }
    function dismissible() {
      return context.props().input.dismissible === true && !context.props().responding;
    }
    /** The active question's options, in the order they are listed. */
    function rows() {
      return progress().activeQuestion?.options.map((_, optionIndex) => optionIndex) ?? [];
    }
    function ready() {
      const current = progress();
      return !locked() && current.activeQuestion !== null && (current.isLastQuestion ? current.isComplete : current.canAdvance);
    }
    function advance() {
      if (!ready()) return false;
      context.props().onAdvance();
      return true;
    }
    function previous() {
      if (locked()) return false;
      context.props().onPrevious();
      return true;
    }
    function selected(optionIndex: number) {
      const shown = view();
      const question = shown.progress.activeQuestion;
      const option = question?.options[optionIndex];
      return question === null || option === undefined
        ? false
        : T3State.PendingUserInputState.isPendingUserInputOptionSelected(question, shown.drafts[question.id], option.value ?? option.label);
    }
    /** An option replaces whatever was typed. A single choice answers at once. */
    function select(optionIndex: number) {
      if (locked()) return false;
      const question = progress().activeQuestion;
      if (question === null || question.options[optionIndex] === undefined) return false;
      context.props().onChoose(optionIndex);
      state.cursor = optionIndex;
      context.redraw();
      return true;
    }
    function navigate(key: Key) {
      if (key.name === "escape" && key.alone && dismissible()) {
        context.props().onDismiss();
        return true;
      }
      if (locked()) return false;
      const plan = rows();
      if ((key.name === "up" || key.name === "down") && plan.length > 0) {
        state.cursor = (state.cursor + (key.name === "up" ? -1 : 1) + plan.length) % plan.length;
        context.redraw();
        return true;
      }
      if (key.name === "left" && !key.ctrl && !key.alt) return previous();
      if (key.name === "right" && !key.ctrl && !key.alt) return progress().isLastQuestion ? false : advance();
      if (key.name === "char" && !key.ctrl && !key.alt && key.alone) {
        const digit = Number(key.text);
        if (Number.isInteger(digit) && digit >= 1 && digit <= Math.min(9, plan.length)) return select(digit - 1);
      }
      const row = plan[Math.min(state.cursor, plan.length - 1)];
      const space = (key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt;
      if (space && key.alone && row !== undefined) return select(row);
      if (key.name === "enter" && key.alone && !key.ctrl && !key.alt) {
        if (row !== undefined && !selected(row) && progress().activeQuestion?.multiSelect !== true) return select(row);
        return advance();
      }
      return false;
    }
    return { questions, progress, rows, selected, select, advance, previous, locked, ready, dismissible, navigate };
  },
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      // A question with no options is only its answer box, which takes the focus itself.
      disabled: (content) => content.api.progress().activeQuestion?.options.length === 0,
      keys: (key, content) => content.api.navigate(key),
      mouse: (key, content) => {
        const mouse = key.mouse;
        if (mouse?.action !== "press" || mouse.button !== "left") return false;
        const row = content.api.rows()[content.state.offset + mouse.y - (content.rect.y + 2)];
        return row === undefined ? false : content.api.select(row);
      },
      decorate: (content) => {
        const progress = content.api.progress();
        const count = content.api.questions().length;
        return drawPromptFrame(
          content.frame,
          content.rect,
          count > 1 ? `Input required · ${progress.questionIndex + 1}/${count}` : "Input required",
          content.props.styles.inputPrompt,
          content.props.styles.modalTitle,
          content.props.styles.pane,
        );
      },
      draw: (content) => {
        const { x, y, columns, rows: height } = content.rect;
        const { styles, input, error } = content.props;
        const progress = content.api.progress();
        const question = progress.activeQuestion;
        if (question === null || height <= 0) return;
        const notice = userInputNotice(input);
        const locked = content.api.locked();
        const line = (row: number, value: string, style: number) => {
          if (row < y + height) text(content.frame, x, row, truncate(value, Math.max(0, columns - 1)), style, content.rect);
        };
        // Bottom up: the buttons, then the failure and the read-only notice.
        const buttonY = y + height - 1;
        let tail = buttonY;
        if (error !== undefined) {
          tail -= 1;
          line(tail, error, styles.approval);
        }
        if (notice !== null) {
          tail -= 1;
          line(tail, notice, styles.muted);
        }
        line(y, question.header ?? "", styles.muted);
        line(y + 1, question.question, styles.text);
        const plan = content.api.rows();
        const first = y + 2;
        const room = Math.max(1, tail - first);
        const cursor = Math.max(0, Math.min(plan.length - 1, content.state.cursor));
        content.state.cursor = cursor;
        const offset = scrollIntoView(content.state.offset, cursor, room, plan.length);
        content.state.offset = offset;
        for (let rowIndex = offset; rowIndex < plan.length && rowIndex - offset < room; rowIndex += 1) {
          const row = plan[rowIndex];
          if (row === undefined) continue;
          const yy = first + rowIndex - offset;
          const lineRect = { x, y: yy, columns, rows: 1 };
          const highlighted = rowIndex === cursor && content.focused && !locked;
          const option = question.options[row];
          if (option === undefined) continue;
          if (highlighted) paint(content.frame, lineRect, styles.selected);
          const checked = content.api.selected(row);
          const mark = question.multiSelect ? (checked ? "[x]" : "[ ]") : checked ? "(●)" : "( )";
          const style = highlighted ? styles.selected : styles.text;
          const number = row < 9 ? `${row + 1}` : " ";
          text(content.frame, x + 1, yy, `${mark} ${number}`, style, lineRect);
          const labelText = truncate(option.label, Math.max(0, columns - 8));
          text(content.frame, x + 7, yy, labelText, style, lineRect);
          const extra = [
            option.description?.trim() && option.description.trim() !== option.label
              ? `— ${option.description.trim().replace(/\s+/g, " ")}`
              : "",
            option.preview?.trim() ? `⟨${(option.preview.trim().split("\n", 1)[0] ?? "").slice(0, 60)}⟩` : "",
          ]
            .filter(Boolean)
            .join("  ");
          const extraX = x + 7 + widthOf(labelText) + 1;
          if (extra && extraX < x + columns - 3) {
            text(
              content.frame,
              extraX,
              yy,
              truncate(extra, Math.max(0, x + columns - extraX)),
              highlighted ? styles.selected : styles.muted,
              lineRect,
            );
          }
        }
      },
    });
    return { Root, Content };
  },
});

export function renderUserInputPrompt(
  frame: Frame,
  rect: Rect,
  input: PendingUserInputItem,
  actions: TuiAppActions,
  styles: T3Styles,
  view?: ThreadRequestsView,
  answers: UserInputAnswers = NO_USER_INPUT_ANSWERS,
): void {
  if (rect.rows < 3) return;
  const requestId = input.requestId ?? input.id;
  QuestionPrompt.Root(
    frame,
    {
      id: "t3-user-input",
      label: "User input questions",
      input,
      styles,
      answers,
      responding: view?.responding.includes(requestId) === true,
      error: view?.errors[requestId],
      onChoose: (optionIndex) => actions.userInputAnswers?.choose(optionIndex),
      onAdvance: () => actions.userInputAnswers?.advance(),
      onPrevious: () => actions.userInputAnswers?.previous(),
      onDismiss: () => actions.dismissUserInput?.(requestId),
    },
    (prompt) => {
      // Escape dismisses while no field has the keyboard.
      shortcuts.registerDrawn(frame, {}, {
        onKeyDown: (key) => {
          if (key.name !== "escape" || !key.alone || !prompt.api.dismissible()) return false;
          actions.dismissUserInput?.(requestId);
          return true;
        },
      });
      QuestionPrompt.Content(prompt, rect);
      // Beside the answers, not inside them: a question that is only an answer box leaves its part unfocusable.
      const progress = prompt.api.progress();
      const buttonY = rect.y + rect.rows - 2;
      let buttonX = rect.x + 1;
      const right = rect.x + rect.columns - 1;
      const button = (label: string, id: string, onPress: () => void, style: number) => {
        renderPromptPressButton(
          frame,
          { x: buttonX, y: buttonY, columns: Math.min(widthOf(label), Math.max(0, right - buttonX)), rows: 1 },
          id,
          label,
          onPress,
          style,
        );
        buttonX += widthOf(label) + 1;
      };
      if (progress.questionIndex > 0) button("[Previous]", "t3-user-input-previous", () => void prompt.api.previous(), styles.muted);
      button(
        progress.isLastQuestion ? "[Submit]" : "[Next]",
        "t3-user-input-submit",
        () => void prompt.api.advance(),
        prompt.api.ready() ? styles.inputPrompt : styles.muted,
      );
      if (input.dismissible === true) button("[Dismiss]", "t3-user-input-dismiss", () => actions.dismissUserInput?.(requestId), styles.muted);
    },
  );
}

// ── Secret requests ─────────────────────────────────────────────────────────

type PendingSecretRequest = NonNullable<TuiAppState["pendingSecretRequest"]>;

const SECRET_MASK = "•";

function secretInputs(request: PendingSecretRequest) {
  return T3Features.SecretRequest.secretRequestInputs(request.item);
}

export function secretRequestPromptRows(request: PendingSecretRequest): number {
  const link = T3Features.SecretRequest.secretRequestLink(request.item);
  let rows = 2 + 1; // border, label
  if (request.item.reason.trim()) rows += 2;
  if (link !== null) rows += request.item.url === undefined ? 1 : 2;
  rows += secretInputs(request).length;
  if (request.sources.length > 0) rows += 1;
  if (request.error !== null) rows += 1;
  rows += 2; // privacy note, buttons
  return Math.min(16, rows);
}

/** The mounted secret prompt as a paste target (web `fillPendingSecretRequest`), set on every draw. */
let secretPasteTarget: { readonly requestId: string; readonly fill: (value: string) => boolean } | null = null;

/** True when a paste of one API key and nothing else fills the empty field of the open secret request. */
export function fillsSecretRequest(state: TuiAppState, pasted: string): boolean {
  const request = state.pendingSecretRequest;
  if (request == null || secretPasteTarget?.requestId !== request.id) return false;
  const paste = T3Features.SecretRequest.detectPastedSecrets(pasted);
  return paste !== null && paste.secrets.length === 1 && paste.text === "" && secretPasteTarget.fill(paste.secrets[0]!.value);
}

interface SecretRequestProps extends RootProps {
  readonly request: PendingSecretRequest;
  readonly styles: T3Styles;
  readonly answer: (reply: SecretRequestReply) => Promise<boolean>;
  readonly openUrl: ((url: string) => void) | undefined;
}

/**
 * Web's `PendingSecretRequestForm`. Each value is masked unless revealed, Tab walks the fields, Enter saves
 * (or moves to the next empty field), and a configured secret provider can answer with a reference instead
 * of a typed value. The values live only here: they are emptied before the answer is sent and put back when
 * it fails, so nothing typed outlives a saved answer.
 */
const SecretRequestPrompt = definePrimitive({
  name: "t3-secret-request",
  state: (_context: PrimitiveContext<SecretRequestProps>) => ({
    requestId: "",
    values: {} as Record<string, string>,
    reference: "",
    /** The configured source a reference is read from, or null to type the value. */
    sourceId: null as string | null,
    field: 0,
    revealed: {} as Record<string, boolean>,
    /** Set while a reference does not match its source's syntax. */
    invalid: null as string | null,
  }),
  api: (context, state) => {
    function sync() {
      const requestId = context.props().request.id;
      if (state.requestId === requestId) return;
      state.requestId = requestId;
      state.values = {};
      state.reference = "";
      state.sourceId = null;
      state.field = 0;
      state.revealed = {};
      state.invalid = null;
    }
    function request() {
      sync();
      return context.props().request;
    }
    function inputs() {
      return secretInputs(request());
    }
    function source() {
      return request().sources.find((candidate) => candidate.id === state.sourceId) ?? null;
    }
    function value(key: string) {
      sync();
      return T3Features.SecretRequest.secretRequestValue(state.values, key);
    }
    function busy() {
      return request().submitting;
    }
    function complete() {
      const current = source();
      return current === null
        ? T3Features.SecretRequest.secretRequestAnswerInput(request().item, { type: "save", values: state.values }) !== null
        : state.reference.trim().length > 0;
    }
    async function send(reply: SecretRequestReply) {
      if (busy()) return;
      const typed = state.values;
      // A field that leaves the screen with text in it could be read back, so it is emptied first.
      state.values = {};
      context.redraw();
      const ok = await context.props().answer(reply);
      if (ok) {
        state.reference = "";
        return;
      }
      state.values = typed;
      context.redraw();
    }
    function submit() {
      sync();
      if (busy()) return false;
      const current = source();
      if (current === null) {
        const empty = inputs().findIndex((input) => !value(input.key).trim());
        if (empty >= 0) {
          state.field = empty;
          context.redraw();
          return true;
        }
        void send({ type: "save", values: state.values });
        return true;
      }
      if (T3Features.SecretRequest.secretRequestReference(current, state.reference) === undefined) {
        state.invalid = current.invalidReferenceMessage;
        context.redraw();
        return true;
      }
      void send({ type: "reference", source: current, reference: state.reference });
      return true;
    }
    function decline() {
      sync();
      if (busy()) return false;
      void send({ type: "decline" });
      return true;
    }
    function toggleReveal(index = state.field) {
      const input = inputs()[index];
      if (input === undefined || !input.secret) return false;
      state.revealed = { ...state.revealed, [input.key]: state.revealed[input.key] !== true };
      context.redraw();
      return true;
    }
    /** Typed value → each configured source → typed value. */
    function cycleSource() {
      const sources = request().sources;
      if (sources.length === 0) return false;
      const at = sources.findIndex((candidate) => candidate.id === state.sourceId);
      state.sourceId = at + 1 < sources.length ? (sources[at + 1]?.id ?? null) : null;
      state.invalid = null;
      context.redraw();
      return true;
    }
    function openLink() {
      const link = T3Features.SecretRequest.secretRequestLink(request().item);
      if (link === null) return false;
      context.props().openUrl?.(link.href);
      return true;
    }
    function edit(change: (current: string) => string) {
      if (busy()) return true;
      if (source() !== null) {
        state.reference = change(state.reference);
        state.invalid = null;
      } else {
        const input = inputs()[state.field];
        if (input !== undefined) state.values = { ...state.values, [input.key]: change(value(input.key)) };
      }
      context.redraw();
      return true;
    }
    /** Web `fill`: a key pasted elsewhere goes into the first empty masked field. */
    function fill(pasted: string) {
      if (busy() || source() !== null) return false;
      const index = inputs().findIndex((input) => input.secret && !value(input.key).trim());
      const input = inputs()[index];
      if (input === undefined) return false;
      state.values = { ...state.values, [input.key]: pasted };
      state.field = index;
      context.redraw();
      return true;
    }
    function navigate(key: Key) {
      sync();
      if (key.event === "release") return false;
      if (key.ctrl && !key.alt) {
        if (key.name !== "char") return false;
        const letter = key.text.toLowerCase();
        if (letter === "r") return toggleReveal();
        if (letter === "t") return cycleSource();
        if (letter === "o") return openLink();
        if (letter === "d") return decline();
        return false;
      }
      if (key.alt) return false;
      if (key.name === "tab") {
        const count = inputs().length;
        if (count > 0 && source() === null) {
          state.field = (state.field + (key.shift ? count - 1 : 1)) % count;
          context.redraw();
          return true;
        }
        return false;
      }
      if (key.name === "paste") return edit((current) => current + key.text.replace(/[\r\n]+/g, ""));
      if (key.name === "char" && key.text.length > 0) return edit((current) => current + key.text);
      if (key.name === "backspace") return edit((current) => [...current].slice(0, -1).join(""));
      if (key.name === "enter" && key.alone) return submit();
      return false;
    }
    return { request, inputs, source, value, complete, busy, submit, decline, toggleReveal, cycleSource, openLink, fill, navigate, state: () => state };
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
        const { styles } = content.props;
        const request = content.api.request();
        const state = content.api.state();
        const item = request.item;
        secretPasteTarget = { requestId: request.id, fill: (value) => content.api.fill(value) };
        const limit = y + rows;
        let row = y;
        const line = (value: string, style: number, at = x) => {
          if (row < limit) text(content.frame, at, row, truncate(value, Math.max(0, x + columns - at - 1)), style, content.rect);
          row++;
        };
        line(item.label, styles.text);
        // A link written in the reason reads as its host there, as web shows it.
        const parts = T3Features.SecretRequest.secretRequestReasonParts(item);
        const reason = `${parts.before}${parts.link?.host ?? ""}${parts.after}`;
        if (reason) for (const part of wrap(reason, Math.max(4, columns - 1)).slice(0, 2)) line(part, styles.muted);
        const link = T3Features.SecretRequest.secretRequestLink(item);
        if (link !== null) {
          line(`Open ${link.host}  (ctrl+o)`, styles.inputPrompt);
          // A link found in the reason is already shown there.
          if (item.url !== undefined) line(item.url, styles.muted);
        }
        const source = content.api.source();
        if (request.sources.length > 0) {
          line(`Source: ${source === null ? "Type the value" : source.label}  (ctrl+t)`, styles.muted);
        }
        const multiple = item.fields !== undefined;
        if (source === null) {
          content.api.inputs().forEach((input, index) => {
            const typed = content.api.value(input.key);
            const shown = input.secret && state.revealed[input.key] !== true ? SECRET_MASK.repeat([...typed].length) : typed;
            const name = multiple ? `${input.label}: ` : "";
            const focused = content.focused && state.field === index;
            const placeholder = typed.length === 0 && !focused ? input.placeholder : "";
            const field = `${name}${shown}${placeholder}`;
            const lineStyle = typed.length === 0 && !focused ? styles.muted : styles.inputPrompt;
            const at = row;
            line(`${focused ? "› " : "  "}${field}`, lineStyle);
            if (focused) text(content.frame, x + 2 + widthOf(`${name}${shown}`), at, "▌", styles.inputPrompt, content.rect);
            if (input.secret && at < limit) {
              const label = state.revealed[input.key] === true ? "[Hide]" : "[Show]";
              renderPromptPressButton(
                content.frame,
                { x: Math.max(x, x + columns - widthOf(label) - 1), y: at, columns: widthOf(label), rows: 1 },
                `t3-secret-request-reveal-${index}`,
                label,
                () => void content.api.toggleReveal(index),
                styles.muted,
              );
            }
          });
        } else {
          const focused = content.focused;
          line(`${focused ? "› " : "  "}${state.reference}${state.reference ? "" : source.referencePlaceholder}`, state.reference ? styles.inputPrompt : styles.muted);
        }
        const failure = state.invalid ?? request.error;
        if (failure !== null) line(failure, styles.approval);
        line(T3Features.SecretRequest.secretRequestPrivacyNote(item), styles.muted);
        if (row < limit) {
          let buttonX = x;
          const button = (label: string, id: string, onPress: () => void, style: number) => {
            renderPromptPressButton(
              content.frame,
              { x: buttonX, y: row, columns: Math.min(widthOf(label), Math.max(0, x + columns - buttonX)), rows: 1 },
              id,
              label,
              onPress,
              style,
            );
            buttonX += widthOf(label) + 1;
          };
          const ready = content.api.complete() && !content.api.busy();
          button("[Save securely]", "t3-secret-request-submit", () => void content.api.submit(), ready ? styles.inputPrompt : styles.muted);
          button("[Decline]", "t3-secret-request-decline", () => void content.api.decline(), styles.muted);
          if (link !== null) button("[Open link]", "t3-secret-request-open", () => void content.api.openLink(), styles.muted);
          if (content.api.busy()) text(content.frame, buttonX, row, "Saving…", styles.muted, content.rect);
        }
      },
    });
    return { Root, Content };
  },
});

export function renderSecretRequestPrompt(
  frame: Frame,
  rect: Rect,
  request: PendingSecretRequest,
  actions: TuiAppActions,
  styles: T3Styles,
  openUrl?: (url: string) => void,
): void {
  if (rect.rows < 3) return;
  SecretRequestPrompt.Root(
    frame,
    {
      id: "t3-secret-request",
      label: "Secret request",
      request,
      styles,
      answer: (reply) => actions.answerSecretRequest?.(reply) ?? Promise.resolve(false),
      openUrl,
    },
    (prompt) => SecretRequestPrompt.Content(prompt, rect),
  );
}

// ── Layout ──────────────────────────────────────────────────────────────────

export function pendingPromptRows(state: TuiAppState): number {
  let rows = 0;
  const childApprovals = childApprovalsShown(state);
  for (const entry of childApprovals) rows += childApprovalRows(entry, state.threadRequests);
  if ((state.childThreadApprovals?.length ?? 0) > childApprovals.length) rows += 1;
  if (state.pendingApproval) {
    rows += approvalPromptRows(state.pendingApproval, state.threadRequests?.errors[state.pendingApproval.requestId ?? state.pendingApproval.id]);
  }
  if (state.pendingUserInput) {
    rows += userInputPromptRows(state.pendingUserInput, state.threadRequests?.errors[state.pendingUserInput.requestId ?? state.pendingUserInput.id]);
  }
  if (state.pendingSecretRequest) rows += secretRequestPromptRows(state.pendingSecretRequest);
  return rows;
}

export function renderPendingPrompts(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  openUrl?: (url: string) => void,
): void {
  let y = rect.y;
  const view = state.threadRequests;
  const place = (needed: number) => {
    const rows = Math.min(needed, Math.max(0, rect.y + rect.rows - y));
    const at = { x: rect.x, y, columns: rect.columns, rows };
    y += rows;
    return at;
  };
  const childApprovals = childApprovalsShown(state);
  for (const entry of childApprovals) {
    if (y >= rect.y + rect.rows) break;
    renderChildApproval(frame, place(childApprovalRows(entry, view)), entry, actions, styles, view);
  }
  const hidden = (state.childThreadApprovals?.length ?? 0) - childApprovals.length;
  if (hidden > 0 && y < rect.y + rect.rows) {
    text(frame, rect.x, y, `+${hidden} more approvals from child threads`, styles.muted, rect);
    y += 1;
  }
  if (state.pendingApproval && y < rect.y + rect.rows) {
    const approval = state.pendingApproval;
    renderApprovalPrompt(frame, place(approvalPromptRows(approval, view?.errors[approval.requestId ?? approval.id])), approval, actions, styles, view);
  }
  if (state.pendingUserInput && y < rect.y + rect.rows) {
    const input = state.pendingUserInput;
    renderUserInputPrompt(frame, place(userInputPromptRows(input, view?.errors[input.requestId ?? input.id])), input, actions, styles, view, state.userInputAnswers);
  }
  if (state.pendingSecretRequest && y < rect.y + rect.rows) {
    renderSecretRequestPrompt(frame, place(secretRequestPromptRows(state.pendingSecretRequest)), state.pendingSecretRequest, actions, styles, openUrl);
  }
}
