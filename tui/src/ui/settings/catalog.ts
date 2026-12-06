import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  resolveProviderInstanceEnabled,
  T3Features,
  T3Shared,
  type ClientSettings,
} from "../../t3-bridge/index.ts";
import { resolveRuneHighlightsLibPath } from "../../diff/runeBackend.ts";
import { getActiveKittyGraphicsCapability } from "../../platform/kittyGraphics.ts";
import { resolveTuiConfigDir } from "../../platform/index.ts";
import { buildTuiKeybindingRows, type TuiKeybindingTableRow } from "../../platform/keybindings.ts";
import {
  applyPersistedTuiIconStyle,
  resolveT3ThemeMode,
  savePersistedTuiIconStyle,
  setActiveTerminalPolarity,
} from "../../platform/terminalTheme.ts";
import { resolveGhosttyVtLibPath } from "../../terminal/ghosttyBackend.ts";
import tuiPackage from "../../../package.json" with { type: "json" };
import { resolveUiIconStyle, setActiveUiIconStyle, uiIcons, type UiIconStyle, type UiIcons } from "../icons.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import {
  clientSettingsOf,
  serverSettingsOf,
  settingsEnvironmentId,
  unknownRecord,
  updateClientSettings,
  updateServerSettings,
} from "./shared.ts";

export const SETTINGS_CATEGORY_GROUPS = [
  {
    heading: "Preferences",
    categories: [
      { value: "general", label: "General" },
      { value: "appearance", label: "Appearance" },
    ],
  },
  {
    heading: "Workspace",
    categories: [
      { value: "providers", label: "Providers & Models" },
      { value: "keybindings", label: "Keybindings" },
      { value: "diffs", label: "Diffs" },
      { value: "worktrees", label: "Worktrees" },
      { value: "source-control", label: "Source Control" },
      { value: "threads", label: "Threads" },
      { value: "projects", label: "Projects" },
    ],
  },
  {
    heading: "System",
    categories: [
      { value: "environments", label: "Environments" },
      { value: "labs", label: "Labs" },
      { value: "diagnostics", label: "Diagnostics" },
      { value: "about", label: "About" },
    ],
  },
] as const;

export type SettingsCategoryValue = (typeof SETTINGS_CATEGORY_GROUPS)[number]["categories"][number]["value"];

export const SETTINGS_CATEGORIES = SETTINGS_CATEGORY_GROUPS.flatMap((group) =>
  group.categories.map((category) => ({ ...category, group: group.heading })),
);

const CATEGORY_ICON_KEYS: Readonly<Record<SettingsCategoryValue, keyof UiIcons>> = {
  general: "categoryGeneral",
  appearance: "categoryAppearance",
  providers: "categoryProviders",
  keybindings: "categoryKeybindings",
  diffs: "categoryDiffs",
  worktrees: "categoryWorktrees",
  "source-control": "categorySourceControl",
  threads: "categoryThreads",
  projects: "categoryProjects",
  environments: "categoryEnvironments",
  labs: "categoryLabs",
  diagnostics: "categoryDiagnostics",
  about: "categoryAbout",
};

export function settingsCategoryLabel(value: SettingsCategoryValue): string {
  return SETTINGS_CATEGORIES.find((category) => category.value === value)?.label ?? value;
}

/** Category glyph for the active icon style (`Nerd Font` or `Unicode`); both sets are width-1 safe. */
export function settingsCategoryIcon(value: SettingsCategoryValue): string {
  return uiIcons()[CATEGORY_ICON_KEYS[value]];
}

export const PROVIDERS_FILTER_ROW_ID = "providers.modelFilter";
export const PROVIDERS_SECTION_ID = "providers:section:providers";

export type SettingRowKind =
  | "section"
  | "info"
  | "action"
  | "boolean"
  | "choice"
  | "text"
  | "provider"
  | "model"
  | "keybinding"
  | "project"
  | "environment";

export interface SettingRow {
  readonly id: string;
  readonly category: SettingsCategoryValue;
  readonly kind: SettingRowKind;
  readonly label: string;
  readonly valueText?: string;
  readonly choiceLabels?: readonly string[];
  readonly description?: string;
  readonly scope: "Local" | "Server" | "Runtime" | "Info";
  readonly searchTerms?: readonly string[];
  readonly textValue?: string;
  readonly validateText?: (value: string) => string | null;
  readonly keybinding?: TuiKeybindingTableRow;
  /** Model rows of a collapsed provider stay in the list so settings search finds them, but are not displayed. */
  readonly collapsed?: boolean;
  /** Single-line row (no description line); keeps a 15-provider / 60-model catalog scannable. */
  readonly dense?: boolean;
  readonly provider?: {
    readonly instanceId: string;
    readonly driver: string;
    readonly accentColor?: string;
    readonly displayName: string;
    readonly enabled: boolean;
    readonly expanded: boolean;
    readonly status: string;
    readonly summary: string;
    readonly modelCount: number;
    readonly favoriteCount: number;
    readonly hiddenCount: number;
  };
  readonly model?: {
    readonly provider: string;
    readonly providerLabel: string;
    /** Favorites and filter results are not nested under a provider row, so they name the provider themselves. */
    readonly showProvider?: boolean;
    readonly model: string;
    readonly favorite: boolean;
    readonly hidden: boolean;
    readonly isDefault?: boolean;
    toggleFavorite?(): void;
    toggleHidden?(): void;
  };
  run?(direction: 1 | -1): void;
  saveText?(value: string): void;
}

interface RowInput {
  readonly id: string;
  readonly category: SettingsCategoryValue;
  readonly kind?: SettingRowKind;
  readonly label: string;
  readonly valueText?: string;
  readonly choiceLabels?: readonly string[];
  readonly description?: string;
  readonly scope?: "Local" | "Server" | "Runtime" | "Info";
  readonly searchTerms?: readonly string[];
  readonly textValue?: string;
  readonly validateText?: (value: string) => string | null;
  readonly keybinding?: TuiKeybindingTableRow;
  readonly collapsed?: boolean;
  readonly dense?: boolean;
  readonly provider?: SettingRow["provider"];
  readonly model?: SettingRow["model"];
  readonly run?: (direction: 1 | -1) => void;
  readonly saveText?: (value: string) => void;
}

function row(input: RowInput): SettingRow {
  return {
    kind: "action",
    scope: "Info",
    ...input,
  } as SettingRow;
}

function section(
  category: SettingsCategoryValue,
  id: string,
  label: string,
  description?: string,
): SettingRow {
  return row({
    id: `${category}:section:${id}`,
    category,
    kind: "section",
    label,
    ...(description === undefined ? {} : { description }),
    scope: "Info",
  });
}

function info(
  category: SettingsCategoryValue,
  id: string,
  label: string,
  valueText?: string,
  description?: string,
): SettingRow {
  return row({
    id: `${category}:info:${id}`,
    category,
    kind: "info",
    label,
    ...(valueText === undefined ? {} : { valueText }),
    ...(description === undefined ? {} : { description }),
    scope: "Info",
    searchTerms: [label, valueText ?? "", description ?? ""],
  });
}

function action(
  category: SettingsCategoryValue,
  id: string,
  label: string,
  run: () => void,
  description: string,
  scope: "Local" | "Server" | "Runtime" = "Runtime",
): SettingRow {
  return row({
    id: `${category}:action:${id}`,
    category,
    kind: "action",
    label,
    description,
    scope,
    searchTerms: [label, description],
    run,
  });
}

function clientBoolean(
  clientSettings: ClientSettings,
  actions: TuiAppActions,
  category: SettingsCategoryValue,
  key: keyof ClientSettings & string,
  label: string,
  description: string,
): SettingRow {
  const current = clientSettings[key] === true;
  return row({
    id: `client.${key}`,
    category,
    kind: "boolean",
    label,
    valueText: current ? "On" : "Off",
    description,
    scope: "Local",
    searchTerms: [label, key, description],
    run: () => updateClientSettings(actions, { [key]: !current }),
  });
}

