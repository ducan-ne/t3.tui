import {
  drawMatches,
  paint,
  text,
  truncate,
  widthOf,
  wrap,
  type Frame,
  type Rect,
} from "tui";
import { T3Features } from "../t3-bridge/index.ts";
import { uiIcons } from "./icons.ts";
import { trapCovers } from "./trapCover.ts";
import {
  drawProjectIcon,
  getProjectIconGlyph,
} from "./graphics/projectIcons.ts";
import {
  drawProviderIcon,
  getProviderIconGlyph,
  resolveProviderIconKind,
  type ProviderIconIdentity,
} from "./graphics/providerIcons.ts";
import type { T3Styles, T3SurfacePalette } from "./theme.ts";
import type { ProjectSummary, ThreadActivityStatus, ThreadSummary } from "./types.ts";

export type SidebarRowLayout = ReturnType<typeof T3Features.ThreadRowLayout.resolveSidebarRowLayout>;
export type SidebarThreadRowVariant = "card" | "slim" | "folder" | "folder-multiline";
type SidebarRowToken = SidebarRowLayout["top"][number];
type SidebarRowVisibleLine = "top" | "middle" | "bottom";

export interface SidebarThreadCardContext {
  readonly projectTitle: string;
  readonly environmentLabel?: string | null;
  readonly omitProjectName?: boolean;
  readonly timeLabel?: string;
  readonly now?: number;
  readonly project?: ProjectSummary | null;
  /** Compatibility rows in the pre-inbox project tree keep their legacy status words. */
  readonly legacyStatusPresentation?: boolean;
  /** Which hover quick actions the host can run; none are drawn when omitted. */
  readonly quickActions?: SidebarQuickActionAvailability;
}

export type SidebarQuickActionId = "snooze" | "settle" | "unsettle" | "wake";

export interface SidebarQuickActionAvailability {
  readonly snooze: boolean;
  readonly settle: boolean;
  readonly wake: boolean;
}

export interface SidebarQuickAction {
  readonly id: SidebarQuickActionId;
  readonly label: string;
  readonly text: string;
}

export interface SidebarQuickActionRect {
  readonly id: SidebarQuickActionId;
  readonly rect: Rect;
}

export interface SidebarThreadCardPlan {
  readonly rows: number;
  readonly layout: SidebarRowLayout;
  readonly lines: Readonly<Record<SidebarRowVisibleLine, readonly SidebarRowToken[] | null>>;
  readonly titleLine: SidebarRowVisibleLine;
  readonly titleLines: readonly string[];
  readonly titleWidth: number;
  readonly visibleLines: readonly SidebarRowVisibleLine[];
}

export function resolveSidebarRowLayout(
  stored: Parameters<typeof T3Features.ThreadRowLayout.resolveSidebarRowLayout>[0],
): SidebarRowLayout {
  return T3Features.ThreadRowLayout.resolveSidebarRowLayout(stored);
}

export function sidebarCardContentColumns(columns: number): number {
  const left = columns >= 24 ? 2 : 1;
  return Math.max(1, columns - left - 1);
}

type EffectiveStatus = NonNullable<ThreadSummary["listStatus"]> | "idle" | "settled";

function effectiveStatus(thread: ThreadSummary): EffectiveStatus {
  if (thread.status === "settled" && (thread.listStatus === undefined || thread.listStatus === "ready")) {
    return "settled";
  }
  if (thread.listStatus !== undefined) return thread.listStatus;
  switch (thread.status) {
    case "waiting_approval":
      return "approval";
    case "waiting_input":
      return "input";
    case "error":
      return "failed";
    case "working":
      return "working";
    case "settled":
      return "settled";
    default:
      return "idle";
  }
}

export interface SidebarStatusPresentation {
  readonly label: string;
  readonly glyph: string;
  readonly style: ThreadActivityStatus;
  readonly durationLabel?: string;
}

