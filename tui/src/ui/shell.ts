import {
  definePrimitive,
  type Frame,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";

import {
  EnvironmentMenu,
  environmentMenuRect,
  type EnvironmentMenuApi,
} from "./environmentMenu.ts";
import { connectionKind, type T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

export interface TopBarActionRects {
  readonly sidebar: Rect;
  readonly environment: Rect;
  readonly terminal: Rect | null;
  readonly panel: Rect;
  readonly settings: Rect;
}

export interface TopBarLayout {
  readonly brand: string;
  readonly environmentLabel: string;
  readonly center: string;
  readonly centerX: number;
  readonly centerColumns: number;
  readonly actions: TopBarActionRects;
}

function fitWidth(columns: number): number {
  return Math.max(0, columns);
}

function placeLeft(x: number, label: string, y: number): Rect {
  return { x, y, columns: widthOf(label), rows: 1 };
}

export function layoutTopBar(
  rect: Rect,
  state: TuiAppState,
  options: { readonly terminalAvailable?: boolean } = {},
): TopBarLayout {
  const rightEdge = rect.x + rect.columns;
  const terminalAvailable = options.terminalAvailable !== false && rect.columns >= 48;
  const settingsLabel = "[⚙]";
  const panelLabel = state.diffDrawerVisible ? "[Panel ▾]" : "[Panel ▸]";
  const terminalLabel = "[Term]";
  let actionX = rightEdge - 1;
  const settings = { x: actionX - widthOf(settingsLabel) + 1, y: rect.y, columns: widthOf(settingsLabel), rows: 1 };
  actionX -= widthOf(settingsLabel) + 1;
  const panel = { x: actionX - widthOf(panelLabel) + 1, y: rect.y, columns: widthOf(panelLabel), rows: 1 };
  actionX -= widthOf(panelLabel) + 1;
  const terminal = terminalAvailable
    ? { x: actionX - widthOf(terminalLabel) + 1, y: rect.y, columns: widthOf(terminalLabel), rows: 1 }
    : null;
  if (terminal !== null) actionX -= widthOf(terminalLabel) + 1;

  let x = rect.x + 1;
  const sidebarLabel = "[☰]";
  const sidebar = placeLeft(x, sidebarLabel, rect.y);
  x += widthOf(sidebarLabel) + 1;
  const brand = rect.columns >= 44 ? "◆ t3.tui" : rect.columns >= 24 ? "◆ t3" : "◆";
  x += widthOf(brand) + 1;
  const environmentName = state.connection.environmentName ?? state.connection.serverOrigin ?? "local";
  const availableEnv = Math.max(4, Math.min(28, actionX - x - 2));
  const fullLabel = `[Env: ${environmentName} ▾]`;
  const compactLabel = `[${environmentName} ▾]`;
  const environmentLabel =
    rect.columns < 34
      ? truncate(compactLabel, availableEnv)
      : widthOf(fullLabel) <= availableEnv
        ? fullLabel
        : truncate(compactLabel, availableEnv);
  const environment = placeLeft(x, environmentLabel, rect.y);
  x += widthOf(environmentLabel) + 2;

  const project = state.projects.find((candidate) => candidate.id === state.activeProjectId);
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  const subject = [project?.title, thread?.title].filter(Boolean).join(" / ");
  const center = [state.connection.phase, subject || "T3 Code"].filter(Boolean).join(" · ");
  const centerX = x;
  const centerColumns = Math.max(0, actionX - centerX - 1);
  return {
    brand,
    environmentLabel,
    center,
    centerX,
    centerColumns: fitWidth(centerColumns),
    actions: { sidebar, environment, terminal, panel, settings },
  };
}

interface TopBarButtonProps extends RootProps {
  readonly labelText: string;
  readonly active?: boolean;
  readonly styles: T3Styles;
  onPress(rect: Rect): void;
}

const TopBarButton = definePrimitive({
  name: "t3-topbar-button",
  state: (_context: PrimitiveContext<TopBarButtonProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Button = slot("button", {
      focusable: false,
      press: (button) => button.props.onPress(button.rect),
      draw: (button) => {
        const style = button.props.active === true
          ? button.props.styles.sidebarActive
          : button.focused
            ? button.props.styles.selected
            : button.props.styles.accent;
        text(button.frame, button.rect.x, button.rect.y, button.props.labelText, style, button.rect);
      },
    });
    return { Root, Button };
  },
});

export interface RenderTopBarOptions {
  readonly activeEnvironmentId?: string | null;
  readonly terminalAvailable?: boolean;
  readonly menuId?: string;
  onSelectEnvironment?(environmentId: string): void;
}

export function renderTopBar(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: RenderTopBarOptions = {},
): void {
  if (rect.rows <= 0 || rect.columns <= 0) return;
  paint(frame, rect, styles.header);
  const fallbackEnvironments = state.environments ?? [
    {
      environmentId: state.connection.environmentName ?? "local",
      ...(state.connection.environmentName === undefined ? {} : { label: state.connection.environmentName }),
      phase: state.connection.phase,
      ...(state.serverConfig === undefined ? {} : { serverConfig: state.serverConfig }),
    },
  ];
  const activeEnvironmentId =
    options.activeEnvironmentId ??
    fallbackEnvironments.find((environment) => environment.label === state.connection.environmentName)?.environmentId ??
    fallbackEnvironments[0]?.environmentId ??
    null;
  let menuApi: EnvironmentMenuApi | null = null;

  EnvironmentMenu.Root(
    frame,
    {
      id: options.menuId ?? "t3-environment-menu",
      label: "Environment switcher",
      environments: fallbackEnvironments,
      threads: state.threads,
      activeEnvironmentId,
      styles,
      onSelectEnvironment: (environmentId) => options.onSelectEnvironment?.(environmentId),
      onSelectThread: (threadId) => actions.selectThread(threadId),
      onOpenConnect: () => actions.setModal({ kind: "connect" }),
    },
    (menu) => {
      menuApi = menu.api;
      const layout = layoutTopBar(rect, state, {
        terminalAvailable: options.terminalAvailable ?? (actions.toggleTerminalDrawer !== undefined && rect.columns >= 48),
      });
      const brandX = layout.actions.sidebar.x + layout.actions.sidebar.columns + 1;
      text(frame, brandX, rect.y, layout.brand, styles.headerAccent, rect);
      const dotX = layout.actions.environment.x + layout.actions.environment.columns + 1;
      text(frame, dotX, rect.y, "●", styles.connection[connectionKind(state.connection.phase)], rect);
      if (layout.centerColumns > 0) {
        text(frame, layout.centerX, rect.y, truncate(layout.center, layout.centerColumns), styles.headerMuted, rect);
      }

      const button = (
        key: string,
        label: string,
        actionRect: Rect | null,
        onPress: (buttonRect: Rect) => void,
        active = false,
      ) => {
        if (actionRect === null || actionRect.columns <= 0) return;
        TopBarButton.Root(
          frame,
          {
            id: `t3-topbar-${key}`,
            label,
            labelText: label,
            active,
            styles,
            onPress,
          },
          (root) => TopBarButton.Button(root, actionRect, null, { value: key, label }),
        );
      };
      button("sidebar", "[☰]", layout.actions.sidebar, () => actions.toggleSidebar());
      button(
        "environment",
        layout.environmentLabel,
        layout.actions.environment,
        (anchor) => menuApi?.open(anchor, frame),
      );
      button("terminal", "[Term]", layout.actions.terminal, () => actions.toggleTerminalDrawer?.(), state.terminalDrawerVisible === true);
      button(
        "panel",
        state.diffDrawerVisible ? "[Panel ▾]" : "[Panel ▸]",
        layout.actions.panel,
        () => actions.toggleDiffDrawer(),
        state.diffDrawerVisible,
      );
      button("settings", "[⚙]", layout.actions.settings, () => actions.setModal({ kind: "settings" }));

      if (menu.api.isOpen()) {
        EnvironmentMenu.Content(menu, environmentMenuRect(frame.rect, menu.api.anchor(), menu.api.items().length));
      }
    },
  );
}