function serverBoolean(
  state: TuiAppState,
  actions: TuiAppActions,
  category: SettingsCategoryValue,
  key: string,
  label: string,
  description: string,
): SettingRow {
  const current = (serverSettingsOf(state) as unknown as Record<string, unknown>)[key] === true;
  return row({
    id: `server.${key}`,
    category,
    kind: "boolean",
    label,
    valueText: current ? "On" : "Off",
    description,
    scope: "Server",
    searchTerms: [label, key, description],
    run: () => updateServerSettings(actions, { [key]: !current }, settingsEnvironmentId(state)),
  });
}

function clientChoice(
  clientSettings: ClientSettings,
  actions: TuiAppActions,
  category: SettingsCategoryValue,
  key: keyof ClientSettings & string,
  label: string,
  values: readonly string[],
  description: string,
  labels?: readonly string[],
): SettingRow {
  const raw = clientSettings[key];
  const current = typeof raw === "string" && values.includes(raw) ? raw : values[0] ?? "";
  const index = Math.max(0, values.indexOf(current));
  const display = labels?.[index] ?? current;
  return row({
    id: `client.${key}`,
    category,
    kind: "choice",
    label,
    valueText: display,
    ...(labels === undefined ? {} : { choiceLabels: labels }),
    description,
    scope: "Local",
    searchTerms: [label, key, description, ...values, ...(labels ?? [])],
    run: (direction = 1) => {
      const next = values[(index + direction + values.length) % values.length] ?? current;
      updateClientSettings(actions, { [key]: next });
    },
  });
}

function serverChoice(
  state: TuiAppState,
  actions: TuiAppActions,
  category: SettingsCategoryValue,
  key: string,
  label: string,
  values: readonly string[],
  description: string,
  fallback: string,
  labels?: readonly string[],
): SettingRow {
  const raw = (serverSettingsOf(state) as unknown as Record<string, unknown>)[key];
  const current = typeof raw === "string" && values.includes(raw) ? raw : fallback;
  const index = Math.max(0, values.indexOf(current));
  const display = labels?.[index] ?? current;
  return row({
    id: `server.${key}`,
    category,
    kind: "choice",
    label,
    valueText: display,
    ...(labels === undefined ? {} : { choiceLabels: labels }),
    description,
    scope: "Server",
    searchTerms: [label, key, description, ...values, ...(labels ?? [])],
    run: (direction = 1) => {
      const next = values[(index + direction + values.length) % values.length] ?? current;
      updateServerSettings(actions, { [key]: next }, settingsEnvironmentId(state));
    },
  });
}

function serverText(
  state: TuiAppState,
  actions: TuiAppActions,
  category: SettingsCategoryValue,
  key: string,
  label: string,
  description: string,
  validateText?: (value: string) => string | null,
): SettingRow {
  const raw = (serverSettingsOf(state) as unknown as Record<string, unknown>)[key];
  const current = typeof raw === "string" ? raw : "";
  return row({
    id: `server.${key}`,
    category,
    kind: "text",
    label,
    valueText: current.length > 0 ? current : "empty",
    description,
    scope: "Server",
    searchTerms: [label, key, description, current],
    textValue: current,
    ...(validateText === undefined ? {} : { validateText }),
    saveText: (value) => updateServerSettings(actions, { [key]: value.trim() }, settingsEnvironmentId(state)),
  });
}

const TIMESTAMP_FORMATS = ["locale", "12-hour", "24-hour"] as const;
const TIMESTAMP_LABELS = ["System", "12-hour", "24-hour"] as const;
const NOTIFICATION_MODES = ["off", "notifications", "sound", "notifications-and-sound"] as const;
const NOTIFICATION_LABELS = ["Off", "Notifications", "Sound", "Notifications & Sound"] as const;
const TOOL_CALL_VISIBILITIES = ["showAll", "hideSuccessful", "hideAll", "zen"] as const;
const TOOL_CALL_LABELS = ["Show all", "Hide successful", "Hide all", "Zen"] as const;
const SEND_SHORTCUTS = ["enter", "mod-enter-multiline", "mod-enter"] as const;
const SEND_SHORTCUT_LABELS = ["Enter", "Mod+Enter multiline", "Mod+Enter"] as const;
const SCREEN_READER_ANNOUNCEMENTS = ["status", "messages", "everything"] as const;
const THREAD_ENV_MODES = ["local", "worktree"] as const;
const WORKTREE_SUBMODULES = ["recursive", "top-level", "none"] as const;
const BRANCH_NAMING_MODES = ["static", "semantic", "custom"] as const;
const BRANCH_NAMING_LABELS = ["Static", "Semantic", "Custom"] as const;
const MERGE_METHODS = ["merge", "squash", "rebase", "fast-forward"] as const;
const MERGE_METHOD_LABELS = ["Merge", "Squash", "Rebase", "Fast-forward"] as const;
const BACKGROUND_ACTIVITY_PROFILES = ["balanced", "performance", "battery-saver"] as const;
const IDLE_COMPACTION_MODES = ["onReturn", "beforeCacheExpires", "off"] as const;
const IDLE_COMPACTION_LABELS = ["On return", "Before cache expires", "Off"] as const;
const DIFF_COLOR_SCHEMES = ["red-green", "blue-orange"] as const;
const DIFF_COLOR_LABELS = ["Red / green", "Blue / orange"] as const;
const CHAT_WIDTHS = ["comfortable", "wide", "full"] as const;
const PROJECT_GROUPING_MODES = ["repository", "repository_path", "separate"] as const;
const PROJECT_GROUPING_LABELS = ["Repository", "Repository + path", "Separate"] as const;
const DEFAULT_AUTO_SETTLE_DAYS = 7;
const THEME_POLARITIES = ["system", "light", "dark"] as const;

const themePolarityOverrides = new WeakMap<TuiAppActions, "system" | "light" | "dark">();

/** Saved polarity written by the app's `setTuiThemePolarity`; `T3_TUI_THEME` still wins via `resolveT3ThemeMode`. */
function readPersistedThemePolarity(): "system" | "light" | "dark" {
  try {
    const parsed = JSON.parse(readFileSync(join(resolveTuiConfigDir(process.env), "theme-polarity.json"), "utf8")) as { readonly polarity?: unknown };
    return parsed.polarity === "light" || parsed.polarity === "dark" ? parsed.polarity : "system";
  } catch {
    return "system";
  }
}

function themePolarityRow(state: TuiAppState, actions: TuiAppActions): SettingRow {
  let current = themePolarityOverrides.get(actions);
  if (current === undefined) {
    current = resolveT3ThemeMode({ theme: readPersistedThemePolarity() });
    themePolarityOverrides.set(actions, current);
  }
  const index = Math.max(0, THEME_POLARITIES.indexOf(current));
  return row({
    id: "tui.themePolarity",
    category: "appearance",
    kind: "choice",
    label: "Theme Polarity",
    valueText: current === "system" ? "System" : current === "light" ? "Light" : "Dark",
    choiceLabels: ["System", "Light", "Dark"],
    description: "Use the terminal system polarity or force light or dark adaptive colors.",
    scope: "Local",
    searchTerms: ["theme polarity color scheme light dark system appearance terminal"],
    run: (direction = 1) => {
      const next = THEME_POLARITIES[(index + direction + THEME_POLARITIES.length) % THEME_POLARITIES.length] ?? "system";
      themePolarityOverrides.set(actions, next);
      actions.setTuiThemePolarity?.(next);
      setActiveTerminalPolarity(next === "system" ? null : next);
    },
  });
}

const ICON_STYLES = ["nerd", "unicode"] as const satisfies readonly UiIconStyle[];
const ICON_STYLE_LABELS = ["Nerd Font", "Unicode"] as const;
let iconStyleHydrated = false;

