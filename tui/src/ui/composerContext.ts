import {
  definePrimitive,
  text,
  truncate,
  widthOf,
  type Frame,
  type Key,
  type Rect,
  type StyleInput,
} from "tui";
import { uiIcons } from "./icons.ts";
import { resolveTerminalPolarity } from "../platform/terminalTheme.ts";
import type {
  AssistantCitation,
  ChatAttachment,
  ComposerContextRecord,
} from "../t3-bridge/index.ts";

export interface ComposerContextChip {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly icon: string;
  readonly removable: boolean;
  readonly record?: ComposerContextRecord;
  readonly attachment?: ChatAttachment;
  readonly citation?: AssistantCitation;
}

export interface ComposerContextChipLayout extends ComposerContextChip {
  readonly x: number;
  readonly columns: number;
  readonly text: string;
}

function basename(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || normalized;
}

function fileChipLabel(record: ComposerContextRecord): string {
  const value = record as { readonly kind: string; readonly path?: string; readonly name?: string };
  return value.kind === "mention" ? (value.path ?? record.label) : (value.name ?? record.label);
}

function chipForRecord(record: ComposerContextRecord): ComposerContextChip {
  const base = {
    id: `context:${record.contextId}`,
    kind: record.kind,
    removable: true,
    record,
  } as const;
  const known = record as {
    readonly kind: string;
    readonly pullRequest?: { readonly number: number; readonly title: string };
    readonly terminalLabel?: string;
    readonly title?: string;
    readonly name?: string;
  };
  switch (known.kind) {
    case "file":
    case "image":
    case "mention": {
      const label = fileChipLabel(record);
      return { ...base, icon: record.kind === "image" ? "🖼" : uiIcons().file, label };
    }
    case "review-comment":
      return {
        ...base,
        icon: known.pullRequest ? `#${known.pullRequest.number}` : "◆",
        label: known.pullRequest?.title ?? record.label,
      };
    case "terminal":
      return { ...base, icon: "⌘", label: known.terminalLabel ?? record.label };
    case "thread":
      return { ...base, icon: uiIcons().thread, label: known.title ?? record.label };
    case "environment":
      return { ...base, icon: "⌂", label: record.label };
    case "response":
      return { ...base, icon: "⌘", label: "citation" };
    case "skill":
      return { ...base, icon: "$", label: known.name ?? record.label };
    default:
      return { ...base, icon: "◈", label: record.label };
  }
}

function chipForAttachment(attachment: ChatAttachment): ComposerContextChip {
  return {
    id: `attachment:${attachment.id}`,
    kind: attachment.type,
    icon: attachment.type === "image" ? "🖼" : uiIcons().file,
    label: basename(attachment.name),
    removable: true,
    attachment,
  };
}

function chipForCitation(citation: AssistantCitation, index: number): ComposerContextChip {
  return {
    id: `citation:${String(citation.threadId)}:${String(citation.messageId)}:${citation.start}:${index}`,
    kind: "citation",
    icon: "⌘",
    label: "citation",
    removable: true,
    citation,
  };
}

export function buildComposerContextChips(input: {
  readonly pendingContextReferences?: readonly ComposerContextRecord[];
  readonly attachments?: readonly ChatAttachment[];
  readonly citations?: readonly AssistantCitation[];
}): ComposerContextChip[] {
  const chips: ComposerContextChip[] = [];
  const seen = new Set<string>();
  const push = (chip: ComposerContextChip) => {
    if (seen.has(chip.id)) return;
    seen.add(chip.id);
    chips.push(chip);
  };
  for (const record of input.pendingContextReferences ?? []) push(chipForRecord(record));
  const boundAttachmentIds = new Set(
    (input.pendingContextReferences ?? []).flatMap((record) =>
      (record.kind === "file" || record.kind === "image") && "attachmentId" in record
        ? [String(record.attachmentId)]
        : [],
    ),
  );
  for (const attachment of input.attachments ?? []) {
    if (!boundAttachmentIds.has(String(attachment.id))) push(chipForAttachment(attachment));
  }
  (input.citations ?? []).forEach((citation, index) => push(chipForCitation(citation, index)));
  return chips;
}

