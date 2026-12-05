import { Listbox, text, type Frame, type Rect } from "tui";
import type { ClientSettings } from "../../t3-bridge/index.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import { clientSettingsOf, cycleValue, onOff, updateClientSettings } from "./shared.ts";

const TOOL_CALL_VISIBILITIES: readonly ClientSettings["toolCallVisibility"][] = [
  "showAll",
  "hideSuccessful",
  "hideAll",
  "zen",
];
const TIMESTAMP_FORMATS: readonly ClientSettings["timestampFormat"][] = [
  "locale",
  "12-hour",
  "24-hour",
];
const SEND_SHORTCUTS: readonly ClientSettings["sendShortcut"][] = [
  "enter",
  "mod-enter-multiline",
  "mod-enter",
];
const THEME_POLARITIES = ["system", "light", "dark"] as const;

type ThemePolarity = (typeof THEME_POLARITIES)[number];

function patchBooleanSetting(
  actions: TuiAppActions,
  key: keyof ClientSettings,
  current: boolean,
): void {
  updateClientSettings(actions, { [key]: !current });
}

function themePolarityOf(state: TuiAppState): ThemePolarity {
  const configured = (state.clientSettings as unknown as Record<string, unknown> | null)?.theme;
  return configured === "light" || configured === "dark" || configured === "system" ? configured : "system";
}

export function renderSettingsDisplay(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const sidebarWidth =
    state.sidebarWidth ?? Math.max(24, Math.min(32, Math.floor(frame.rect.columns * 0.24)));
  const terminalVisible = state.terminalDrawerVisible === true;
  const clientSettings = clientSettingsOf(state);
  const themePolarity = themePolarityOf(state);
  text(frame, rect.x, rect.y, `Theme: ${themePolarity} · palette ${state.settings.themeName}`, styles.text, rect);
  text(
    frame,
    rect.x,
    rect.y + 1,
    `Diff layout: ${state.settings.diffLayout} · Sidebar width: ${sidebarWidth} · Terminal drawer: ${terminalVisible ? "shown" : "hidden"}`,
    styles.text,
    rect,
  );

  const applyDiffLayout = (layout: "unified" | "split") => {
    actions.updateDiffLayout(layout);
    updateClientSettings(actions, { diffLayout: layout === "split" ? "split" : "stacked" });
  };

  const rows: Array<{ readonly value: string; readonly label: string; run(): void }> = [
    {
      value: "theme-polarity",
      label: `Theme Polarity: ${themePolarity}`,
      run: () => updateClientSettings(actions, { theme: cycleValue(THEME_POLARITIES, themePolarity) }),
    },
    {
      value: "unified",
      label: "Unified diff",
      run: () => applyDiffLayout("unified"),
    },
    {
      value: "split",
      label: "Split diff",
      run: () => applyDiffLayout("split"),
    },
    {
      value: "sidebar-width-down",
      label: `- Sidebar width (now ${sidebarWidth})`,
      run: () => actions.resizeSidebar?.(sidebarWidth - 3),
    },
    {
      value: "sidebar-width-up",
      label: `+ Sidebar width (now ${sidebarWidth})`,
      run: () => actions.resizeSidebar?.(sidebarWidth + 3),
    },
    {
      value: "terminal-drawer",
      label: `${terminalVisible ? "Hide" : "Show"} terminal drawer`,
      run: () => actions.toggleTerminalDrawer?.(),
    },
    {
      value: "sidebar-mode",
      label: `Sidebar Mode: ${clientSettings.boringSidebarEnabled ? "Projects (Boring)" : "Inbox"}`,
      run: () =>
        updateClientSettings(actions, {
          boringSidebarEnabled: !clientSettings.boringSidebarEnabled,
        }),
    },
    {
      value: "working-shelf",
      label: `Working Shelf: ${onOff(clientSettings.sidebarWorkingShelfEnabled)}`,
      run: () =>
        patchBooleanSetting(actions, "sidebarWorkingShelfEnabled", clientSettings.sidebarWorkingShelfEnabled),
    },
    {
      value: "diff-ignore-whitespace",
      label: `Diff Ignore Whitespace: ${onOff(clientSettings.diffIgnoreWhitespace)}`,
      run: () =>
        patchBooleanSetting(actions, "diffIgnoreWhitespace", clientSettings.diffIgnoreWhitespace),
    },
    {
      value: "tool-call-visibility",
      label: `Tool Call Visibility: ${clientSettings.toolCallVisibility}`,
      run: () =>
        updateClientSettings(actions, {
          toolCallVisibility: cycleValue(TOOL_CALL_VISIBILITIES, clientSettings.toolCallVisibility),
        }),
    },
    {
      value: "timestamp-format",
      label: `Timestamp Format: ${clientSettings.timestampFormat}`,
      run: () =>
        updateClientSettings(actions, {
          timestampFormat: cycleValue(TIMESTAMP_FORMATS, clientSettings.timestampFormat),
        }),
    },
    {
      value: "word-wrap",
      label: `Word Wrap: ${onOff(clientSettings.wordWrap)}`,
      run: () => patchBooleanSetting(actions, "wordWrap", clientSettings.wordWrap),
    },
    {
      value: "send-shortcut",
      label: `Send Shortcut: ${clientSettings.sendShortcut}`,
      run: () =>
        updateClientSettings(actions, {
          sendShortcut: cycleValue(SEND_SHORTCUTS, clientSettings.sendShortcut),
        }),
    },
    {
      value: "follow-up-behavior",
      label: `Follow-Up Behavior: ${clientSettings.followUpBehavior}`,
      run: () =>
        updateClientSettings(actions, {
          followUpBehavior: clientSettings.followUpBehavior === "steer" ? "queue" : "steer",
        }),
    },
    {
      value: "show-skills",
      label: `Show Skills in / Menu: ${onOff(clientSettings.showSkillsInSlashMenu)}`,
      run: () =>
        patchBooleanSetting(actions, "showSkillsInSlashMenu", clientSettings.showSkillsInSlashMenu),
    },
    {
      value: "confirm-thread-delete",
      label: `Confirm Thread Delete: ${onOff(clientSettings.confirmThreadDelete)}`,
      run: () => patchBooleanSetting(actions, "confirmThreadDelete", clientSettings.confirmThreadDelete),
    },
    {
      value: "confirm-thread-archive",
      label: `Confirm Thread Archive: ${onOff(clientSettings.confirmThreadArchive)}`,
      run: () => patchBooleanSetting(actions, "confirmThreadArchive", clientSettings.confirmThreadArchive),
    },
    {
      value: "confirm-thread-unpin",
      label: `Confirm Thread Unpin: ${onOff(clientSettings.confirmThreadUnpin)}`,
      run: () => patchBooleanSetting(actions, "confirmThreadUnpin", clientSettings.confirmThreadUnpin),
    },
  ];

  Listbox.Root(
    frame,
    {
      id: "t3-settings-diff-layout",
      label: "Display options",
      items: rows.map(({ value, label }) => ({ value, label })),
      value: state.settings.diffLayout,
      defaultHighlighted: state.settings.diffLayout,
      onValueChange: (value) => {
        rows.find((row) => row.value === value)?.run();
      },
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: rect.y + 2,
        columns: rect.columns,
        rows: Math.max(0, rect.rows - 2),
      }),
  );
}