function validTimestampMs(value: string | null | undefined): number | null {
  if (value == null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function sidebarWorkingDurationLabel(startedAt: string | null | undefined, nowMs = Date.now()): string {
  const startedMs = validTimestampMs(startedAt);
  if (startedMs === null) return "";
  const seconds = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function sidebarStatusPresentation(
  thread: ThreadSummary,
  nowMs = Date.now(),
  legacy = false,
): SidebarStatusPresentation | null {
  const status = effectiveStatus(thread);
  const workingDuration = sidebarWorkingDurationLabel(thread.workingStartedAt, nowMs);
  const waitingDuration = sidebarWorkingDurationLabel(thread.completedAt, nowMs);
  const withDuration = (label: string, duration: string) =>
    duration ? `${label} ${duration}` : label;
  const useLegacyWord = legacy && thread.listStatus === undefined;
  switch (status) {
    case "preparing":
      return {
        label: withDuration(legacy ? "Working" : "Setting up", workingDuration),
        glyph: "●",
        style: "working",
        ...(workingDuration ? { durationLabel: workingDuration } : {}),
      };
    case "working":
      return {
        label: withDuration(thread.activeGoal === true ? "Goal" : "Working", workingDuration),
        glyph: "●",
        style: "working",
        ...(workingDuration ? { durationLabel: workingDuration } : {}),
      };
    case "waiting":
      return {
        label: withDuration("Waiting", waitingDuration),
        glyph: "…",
        style: "waiting_input",
        ...(waitingDuration ? { durationLabel: waitingDuration } : {}),
      };
    case "connecting":
      return { label: "Connecting", glyph: "○", style: "working" };
    case "reconnecting":
      return { label: "Reconnecting", glyph: "○", style: "working" };
    case "offline":
      return { label: "Offline", glyph: "○", style: "idle" };
    case "approval":
      return { label: "Approval", glyph: "!", style: "waiting_approval" };
    case "input":
      return { label: "Input", glyph: "◉", style: "waiting_input" };
    case "request":
      return { label: useLegacyWord ? "Input" : "Request", glyph: "◉", style: "waiting_input" };
    case "failed":
      return { label: useLegacyWord ? "Error" : "Failed", glyph: "●", style: "error" };
    case "limited":
      return useLegacyWord
        ? { label: "Error", glyph: "●", style: "error" }
        : { label: "Limited", glyph: "●", style: "waiting_approval" };
    case "ready":
    case "idle":
      if (thread.woke === true) return { label: "Woke", glyph: uiIcons().snooze, style: "waiting_approval" };
      if (thread.unseenCompletion === true) return { label: "Done", glyph: uiIcons().check, style: "settled" };
      return null;
    case "settled":
    default:
      return null;
  }
}

function statusPresentation(
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
): SidebarStatusPresentation | null {
  return sidebarStatusPresentation(
    thread,
    context.now ?? Date.now(),
    context.legacyStatusPresentation === true,
  );
}

export function sidebarThreadActivityTimestamp(thread: ThreadSummary): string | null {
  let latest: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const candidate of [thread.latestUserMessageAt, thread.completedAt]) {
    const parsed = validTimestampMs(candidate);
    if (candidate != null && parsed !== null && parsed > latestMs) {
      latest = candidate;
      latestMs = parsed;
    }
  }
  if (latest !== null) return latest;
  return validTimestampMs(thread.updatedAt) === null ? null : thread.updatedAt;
}

function timeText(thread: ThreadSummary, context: SidebarThreadCardContext): string {
  return context.timeLabel ?? sidebarThreadTimeOrStatus(thread, context.now, context.legacyStatusPresentation === true);
}

export function compactSidebarRelativeTime(timestamp: string, nowMs = Date.now()): string {
  const then = Date.parse(timestamp);
  if (!Number.isFinite(then)) return "";
  const elapsed = Math.max(0, nowMs - then);
  if (elapsed < 60_000) return "now";
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function sidebarThreadTimeOrStatus(
  thread: ThreadSummary,
  nowMs = Date.now(),
  legacy = false,
): string {
  const status = sidebarStatusPresentation(thread, nowMs, legacy);
  if (status !== null) return `${status.glyph} ${status.label}`;
  const timestamp = sidebarThreadActivityTimestamp(thread);
  return timestamp === null ? "" : compactSidebarRelativeTime(timestamp, nowMs);
}

function providerFor(thread: ThreadSummary): string | null {
  return thread.providerStack?.at(-1) ?? thread.provider ?? thread.modelLabel ?? null;
}

function pullRequestText(thread: ThreadSummary): string | null {
  const value = thread.pullRequestNumber;
  if (value === undefined || value === null || value === "") return null;
  const icons = uiIcons();
  return icons.style === "nerd" ? `${icons.pullRequest} #${String(value)}` : `#${String(value)}`;
}

function projectIconGlyph(projectTitle: string, project?: ProjectSummary | null): { glyph: string; fg: `#${string}` } {
  const configured = project?.projectIcon;
  if (configured?.value !== undefined && configured.value.length > 0) {
    const color = configured.color;
    return {
      glyph: configured.value,
      fg: color !== undefined && /^#[0-9a-fA-F]{6}$/.test(color)
        ? color as `#${string}`
        : getProjectIconGlyph(projectTitle).fg,
    };
  }
  return getProjectIconGlyph(projectTitle);
}

export function measureProjectIconWidth(
  graphics: boolean,
  projectTitle: string,
  project?: ProjectSummary | null,
): number {
  if (graphics) return 2;
  return Math.max(1, widthOf(projectIconGlyph(projectTitle, project).glyph));
}

export function measureProviderIconWidth(graphics: boolean, providerOrModel: string): number {
  if (graphics) return 2;
  return Math.max(1, widthOf(getProviderIconGlyph(resolveProviderIconKind(providerOrModel)).glyph));
}

function iconWidth(
  token: SidebarRowToken,
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
  graphics: boolean,
): number {
  if (token.id === "projectIcon") {
    return measureProjectIconWidth(graphics, context.projectTitle, context.project);
  }
  if (token.id === "agents") {
    const provider = providerFor(thread);
    return provider === null ? 0 : measureProviderIconWidth(graphics, provider);
  }
  return 0;
}

function tokenHasContent(
  token: SidebarRowToken,
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
): boolean {
  switch (token.id) {
    case "title":
      return thread.title.length > 0;
    case "projectIcon":
      return context.projectTitle.length > 0;
    case "projectName":
      return context.omitProjectName !== true && context.projectTitle.length > 0;
    case "environment":
      return context.environmentLabel != null && context.environmentLabel.length > 0;
    case "branch":
      return thread.branch != null && thread.branch.length > 0;
    case "terminals":
      return (thread.runningTerminalCount ?? 0) > 0;
    case "subagents":
      return (thread.runningSubagentCount ?? 0) > 0;
    case "pullRequest":
      return pullRequestText(thread) !== null;
    case "issues":
      return (thread.linkedIssueCount ?? 0) > 0;
    case "agents":
      return providerFor(thread) !== null;
    case "time":
      return timeText(thread, context).length > 0;
    case "spacer":
      return true;
  }
}

function tokenText(
  token: SidebarRowToken,
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
): string {
  switch (token.id) {
    case "title":
      return thread.title;
    case "projectName":
      return context.projectTitle;
    case "environment":
      return token.form === "compact" ? "▣" : `▣ ${context.environmentLabel ?? ""}`;
    case "branch": {
      const icons = uiIcons();
      const glyph = icons.style === "nerd" ? icons.branch : "⎇";
      return token.form === "compact" ? glyph : `${glyph} ${thread.branch ?? ""}`;
    }
    case "terminals": {
      const icons = uiIcons();
      const glyph = icons.style === "nerd" ? icons.terminal : "▸_";
      return `${glyph} ${thread.runningTerminalCount ?? 0}`;
    }
    case "subagents": {
      const icons = uiIcons();
      const glyph = icons.style === "nerd" ? icons.thread : "◈";
      return `${glyph} ${thread.runningSubagentCount ?? 0}`;
    }
    case "pullRequest":
      return pullRequestText(thread) ?? "";
    case "issues": {
      const icons = uiIcons();
      const glyph = icons.style === "nerd" ? icons.issue : "⊙";
      return `${glyph} ${thread.linkedIssueCount ?? 0}`;
    }
    case "time":
      return timeText(thread, context);
    case "projectIcon":
    case "agents":
    case "spacer":
      return "";
  }
}

function tokenWidth(
  token: SidebarRowToken,
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
  graphics = false,
): number {
  if (token.id === "projectIcon" || token.id === "agents") return iconWidth(token, thread, context, graphics);
  if (token.id === "spacer") return 0;
  return widthOf(tokenText(token, thread, context));
}

function titleLineOf(layout: SidebarRowLayout): SidebarRowVisibleLine {
  if (layout.top.some((token) => token.id === "title")) return "top";
  if (layout.bottom.some((token) => token.id === "title")) return "bottom";
  return "middle";
}

function titleWraps(layout: SidebarRowLayout): boolean {
  return (["top", "middle", "bottom"] as const).some((line) =>
    layout[line].some((token) => token.id === "title" && token.form === "wrap"),
  );
}

function fallbackRow0StatusLabel(
  thread: ThreadSummary,
  lines: Readonly<Record<SidebarRowVisibleLine, readonly SidebarRowToken[] | null>>,
  visibleLines: readonly SidebarRowVisibleLine[],
  context: SidebarThreadCardContext,
  maxWidth: number,
): string | null {
  const visibleTime = visibleLines.some((line) =>
    (lines[line] ?? []).some((token) => token.id === "time"),
  );
  if (visibleTime) return null;
  const status = statusPresentation(thread, context);
  if (status === null) return null;
  return truncate(`${status.glyph} ${status.label}`, Math.max(1, maxWidth));
}

function titleWidthFor(
  thread: ThreadSummary,
  layout: SidebarRowLayout,
  lines: Readonly<Record<SidebarRowVisibleLine, readonly SidebarRowToken[] | null>>,
  visibleLines: readonly SidebarRowVisibleLine[],
  width: number,
  context: SidebarThreadCardContext,
  graphics: boolean,
): number {
  const titleLine = titleLineOf(layout);
  const tokens = lines[titleLine] ?? [];
  const companions = tokens.filter((token) => token.id !== "title" && token.id !== "spacer");
  const companionReserve = companions.reduce(
    (total, token) => total + tokenWidth(token, thread, context, graphics) + 1,
    0,
  );
  const pinReserve = thread.pinned === true ? 2 : 0;
  let row0Reserve = 0;
  if (visibleLines[0] === titleLine) {
    const fallbackStatus = fallbackRow0StatusLabel(thread, lines, visibleLines, context, width - 4);
    row0Reserve = 4 + (fallbackStatus === null ? 0 : widthOf(fallbackStatus) + 1);
  }
  return Math.max(1, width - companionReserve - pinReserve - row0Reserve);
}

function titleLinesFor(
  thread: ThreadSummary,
  layout: SidebarRowLayout,
  width: number,
): readonly string[] {
  if (!titleWraps(layout)) return [thread.title];
  const wrapped = wrap(thread.title, width).filter((line) => line.length > 0);
  if (wrapped.length <= 1) return [wrapped[0] ?? thread.title];
  return [wrapped[0] ?? "", truncate(wrapped.slice(1).join(" "), width)];
}

export function planSidebarThreadCard(
  thread: ThreadSummary,
  layout: SidebarRowLayout,
  columns: number,
  context: SidebarThreadCardContext,
  graphics = false,
): SidebarThreadCardPlan {
  const width = sidebarCardContentColumns(columns);
  const titleLine = titleLineOf(layout);
  const lines = T3Features.ThreadRowLayout.resolveSidebarRowLines({
    lines: layout,
    titleLine,
    keepLines: layout.keepLines,
    hasContent: (token) => tokenHasContent(token, thread, context),
  });
  const visibleLines = (["top", "middle", "bottom"] as const).filter((line) => lines[line] !== null);
  const titleWidth = titleWidthFor(thread, layout, lines, visibleLines, width, context, graphics);
  const titleLines = titleLinesFor(thread, layout, titleWidth);
  return {
    rows: visibleLines.length + Math.max(0, titleLines.length - 1),
    layout,
    lines,
    titleLine,
    titleLines,
    titleWidth,
    visibleLines,
  };
}

function folderMultilineHasMetadata(
  thread: ThreadSummary,
  layout: SidebarRowLayout,
  context: SidebarThreadCardContext,
): boolean {
  return (["top", "middle", "bottom"] as const).some((line) =>
    layout[line].some((token) =>
      token.id !== "projectIcon" &&
      token.id !== "projectName" &&
      token.id !== "title" &&
      token.id !== "time" &&
      token.id !== "spacer" &&
      tokenHasContent(token, thread, context),
    ),
  );
}

export function sidebarThreadVariantRows(
  thread: ThreadSummary,
  variant: SidebarThreadRowVariant,
  layout: SidebarRowLayout,
  columns: number,
  context: SidebarThreadCardContext,
  graphics = false,
): number {
  if (variant === "card") {
    return Math.max(1, planSidebarThreadCard(thread, layout, columns, context, graphics).rows);
  }
  if (variant === "folder-multiline") {
    return folderMultilineHasMetadata(thread, layout, context) ? 2 : 1;
  }
  return 1;
}

export function sidebarThreadCardRows(
  thread: ThreadSummary,
  layout: SidebarRowLayout,
  columns: number,
  context: SidebarThreadCardContext,
  graphics = false,
): number {
  return sidebarThreadVariantRows(thread, "card", layout, columns, context, graphics);
}

type SegmentToken = SidebarRowToken | { readonly id: "pin"; readonly form?: undefined };

interface Segment {
  readonly token: SegmentToken;
  readonly value: string;
  readonly width: number;
  readonly truncatable: boolean;
}

function pinSegment(): Segment {
  const pin = uiIcons().pin;
  return { token: { id: "pin" }, value: pin, width: widthOf(pin), truncatable: false };
}

function insertPinSegment(segments: Segment[], thread: ThreadSummary): Segment[] {
  if (thread.pinned !== true) return segments;
  const pin = pinSegment();
  const projectIconIndex = segments.findIndex((segment) => segment.token.id === "projectIcon");
  if (projectIconIndex >= 0) {
    return [
      ...segments.slice(0, projectIconIndex + 1),
      pin,
      ...segments.slice(projectIconIndex + 1),
    ];
  }
  const titleIndex = segments.findIndex((segment) => segment.token.id === "title");
  if (titleIndex >= 0) {
    return [...segments.slice(0, titleIndex), pin, ...segments.slice(titleIndex)];
  }
  return [pin, ...segments];
}

function segmentsFor(
  tokens: readonly SidebarRowToken[],
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
  graphics = false,
  titleText?: string,
  includePin = false,
): Segment[] {
  const segments = tokens.flatMap((token) => {
    if (!tokenHasContent(token, thread, context)) return [];
    const value = token.id === "title" && titleText !== undefined ? titleText : tokenText(token, thread, context);
    return [
      {
        token,
        value,
        width: token.id === "title" && titleText !== undefined
          ? widthOf(titleText)
          : tokenWidth(token, thread, context, graphics),
        truncatable:
          token.id === "title" ||
          token.id === "projectName" ||
          ((token.id === "environment" || token.id === "branch") && token.form !== "compact"),
      },
    ];
  });
  return includePin ? insertPinSegment(segments, thread) : segments;
}

function fitSegments(segments: Segment[], columns: number): readonly Segment[] {
  if (segments.length === 0) return segments;
  const gaps = Math.max(0, segments.length - 1);
  let overflow = segments.reduce((total, segment) => total + segment.width, gaps) - columns;
  if (overflow <= 0) return segments;
  const sized = segments.map((segment) => ({ ...segment }));
  for (const minimum of [4, 1]) {
    for (const segment of sized) {
      if (overflow <= 0) break;
      if (!segment.truncatable || segment.width <= minimum) continue;
      const reduction = Math.min(segment.width - minimum, overflow);
      segment.width -= reduction;
      overflow -= reduction;
    }
    if (overflow <= 0) break;
  }
  if (overflow > 0) {
    for (const segment of [...sized].reverse()) {
      if (overflow <= 0) break;
      if (segment.token.id !== "time" || segment.width <= 1) continue;
      const reduction = Math.min(segment.width - 1, overflow);
      segment.width -= reduction;
      overflow -= reduction;
    }
  }
  return sized;
}

function surfaceFor(
  styles: T3Styles,
  selected: boolean,
  active: boolean,
  hovered: boolean,
): T3SurfacePalette | null {
  if (selected) return styles.surfaces.popoverSelected;
  if (active || hovered) return styles.surfaces.pill;
  return null;
}

function statusStyleOnSurface(surface: T3SurfacePalette, status: ThreadActivityStatus): number {
  switch (status) {
    case "working":
      return surface.accent;
    case "waiting_approval":
      return surface.warning;
    case "waiting_input":
      return surface.accent;
    case "error":
      return surface.danger;
    case "settled":
      return surface.success;
    case "idle":
    default:
      return surface.muted;
  }
}

function tokenStyle(
  segment: Segment,
  thread: ThreadSummary,
  styles: T3Styles,
  active: boolean,
  surface: T3SurfacePalette | null,
  context: SidebarThreadCardContext,
): number {
  if (surface !== null) {
    switch (segment.token.id) {
      case "title":
        if (active) return surface.bold;
        if (thread.status === "settled" || thread.archived === true) return surface.muted;
        return surface.text;
      case "time": {
        const status = statusPresentation(thread, context);
        return status === null ? surface.muted : statusStyleOnSurface(surface, status.style);
      }
      case "projectName":
      case "environment":
      case "branch":
      case "terminals":
      case "subagents":
      case "issues":
        return surface.muted;
      case "pin":
      case "pullRequest":
        return surface.accent;
      case "projectIcon":
      case "agents":
      case "spacer":
        return surface.text;
    }
  }
  switch (segment.token.id) {
    case "title":
      if (active) return styles.sidebarActive;
      if (thread.unseenCompletion === true) return styles.sidebarProject;
      if (thread.status === "settled" || thread.archived === true) return styles.muted;
      return styles.text;
    case "time": {
      const status = statusPresentation(thread, context);
      return status === null ? styles.muted : styles.status[status.style];
    }
    case "projectName":
    case "environment":
    case "branch":
    case "terminals":
    case "subagents":
    case "issues":
      return styles.muted;
    case "pin":
      return styles.accent;
    case "pullRequest":
      if (thread.pullRequestState === "merged") return styles.status.settled;
      if (thread.pullRequestState === "closed") return styles.muted;
      return styles.accent;
    case "projectIcon":
    case "agents":
    case "spacer":
      return styles.text;
  }
}

function drawSurfaceProjectIcon(
  frame: Frame,
  x: number,
  y: number,
  width: number,
  context: SidebarThreadCardContext,
  styles: T3Styles,
  surface: T3SurfacePalette | null,
): void {
  const project = context.project;
  drawProjectIcon(
    frame,
    { x, y, columns: Math.max(1, width), rows: 1 },
    context.projectTitle,
    {
      polarity: styles.polarity,
      preferPixelImage: frame.graphics === true,
      ...(project?.workspaceRoot === undefined ? {} : { workspaceRoot: project.workspaceRoot }),
      ...(project?.faviconPath === undefined ? {} : { faviconPath: project.faviconPath }),
      ...(project?.projectIcon === undefined ? {} : { projectIcon: project.projectIcon }),
      ...(project?.iconUrl === undefined ? {} : { iconUrl: project.iconUrl }),
      ...(surface === null ? {} : { surfaceBg: surface.bg }),
    },
  );
}

function drawSurfaceProviderIcon(
  frame: Frame,
  x: number,
  y: number,
  width: number,
  thread: ThreadSummary,
  provider: string,
  styles: T3Styles,
  surface: T3SurfacePalette | null,
): void {
  const identity: ProviderIconIdentity = {
    provider,
    driver: provider,
    instanceId: provider,
    ...(thread.modelLabel === undefined ? {} : { model: thread.modelLabel }),
  };
  drawProviderIcon(
    frame,
    { x, y, columns: Math.max(1, width), rows: 1 },
    identity,
    {
      polarity: styles.polarity,
      preferPixelImage: frame.graphics === true,
      ...(surface === null ? {} : { surfaceBg: surface.bg }),
    },
  );
}

function drawSegment(
  frame: Frame,
  x: number,
  y: number,
  segment: Segment,
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
  input: {
    readonly styles: T3Styles;
    readonly query: string;
    readonly active: boolean;
    readonly surface: T3SurfacePalette | null;
    readonly clip: Rect;
  },
): void {
  const style = tokenStyle(segment, thread, input.styles, input.active, input.surface, context);
  if (segment.token.id === "projectIcon") {
    drawSurfaceProjectIcon(frame, x, y, segment.width, context, input.styles, input.surface);
    return;
  }
  if (segment.token.id === "agents") {
    const provider = providerFor(thread);
    if (provider !== null) {
      drawSurfaceProviderIcon(frame, x, y, segment.width, thread, provider, input.styles, input.surface);
    }
    return;
  }
  if (segment.token.id === "spacer" || segment.width <= 0) return;
  const value = truncate(segment.value, segment.width);
  drawMatches(
    frame,
    x,
    y,
    value,
    input.query,
    style,
    input.clip,
    input.surface?.match ?? input.styles.sidebarMatch,
  );
}

function layoutTokenLine(
  x: number,
  columns: number,
  tokens: readonly SidebarRowToken[],
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
  graphics: boolean,
  titleText?: string,
  rightReserve = 0,
  includePin = false,
): {
  readonly availableColumns: number;
  readonly segments: readonly Segment[];
  readonly positions: readonly number[];
  readonly titleStartX: number;
} {
  const availableColumns = Math.max(1, columns - rightReserve);
  const segments = fitSegments(
    segmentsFor(tokens, thread, context, graphics, titleText, includePin),
    availableColumns,
  );
  if (segments.length === 0) {
    return { availableColumns, segments, positions: [], titleStartX: x };
  }
  const gaps = Math.max(0, segments.length - 1);
  const used = segments.reduce((total, segment) => total + segment.width, gaps);
  const free = Math.max(0, availableColumns - used);
  const spacerIndex = segments.findIndex((segment) => segment.token.id === "spacer");
  const titleIndex = segments.findIndex((segment) => segment.token.id === "title");
  const flexIndex = spacerIndex >= 0 ? spacerIndex : titleIndex;
  const positions: number[] = [];
  let cursor = x;
  segments.forEach((segment, index) => {
    positions.push(cursor);
    cursor += segment.width;
    if (index === flexIndex) cursor += free;
    if (index < segments.length - 1) cursor += 1;
  });
  return {
    availableColumns,
    segments,
    positions,
    titleStartX: titleIndex >= 0 ? (positions[titleIndex] ?? x) : x,
  };
}

function drawTokenLine(
  frame: Frame,
  x: number,
  y: number,
  columns: number,
  tokens: readonly SidebarRowToken[],
  thread: ThreadSummary,
  context: SidebarThreadCardContext,
  input: {
    readonly styles: T3Styles;
    readonly query: string;
    readonly active: boolean;
    readonly surface: T3SurfacePalette | null;
    readonly clip: Rect;
    readonly titleText?: string;
    readonly rightReserve?: number;
    readonly includePin?: boolean;
    readonly onTimeRect?: (rect: Rect) => void;
  },
): number {
  const laid = layoutTokenLine(
    x,
    columns,
    tokens,
    thread,
    context,
    frame.graphics === true,
    input.titleText,
    input.rightReserve ?? 0,
    input.includePin === true,
  );
  if (laid.segments.length === 0) return x;
  const lineClip: Rect = {
    x: Math.max(x, input.clip.x),
    y,
    columns: Math.max(0, Math.min(x + laid.availableColumns, input.clip.x + input.clip.columns) - Math.max(x, input.clip.x)),
    rows: y >= input.clip.y && y < input.clip.y + input.clip.rows ? 1 : 0,
  };
  const drawOrder = laid.segments
    .map((segment, index) => ({ segment, index }))
    .sort((left, right) =>
      (left.segment.token.id === "time" ? 1 : 0) - (right.segment.token.id === "time" ? 1 : 0) ||
      left.index - right.index,
    );
  for (const { segment, index } of drawOrder) {
    const segmentX = laid.positions[index] ?? x;
    if (segment.token.id === "time") input.onTimeRect?.({ x: segmentX, y, columns: segment.width, rows: 1 });
    drawSegment(frame, segmentX, y, segment, thread, context, { ...input, clip: lineClip });
  }
  return laid.titleStartX;
}

export interface DrawSidebarThreadCardInput {
  readonly thread: ThreadSummary;
  readonly layout: SidebarRowLayout;
  readonly context: SidebarThreadCardContext;
  readonly styles: T3Styles;
  readonly query: string;
  readonly active: boolean;
  readonly highlighted: boolean;
  readonly focusWithin: boolean;
  readonly clip?: Rect;
  readonly variant?: SidebarThreadRowVariant;
  readonly disableHover?: boolean;
  /** Reports where the status/time label was drawn (the host makes `Woke` clickable). */
  readonly onStatusRect?: (rect: Rect) => void;
}

function pointerInRect(frame: Frame, rect: Rect, rows: number, clip: Rect, disableHover = false): boolean {
  return Boolean(
    !disableHover &&
      !trapCovers(frame) &&
      frame.mouse &&
      frame.pointer.x >= rect.x &&
      frame.pointer.x < rect.x + rect.columns &&
      frame.pointer.y >= rect.y &&
      frame.pointer.y < rect.y + rows &&
      frame.pointer.x >= clip.x &&
      frame.pointer.x < clip.x + clip.columns &&
      frame.pointer.y >= clip.y &&
      frame.pointer.y < clip.y + clip.rows,
  );
}

function paintRowSurface(
  frame: Frame,
  rect: Rect,
  rows: number,
  clip: Rect,
  surface: T3SurfacePalette | null,
  styles: T3Styles,
  rail: boolean,
  activeOrSelected: boolean,
): void {
  for (let row = 0; row < rows; row += 1) {
    const y = rect.y + row;
    if (y < clip.y || y >= clip.y + clip.rows) continue;
    paint(frame, { x: rect.x, y, columns: rect.columns, rows: 1 }, surface?.base ?? styles.pane);
    if (rail) {
      text(
        frame,
        rect.x,
        y,
        activeOrSelected ? "▎" : " ",
        activeOrSelected ? (surface?.accent ?? styles.accent) : (surface?.base ?? styles.pane),
        clip,
      );
    }
  }
}

function rightStatusLabel(thread: ThreadSummary, context: SidebarThreadCardContext): string {
  return timeText(thread, context);
}

/** The hover buttons for a row: settle/snooze, un-settle, or wake. `Woke` rows keep their clickable label instead. */
export function sidebarThreadQuickActions(
  thread: ThreadSummary,
  available: SidebarQuickActionAvailability,
  nowMs = Date.now(),
): readonly SidebarQuickAction[] {
  if (thread.woke === true) return [];
  const icons = uiIcons();
  const wakeAt = validTimestampMs(thread.snoozedUntil);
  if (wakeAt !== null && wakeAt > nowMs) {
    return available.wake ? [{ id: "wake", label: "Wake thread", text: `[${icons.snooze}✕]` }] : [];
  }
  if (thread.status === "settled") {
    return available.settle ? [{ id: "unsettle", label: "Un-settle thread", text: "[↶]" }] : [];
  }
  return [
    ...(available.snooze ? [{ id: "snooze" as const, label: "Snooze…", text: `[${icons.snooze}]` }] : []),
    ...(available.settle ? [{ id: "settle" as const, label: "Settle thread", text: `[${icons.check}]` }] : []),
  ];
}

/** Where each quick action sits: right-aligned in the time slot, just left of the `[⋯]` trigger. */
export function sidebarThreadQuickActionRects(
  rect: Rect,
  thread: ThreadSummary,
  available: SidebarQuickActionAvailability,
  nowMs = Date.now(),
): readonly SidebarQuickActionRect[] {
  const actions = sidebarThreadQuickActions(thread, available, nowMs);
  const total = actions.reduce((sum, action) => sum + widthOf(action.text), 0);
  const startX = rect.x + rect.columns - 4 - total;
  if (actions.length === 0 || startX < rect.x + 6) return [];
  let x = startX;
  return actions.map((action) => {
    const actionRect = { x, y: rect.y, columns: widthOf(action.text), rows: 1 };
    x += actionRect.columns;
    return { id: action.id, rect: actionRect };
  });
}

function drawQuickActions(
  frame: Frame,
  rect: Rect,
  input: DrawSidebarThreadCardInput,
  visible: boolean,
  surface: T3SurfacePalette | null,
  clip: Rect,
): void {
  if (!visible || input.context.quickActions === undefined) return;
  if (rect.y < clip.y || rect.y >= clip.y + clip.rows) return;
  const rects = sidebarThreadQuickActionRects(rect, input.thread, input.context.quickActions, input.context.now);
  if (rects.length === 0) return;
  const actions = sidebarThreadQuickActions(input.thread, input.context.quickActions, input.context.now);
  const first = rects[0]!.rect.x;
  const last = rects[rects.length - 1]!.rect;
  // Overdraws the time label (and a one-column gap) so the buttons never reflow the title.
  paint(
    frame,
    { x: first - 1, y: rect.y, columns: last.x + last.columns - first + 1, rows: 1 },
    surface?.base ?? input.styles.pane,
  );
  rects.forEach((entry, index) => {
    const action = actions[index];
    if (action === undefined) return;
    const wake = action.id === "wake";
    text(
      frame,
      entry.rect.x,
      entry.rect.y,
      action.text,
      wake ? (surface?.warning ?? input.styles.status.waiting_approval) : (surface?.accent ?? input.styles.accent),
      clip,
    );
  });
}

function drawActionTrigger(
  frame: Frame,
  rect: Rect,
  y: number,
  visible: boolean,
  surface: T3SurfacePalette | null,
  styles: T3Styles,
  clip: Rect,
): void {
  if (!visible || y < clip.y || y >= clip.y + clip.rows) return;
  text(
    frame,
    rect.x + rect.columns - 3,
    y,
    "[⋯]",
    surface?.accent ?? styles.accent,
    clip,
  );
}

function drawSlimOrFolderRow(
  frame: Frame,
  rect: Rect,
  input: DrawSidebarThreadCardInput,
  variant: Exclude<SidebarThreadRowVariant, "card">,
): void {
  const clip = input.clip ?? frame.rect;
  const selected = input.highlighted && input.focusWithin;
  const hovered = pointerInRect(frame, rect, rect.rows, clip, input.disableHover);
  const surface = surfaceFor(input.styles, selected, input.active, hovered);
  paintRowSurface(frame, rect, rect.rows, clip, surface, input.styles, false, input.active || selected);
  const y = rect.y;
  const context = input.context;
  const thread = input.thread;
  if (y >= clip.y && y < clip.y + clip.rows) {
    const rightBase = rightStatusLabel(thread, context);
    const actionVisible = input.active || selected || hovered;
    const rightWidth = (rightBase ? widthOf(rightBase) + 1 : 0) + 3;
    const leftColumns = Math.max(1, rect.columns - rightWidth - 1);
    const tokens: Segment[] = [];
    const cursor = rect.x + (variant === "folder" || variant === "folder-multiline" ? 4 : 1);
    const rowWidth = Math.max(1, rect.x + leftColumns - cursor);
    const projectWidth = variant === "slim"
      ? measureProjectIconWidth(frame.graphics, context.projectTitle, context.project)
      : 0;
    if (variant === "slim" && context.projectTitle.length > 0) {
      tokens.push({
        token: { id: "projectIcon", form: null, key: "projectIcon" },
        value: "",
        width: projectWidth,
        truncatable: false,
      });
    }
    tokens.push({
      token: { id: "title", form: "truncate", key: "title" },
      value: thread.title,
      width: widthOf(thread.title),
      truncatable: true,
    });
    const withPin = insertPinSegment(tokens, thread);
    const compactTokens = [...withPin];
    if ((thread.runningTerminalCount ?? 0) > 0 && !input.layout.hidden.some((token) => token.id === "terminals")) {
      const icons = uiIcons();
      const termValue = `${icons.style === "nerd" ? icons.terminal : "▸_"} ${thread.runningTerminalCount ?? 0}`;
      compactTokens.push({
        token: { id: "terminals", form: null, key: "terminals" },
        value: termValue,
        width: widthOf(termValue),
        truncatable: false,
      });
    }
    if ((thread.linkedIssueCount ?? 0) > 0 && !input.layout.hidden.some((token) => token.id === "issues")) {
      const icons = uiIcons();
      const issueValue = `${icons.style === "nerd" ? icons.issue : "⊙"} ${thread.linkedIssueCount ?? 0}`;
      compactTokens.push({
        token: { id: "issues", form: null, key: "issues" },
        value: issueValue,
        width: widthOf(issueValue),
        truncatable: false,
      });
    }
    const fitted = fitSegments(compactTokens, rowWidth);
    const positions: number[] = [];
    let at = cursor;
    for (const [index, segment] of fitted.entries()) {
      positions.push(at);
      at += segment.width + (index < fitted.length - 1 ? 1 : 0);
    }
    fitted.forEach((segment, index) => {
      drawSegment(frame, positions[index] ?? cursor, y, segment, thread, context, {
        styles: input.styles,
        query: input.query,
        active: input.active,
        surface,
        clip,
      });
    });

    const triggerX = rect.x + rect.columns - 3;
    const statusX = Math.max(cursor, triggerX - (rightBase ? widthOf(rightBase) + 1 : 0));
    if (rightBase) {
      const synthetic: Segment = {
        token: { id: "time", form: null, key: "time" },
        value: rightBase,
        width: widthOf(rightBase),
        truncatable: false,
      };
      input.onStatusRect?.({ x: statusX, y, columns: Math.min(widthOf(rightBase), Math.max(0, triggerX - statusX - 1)), rows: 1 });
      drawMatches(
        frame,
        statusX,
        y,
        truncate(rightBase, Math.max(0, triggerX - statusX - 1)),
        input.query,
        tokenStyle(synthetic, thread, input.styles, input.active, surface, context),
        clip,
        surface?.match ?? input.styles.sidebarMatch,
      );
    }
    drawActionTrigger(frame, rect, y, actionVisible, surface, input.styles, clip);
    drawQuickActions(frame, rect, input, hovered || selected, surface, clip);
  }

  if (variant !== "folder-multiline" || rect.rows < 2) return;
  const metaY = rect.y + 1;
  if (metaY < clip.y || metaY >= clip.y + clip.rows) return;
  const metadataTokens = (["top", "middle", "bottom"] as const).flatMap((line) =>
    input.layout[line].filter((token) =>
      token.id !== "projectIcon" &&
      token.id !== "projectName" &&
      token.id !== "title" &&
      token.id !== "time"
    ),
  );
  drawTokenLine(frame, rect.x + 4, metaY, Math.max(1, rect.columns - 8), metadataTokens, thread, context, {
    styles: input.styles,
    query: input.query,
    active: input.active,
    surface,
    clip,
  });
}

export function drawSidebarThreadRow(
  frame: Frame,
  rect: Rect,
  input: DrawSidebarThreadCardInput & { readonly variant: SidebarThreadRowVariant },
): void {
  if (input.variant !== "card") {
    drawSlimOrFolderRow(frame, rect, input, input.variant);
    return;
  }
  drawSidebarThreadCard(frame, rect, input);
}

export function drawSidebarThreadCard(
  frame: Frame,
  rect: Rect,
  input: DrawSidebarThreadCardInput,
): void {
  const variant = input.variant ?? "card";
  if (variant !== "card") {
    drawSlimOrFolderRow(frame, rect, input, variant);
    return;
  }
  const clip = input.clip ?? frame.rect;
  const plan = planSidebarThreadCard(input.thread, input.layout, rect.columns, input.context, frame.graphics);
  const selected = input.highlighted && input.focusWithin;
  const hovered = pointerInRect(frame, rect, plan.rows, clip, input.disableHover);
  const surface = surfaceFor(input.styles, selected, input.active, hovered);
  paintRowSurface(frame, rect, plan.rows, clip, surface, input.styles, true, input.active || selected);

  const left = rect.columns >= 24 ? 2 : 1;
  const contentX = rect.x + left;
  const contentColumns = sidebarCardContentColumns(rect.columns);
  const showActionTrigger = input.active || selected || hovered;
  const actionReserve = showActionTrigger ? 4 : 0;
  const fallbackStatusLabel = fallbackRow0StatusLabel(
    input.thread,
    plan.lines,
    plan.visibleLines,
    input.context,
    contentColumns - (showActionTrigger ? 4 : 1),
  );
  const statusWidth = fallbackStatusLabel === null ? 0 : widthOf(fallbackStatusLabel);
  const row0Reserve = fallbackStatusLabel === null
    ? actionReserve
    : statusWidth + (showActionTrigger ? 4 : 1);
  if (fallbackStatusLabel !== null && rect.y >= clip.y && rect.y < clip.y + clip.rows) {
    const statusSegment: Segment = {
      token: { id: "time", form: null, key: "time" },
      value: fallbackStatusLabel,
      width: statusWidth,
      truncatable: false,
    };
    const statusX = showActionTrigger
      ? rect.x + rect.columns - 4 - statusWidth
      : contentX + contentColumns - statusWidth;
    input.onStatusRect?.({ x: statusX, y: rect.y, columns: statusWidth, rows: 1 });
    text(
      frame,
      statusX,
      rect.y,
      fallbackStatusLabel,
      tokenStyle(statusSegment, input.thread, input.styles, input.active, surface, input.context),
      clip,
    );
  }
  let row = 0;
  for (const line of plan.visibleLines) {
    const tokens = plan.lines[line] ?? [];
    const y = rect.y + row;
    const isTitleLine = line === plan.titleLine;
    const titleText = isTitleLine ? (plan.titleLines[0] ?? input.thread.title) : undefined;
    const lineReserve = row === 0 ? row0Reserve : 0;
    const includePin = row === 0;
    let titleStartX = contentX;
    if (y >= clip.y && y < clip.y + clip.rows) {
      titleStartX = drawTokenLine(
        frame,
        contentX,
        y,
        contentColumns,
        tokens,
        input.thread,
        input.context,
        {
          styles: input.styles,
          query: input.query,
          active: input.active,
          surface,
          clip,
          includePin,
          ...(input.onStatusRect === undefined ? {} : { onTimeRect: input.onStatusRect }),
          ...(titleText === undefined ? {} : { titleText }),
          ...(lineReserve > 0 ? { rightReserve: lineReserve } : {}),
        },
      );
    } else if (isTitleLine && plan.titleLines.length > 1) {
      titleStartX = layoutTokenLine(
        contentX,
        contentColumns,
        tokens,
        input.thread,
        input.context,
        frame.graphics === true,
        titleText,
        lineReserve,
        includePin,
      ).titleStartX;
    }
    row += 1;
    if (isTitleLine && plan.titleLines.length > 1) {
      const wrappedY = rect.y + row;
      if (wrappedY >= clip.y && wrappedY < clip.y + clip.rows) {
        const titleSegment: Segment = {
          token: { id: "title", form: "wrap", key: "title" },
          value: plan.titleLines[1] ?? "",
          width: widthOf(plan.titleLines[1] ?? ""),
          truncatable: true,
        };
        const wrappedWidth = Math.max(1, contentX + contentColumns - titleStartX);
        drawMatches(
          frame,
          titleStartX,
          wrappedY,
          truncate(plan.titleLines[1] ?? "", wrappedWidth),
          input.query,
          tokenStyle(titleSegment, input.thread, input.styles, input.active, surface, input.context),
          clip,
          surface?.match ?? input.styles.sidebarMatch,
        );
      }
      row += 1;
    }
  }
  drawActionTrigger(frame, rect, rect.y, showActionTrigger, surface, input.styles, clip);
  drawQuickActions(frame, rect, input, hovered || selected, surface, clip);
}

/** The row, counted from the first drawn row, that shows the thread's title (the inline rename editor goes there). */
export function sidebarThreadTitleRowOffset(
  thread: ThreadSummary,
  layout: SidebarRowLayout,
  columns: number,
  context: SidebarThreadCardContext,
  variant: SidebarThreadRowVariant,
  graphics = false,
): number {
  if (variant !== "card") return 0;
  const plan = planSidebarThreadCard(thread, layout, columns, context, graphics);
  return Math.max(0, plan.visibleLines.indexOf(plan.titleLine));
}
