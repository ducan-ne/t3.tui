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

function chipText(chip: ComposerContextChip): string {
  return `[${chip.icon} ${chip.label}${chip.removable ? " ×" : ""}]`;
}

export function layoutComposerContextChips(
  chips: readonly ComposerContextChip[],
  columns: number,
): ComposerContextChipLayout[] {
  if (columns <= 0) return [];
  const laidOut: ComposerContextChipLayout[] = [];
  let x = 0;
  for (const chip of chips) {
    const rendered = chipText(chip);
    const width = widthOf(rendered);
    if (x >= columns) break;
    const available = Math.min(width, columns - x);
    if (available < 5) break;
    laidOut.push({
      ...chip,
      x,
      columns: available,
      text: truncate(rendered, available),
    });
    x += width + 1;
  }
  return laidOut;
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
            : ((part.props as ComposerContextStripProps).chipStyle ?? { fg: 6 }),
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
      for (const chip of layoutComposerContextChips(props.chips, rect.columns)) {
        ComposerContextStrip.Chip(
          strip,
          { x: rect.x + chip.x, y: rect.y, columns: chip.columns, rows: 1 },
          null,
          { value: chip.id, label: chip.text },
        );
      }
    },
  );
}
