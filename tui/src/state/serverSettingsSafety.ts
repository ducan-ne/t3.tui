export const FORBIDDEN_RAW_SERVER_SETTINGS_PATCH_KEYS = new Set<string>([
  "providerInstances",
  "projectSettingsOverrides",
  "sourceControlHosts",
  "mcpServers",
  "usageLimitSources",
  "textGenerators",
  "secretProviders",
  "usagePriceOverrides",
  "usageModelAliases",
  "defaultProjectScripts",
  "disabledSkills",
  "favorites",
  "providerModelPreferences",
  "projectAgentBrowserAccessOverrides",
  "projectScriptOverrides",
  "projectAutoPullOverrides",
  "backgroundActivity",
]);

export const SAFE_SERVER_SETTINGS_SCALAR_PATCH_KEYS = new Set<string>([
  "enableAgentBrowserAccess",
  "enablePreviewTunnel",
  "keepAwakeWhileAgentsWork",
  "defaultAutoPull",
  "workflowsEnabled",
  "promptSuggestionsEnabled",
  "mcpGatewayEnabled",
  "sidebarAutoSettleKeepPullRequests",
  "sidebarAutoSettleOnMerge",
  "newWorktreesStartFromOrigin",
  "ghqCloneLayout",
  "removeAgentCreditsOnMerge",
  "reviewGuidesEnabled",
  "addProjectBaseDirectory",
  "worktreesDirectory",
  // Single structured keys (one selection / one enum): the patch replaces only that key.
  "defaultModelSelection",
  "defaultRuntimeMode",
  "responseStreamingMode",
  "defaultThreadEnvMode",
  "worktreeSubmodules",
  "threadTitleInstructions",
  "branchNamingMode",
  "branchNamePrefix",
  "branchNameInstructions",
  "reviewGuideInstructions",
  "pullRequestMergeMethod",
  "backgroundActivityProfile",
  "automaticGitFetchInterval",
  "providerHealthRefreshInterval",
  "idleCompaction",
  "usageHistoryRetentionDays",
  "autoResumeLimitedThreads",
  "snoozeLimitedThreads",
  "guestSharingEnabled",
  "linkedEnvironmentsEnabled",
  "sidebarAutoSettleAfterDays",
  "sourceControlWritingStyle",
]);

export const SAFE_SERVER_SETTINGS_INCREMENTAL_PATCH_KEYS = new Set<string>([
  "setModelFavorites",
  "setModelsHidden",
  "setProviderModelOrder",
]);

export const SAFE_SERVER_SETTINGS_PATCH_KEYS = new Set<string>([
  ...SAFE_SERVER_SETTINGS_SCALAR_PATCH_KEYS,
  ...SAFE_SERVER_SETTINGS_INCREMENTAL_PATCH_KEYS,
]);

export function findForbiddenServerSettingsPatchKeys(patch: Record<string, unknown>): string[] {
  const forbidden: string[] = [];
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_RAW_SERVER_SETTINGS_PATCH_KEYS.has(key)) {
      forbidden.push(key);
    }
  }
  return forbidden;
}

export function assertSafeServerSettingsPatch(patch: Record<string, unknown>): void {
  const unknown = Object.keys(patch).filter((key) => !SAFE_SERVER_SETTINGS_PATCH_KEYS.has(key));
  const forbidden = [...new Set([...findForbiddenServerSettingsPatchKeys(patch), ...unknown])];
  if (forbidden.length === 0) return;
  const details = forbidden.map((key) => {
    if (key === "providerInstances") {
      return "providerInstances (use actions.upsertProviderInstance / server.mutateProviderInstance instead)";
    }
    if (key === "favorites") {
      return "favorites (use setModelFavorites incremental delta instead)";
    }
    if (key === "providerModelPreferences") {
      return "providerModelPreferences (use setModelsHidden / setProviderModelOrder instead)";
    }
    if (!SAFE_SERVER_SETTINGS_PATCH_KEYS.has(key) && !FORBIDDEN_RAW_SERVER_SETTINGS_PATCH_KEYS.has(key)) {
      return `${key} (not in the TUI safe server-settings patch allowlist)`;
    }
    return `${key} (replace-map/entry semantics in applyServerSettingsPatch)`;
  });
  throw new Error(`Blocked unsafe raw server.updateSettings patch key(s): ${details.join(", ")}`);
}
