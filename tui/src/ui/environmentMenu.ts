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
} from "tui";

import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import { connectionKind } from "./theme.ts";
import type { ConnectionPhase, ThreadSummary, TuiEnvironmentSummary } from "./types.ts";


function pointInside(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

function renderMenuBackdrop(
  frame: Frame,
  rect: Rect,
  id: string,
  close: () => void,
  forwardKey?: (key: Key) => boolean,
): void {
  renderOverlayBackdrop(frame, id, () => {
    if (!pointInside(frame, rect)) close();
  }, {
    label: "Dismiss menu",
    onKey: (key) => {
      if (forwardKey?.(key) === true) return true;
      if (key.name !== "escape" || !key.alone) return false;
      close();
      return true;
    },
  });
}

export function environmentPhaseGlyph(phase: ConnectionPhase): string {
  if (phase === "connected") return "●";
  if (phase === "connecting" || phase === "authenticating" || phase === "reconnecting" || phase === "discovering") return "◐";
  if (phase === "error") return "✗";
  return "○";
}

export function environmentHostLabel(environment: TuiEnvironmentSummary): string {
  const config = environment.serverConfig;
  if (config == null) return "not configured";
  return config.hostname ?? config.directEndpoints?.[0]?.httpBaseUrl ?? config.cwd;
}

export type EnvironmentMenuItem =
  | { readonly kind: "environment"; readonly id: `env:${string}`; readonly environment: TuiEnvironmentSummary }
  | { readonly kind: "agent"; readonly id: `agent:${string}`; readonly environment: TuiEnvironmentSummary; readonly thread: ThreadSummary }
  | { readonly kind: "connect"; readonly id: "connect" };

export interface EnvironmentMenuApi {
  open(anchor: Rect, frame?: Frame): void;
  close(frame?: Frame): void;
  isOpen(): boolean;
  anchor(): Rect | null;
  items(): readonly EnvironmentMenuItem[];
  current(): string;
  move(key: Key): boolean;
  execute(id: string, frame?: Frame): boolean;
}

interface EnvironmentMenuState {
  open: boolean;
  anchor: Rect | null;
  highlighted: string;
  scrollOffset: number;
}

export interface EnvironmentMenuProps extends RootProps {
  readonly environments: readonly TuiEnvironmentSummary[];
  readonly threads?: readonly ThreadSummary[];
  readonly activeEnvironmentId?: string | null;
  readonly styles: T3Styles;
  readonly returnFocusId?: string;
  onSelectEnvironment?(environmentId: string): void;
  onSelectThread?(threadId: string): void;
  onOpenConnect?(): void;
}

export const EnvironmentMenu = definePrimitive({
  name: "t3-environment-menu",
  state: (_context: PrimitiveContext<EnvironmentMenuProps>): EnvironmentMenuState => ({
    open: false,
    anchor: null,
    highlighted: "",
    scrollOffset: 0,
  }),
  api: (context, state): EnvironmentMenuApi => {
    const items = (): readonly EnvironmentMenuItem[] => {
      const environments = context.props().environments;
      const environmentRows = environments.map((environment) => ({
        kind: "environment" as const,
        id: `env:${environment.environmentId}` as const,
        environment,
      }));
      const agentRows = environments.flatMap((environment) =>
        (context.props().threads ?? [])
          .filter((thread) =>
            thread.environmentId === environment.environmentId &&
            (thread.status === "working" || thread.status === "waiting_approval" || thread.status === "waiting_input"))
          .slice(0, 4)
          .map((thread) => ({
            kind: "agent" as const,
            id: `agent:${thread.id}` as const,
            environment,
            thread,
          })),
      );
      return [
        ...environmentRows,
        ...agentRows,
        { kind: "connect", id: "connect" },
      ];
    };
    const current = () => {
      const all = items();
      if (all.some((item) => item.id === state.highlighted)) return state.highlighted;
      const active = context.props().activeEnvironmentId;
      return all.find((item) => item.kind === "environment" && item.environment.environmentId === active)?.id ?? all[0]?.id ?? "";
    };
    const finish = (frame?: Frame) => {
      state.open = false;
      state.anchor = null;
      state.highlighted = "";
      state.scrollOffset = 0;
      const returnFocusId = context.props().returnFocusId;
      if (frame && returnFocusId !== undefined) frame.focused = returnFocusId;
      context.redraw();
    };
    return {
      open(anchor, frame) {
        state.open = true;
        state.anchor = { ...anchor };
        state.highlighted = current();
        state.scrollOffset = 0;
        if (frame) frame.focused = `${context.id}/content`;
        context.redraw();
      },
      close: finish,
      isOpen: () => state.open,
      anchor: () => (state.anchor === null ? null : { ...state.anchor }),
      items,
      current,
      move(key) {
        const all = items();
        if (all.length === 0 || key.ctrl || key.alt) return false;
        const at = Math.max(0, all.findIndex((item) => item.id === current()));
        let index = -1;
        if (key.name === "up") index = at <= 0 ? all.length - 1 : at - 1;
        else if (key.name === "down") index = at >= all.length - 1 ? 0 : at + 1;
        else if (key.name === "home") index = 0;
        else if (key.name === "end") index = all.length - 1;
        else return false;
        state.highlighted = all[index]?.id ?? "";
        context.redraw();
        return true;
      },
      execute(id, frame) {
        const item = items().find((candidate) => candidate.id === id);
        if (!item) return false;
        if (item.kind === "connect") context.props().onOpenConnect?.();
        else if (item.kind === "agent") context.props().onSelectThread?.(item.thread.id);
        else context.props().onSelectEnvironment?.(item.environment.environmentId);
        finish(frame);
        return true;
      },
    };
  },
  slots: (slot, Root) => {
    const Item = slot("item", {
      press: (item) => {
        item.api.execute(item.value, item.frame);
      },
      draw: (item) => {
        const menuItem = item.api.items().find((candidate) => candidate.id === item.value);
        if (!menuItem) return;
        const highlighted = item.api.current() === item.value;
        const styles = item.props.styles;
        if (highlighted) paint(item.frame, item.rect, styles.popoverSelected);
        const rowStyle = highlighted ? styles.popoverSelected : styles.surfaces.popover.text;
        if (menuItem.kind === "connect") {
          text(item.frame, item.rect.x + 1, item.rect.y, truncate("+ Connect environment…", item.rect.columns - 2), highlighted ? rowStyle : styles.surfaces.popover.accent, item.rect);
          return;
        }
        if (menuItem.kind === "agent") {
          const status = menuItem.thread.status === "working" ? "●" : menuItem.thread.status === "waiting_approval" ? "!" : "?";
          const statusStyle = menuItem.thread.status === "waiting_approval"
            ? styles.surfaces.popover.warning
            : styles.surfaces.popover.accent;
          text(item.frame, item.rect.x + 5, item.rect.y, status, highlighted ? rowStyle : statusStyle, item.rect);
          text(
            item.frame,
            item.rect.x + 7,
            item.rect.y,
            truncate(menuItem.thread.title, Math.max(0, item.rect.columns - 9)),
            rowStyle,
            item.rect,
          );
          return;
        }
        const environment = menuItem.environment;
        const active = environment.environmentId === item.props.activeEnvironmentId;
        const label = environment.label ?? environment.environmentId;
        const host = environmentHostLabel(environment);
        const check = active ? "✓ " : "  ";
        const glyph = environmentPhaseGlyph(environment.phase);
        const phaseKind = connectionKind(environment.phase);
        const popover = styles.surfaces.popover;
        const phaseStyle = phaseKind === "connected"
          ? popover.success
          : phaseKind === "pending"
            ? popover.warning
            : phaseKind === "error"
              ? popover.danger
              : popover.muted;
        text(item.frame, item.rect.x + 1, item.rect.y, check, rowStyle, item.rect);
        text(item.frame, item.rect.x + 3, item.rect.y, glyph, highlighted ? rowStyle : phaseStyle, item.rect);
        const right = ` ${host}`;
        const labelWidth = Math.max(0, item.rect.columns - 6 - widthOf(right));
        text(item.frame, item.rect.x + 5, item.rect.y, truncate(label, labelWidth), rowStyle, item.rect);
        const hostX = item.rect.x + item.rect.columns - widthOf(right) - 1;
        if (hostX > item.rect.x + 5) text(item.frame, hostX, item.rect.y, right, highlighted ? rowStyle : styles.surfaces.popover.muted, item.rect);
      },
    });
    const ContentSlot = slot("content", {
      focusable: true,
      trap: true,
      mouse: (key, content) => {
        const action = key.mouse?.action;
        if (action !== "scroll-up" && action !== "scroll-down") return false;
        const rows = content.api.items();
        if (rows.length === 0) return false;
        const at = Math.max(0, rows.findIndex((item) => item.id === content.api.current()));
        const delta = action === "scroll-up" ? -1 : 1;
        const next = Math.max(0, Math.min(rows.length - 1, at + delta));
        content.state.highlighted = rows[next]?.id ?? "";
        content.frame.redraw();
        return true;
      },
      keys: (key, content) => {
        if (key.name === "escape" && key.alone) {
          content.api.close(content.frame);
          return true;
        }
        if (content.api.move(key)) return true;
        if (key.name === "enter" && key.alone) return content.api.execute(content.api.current(), content.frame);
        return false;
      },
      draw: (content) => {
        const styles = content.props.styles;
        paint(content.frame, content.rect, styles.popoverSurface);
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: styles.surfaces.popover.border,
          title: "Environments",
          titleStyle: styles.surfaces.popover.bold,
        });
        const rows = content.api.items();
        const highlightedIndex = Math.max(0, rows.findIndex((item) => item.id === content.api.current()));
        const offset = scrollIntoView(content.state.scrollOffset, highlightedIndex, body.rows, rows.length);
        content.state.scrollOffset = offset;
        for (let row = 0; row < body.rows && offset + row < rows.length; row += 1) {
          const item = rows[offset + row];
          if (!item) continue;
          Item(content, { x: body.x, y: body.y + row, columns: body.columns, rows: 1 }, null, {
            value: item.id,
            label: item.kind === "connect" ? "Connect environment" : item.kind === "agent" ? item.thread.title : (item.environment.label ?? item.environment.environmentId),
          });
        }
        if (rows.length > body.rows && body.columns > 2) {
          const trackRows = Math.max(1, body.rows);
          const thumbRows = Math.max(1, Math.floor((body.rows / rows.length) * trackRows));
          const maxOffset = Math.max(1, rows.length - body.rows);
          const thumbY = body.y + Math.min(trackRows - thumbRows, Math.floor((offset / maxOffset) * (trackRows - thumbRows)));
          for (let row = 0; row < trackRows; row += 1) {
            text(content.frame, body.x + body.columns - 1, body.y + row, row >= thumbY - body.y && row < thumbY - body.y + thumbRows ? "█" : "░", styles.surfaces.popover.subtle, body);
          }
        }
        renderOverlayCloseButton(
          content.frame,
          { x: content.rect.x + Math.max(0, content.rect.columns - 4), y: content.rect.y, columns: Math.min(3, content.rect.columns), rows: 1 },
          "t3-environment-menu-close",
          () => content.api.close(content.frame),
          { style: styles.surfaces.popover.muted, label: "Close environments menu" },
        );
      },
    });
    // The backdrop must be registered before the content so the content (and its wheel handling) sits on top.
    const Content = (...args: Parameters<typeof ContentSlot>): ReturnType<typeof ContentSlot> => {
      const [menu, rect] = args;
      renderMenuBackdrop(
        menu.frame,
        rect,
        "t3-environment-menu-backdrop",
        () => menu.api.close(menu.frame),
        (key) => {
          if (menu.api.move(key)) return true;
          if (key.name === "enter" && key.alone) return menu.api.execute(menu.api.current(), menu.frame);
          return false;
        },
      );
      return ContentSlot(...args);
    };
    return { Root, Content, Item };
  },
});

export function environmentMenuRect(boundary: Rect, anchor: Rect | null, itemCount: number): Rect {
  const columns = Math.max(30, Math.min(58, boundary.columns - 4));
  const rows = Math.min(Math.max(4, itemCount + 2), Math.max(4, boundary.rows - 2));
  const preferredX = anchor === null ? boundary.x + 1 : anchor.x;
  const x = Math.max(boundary.x, Math.min(preferredX, boundary.x + boundary.columns - columns));
  const bottom = boundary.y + boundary.rows;
  let y = anchor === null ? boundary.y + 1 : anchor.y + 1;
  if (y + rows > bottom) y = Math.max(boundary.y, (anchor?.y ?? bottom) - rows);
  return { x, y, columns, rows };
}
