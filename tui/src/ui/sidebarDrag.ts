/**
 * Dragging in the sidebar, as web does it (`components/Sidebar.tsx` thread drag and `startActionSweep`):
 *
 * - A press on a thread row, then the pointer over another place, drags the thread. While it is on, the `Pinned` and
 *   `Active` boundaries show as rows (web's `SidebarDragBoundary`) and an empty Active or Settled section shows its
 *   placeholder; all of them take drops. The place under the pointer is where `resolveSidebarDropTarget` puts the drop, and
 *   the dragged row names the verb of the section it would land in (`resolveSidebarDropVerb`; a reorder within the same
 *   section names none). The drop itself is planned and written by `actions.dropThread` from the list this module builds.
 * - A press on a row's Settle, Un-settle or Wake button, then the pointer over other rows, applies that action to every row
 *   of the same section between the first row and the last (`resolveSidebarSweepKeys`). A press and release on the button
 *   without leaving the row is the plain click.
 *
 * The terminal sends the pointer position only as the button moves, and the part under the pointer gets each event, so
 * the drag is held outside any row: `SidebarDragHolder`. Rows feed it and read it back to draw the marks.
 */
import {
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  sidebarMarkerId,
  type SidebarDropTarget,
  type SidebarDropVerb,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "../state/sidebarDrop.ts";
import { scopedThreadKeyOf, type ThreadGroup } from "../state/threadGroups.ts";
import type { SidebarEntry } from "./sidebar.ts";
import type { ThreadDropRequest, ThreadSweepAction } from "./types.ts";

export type SidebarDrag =
  | {
      readonly kind: "reorder";
      /** The dragged row's entry value. */
      readonly source: string;
      /** The place under the pointer; null while it is off the list. */
      readonly over: string | null;
      /** The pointer has left the row it pressed: a click is no longer a click. */
      readonly started: boolean;
    }
  | {
      readonly kind: "sweep";
      readonly action: ThreadSweepAction;
      readonly origin: string;
      /** The last row the pointer passed; null while it is off the list, where nothing is swept. */
      readonly over: string | null;
      readonly started: boolean;
    };

export interface SidebarDragHolder {
  current: SidebarDrag | null;
}

export type SidebarDragOutcome =
  | { readonly kind: "none" }
  /** The pointer never left the pressed row: the press's own click, run now. */
  | { readonly kind: "click"; readonly drag: SidebarDrag }
  | { readonly kind: "drop"; readonly request: ThreadDropRequest }
  | { readonly kind: "sweep"; readonly action: ThreadSweepAction; readonly threadIds: readonly string[]; readonly section: SidebarSection };

type ThreadEntry = Extract<SidebarEntry, { kind: "thread" }>;

const threadKey = (thread: { readonly environmentId: string; readonly id: string }) => scopedThreadKeyOf(thread.environmentId, thread.id);

function threadEntry(entries: readonly SidebarEntry[], value: string): ThreadEntry | undefined {
  const entry = entries.find((candidate) => candidate.value === value);
  return entry?.kind === "thread" ? entry : undefined;
}

// -- The places a drop can land that are not rows -----------------------------------------------------------------------

/** The entry values of the rows that appear only while a thread is dragged: the boundaries and the placeholders. */
const BOUNDARY_VALUES: Readonly<Record<string, SidebarListMarker>> = {
  "drag:pinned-header": "pinned-header",
  "drag:pinned-divider": "pinned-divider",
  "drag:active-placeholder": "active-placeholder",
  "drag:settled-placeholder": "settled-placeholder",
};
const SHELF_MARKERS: Readonly<Record<string, SidebarListMarker>> = {
  working: "working-header",
  snoozed: "snoozed-header",
  settled: "settled-header",
};

/** Web's `sidebarListItemId` of what an entry stands for. */
function dropIdOf(entry: SidebarEntry): string | null {
  const boundary = BOUNDARY_VALUES[entry.value];
  if (boundary !== undefined) return sidebarMarkerId(boundary);
  if (entry.kind === "thread") return threadKey(entry.thread);
  if (entry.kind === "group") return entry.outline.id;
  if (entry.kind === "section") {
    const marker = SHELF_MARKERS[entry.section];
    return marker === undefined ? null : sidebarMarkerId(marker);
  }
  return null;
}

/**
 * The list a drop is planned against: web's `sidebarListItems` (`Sidebar.tsx`), from the entries the sidebar lists. A
 * group's members all appear after its heading, the ones the list folds away as `hidden`.
 */
export function dropInput(entries: readonly SidebarEntry[]): Pick<ThreadDropRequest, "items" | "groups"> {
  const listed = new Set(entries.flatMap((entry) => (entry.kind === "thread" ? [threadKey(entry.thread)] : [])));
  const groups = new Map<string, ThreadGroup>();
  const grouped = new Set<string>();
  const sections: Record<SidebarSection, SidebarListItem[]> = { pinned: [], active: [], working: [], snoozed: [], settled: [] };
  const shelves = new Set<string>();
  for (const entry of entries) {
    if (BOUNDARY_VALUES[entry.value] !== undefined) continue;
    if (entry.kind === "section") {
      shelves.add(entry.section);
    } else if (entry.kind === "group") {
      const { outline } = entry;
      groups.set(outline.group.id, outline.group);
      sections[outline.section].push({ kind: "group", key: outline.id, section: outline.section, group: outline.group.id, ...(outline.collapsed ? { collapsed: true as const } : {}) });
      for (const member of outline.members) {
        const key = scopedThreadKeyOf(member.environmentId, member.id);
        grouped.add(key);
        sections[outline.section].push({ kind: "thread", key, section: outline.section, group: outline.group.id, ...(listed.has(key) ? {} : { hidden: true as const }) });
      }
    } else if (entry.kind === "thread" && entry.section !== undefined) {
      const key = threadKey(entry.thread);
      if (!grouped.has(key)) sections[entry.section].push({ kind: "thread", key, section: entry.section });
    }
  }
  const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
  return {
    groups,
    items: [
      marker("pinned-header"),
      ...sections.pinned,
      marker("pinned-divider"),
      marker("active-placeholder"),
      ...sections.active,
      ...(shelves.has("working") ? [marker("working-header"), ...sections.working] : []),
      ...(shelves.has("snoozed") ? [marker("snoozed-header"), ...sections.snoozed] : []),
      marker("settled-header"),
      marker("settled-placeholder"),
      ...sections.settled,
    ],
  };
}

/** `entries` with the boundaries and placeholders a drag shows (`SidebarDragBoundary`, `SidebarSectionPlaceholder`). */
export function withDragBoundaries(entries: readonly SidebarEntry[], drag: SidebarDrag | null): readonly SidebarEntry[] {
  if (drag === null || drag.kind !== "reorder" || !drag.started) return entries;
  const boundary = (value: string, label: string, section: "pinned" | "active"): SidebarEntry => ({ kind: "section", value, label, depth: 0, section, count: 0, expanded: true });
  const hint = (value: string, label: string): SidebarEntry => ({ kind: "empty", value, label, depth: 0 });
  const rowsOf = (section: SidebarSection) => entries.filter((entry) => entry.kind === "thread" && entry.section === section).length;
  const isPinned = (entry: SidebarEntry) =>
    (entry.kind === "thread" && entry.section === "pinned") || (entry.kind === "group" && entry.outline.section === "pinned");
  const firstUnpinned = entries.findIndex((entry) => !isPinned(entry));
  const dividerAt = firstUnpinned === -1 ? entries.length : firstUnpinned;
  const sourceSection = threadEntry(entries, drag.source)?.section;
  const out: SidebarEntry[] = [boundary("drag:pinned-header", "Pinned", "pinned"), ...entries.slice(0, dividerAt), boundary("drag:pinned-divider", "Active", "active")];
  const activeRows = rowsOf("active");
  // Active would be left empty, or is empty: its placeholder says where to drop.
  if (activeRows === 0 || (sourceSection === "active" && activeRows === 1)) out.push(hint("drag:active-placeholder", "Drop here to make a thread active"));
  out.push(...entries.slice(dividerAt));
  if (rowsOf("settled") === 0 || (sourceSection === "settled" && rowsOf("settled") === 1)) {
    const at = out.findIndex((entry) => entry.kind === "section" && entry.section === "settled");
    if (at !== -1) out.splice(at + 1, 0, hint("drag:settled-placeholder", "Drop here to settle"));
  }
  return out;
}

// -- Reading a drag ------------------------------------------------------------------------------------------------------

export interface SidebarDropPreview {
  /** Where `resolveSidebarDropTarget` puts the drop under the pointer; null when nothing can be dropped there. */
  readonly target: SidebarDropTarget | null;
  /** The verb of the section the thread would land in; null for a reorder within its own section. */
  readonly verb: SidebarDropVerb | null;
  /** The dragged row's section. */
  readonly from: SidebarSection;
}

const previews = new WeakMap<SidebarDrag, { readonly entries: readonly SidebarEntry[]; readonly preview: SidebarDropPreview | null }>();

/** The drop under the pointer of a reorder drag, worked out once per list. */
export function dropPreview(drag: SidebarDrag, entries: readonly SidebarEntry[]): SidebarDropPreview | null {
  if (drag.kind !== "reorder" || drag.over === null) return null;
  const cached = previews.get(drag);
  if (cached !== undefined && cached.entries === entries) return cached.preview;
  const dragged = threadEntry(entries, drag.source);
  const over = entries.find((entry) => entry.value === drag.over);
  const overId = over === undefined ? null : dropIdOf(over);
  let preview: SidebarDropPreview | null = null;
  if (dragged?.section !== undefined && overId !== null) {
    const target = resolveSidebarDropTarget(dropInput(entries).items, threadKey(dragged.thread), overId);
    preview = { target, verb: target === null ? null : resolveSidebarDropVerb(dragged.section, target.section), from: dragged.section };
  }
  previews.set(drag, { entries, preview });
  return preview;
}

/** The request `actions.dropThread` takes for a release on `overValue`. Null when the pointer is off the list. */
function dropRequest(entries: readonly SidebarEntry[], source: string, overValue: string | null): ThreadDropRequest | null {
  const dragged = threadEntry(entries, source);
  const over = entries.find((entry) => entry.value === overValue);
  const overId = over === undefined ? null : dropIdOf(over);
  return dragged === undefined || overId === null ? null : { ...dropInput(entries), activeKey: threadKey(dragged.thread), overId };
}

/** Web's `resolveSidebarSweepKeys`: the rows from the pressed one to the last one passed that share its section. */
export function sweepThreadIds(entries: readonly SidebarEntry[], origin: string, over: string): string[] {
  const threads = entries.flatMap((entry) => (entry.kind === "thread" ? [entry] : []));
  const first = threads.findIndex((entry) => entry.value === origin);
  const last = threads.findIndex((entry) => entry.value === over);
  if (first === -1 || last === -1) return [];
  const section = threads[first]!.section;
  return threads
    .slice(Math.min(first, last), Math.max(first, last) + 1)
    .filter((entry) => entry.section === section)
    .map((entry) => entry.thread.id);
}

// -- Events -------------------------------------------------------------------------------------------------------------

/** Presses a thread row. False when the row does not drag, so its press stays the click it was. */
export function pressThreadRow(holder: SidebarDragHolder, entry: SidebarEntry): boolean {
  // Working rows only drag out as chat context in web, so they do not drag here.
  if (entry.kind !== "thread" || entry.section === undefined || entry.section === "working") return false;
  holder.current = { kind: "reorder", source: entry.value, over: null, started: false };
  return true;
}

/** Presses a row's Settle, Un-settle or Wake button. */
export function pressQuickAction(holder: SidebarDragHolder, entry: SidebarEntry, action: ThreadSweepAction): void {
  if (entry.kind !== "thread") return;
  holder.current = { kind: "sweep", action, origin: entry.value, over: entry.value, started: false };
}

/** The pointer moved over `value` (null: off the list) with the button held. True when a drag took it. */
export function dragOver(holder: SidebarDragHolder, value: string | null): boolean {
  const drag = holder.current;
  if (drag === null) return false;
  if (drag.kind === "sweep") {
    holder.current = { ...drag, over: value, started: drag.started || value !== drag.origin };
    return true;
  }
  holder.current = { ...drag, over: value, started: drag.started || value !== drag.source };
  return true;
}

/** The button went up over `value` (null: off the list). Ends the drag and says what to do. */
export function releaseDrag(holder: SidebarDragHolder, entries: readonly SidebarEntry[], value: string | null): SidebarDragOutcome {
  // A release that follows no drag report (the terminal skipped the cells between) still moved the pointer.
  dragOver(holder, value);
  const drag = holder.current;
  holder.current = null;
  if (drag === null) return { kind: "none" };
  if (!drag.started) return { kind: "click", drag };
  if (drag.kind === "sweep") {
    const origin = threadEntry(entries, drag.origin);
    // A release off the list backs out of the press: it applies nothing.
    const threadIds = drag.over === null ? [] : sweepThreadIds(entries, drag.origin, drag.over);
    return origin?.section === undefined || threadIds.length === 0 ? { kind: "none" } : { kind: "sweep", action: drag.action, threadIds, section: origin.section };
  }
  const request = value === null ? null : dropRequest(entries, drag.source, value);
  return request === null ? { kind: "none" } : { kind: "drop", request };
}

export interface SidebarDragMark {
  /** The row is part of the drag: the dragged row, or a row the sweep has passed. */
  readonly highlight: boolean;
  /** The row is where a drop would land. */
  readonly target: boolean;
  /** The verb badge: the dragged row's, or a swept row's. */
  readonly verb: string | null;
}

const SWEEP_VERB: Record<ThreadSweepAction, string> = { settle: "Settle", unsettle: "Un-settle", unsnooze: "Wake" };
const DROP_VERB: Record<SidebarDropVerb, string> = { pin: "Pin", unpin: "Unpin", settle: "Settle", unsettle: "Un-settle", wake: "Wake" };

/** The section a boundary or heading entry stands for. */
function sectionOfEntry(entry: SidebarEntry): SidebarSection | null {
  switch (entry.value) {
    case "drag:pinned-header":
      return "pinned";
    case "drag:pinned-divider":
    case "drag:active-placeholder":
      return "active";
    case "drag:settled-placeholder":
      return "settled";
  }
  return entry.kind === "section" ? entry.section : null;
}

/** How `value`'s row draws while `drag` is on. */
export function dragMarkFor(drag: SidebarDrag | null, entries: readonly SidebarEntry[], value: string): SidebarDragMark | null {
  if (drag === null || !drag.started) return null;
  if (drag.kind === "sweep") {
    const entry = threadEntry(entries, value);
    if (drag.over === null || entry === undefined || !sweepThreadIds(entries, drag.origin, drag.over).includes(entry.thread.id)) return null;
    return { highlight: true, target: false, verb: SWEEP_VERB[drag.action] };
  }
  const preview = dropPreview(drag, entries);
  if (value === drag.source) return { highlight: true, target: false, verb: preview?.verb == null ? null : DROP_VERB[preview.verb] };
  const entry = entries.find((candidate) => candidate.value === value);
  const section = entry === undefined ? null : sectionOfEntry(entry);
  // A boundary or heading of the section the drop would land in lights up, as web's `isDropTarget`.
  const lit = preview?.target != null && section !== null && entry?.kind !== "thread" && section === preview.target.section;
  const isTarget = value === drag.over && preview?.target != null;
  return lit || isTarget ? { highlight: lit, target: isTarget, verb: null } : null;
}
