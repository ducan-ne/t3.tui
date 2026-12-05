import type { Frame, Rect } from "tui";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import { paintSettingsSurface } from "./shared.ts";
import { renderSettingsConnection } from "./connection.ts";
import { renderSettingsDiagnostics } from "./diagnostics.ts";
import { renderSettingsDisplay } from "./display.ts";
import { renderSettingsKeybindings } from "./keybindings.ts";
import { renderSettingsModels } from "./models.ts";
import { renderSettingsProjects } from "./projects.ts";

export { renderSettingsConnection } from "./connection.ts";
export { renderSettingsDiagnostics } from "./diagnostics.ts";
export { renderSettingsDisplay } from "./display.ts";
export { renderSettingsKeybindings } from "./keybindings.ts";
export { renderSettingsModels } from "./models.ts";
export { renderSettingsProjects } from "./projects.ts";

export const SETTINGS_TABS = [
  { value: "connection", label: "Connection" },
  { value: "models", label: "Models" },
  { value: "display", label: "Display" },
  { value: "keybindings", label: "Keybindings" },
  { value: "projects", label: "Projects" },
  { value: "diagnostics", label: "Diagnostics" },
] as const;

export type SettingsTabValue = (typeof SETTINGS_TABS)[number]["value"];

export function renderSettingsTab(
  tab: SettingsTabValue,
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  paintSettingsSurface(frame, rect, styles);
  if (tab === "connection") renderSettingsConnection(frame, rect, state, actions, styles);
  else if (tab === "models") renderSettingsModels(frame, rect, state, actions, styles);
  else if (tab === "display") renderSettingsDisplay(frame, rect, state, actions, styles);
  else if (tab === "projects") renderSettingsProjects(frame, rect, state, actions, styles);
  else if (tab === "diagnostics") renderSettingsDiagnostics(frame, rect, state, styles);
  else renderSettingsKeybindings(frame, rect, state, actions, styles);
}
