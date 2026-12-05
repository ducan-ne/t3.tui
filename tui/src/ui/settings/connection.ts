import { Listbox, text, wrap, type Frame, type Rect } from "tui";
import { connectionKind, type T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import {
  onOff,
  settingsEnvironmentId,
  unknownRecord,
  serverSettingsFailure,
  serverSettingsOf,
  updateServerSettings,
} from "./shared.ts";

function closeSettings(actions: TuiAppActions): void {
  actions.setModal({ kind: "none" });
}

const SERVER_BOOLEAN_SETTINGS = [
  ["enableAgentBrowserAccess", "Enable Agent Browser Access"],
  ["enablePreviewTunnel", "Enable Preview Tunnel"],
  ["keepAwakeWhileAgentsWork", "Keep Awake While Agents Work"],
  ["defaultAutoPull", "Default Auto-Pull"],
  ["workflowsEnabled", "Workflows Enabled"],
  ["promptSuggestionsEnabled", "Prompt Suggestions Enabled"],
  ["newWorktreesStartFromOrigin", "New Worktrees Start From Origin"],
  ["ghqCloneLayout", "GHQ Clone Layout"],
] as const;

export function renderSettingsConnection(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const kind = connectionKind(state.connection.phase);
  const lines = [
    `Status: ${state.connection.phase}`,
    `Server: ${state.connection.serverOrigin ?? "not configured"}`,
    `Environment: ${state.connection.environmentName ?? state.settings.environmentName ?? "local"}`,
    `Auto-sync: ${state.settings.autoSyncEnabled ? "enabled" : "disabled"}`,
    `Session storage: ~/.t3/tui/local-session.json`,
  ];
  lines.slice(0, Math.max(0, rect.rows - 4)).forEach((line, index) => {
    text(frame, rect.x, rect.y + index, line, index === 0 ? styles.connection[kind] : styles.text, rect);
  });

  let diagnosticRow = rect.y + 4;
  const diagnostics: Array<readonly [string, number]> = [];
  if (state.connection.errorMessage) diagnostics.push([state.connection.errorMessage, styles.status.error]);
  const settingsFailure = serverSettingsFailure(actions);
  if (settingsFailure) {
    diagnostics.push([`Server settings update failed: ${settingsFailure}`, styles.status.error]);
  }
  for (const issue of state.serverConfig?.issues ?? []) {
    diagnostics.push([`Server config: ${issue.message}`, styles.status.waiting_approval]);
  }
  for (const [diagnostic, style] of diagnostics.slice(0, 3)) {
    for (const line of wrap(diagnostic, Math.max(4, rect.columns)).slice(0, 1)) {
      if (diagnosticRow >= rect.y + rect.rows) break;
      text(frame, rect.x, diagnosticRow, line, style, rect);
      diagnosticRow += 1;
    }
  }

  const serverSettings = serverSettingsOf(state);
  const environmentItems = (state.environments ?? []).map((environment, index) => ({
    value: `environment:${index}`,
    label: `${environment.environmentId === settingsEnvironmentId(state) ? "● active" : "○"} ${environment.label ?? environment.environmentId} · ${environment.phase} · ${unknownRecord(environment)?.origin ?? unknownRecord(environment)?.url ?? "local"}`,
  }));
  const serverItems = SERVER_BOOLEAN_SETTINGS.map(([key, label]) => {
    const enabled = serverSettings[key] === true;
    return {
      value: `server:${key}`,
      label: `${label}: ${onOff(enabled)}`,
      patchKey: key,
      enabled,
    };
  });
  const snoozeSummary = serverSettings.snoozePresets.map((preset) => preset.kind === "after" ? `after ${preset.minutes}m` : `${preset.day} ${preset.time}`).join(" · ") || "default presets";
  const items = [
    { value: "reconnect", label: "Reconnect now" },
    { value: "close", label: "Close settings" },
    ...environmentItems,
    { value: "snooze", label: `Snooze presets: ${snoozeSummary}` },
    ...serverItems,
  ];
  const listY = diagnosticRow + 1;
  const listRows = rect.y + rect.rows - listY;
  if (listRows <= 0) return;
  Listbox.Root(
    frame,
    {
      id: "t3-settings-connection-actions",
      label: "Connection and server settings actions",
      items,
      onValueChange: (value) => {
        if (value === "reconnect") actions.reconnect();
        else if (value === "close") closeSettings(actions);
        else if (value.startsWith("server:")) {
          const item = serverItems.find((candidate) => candidate.value === value);
          if (item) updateServerSettings(actions, { [item.patchKey]: !item.enabled });
        }
      },
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: listY,
        columns: rect.columns,
        rows: listRows,
      }),
  );
}