const MAX_CHIP_LABEL_COLUMNS = 28;

/** Truncates `value` in the middle (`src/…/file.ts`) so both its start and its end stay recognizable. */
export function truncateMiddle(value: string, columns: number): string {
  if (columns <= 0) return "";
  if (widthOf(value) <= columns) return value;
  if (columns === 1) return "…";
  const room = columns - 1;
  const tail = Math.ceil(room / 2);
  const head = room - tail;
  const chars = [...value];
  const take = (items: readonly string[], limit: number, fromEnd: boolean): string => {
    let out = "";
    let used = 0;
    for (const char of fromEnd ? [...items].reverse() : items) {
      const width = widthOf(char);
      if (used + width > limit) break;
      out = fromEnd ? char + out : out + char;
      used += width;
    }
    return out;
  };
  return `${take(chars, head, false)}…${take(chars, tail, true)}`;
}

/** Colors by chip kind, so a glance tells a file from a terminal excerpt or a pull-request comment. */
export function composerContextChipStyle(kind: string): StyleInput {
  const light = resolveTerminalPolarity() === "light";
  const pick = (dark: `#${string}`, lightColor: `#${string}`): StyleInput => ({ fg: light ? lightColor : dark });
  switch (kind) {
    case "file":
    case "mention":
      return pick("#58a6ff", "#0969da");
    case "image":
      return pick("#3fb950", "#1a7f37");
    case "review-comment":
      return pick("#d2a8ff", "#8250df");
    case "terminal":
      return pick("#d29922", "#9a6700");
    case "thread":
      return pick("#56d4dd", "#1b7c83");
    case "environment":
      return pick("#ffa657", "#bc4c00");
    case "response":
    case "citation":
      return pick("#ff7b72", "#cf222e");
    case "skill":
      return pick("#c678dd", "#8250df");
    default:
      return pick("#8b949e", "#57606a");
  }
}

function chipText(chip: ComposerContextChip, maxLabel = MAX_CHIP_LABEL_COLUMNS): string {
  return `[${chip.icon} ${truncateMiddle(chip.label, maxLabel)}${chip.removable ? " ×" : ""}]`;
}

function overflowText(count: number): string {
  return `[+${count}]`;
}

export interface ComposerContextStripLayout {
  readonly chips: readonly ComposerContextChipLayout[];
  /** Present when chips did not fit: the `[+N]` badge counts the hidden ones. */
  readonly overflow: { readonly count: number; readonly x: number; readonly columns: number; readonly text: string } | null;
}

/**
 * Lays chips out on one row. Each label is middle-truncated, and when the row cannot hold them all the
 * last slot becomes a `[+N]` badge counting the chips left out.
 */
export function layoutComposerContextStrip(
  chips: readonly ComposerContextChip[],
  columns: number,
): ComposerContextStripLayout {
  if (columns <= 0 || chips.length === 0) return { chips: [], overflow: null };
  const widths = chips.map((chip) => widthOf(chipText(chip)));
  const fits = (count: number): boolean => {
    const used = widths.slice(0, count).reduce((sum, width) => sum + width, 0) + Math.max(0, count - 1);
    if (count >= chips.length) return used <= columns;
    return used + (count > 0 ? 1 : 0) + widthOf(overflowText(chips.length - count)) <= columns;
  };
  let count = chips.length;
  while (count > 0 && !fits(count)) count -= 1;
  const laidOut: ComposerContextChipLayout[] = [];
  let x = 0;
  for (const chip of chips.slice(0, count)) {
    const rendered = chipText(chip);
    laidOut.push({ ...chip, x, columns: widthOf(rendered), text: rendered });
    x += widthOf(rendered) + 1;
  }
  if (count === 0) {
    // Not even one chip fits beside the badge: show the first one squeezed, or only the badge on a tiny row.
    const first = chips[0];
    const badge = chips.length > 1 ? overflowText(chips.length - 1) : "";
    const room = columns - (badge ? widthOf(badge) + 1 : 0);
    if (first && room >= 5) {
      const squeezed = truncate(chipText(first, Math.max(1, room - 5)), room);
      laidOut.push({ ...first, x: 0, columns: widthOf(squeezed), text: squeezed });
      x = widthOf(squeezed) + 1;
      count = 1;
    }
  }
  if (count >= chips.length) return { chips: laidOut, overflow: null };
  const hidden = chips.length - count;
  const text = overflowText(hidden);
  return { chips: laidOut, overflow: { count: hidden, x: Math.min(x, Math.max(0, columns - widthOf(text))), columns: widthOf(text), text } };
}

