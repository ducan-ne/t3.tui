import { text, truncate, type Frame, type Rect } from "tui";
import { connectionKind, type T3Styles } from "../theme.ts";
import type { TuiAppState } from "../types.ts";

export function renderSettingsDiagnostics(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  styles: T3Styles,
): void {
  const serverConfig = state.serverConfig ?? null;
  const capabilities = serverConfig
    ? Object.entries(serverConfig.environment.capabilities)
        .filter(([, enabled]) => enabled === true)
        .map(([name]) => name)
    : [];
  const providerCount = state.settings.providerModels
    ? new Set(state.settings.providerModels.map((option) => option.provider)).size
    : state.settings.defaultProvider
      ? 1
      : 0;
  const rows = [
    `Server version: ${serverConfig?.environment.serverVersion ?? "unknown"}`,
    `Capabilities: ${capabilities.length > 0 ? `${capabilities.length} (${capabilities.slice(0, 5).join(", ")}${capabilities.length > 5 ? ", …" : ""})` : "not reported"}`,
    `Connection phase: ${state.connection.phase}`,
    `Projects / threads: ${state.projects.length} / ${state.threads.length}`,
    `Providers / models: ${providerCount} / ${state.settings.providerModels?.length ?? state.settings.availableModels.length}`,
    `Runtime mode: ${state.composerControls?.runtimeMode ?? "sandbox"}`,
    `Interaction mode: ${state.composerControls?.interactionMode ?? "default"}`,
    `Diff layout: ${state.settings.diffLayout}`,
    `Active view: ${state.activeView ?? "threads"}`,
    "Config dir: ~/.t3/tui",
  ];
  rows.slice(0, rect.rows).forEach((line, index) => {
    const style = index === 2 ? styles.connection[connectionKind(state.connection.phase)] : index < 2 ? styles.accent : styles.text;
    text(frame, rect.x, rect.y + index, truncate(line, rect.columns), style, rect);
  });
}
