/**
 * The sidebar row layout in force. An agent can set one on a server (`defaultSidebarRowLayout`); it applies when it is
 * newer than this device's last layout edit, and a later edit here wins (web `adoptAgentSidebarRowLayout`,
 * `localSidebarRowLayoutSetAt`). The TUI works it out where the layout is read rather than copying it into the
 * settings file.
 */
import { T3Features, type ClientSettings, type ServerConfig } from "../t3-bridge/index.ts";

const agentLayout = (clientSettings: ClientSettings, serverConfig: ServerConfig | null) =>
  // `defaultSidebarRowLayout` counts only once an agent has set it, which `defaultSidebarRowLayoutSetAt` records.
  serverConfig?.settings?.defaultSidebarRowLayoutSetAt
    ? T3Features.ThreadRowLayout.newestAgentSidebarRowLayout([serverConfig], clientSettings.sidebarRowLayoutSetAt ?? "")
    : null;

export function effectiveSidebarRowLayout(clientSettings: ClientSettings | undefined, serverConfig: ServerConfig | null) {
  if (clientSettings === undefined) return {};
  return agentLayout(clientSettings, serverConfig)?.layout ?? clientSettings.sidebarRowLayout ?? {};
}

/** The time to store with a layout edited here, so an agent's set already shown cannot come back over the edit. */
export function sidebarRowLayoutSetAt(clientSettings: ClientSettings, serverConfig: ServerConfig | null): string {
  const shown = agentLayout(clientSettings, serverConfig)?.setAt ?? clientSettings.sidebarRowLayoutSetAt ?? "";
  return T3Features.ThreadRowLayout.sidebarRowLayoutEditedAt(shown, new Date().toISOString());
}
