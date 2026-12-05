import { text, truncate, type Frame, type Rect } from "tui";
import { connectionKind, type T3Styles } from "../theme.ts";
import type { TuiAppState } from "../types.ts";
import { resolveRuneHighlightsLibPath } from "../../diff/runeBackend.ts";
import { resolveGhosttyVtLibPath } from "../../terminal/ghosttyBackend.ts";
import { rightPanelThreadKeyFor } from "../../state/rightPanelStore.ts";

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
  const rightPanel = state.rightPanelStore?.thread(rightPanelThreadKeyFor(state));
  const rightPanelOpen = rightPanel?.isOpen ?? state.diffDrawerVisible;
  const rightPanelDetail = rightPanel === undefined
    ? `${state.diffFiles.length} diff file${state.diffFiles.length === 1 ? "" : "s"}`
    : `${rightPanel.activeSurfaceId ?? "no active surface"} · ${rightPanel.surfaces.length} surfaces`;
  const rows = [
    `Server version: ${serverConfig?.environment.serverVersion ?? "unknown"}`,
    `Capabilities: ${capabilities.length > 0 ? `${capabilities.length} (${capabilities.slice(0, 5).join(", ")}${capabilities.length > 5 ? ", …" : ""})` : "not reported"}`,
    `Connection phase: ${state.connection.phase} · origin ${state.connection.serverOrigin ?? serverConfig?.environment.label ?? "local"}`,
    `Projects / threads: ${state.projects.length} / ${state.threads.length} loaded (${state.threads.filter((thread) => thread.status === "settled").length} settled)`,
    `Providers / models: ${providerCount} / ${state.settings.providerModels?.length ?? state.settings.availableModels.length}`,
    `Runtime mode: ${state.composerControls?.runtimeMode ?? "sandbox"}`,
    `Interaction mode: ${state.composerControls?.interactionMode ?? "default"}`,
    `Diff layout: ${state.settings.diffLayout}`,
    `Active view: ${state.activeView ?? "threads"} · right panel ${rightPanelOpen ? `open · ${rightPanelDetail}` : "closed"}`,
    `FFI rune-highlights: ${resolveRuneHighlightsLibPath() ? "native" : "fallback"} · libghostty-vt: ${resolveGhosttyVtLibPath() ? "native" : "fallback"}`,
    `Terminal polarity: adaptive (${state.settings.themeName})`,
    "Config dir: ~/.t3/tui (isolated from T3 userdata)",
    "Session storage: ~/.t3/tui/local-session.json",
    "Cache dir: ~/.t3/tui/cache",
  ];
  rows.slice(0, rect.rows).forEach((line, index) => {
    const style = index === 2 ? styles.connection[connectionKind(state.connection.phase)] : index < 2 ? styles.accent : styles.text;
    text(frame, rect.x, rect.y + index, truncate(line, rect.columns), style, rect);
  });
}