/** Icon Style is terminal-local: persisted in the TUI config dir and applied live, never sent to server settings. */
function iconStyleRow(): SettingRow {
  const current = resolveUiIconStyle();
  const index = Math.max(0, ICON_STYLES.indexOf(current));
  return row({
    id: "tui.iconStyle",
    category: "appearance",
    kind: "choice",
    label: "Icon Style",
    valueText: ICON_STYLE_LABELS[index] ?? "Unicode",
    choiceLabels: ICON_STYLE_LABELS,
    description: "Nerd Font glyphs need a patched terminal font; Unicode works everywhere. Saved on this device only.",
    scope: "Local",
    searchTerms: ["icon style nerd font unicode glyphs symbols appearance terminal"],
    run: (direction = 1) => {
      const next = ICON_STYLES[(index + direction + ICON_STYLES.length) % ICON_STYLES.length] ?? "unicode";
      savePersistedTuiIconStyle(next);
      setActiveUiIconStyle(next, { overrideEnv: true });
    },
  });
}

/** Cheap fingerprint of every non-`state` input that rows depend on; part of the UI row-memo key. */
export function settingsRowsVolatileKey(actions: TuiAppActions): string {
  const kitty = getActiveKittyGraphicsCapability(process.env);
  return `${resolveUiIconStyle()}|${themePolarityOverrides.get(actions) ?? ""}|${kitty.probeStatus}`;
}

function diffLayoutRow(state: TuiAppState, actions: TuiAppActions): SettingRow {
  const current = state.settings.diffLayout;
  return row({
    id: "client.diffLayout",
    category: "diffs",
    kind: "choice",
    label: "Diff Layout",
    valueText: current === "split" ? "Split" : "Stacked",
    description: "Unified inline diffs or a split side-by-side comparison.",
    scope: "Local",
    searchTerms: ["diff layout unified split side by side stacked inline"],
    run: () => {
      const next = current === "split" ? "unified" : "split";
      actions.updateDiffLayout(next);
      updateClientSettings(actions, { diffLayout: next === "split" ? "split" : "stacked" });
    },
  });
}

function sidebarRowLayoutRows(clientSettings: ClientSettings, actions: TuiAppActions): SettingRow[] {
  const stored = clientSettings.sidebarRowLayout ?? {};
  const resolved = T3Features.ThreadRowLayout.resolveSidebarRowLayout(stored);
  const branchHidden = resolved.hidden.some((token) => token.id === "branch");
  const hasCustomLayout = Object.keys(stored).length > 0;
  const preset = hasCustomLayout ? (branchHidden ? "Compact" : "Detailed") : "Default";
  const presets = ["Default", "Compact", "Detailed"] as const;
  const storedPreset = (value: (typeof presets)[number]): Record<string, readonly string[]> => {
    if (value === "Default") return {};
    if (value === "Compact") {
      return {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["environment:compact", "spacer", "agents"],
        hidden: ["projectName", "branch:wide", "terminals", "subagents", "pullRequest", "issues"],
        keep: ["middle", "bottom"],
      };
    }
    return {
      top: ["projectIcon", "projectName", "spacer", "time"],
      middle: ["title"],
      bottom: ["environment:wide", "branch:wide", "spacer", "terminals", "subagents", "pullRequest", "issues", "agents"],
      hidden: [],
    };
  };
  return [
    row({
      id: "client.sidebarRowLayout",
      category: "general",
      kind: "choice",
      label: "Sidebar Row Layout",
      valueText: preset,
      description: "Preset arrangement of project, branch, pull request, and provider row items.",
      scope: "Local",
      searchTerms: ["sidebar row layout thread rows preset branch project pull request"],
      run: (direction = 1) => {
        const index = Math.max(0, presets.indexOf(preset as (typeof presets)[number]));
        const next = presets[(index + direction + presets.length) % presets.length] ?? "Default";
        updateClientSettings(actions, { sidebarRowLayout: storedPreset(next) });
      },
    }),
    row({
      id: "client.sidebarBranchRow",
      category: "general",
      kind: "boolean",
      label: "Sidebar Branch Row",
      valueText: branchHidden ? "Off" : "On",
      description: "Show branch and worktree information on sidebar thread rows.",
      scope: "Local",
      searchTerms: ["sidebar branch worktree row layout hide show"],
      run: () => {
        const next = T3Features.ThreadRowLayout.moveSidebarRowToken(
          resolved,
          "branch",
          branchHidden ? "bottom" : "hidden",
          branchHidden ? 1 : 0,
        );
        updateClientSettings(actions, {
          sidebarRowLayout: T3Features.ThreadRowLayout.storedSidebarRowLayout(next),
        });
      },
    }),
  ];
}