export function layoutComposerContextChips(
  chips: readonly ComposerContextChip[],
  columns: number,
): ComposerContextChipLayout[] {
  return [...layoutComposerContextStrip(chips, columns).chips];
}

export interface ComposerContextStripProps {
  readonly id?: string;
  readonly chips: readonly ComposerContextChip[];
  readonly onRemove?: (chip: ComposerContextChip) => void;
  readonly chipStyle?: StyleInput;
  readonly focusedChipStyle?: StyleInput;
}

function activationKey(key: Key): boolean {
  return (
    key.event !== "release" &&
    key.alone &&
    !key.ctrl &&
    !key.alt &&
    (key.name === "enter" ||
      key.name === "backspace" ||
      key.name === "delete" ||
      ((key.name === "char" || key.base === "space") && key.text === " "))
  );
}

export const ComposerContextStrip = definePrimitive({
  name: "t3-composer-context-strip",
  state: () => ({}),
  api: (context) => ({
    chips: () => (context.props() as ComposerContextStripProps).chips,
    chip: (id: string) => (context.props() as ComposerContextStripProps).chips.find((chip) => chip.id === id),
    remove: (id: string) => {
      const chip = (context.props() as ComposerContextStripProps).chips.find((candidate) => candidate.id === id);
      if (chip?.removable) (context.props() as ComposerContextStripProps).onRemove?.(chip);
    },
  }),
  slots: (slot, Root) => {
    const Chip = slot("chip", {
      focusable: true,
      keys: (key, part) => {
        if (!activationKey(key)) return false;
        part.api.remove(part.value);
        return true;
      },
      press: (part) => {
        part.api.remove(part.value);
      },
      draw: (part) => {
        const chip = part.api.chip(part.value);
        if (!chip) return;
        const rendered = truncate(chipText(chip), part.rect.columns);
        text(
          part.frame,
          part.rect.x,
          part.rect.y,
          rendered,
          part.focused
            ? ((part.props as ComposerContextStripProps).focusedChipStyle ?? part.frame.theme.highlight)
            : ((part.props as ComposerContextStripProps).chipStyle ?? composerContextChipStyle(chip.kind)),
          part.rect,
        );
      },
    });
    return { Root, Chip };
  },
});

export function renderComposerContextStrip(
  frame: Frame,
  rect: Rect,
  props: ComposerContextStripProps,
): void {
  if (rect.columns <= 0 || rect.rows <= 0 || props.chips.length === 0) return;
  ComposerContextStrip.Root(
    frame,
    {
      id: props.id ?? "t3-composer-context-strip",
      label: "Composer context",
      chips: props.chips,
      ...(props.onRemove === undefined ? {} : { onRemove: props.onRemove }),
      ...(props.chipStyle === undefined ? {} : { chipStyle: props.chipStyle }),
      ...(props.focusedChipStyle === undefined ? {} : { focusedChipStyle: props.focusedChipStyle }),
    } as never,
    (strip) => {
      const strip_ = layoutComposerContextStrip(props.chips, rect.columns);
      for (const chip of strip_.chips) {
        ComposerContextStrip.Chip(
          strip,
          { x: rect.x + chip.x, y: rect.y, columns: chip.columns, rows: 1 },
          null,
          { value: chip.id, label: chip.text },
        );
      }
      if (strip_.overflow) {
        text(
          frame,
          rect.x + strip_.overflow.x,
          rect.y,
          strip_.overflow.text,
          props.chipStyle ?? { dim: true },
          { x: rect.x + strip_.overflow.x, y: rect.y, columns: strip_.overflow.columns, rows: 1 },
        );
      }
    },
  );
}