function numberTextRow(
  state: TuiAppState,
  actions: TuiAppActions,
  input: {
    readonly category: SettingsCategoryValue;
    readonly key: string;
    readonly label: string;
    readonly description: string;
    readonly suffix?: string;
    readonly allowUnlimited?: boolean;
    readonly minimum?: number;
    readonly maximum?: number;
    readonly nullWhenDisabled?: boolean;
  },
): SettingRow {
  const raw = (serverSettingsOf(state) as unknown as Record<string, unknown>)[input.key];
  const current = typeof raw === "number" ? String(raw) : raw === "unlimited" ? "unlimited" : "";
  const validate = (value: string): string | null => {
    const trimmed = value.trim();
    if (input.allowUnlimited === true && trimmed === "unlimited") return null;
    if (!/^\d+$/.test(trimmed)) {
      return input.allowUnlimited === true ? "Enter a whole number or unlimited." : "Enter a whole number.";
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (input.minimum !== undefined && parsed < input.minimum) return `Enter at least ${input.minimum}.`;
    if (input.maximum !== undefined && parsed > input.maximum) return `Enter at most ${input.maximum}.`;
    return null;
  };
  return row({
    id: `server.${input.key}`,
    category: input.category,
    kind: "text",
    label: input.label,
    valueText: current === "unlimited" ? "Unlimited" : current.length > 0 ? `${current}${input.suffix ?? ""}` : "empty",
    description: input.description,
    scope: "Server",
    searchTerms: [input.label, input.key, input.description],
    textValue: current,
    validateText: validate,
    saveText: (value) => {
      const trimmed = value.trim();
      if (validate(trimmed) !== null) return;
      const parsed: string | number = input.allowUnlimited === true && trimmed === "unlimited"
        ? "unlimited"
        : Number.parseInt(trimmed, 10);
      updateServerSettings(actions, { [input.key]: parsed }, settingsEnvironmentId(state));
    },
  });
}

function providerSummary(authState: string, modelCount: number, favoriteCount: number, hiddenCount: number): string {
  return [
    authState,
    `${modelCount} ${modelCount === 1 ? "model" : "models"}`,
    `${favoriteCount} ★`,
    ...(hiddenCount > 0 ? [`${hiddenCount} hidden`] : []),
  ].join(" · ");
}

function providerAndModelRows(
  state: TuiAppState,
  actions: TuiAppActions,
  modelFilter: string,
  providerExpansion: ReadonlyMap<string, boolean>,
): SettingRow[] {
  const rows: SettingRow[] = [];
  const providers = state.serverConfig?.providers ?? [];
  const serverSettings = serverSettingsOf(state);
  const clientSettings = clientSettingsOf(state);
  const serverFavorites = Array.isArray(serverSettings.favorites) ? serverSettings.favorites : [];
  const clientFavorites = Array.isArray(clientSettings.favorites) ? clientSettings.favorites : [];
  const favorites = state.serverConfig ? serverFavorites : clientFavorites;
  const useServerDeltas = state.serverConfig != null;
  const favoriteFor = (provider: string, model: string) =>
    favorites.some((favorite) => String(favorite.provider) === provider && favorite.model === model);
  const hiddenFor = (provider: string, model: string) => {
    const prefs = state.serverConfig
      ? unknownRecord(unknownRecord(serverSettings.providerModelPreferences)?.[provider])
      : unknownRecord(unknownRecord(clientSettings.providerModelPreferences)?.[provider]);
    const hidden = Array.isArray(prefs?.hiddenModels) ? prefs.hiddenModels : [];
    return hidden.includes(model);
  };
  const setFavorite = (provider: string, model: string, favorite: boolean) => {
    if (useServerDeltas) {
      updateServerSettings(actions, { setModelFavorites: [{ provider, model, favorite }] }, settingsEnvironmentId(state));
      return;
    }
    const next = clientFavorites.filter((entry) => !(String(entry.provider) === provider && entry.model === model));
    if (favorite) next.push({ provider, model } as (typeof clientFavorites)[number]);
    updateClientSettings(actions, { favorites: next });
  };
  const setHidden = (provider: string, model: string, hidden: boolean) => {
    if (useServerDeltas) {
      updateServerSettings(actions, { setModelsHidden: [{ provider, model, hidden }] }, settingsEnvironmentId(state));
      return;
    }
    const existing = unknownRecord(clientSettings.providerModelPreferences) ?? {};
    const providerPrefs = unknownRecord(existing[provider]) ?? {};
    const currentHidden = Array.isArray(providerPrefs.hiddenModels)
      ? providerPrefs.hiddenModels.filter((entry): entry is string => typeof entry === "string")
      : [];
    const nextHidden = currentHidden.filter((entry) => entry !== model);
    if (hidden) nextHidden.push(model);
    updateClientSettings(actions, {
      providerModelPreferences: {
        ...existing,
        [provider]: { ...providerPrefs, hiddenModels: nextHidden },
      },
    });
  };

  const filter = modelFilter.trim().toLowerCase();
  const filtering = filter.length > 0;
  const matches = (providerName: string, slug: string, name: string) =>
    !filtering || providerName.toLowerCase().includes(filter) || slug.toLowerCase().includes(filter) || name.toLowerCase().includes(filter);
  const filterRow = (matchCount: number | null) => row({
    id: PROVIDERS_FILTER_ROW_ID,
    category: "providers",
    kind: "text",
    label: "Filter",
    valueText: modelFilter.length > 0 ? modelFilter : "all models",
    description: matchCount === null
      ? "Type to find any model across every provider. The filter is local and never written to settings."
      : `${matchCount} ${matchCount === 1 ? "model matches" : "models match"} across all providers · Esc clears`,
    scope: "Local",
    searchTerms: ["filter search models provider"],
    textValue: modelFilter,
    saveText: () => {},
  });
  const defaultModelRow = info(
    "providers",
    "default-model",
    "Default model",
    state.settings.defaultModel ?? "not selected",
  );

  if (providers.length > 0) {
    const entries = providers.map((provider) => {
      const instance = serverSettings.providerInstances?.[provider.instanceId];
      const enabled = resolveProviderInstanceEnabled(instance ?? { driver: provider.driver });
      const auth = unknownRecord(provider.auth);
      const authState = String(typeof auth?.status === "string" ? auth.status : provider.status);
      const displayName = provider.displayName ?? provider.instanceId;
      return {
        provider,
        instance,
        enabled,
        authState,
        displayName,
        favoriteCount: provider.models.filter((model) => favoriteFor(provider.instanceId, model.slug)).length,
        hiddenCount: provider.models.filter((model) => hiddenFor(provider.instanceId, model.slug)).length,
      };
    });
    const preferredProvider = state.settings.defaultProvider;
    const autoExpandedId = (
      entries.find(({ provider }) => preferredProvider !== undefined && (provider.instanceId === preferredProvider || provider.driver === preferredProvider))
      ?? entries.find((entry) => entry.enabled)
      ?? entries[0]
    )?.provider.instanceId;

    const modelRow = (
      idPrefix: "model" | "favorite",
      entry: (typeof entries)[number],
      model: (typeof providers)[number]["models"][number],
      collapsed: boolean,
      showProvider: boolean,
    ): SettingRow => {
      const { provider, displayName } = entry;
      const favorite = favoriteFor(provider.instanceId, model.slug);
      const hidden = hiddenFor(provider.instanceId, model.slug);
      const isDefault = state.settings.defaultModel === model.slug &&
        (state.settings.defaultProvider === provider.instanceId || state.settings.defaultProvider === provider.driver || state.settings.defaultProvider === undefined);
      return row({
        id: `${idPrefix}.${provider.instanceId}.${model.slug}`,
        category: "providers",
        kind: "model",
        label: model.name,
        valueText: model.slug,
        description: `${model.slug} · ${displayName}${isDefault ? " · Default" : ""}${hidden ? " · hidden from picker" : ""}`,
        scope: useServerDeltas ? "Server" : "Local",
        searchTerms: ["model provider favorite hidden default", model.name, model.slug, displayName],
        dense: true,
        ...(collapsed ? { collapsed: true } : {}),
        model: {
          provider: provider.instanceId,
          providerLabel: displayName,
          ...(showProvider ? { showProvider: true } : {}),
          model: model.slug,
          favorite,
          hidden,
          ...(isDefault ? { isDefault: true } : {}),
          toggleFavorite: () => setFavorite(provider.instanceId, model.slug, !favorite),
          toggleHidden: () => setHidden(provider.instanceId, model.slug, !hidden),
        },
        run: () => {
          if (actions.selectProviderModel) actions.selectProviderModel(provider.instanceId, model.slug);
          else actions.selectModel(model.slug);
        },
      });
    };

    if (filtering) {
      const results: SettingRow[] = [];
      for (const entry of entries) {
        for (const model of entry.provider.models) {
          if (matches(entry.displayName, model.slug, model.name)) results.push(modelRow("model", entry, model, false, true));
        }
      }
      rows.push(filterRow(results.length), defaultModelRow, section("providers", "results", `Matching models (${results.length})`));
      if (results.length === 0) rows.push(info("providers", "no-match", `No models match “${modelFilter.trim()}”.`));
      rows.push(...results);
      return rows;
    }

    const favoriteRows: SettingRow[] = [];
    for (const entry of entries) {
      for (const model of entry.provider.models) {
        if (favoriteFor(entry.provider.instanceId, model.slug)) favoriteRows.push(modelRow("favorite", entry, model, false, true));
      }
    }
    rows.push(filterRow(null), defaultModelRow);
    if (favoriteRows.length > 0) {
      rows.push(section("providers", "favorites", `Favorites (${favoriteRows.length})`), ...favoriteRows);
    }
    rows.push(section(
      "providers",
      "providers",
      `Providers (${entries.length})`,
      "Click a provider to browse its models · the ●/○ switch turns it on or off.",
    ));
    for (const entry of entries) {
      const { provider, instance, enabled, authState, displayName, favoriteCount, hiddenCount } = entry;
      const config = unknownRecord(instance?.config);
      const expanded = providerExpansion.get(provider.instanceId) ?? provider.instanceId === autoExpandedId;
      const summary = providerSummary(authState, provider.models.length, favoriteCount, hiddenCount);
      rows.push(row({
        id: `provider.${provider.instanceId}`,
        category: "providers",
        kind: "provider",
        label: displayName,
        valueText: enabled ? "On" : "Off",
        description: summary,
        scope: "Server",
        searchTerms: ["provider agent cli auth models", displayName, provider.instanceId, provider.driver],
        dense: true,
        provider: {
          instanceId: provider.instanceId,
          driver: provider.driver,
          ...(typeof provider.accentColor === "string" ? { accentColor: provider.accentColor } : {}),
          displayName,
          enabled,
          expanded,
          status: authState,
          summary,
          modelCount: provider.models.length,
          favoriteCount,
          hiddenCount,
        },
        run: () => actions.upsertProviderInstance?.(
          provider.instanceId,
          {
            ...(instance ?? { driver: provider.driver }),
            enabled: !enabled,
            ...(config !== null && typeof config.enabled === "boolean" ? { config: { ...config, enabled: !enabled } } : {}),
          },
          settingsEnvironmentId(state),
        ),
      }));
      if (expanded && provider.models.length === 0) {
        rows.push(info("providers", `empty.${provider.instanceId}`, "No models reported by this provider yet."));
      }
      for (const model of provider.models) rows.push(modelRow("model", entry, model, !expanded, false));
    }
    return rows;
  }

  const providerOptions = state.settings.providerModels ?? [];
  const defaultProvider = state.settings.defaultProvider;
  const source = providerOptions.length > 0
    ? providerOptions.map((option) => ({
        provider: option.provider,
        providerLabel: option.providerLabel,
        slug: option.model,
        name: option.label,
        favorite: option.isFavorite === true,
      }))
    : state.settings.availableModels.map((model) => ({
        provider: state.settings.defaultProvider ?? "default",
        providerLabel: state.settings.defaultProvider ?? "Default",
        slug: model,
        name: model,
        favorite: false,
      }));
  const offlineRows: SettingRow[] = [];
  for (const option of source) {
    if (!matches(option.providerLabel, option.slug, option.name)) continue;
    const hidden = hiddenFor(option.provider, option.slug);
    const favorite = favoriteFor(option.provider, option.slug) || option.favorite;
    const isDefault = state.settings.defaultModel === option.slug &&
      (defaultProvider === undefined || defaultProvider === option.provider);
    offlineRows.push(row({
      id: `model.${option.provider}.${option.slug}`,
      category: "providers",
      kind: "model",
      label: `${option.providerLabel} · ${option.name}`,
      valueText: option.slug,
      description: `${option.slug} · ${option.providerLabel}${isDefault ? " · Default" : ""}${state.serverConfig ? "" : " · offline"}`,
      scope: "Local",
      searchTerms: ["model provider default", option.provider, option.providerLabel, option.slug, option.name],
      model: {
        provider: option.provider,
        providerLabel: option.providerLabel,
        model: option.slug,
        favorite,
        hidden,
        ...(isDefault ? { isDefault: true } : {}),
        ...(state.serverConfig || providerOptions.length > 0
          ? {
              toggleFavorite: () => setFavorite(option.provider, option.slug, !favorite),
              toggleHidden: () => setHidden(option.provider, option.slug, !hidden),
            }
          : {}),
      },
      run: () => {
        if (providerOptions.length > 0 && actions.selectProviderModel) actions.selectProviderModel(option.provider, option.slug);
        else actions.selectModel(option.slug);
      },
    }));
  }
  rows.push(
    filterRow(filtering ? offlineRows.length : null),
    defaultModelRow,
    section("providers", "models", `Models (${offlineRows.length})`),
    ...offlineRows,
  );
  if (source.length === 0) rows.push(info("providers", "empty", "No models reported by the server yet."));
  return rows;
}

function keybindingRows(state: TuiAppState): SettingRow[] {
  const entries: SettingRow[] = [
    section("keybindings", "commands", "Commands", "Rebind server shortcuts, reset custom overrides, and review terminal-only keys."),
  ];
  const bindings = buildTuiKeybindingRows(state.resolvedKeybindings);
  const descriptionCounts = new Map<string, number>();
  for (const binding of bindings) descriptionCounts.set(binding.description, (descriptionCounts.get(binding.description) ?? 0) + 1);
  for (const binding of bindings) {
    const duplicate = (descriptionCounts.get(binding.description) ?? 0) > 1;
    const context = binding.when ? `when ${binding.when}` : String(binding.command);
    const editable = binding.command !== "settings.toggle" && binding.command !== "connection.reconnect";
    entries.push(row({
      id: `keybinding.${binding.id}`,
      category: "keybindings",
      kind: editable ? "keybinding" : "info",
      label: duplicate ? `${binding.description} · ${context}` : binding.description,
      valueText: binding.shortcutLabel,
      description: `${String(binding.command)}${binding.when ? ` when ${binding.when}` : ""}`,
      scope: binding.source === "TUI" ? "Local" : "Server",
      searchTerms: ["keybinding keyboard shortcut hotkey command", binding.shortcutLabel, binding.key, binding.description, String(binding.command), binding.when],
      keybinding: binding,
    }));
  }
  return entries;
}

function projectRows(state: TuiAppState, actions: TuiAppActions): SettingRow[] {
  const rows: SettingRow[] = [
    section("projects", "projects", "Projects", "Open a project or inspect its workspace, branch, threads, and scripts."),
  ];
  for (const project of state.projects) {
    const threadCount = Math.max(
      project.threadIds.length,
      state.threads.filter((thread) => thread.projectId === project.id).length,
    );
    const raw = state.rawProjects?.find((candidate) => String(candidate.id) === project.id);
    const rawRecord = raw as unknown as Record<string, unknown> | undefined;
    const scripts = raw && state.serverConfig
      ? T3Shared.ProjectScripts.resolveProjectScripts(state.serverConfig.settings, { id: raw.id, scripts: raw.scripts ?? [] })
      : [];
    const workspaces = Array.isArray(rawRecord?.workspaces) ? rawRecord.workspaces : [];
    const tracked = Array.isArray(rawRecord?.trackedFolders) ? rawRecord.trackedFolders : [];
    const worktrees = Math.max(workspaces.length, tracked.length);
    const git = unknownRecord(rawRecord?.git);
    const branch = typeof git?.branch === "string" ? git.branch : undefined;
    rows.push(row({
      id: `project.${project.id}`,
      category: "projects",
      kind: "project",
      label: project.title,
      valueText: project.id === state.activeProjectId ? "Open" : "Enter",
      description: [
        project.workspaceRoot ?? project.environmentId,
        branch,
        `${threadCount} ${threadCount === 1 ? "thread" : "threads"}`,
        `${worktrees} ${worktrees === 1 ? "worktree" : "worktrees"}`,
        `${scripts.length} ${scripts.length === 1 ? "script" : "scripts"}`,
      ].filter((part) => part !== undefined).join(" · "),
      scope: "Server",
      searchTerms: ["project workspace root worktree scripts branch open", project.title, project.workspaceRoot ?? "", branch ?? ""],
      run: () => {
        actions.selectProject(project.id);
        actions.setActiveView?.("threads");
        actions.setModal({ kind: "none" });
      },
    }));
  }
  if (state.projects.length === 0) rows.push(info("projects", "empty", "No projects reported by the server yet."));
  return rows;
}

function environmentRows(state: TuiAppState, actions: TuiAppActions): SettingRow[] {
  const rows: SettingRow[] = [
    section("environments", "connection", "Connection", "Active server, environment, session storage, and recovery."),
    info("environments", "status", "Status", state.connection.phase, "Live connection state for the active environment."),
    info("environments", "server", "Server", state.connection.serverOrigin ?? "not configured", "WebSocket server origin currently in use."),
    info("environments", "environment", "Environment", state.connection.environmentName ?? state.settings.environmentName ?? "local", "Environment whose settings are being edited."),
    action("environments", "reconnect", "Reconnect now", () => actions.reconnect(), "Reconnect the active environment without restarting the TUI.", "Server"),
    section("environments", "environments", "Environments", "Select the environment whose settings and workspace are active."),
  ];
  const environments = state.environments ?? [];
  if (environments.length === 0) {
    rows.push(info("environments", "none", "No connected environments reported beyond the active local environment."));
    return rows;
  }
  for (const environment of environments) {
    const record = unknownRecord(environment);
    const origin = record?.origin ?? record?.url ?? "local";
    rows.push(row({
      id: `environment.${environment.environmentId}`,
      category: "environments",
      kind: "environment",
      label: `${environment.environmentId === settingsEnvironmentId(state) ? "●" : "○"} ${environment.label ?? environment.environmentId}`,
      valueText: environment.phase,
      description: `${String(origin)} · choose to edit and browse this environment`,
      scope: "Server",
      searchTerms: ["environment connection machine remote local reconnect", environment.label ?? "", environment.environmentId],
      run: () => actions.selectEnvironment?.(environment.environmentId),
    }));
  }
  return rows;
}

function diagnosticsRows(state: TuiAppState, actions: TuiAppActions): SettingRow[] {
  const serverConfig = state.serverConfig ?? null;
  const capabilities = serverConfig
    ? Object.entries(serverConfig.environment.capabilities).filter(([, enabled]) => enabled === true).map(([name]) => name)
    : [];
  const kitty = getActiveKittyGraphicsCapability(process.env);
  const configDir = resolveTuiConfigDir(process.env);
  return [
    section("diagnostics", "runtime", "Runtime", "Live terminal, FFI, server, and graphics probe diagnostics."),
    info("diagnostics", "server-version", "Server version", serverConfig?.environment.serverVersion ?? "unknown", "Version reported by the connected T3 server."),
    info(
      "diagnostics",
      "capabilities",
      "Capabilities",
      capabilities.length > 0 ? String(capabilities.length) : "not reported",
      capabilities.length > 0 ? `${capabilities.slice(0, 5).join(", ")}${capabilities.length > 5 ? ", …" : ""}` : undefined,
    ),
    info("diagnostics", "connection-phase", "Connection phase", state.connection.phase, state.connection.serverOrigin ?? serverConfig?.environment.label ?? "local"),
    info("diagnostics", "counts", "Projects / threads", `${state.projects.length} / ${state.threads.length} loaded`),
    info("diagnostics", "ffi", "Native backends", undefined, `rune-highlights ${resolveRuneHighlightsLibPath() ? "native" : "fallback"} · ghostty-vt ${resolveGhosttyVtLibPath() ? "native" : "fallback"}`),
    info("diagnostics", "kitty", "Kitty graphics", undefined, `${kitty.probeStatus} — ${kitty.reason}`),
    section("diagnostics", "maintenance", "Maintenance", "Environment activity and retention controls owned by this settings page."),
    serverChoice(state, actions, "diagnostics", "backgroundActivityProfile", "Background Activity Profile", BACKGROUND_ACTIVITY_PROFILES, "Balance battery use and refresh frequency for background provider work.", "balanced", ["Balanced", "Performance", "Battery saver"]),
    numberTextRow(state, actions, {
      category: "diagnostics",
      key: "usageHistoryRetentionDays",
      label: "Usage History Retention Days",
      description: "Positive days or unlimited; how long usage history is kept.",
      suffix: " days",
      allowUnlimited: true,
      minimum: 1,
    }),
    section("diagnostics", "storage", "Storage"),
    info("diagnostics", "config", "Config dir", undefined, `${configDir} (isolated from T3 userdata)`),
    info("diagnostics", "session", "Session storage", undefined, join(configDir, "local-session.json")),
    info("diagnostics", "cache", "Cache dir", undefined, join(configDir, "cache")),
  ];
}

export interface BuildSettingsRowsOptions {
  readonly modelFilter?: string;
  /** Explicit expand/collapse choices by provider instance id; unset providers follow the auto-expand default. */
  readonly providerExpansion?: ReadonlyMap<string, boolean>;
}

const NO_PROVIDER_EXPANSION: ReadonlyMap<string, boolean> = new Map();
/** Read once at module load; never touched per render frame. */
const TUI_VERSION: string = tuiPackage.version;

export function buildSettingsRows(
  state: TuiAppState,
  actions: TuiAppActions,
  options: BuildSettingsRowsOptions = {},
): readonly SettingRow[] {
  if (!iconStyleHydrated) {
    iconStyleHydrated = true;
    applyPersistedTuiIconStyle();
  }
  const clientSettings = clientSettingsOf(state);
  const serverSettings = serverSettingsOf(state);
  const rows: SettingRow[] = [];

  rows.push(
    section("general", "notifications", "Notifications", "Choose which completion, failure, input, and approval events reach you."),
    clientBoolean(clientSettings, actions, "general", "inAppNotificationsEnabled", "In-app notifications", "Show a toast when another thread finishes, fails, or needs input or approval while this app has focus."),
    clientChoice(clientSettings, actions, "general", "notificationMode", "Thread Notifications", NOTIFICATION_MODES, "Choose which thread events can notify you.", NOTIFICATION_LABELS),
    section("general", "sidebar", "Sidebar", "Tune project grouping and how working threads are surfaced."),
    clientChoice(clientSettings, actions, "general", "sidebarProjectGroupingMode", "Project grouping", PROJECT_GROUPING_MODES, "Combine matching repositories across environments.", PROJECT_GROUPING_LABELS),
    clientBoolean(clientSettings, actions, "general", "sidebarWorkingShelfEnabled", "Working section", "Fold working and monitoring threads into a Working section. They return to the top of the inbox when they need you."),
    ...sidebarRowLayoutRows(clientSettings, actions),
    section("general", "confirmations", "Confirmations", "Require confirmation for destructive or hard-to-reverse thread and terminal actions."),
    clientBoolean(clientSettings, actions, "general", "confirmThreadUnpin", "Unpin confirmation", "Ask before unpinning a thread from the pinned section."),
    clientBoolean(clientSettings, actions, "general", "confirmThreadArchive", "Archive confirmation", "Require a second click on the inline archive action before a thread is archived."),
    clientBoolean(clientSettings, actions, "general", "confirmThreadDelete", "Delete confirmation", "Ask before deleting a thread and its chat history."),
    clientBoolean(clientSettings, actions, "general", "confirmTerminalClose", "Terminal close confirmation", "Ask before closing terminals and stopping their running processes."),
    section("general", "display", "Display", "Terminal-local display preferences."),
    clientChoice(clientSettings, actions, "general", "timestampFormat", "Time format", TIMESTAMP_FORMATS, "System default follows your browser or OS clock preference.", TIMESTAMP_LABELS),
  );

  rows.push(
    section("appearance", "interface", "Interface", "Terminal-adaptive color and readable chat layout controls."),
    themePolarityRow(state, actions),
    iconStyleRow(),
    clientChoice(clientSettings, actions, "appearance", "chatWidth", "Chat Width", CHAT_WIDTHS, "Set how wide messages and the composer can grow on large screens.", ["Comfortable", "Wide", "Full"]),
    clientBoolean(clientSettings, actions, "appearance", "wordWrap", "Word Wrap", "Wrap long lines in chat, code, and diffs."),
    clientBoolean(clientSettings, actions, "appearance", "mathRenderingEnabled", "Math Rendering", "Typeset LaTeX math in messages and Markdown previews where the terminal renderer supports it."),
    section("appearance", "composer", "Composer", "Input and follow-up behavior."),
    clientBoolean(clientSettings, actions, "appearance", "composerRichTextEnabled", "Rich Text Composer", "Render formatted composer input where supported."),
    clientChoice(clientSettings, actions, "appearance", "sendShortcut", "Send Shortcut", SEND_SHORTCUTS, "Choose whether Enter sends or inserts a newline.", SEND_SHORTCUT_LABELS),
    clientChoice(clientSettings, actions, "appearance", "followUpBehavior", "Follow-Up Behavior", ["steer", "queue"], "Choose whether a message steers the active turn or queues.", ["Steer", "Queue"]),
    clientBoolean(clientSettings, actions, "appearance", "showSkillsInSlashMenu", "Show Skills in / Menu", "Include installed skills in the slash command menu."),
    clientChoice(clientSettings, actions, "appearance", "toolCallVisibility", "Tool Call Visibility", TOOL_CALL_VISIBILITIES, "Choose how much tool activity appears in chat.", TOOL_CALL_LABELS),
    clientChoice(clientSettings, actions, "appearance", "screenReaderAnnouncements", "Screen Reader Announcements", SCREEN_READER_ANNOUNCEMENTS, "Choose how much activity is announced to assistive technology.", ["Status", "Messages", "Everything"]),
    clientBoolean(clientSettings, actions, "appearance", "screenReaderWindowTitle", "Screen Reader Window Title", "Include thread status in the window title."),
  );

  rows.push(...providerAndModelRows(state, actions, options.modelFilter ?? "", options.providerExpansion ?? NO_PROVIDER_EXPANSION));
  rows.push(...keybindingRows(state));

  rows.push(
    section("diffs", "diffs", "Diffs", "Control layout, whitespace, file expansion, color, and proactive panels."),
    diffLayoutRow(state, actions),
    clientBoolean(clientSettings, actions, "diffs", "diffIgnoreWhitespace", "Diff Ignore Whitespace", "Hide whitespace-only changes by default."),
    clientBoolean(clientSettings, actions, "diffs", "diffFilesCollapsed", "Collapse Diff Files", "Collapse unchanged file sections by default."),
    clientChoice(clientSettings, actions, "diffs", "diffColorScheme", "Diff Color Scheme", DIFF_COLOR_SCHEMES, "Choose red-green or blue-orange diff colors.", DIFF_COLOR_LABELS),
    clientBoolean(clientSettings, actions, "diffs", "proactivePanelsEnabled", "Open Panels Proactively", "Open pull request and changes panels when agents complete relevant work."),
    section("diffs", "pull-requests", "Pull requests"),
    clientBoolean(clientSettings, actions, "diffs", "pullRequestLinksOpenInApp", "Open PR Links In App", "Open pull request links in T3 instead of the system browser when possible."),
  );

  rows.push(
    section("worktrees", "creation", "Creation", "Where and how agent worktrees are created."),
    serverText(state, actions, "worktrees", "worktreesDirectory", "Worktrees Directory", "Base directory where new agent worktrees are created."),
    serverBoolean(state, actions, "worktrees", "newWorktreesStartFromOrigin", "Start From Remote Origin", "Use the latest commit of the base branch’s tracked remote branch when creating worktrees."),
    serverChoice(state, actions, "worktrees", "worktreeSubmodules", "Worktree Submodules", WORKTREE_SUBMODULES, "Choose how git submodules are initialized in new worktrees.", "recursive", ["Recursive", "Top-level", "None"]),
    serverBoolean(state, actions, "worktrees", "defaultAutoPull", "Default Auto-Pull", "Pull the base branch before creating new worktrees."),
    section("worktrees", "branches", "Branches", "Branch names for agent worktrees."),
    serverChoice(state, actions, "worktrees", "branchNamingMode", "Worktree branch naming", BRANCH_NAMING_MODES, "Choose static prefixes, model-generated semantic names, or custom instructions.", "static", BRANCH_NAMING_LABELS),
    ...(serverSettings.branchNamingMode === "static"
      ? [serverText(state, actions, "worktrees", "branchNamePrefix", "Branch Name Prefix", "Prefix used for statically generated worktree branches.")]
      : []),
    ...(serverSettings.branchNamingMode === "custom"
      ? [serverText(state, actions, "worktrees", "branchNameInstructions", "Branch Naming Instructions", "Custom instructions for model-generated branch names. Paste preserves newlines; they appear as ⏎ in the terminal editor.")]
      : []),
  );

  const compactIdleThreads = (serverSettings as unknown as Record<string, unknown>).compactIdleThreads;
  const idleCompactionFallback = typeof compactIdleThreads === "string"
    ? compactIdleThreads
    : compactIdleThreads === true ? "beforeCacheExpires" : "onReturn";
  const writingStyle = unknownRecord(serverSettings.sourceControlWritingStyle) ?? {};
  const WRITING_MODES = ["repo_conventions", "conventional_commits", "custom"] as const;
  const writingMode = WRITING_MODES.find((mode) => mode === writingStyle.mode) ?? "repo_conventions";
  const writingModeIndex = WRITING_MODES.indexOf(writingMode);
  const customInstructions = typeof writingStyle.customInstructions === "string" ? writingStyle.customInstructions : "";
  const followTemplates = writingStyle.followChangeRequestTemplates !== false;
  // The whole struct is written back so no sibling field is dropped.
  const writeWritingStyle = (patch: Record<string, unknown>) =>
    updateServerSettings(actions, {
      sourceControlWritingStyle: {
        mode: writingMode,
        customInstructions,
        followChangeRequestTemplates: followTemplates,
        ...patch,
      },
    }, settingsEnvironmentId(state));
  rows.push(
    section("source-control", "repository", "Repository defaults", "Merge and writing behavior used for source control operations."),
    serverChoice(state, actions, "source-control", "pullRequestMergeMethod", "PR Merge Method", MERGE_METHODS, "Default method used when merging pull requests.", "merge", MERGE_METHOD_LABELS),
    serverBoolean(state, actions, "source-control", "removeAgentCreditsOnMerge", "Remove Agent Credits on Merge", "Strip agent attribution when composing merge commit content."),
    section("source-control", "writing", "Writing & review", "Commit and pull-request writing assistance."),
    row({
      id: "server.sourceControlWritingStyle",
      category: "source-control",
      kind: "choice",
      label: "Writing Style",
      valueText: ["Repo conventions", "Conventional Commits", "Custom"][writingModeIndex] ?? "Repo conventions",
      description: "How commit messages and pull-request text are written.",
      scope: "Server",
      searchTerms: ["writing style commit message pull request conventional commits repo conventions custom"],
      run: (direction = 1) => writeWritingStyle({
        mode: WRITING_MODES[(writingModeIndex + direction + WRITING_MODES.length) % WRITING_MODES.length] ?? "repo_conventions",
      }),
    }),
    ...(writingMode === "custom"
      ? [row({
          id: "server.sourceControlWritingStyle.customInstructions",
          category: "source-control",
          kind: "text",
          label: "Writing Instructions",
          valueText: customInstructions.length > 0 ? customInstructions : "empty",
          description: "Custom instructions for commit and pull-request text.",
          scope: "Server",
          searchTerms: ["writing instructions custom commit pull request"],
          textValue: customInstructions,
          saveText: (value) => writeWritingStyle({ customInstructions: value.trim() }),
        })]
      : []),
    row({
      id: "server.sourceControlWritingStyle.followChangeRequestTemplates",
      category: "source-control",
      kind: "boolean",
      label: "Follow PR Templates",
      valueText: followTemplates ? "On" : "Off",
      description: "Fill repository pull-request templates when they exist.",
      scope: "Server",
      searchTerms: ["pull request template follow change request"],
      run: () => writeWritingStyle({ followChangeRequestTemplates: !followTemplates }),
    }),
    serverBoolean(state, actions, "source-control", "reviewGuidesEnabled", "Review Guides", "Add a Guide tab to pull requests. An agent explains the changes and points out decisions that need review."),
    ...(serverSettings.reviewGuidesEnabled
      ? [serverText(state, actions, "source-control", "reviewGuideInstructions", "Review Guide Instructions", "Custom instructions used when generating review guides.")]
      : []),
  );

  const snoozeRows = serverSettings.snoozePresets.map((preset, index): SettingRow =>
    info(
      "threads",
      `snooze-${index}`,
      `Snooze preset ${index + 1}`,
      preset.kind === "after" ? `after ${preset.minutes}m` : `${preset.day} ${preset.time}`,
      "Offered by the thread snooze action.",
    ),
  );

  const autoSettleDays = typeof serverSettings.sidebarAutoSettleAfterDays === "number" ? serverSettings.sidebarAutoSettleAfterDays : null;
  rows.push(
    section("threads", "new-projects", "New projects", "Defaults for adding projects and creating threads."),
    serverChoice(state, actions, "threads", "defaultThreadEnvMode", "Default Thread Environment", THREAD_ENV_MODES, "Choose whether new threads start locally or in a worktree.", "local", ["Local", "Worktree"]),
    serverText(state, actions, "threads", "addProjectBaseDirectory", "Add Project Base Directory", "Directory where the project picker starts when adding a project."),
    serverBoolean(state, actions, "threads", "ghqCloneLayout", "GHQ Clone Layout", "Clone repositories into host/owner/repository folders."),
    section("threads", "text-generation", "Text generation"),
    serverText(state, actions, "threads", "threadTitleInstructions", "Thread Title Instructions", "Custom instructions used when generating thread titles. Paste preserves newlines; they appear as ⏎ in the terminal editor."),
    serverChoice(state, actions, "threads", "idleCompaction", "Idle Compaction Mode", IDLE_COMPACTION_MODES, "Choose when idle threads compact their context.", idleCompactionFallback, IDLE_COMPACTION_LABELS),
    section("threads", "usage-limits", "Usage limits"),
    serverBoolean(state, actions, "threads", "autoResumeLimitedThreads", "Auto-resume Limited Threads", "Resume threads automatically when usage capacity returns."),
    serverBoolean(state, actions, "threads", "snoozeLimitedThreads", "Snooze Limited Threads", "Snooze threads that hit provider usage limits."),
    section("threads", "auto-settle", "Auto-settle"),
    serverBoolean(state, actions, "threads", "sidebarAutoSettleOnMerge", "Auto-settle merged threads", "Settle a thread when its pull request merges. Closed pull requests still settle automatically."),
    row({
      id: "server.sidebarAutoSettleAfterDays.enabled",
      category: "threads",
      kind: "boolean",
      label: "Auto-settle inactive threads",
      valueText: autoSettleDays === null ? "Off" : "On",
      description: "Sidebar threads with no activity for the configured number of days settle automatically.",
      scope: "Server",
      searchTerms: ["auto settle inactive threads sidebar days"],
      run: () => updateServerSettings(actions, { sidebarAutoSettleAfterDays: autoSettleDays === null ? DEFAULT_AUTO_SETTLE_DAYS : null }, settingsEnvironmentId(state)),
    }),
    ...(autoSettleDays !== null
      ? [
          numberTextRow(state, actions, {
            category: "threads",
            key: "sidebarAutoSettleAfterDays",
            label: "Days of inactivity before auto-settle",
            description: "Any new activity un-settles a thread automatically.",
            suffix: " days",
            minimum: 1,
            maximum: 90,
          }),
          serverBoolean(state, actions, "threads", "sidebarAutoSettleKeepPullRequests", "Keep threads with a PR", "Inactivity does not settle threads with a pull request. Merge and close still do."),
        ]
      : []),
    section("threads", "snooze", "Snooze", "Preset targets offered by the thread snooze action."),
    ...snoozeRows,
  );

  rows.push(...projectRows(state, actions));
  rows.push(...environmentRows(state, actions));

  rows.push(
    section("labs", "labs", "Labs", "Experimental features that may change or be removed."),
    serverBoolean(state, actions, "labs", "workflowsEnabled", "Workflows", "Enable durable workflow runs and automation."),
    serverBoolean(state, actions, "labs", "promptSuggestionsEnabled", "Suggest Next Prompt", "Show model-generated next prompt suggestions."),
    serverBoolean(state, actions, "labs", "mcpGatewayEnabled", "MCP Gateway", "Expose MCP tools through the T3 gateway."),
    serverBoolean(state, actions, "labs", "guestSharingEnabled", "Guest Links", "Allow guest links for this machine's threads."),
    serverBoolean(state, actions, "labs", "linkedEnvironmentsEnabled", "Linked Environments", "Allow links and tasks across this user's other machines."),
    serverBoolean(state, actions, "labs", "enableAgentBrowserAccess", "Agent Browser Access", "Allow agents to open and drive browser previews."),
    serverBoolean(state, actions, "labs", "enablePreviewTunnel", "Preview Tunnel", "Allow remote preview tunnels for browser access."),
    section("labs", "sidebar", "Boring sidebar", "Project-grouped sidebar experiment."),
    clientBoolean(clientSettings, actions, "labs", "boringSidebarEnabled", "Boring Sidebar (Projects)", "Group the sidebar by project instead of the inbox layout."),
    ...(clientSettings.boringSidebarEnabled
      ? [clientBoolean(clientSettings, actions, "labs", "boringSidebarMultilineRows", "Two-line Folder Rows", "Show branch and pull request details on a second folder row.")]
      : []),
  );

  rows.push(...diagnosticsRows(state, actions));

  rows.push(
    section("about", "about", "App", "Version, runtime, and terminal-client storage information."),
    info("about", "version", "T3 TUI version", TUI_VERSION, "Terminal interface for T3 Code."),
    info("about", "runtime", "Runtime", typeof Bun !== "undefined" ? `Bun ${Bun.version}` : `Node ${process.version}`),
    section("about", "legal", "Legal"),
    info("about", "license", "License", "MIT (T3 Code); trademarks are not covered by the MIT license."),
  );

  return rows;
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function searchScore(query: string, row: SettingRow): number | null {
  const needle = normalizeSearchText(query);
  if (!needle) return null;
  const title = normalizeSearchText(row.label);
  const category = normalizeSearchText(settingsCategoryLabel(row.category));
  const description = normalizeSearchText(row.description ?? "");
  const keywords = normalizeSearchText((row.searchTerms ?? []).join(" "));
  if (title === needle) return 120;
  if (title.startsWith(needle)) return 100 - title.length * 0.01;
  if (title.includes(needle)) return 82 - title.indexOf(needle) * 0.05;
  if (category.includes(needle)) return 55;
  if (description.includes(needle)) return 42 - description.indexOf(needle) * 0.03;
  if (keywords.includes(needle)) return 34 - keywords.indexOf(needle) * 0.02;
  return null;
}

export interface SettingsSearchResult {
  readonly id: string;
  readonly title: string;
  readonly category: SettingsCategoryValue;
  readonly categoryLabel: string;
  readonly categoryIcon: string;
  readonly description?: string;
  readonly rowId?: string;
  readonly score: number;
}

export function searchSettingsRows(
  query: string,
  rows: readonly SettingRow[],
): readonly SettingsSearchResult[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const results = new Map<string, SettingsSearchResult>();
  for (const category of SETTINGS_CATEGORIES) {
    const haystack = normalizeSearchText(`${category.label} ${category.group} settings`);
    const needle = normalizeSearchText(trimmed);
    if (needle && haystack.includes(needle)) {
      results.set(`category:${category.value}`, {
        id: `category:${category.value}`,
        title: category.label,
        category: category.value,
        categoryLabel: category.label,
        categoryIcon: settingsCategoryIcon(category.value),
        description: `${category.group} settings`,
        score: 48,
      });
    }
  }
  for (const setting of rows) {
    if (setting.kind === "section" || setting.kind === "info") continue;
    if (setting.id === PROVIDERS_FILTER_ROW_ID || setting.id.startsWith("favorite.")) continue;
    const score = searchScore(trimmed, setting);
    if (score === null) continue;
    const existing = results.get(setting.id);
    if (existing && existing.score >= score) continue;
    results.set(setting.id, {
      id: `row:${setting.id}`,
      title: setting.label,
      category: setting.category,
      categoryLabel: settingsCategoryLabel(setting.category),
      categoryIcon: settingsCategoryIcon(setting.category),
      ...(setting.description === undefined ? {} : { description: setting.description }),
      rowId: setting.id,
      score,
    });
  }
  return [...results.values()]
    .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title));
}
