import { readFileSync } from "node:fs";
import { effectiveSidebarRowLayout, sidebarRowLayoutSetAt } from "../../state/sidebarRowLayoutDefault.ts";
import { basename, join } from "node:path";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  resolveProviderInstanceEnabled,
  T3Features,
  T3Providers,
  T3Shared,
  T3State,
  type ClientSettings,
  type ServerSettings,
} from "../../t3-bridge/index.ts";
import { formatMarkedText } from "../../platform/i18n.ts";
import { resolveRuneHighlightsLibPath } from "../../diff/runeBackend.ts";
import { getActiveKittyGraphicsCapability } from "../../platform/kittyGraphics.ts";
import { resolveNotificationProtocol } from "../../platform/terminalNotifications.ts";
import { resolveTuiConfigDir } from "../../platform/index.ts";
import { readThreadPopoutCommand, saveThreadPopoutCommand } from "../../platform/threadPopout.ts";
import { connectedEnvironmentsSupport, settingsScopeContextOf, type SettingsScopeContext } from "../../state/settingsScopeContext.ts";
import { keybindingsRows, type KeybindingRuleView } from "./keybindings.ts";
import { tuiKeymapRevision } from "../../platform/tuiKeymap.ts";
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
import { SETTINGS_CATEGORIES, type SettingsCategoryValue } from "./categories.ts";
import { isSettingsScopeRow, settingsScopeBoundaryNotice, settingsScopeRows } from "./scopeRows.ts";
import { detachedProvidersPageView, PROVIDERS_FILTER_ROW_ID, providersPageRows, type ProvidersPageView } from "./providers.ts";
import { providerAutoUpdateRow, providerHealthIntervalRow } from "./providerHealthInterval.ts";
import { archivedRows } from "./archived.ts";
import { projectsRows } from "./projects.ts";
import {
  clientSettingsOf,
  onOff,
  serverRowBinding,
  serverSettingsOf,
  settingsScopeModeOf,
  unknownRecord,
  updateClientSettings,
  type ServerRowBinding,
} from "./shared.ts";

export { SETTINGS_CATEGORIES, SETTINGS_CATEGORY_GROUPS, type SettingsCategoryValue } from "./categories.ts";

const CATEGORY_ICON_KEYS: Readonly<Record<SettingsCategoryValue, keyof UiIcons>> = {
  general: "categoryGeneral",
  appearance: "categoryAppearance",
  chat: "categoryChat",
  diffs: "categoryDiffs",
  keybindings: "categoryKeybindings",
  providers: "categoryProviders",
  threads: "categoryThreads",
  projects: "categoryProjects",
  "source-control": "categorySourceControl",
  worktrees: "categoryWorktrees",
  environments: "categoryEnvironments",
  maintenance: "categoryMaintenance",
  labs: "categoryLabs",
  about: "categoryAbout",
  archived: "categoryArchive",
  tui: "categoryTui",
};

export function settingsCategoryLabel(value: SettingsCategoryValue): string {
  return SETTINGS_CATEGORIES.find((category) => category.value === value)?.label ?? value;
}

/** Category glyph for the active icon style (`Nerd Font` or `Unicode`); both sets are width-1 safe. */
export function settingsCategoryIcon(value: SettingsCategoryValue): string {
  return uiIcons()[CATEGORY_ICON_KEYS[value]];
}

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
  | "environment";

export interface SettingRow {
  readonly id: string;
  readonly category: SettingsCategoryValue;
  readonly kind: SettingRowKind;
  readonly label: string;
  readonly valueText?: string;
  readonly choiceLabels?: readonly string[];
  readonly description?: string;
  readonly searchTerms?: readonly string[];
  readonly textValue?: string;
  /** A text row's input placeholder, shown dimmed while the value or the draft is empty, as web's input shows it. */
  readonly placeholder?: string;
  /** The draft is masked while typed, as a password input. */
  readonly secretInput?: boolean;
  readonly validateText?: (value: string) => string | null;
  /** Rewrites the draft after each change, as web's `normalizeDraft` (a pasted folder path replaces the box). */
  readonly normalizeDraft?: (previous: string, next: string) => string;
  readonly keybinding?: KeybindingRuleView;
  /** Single-line row (no description line); keeps a long model list scannable. */
  readonly dense?: boolean;
  /** Written through the server; unavailable while the environment is not connected. */
  readonly serverScoped?: boolean;
  /** Shown but not changeable (offline server settings). */
  readonly readOnly?: boolean;
  /** Non-default rows can be reset with `r`. */
  reset?(): void;
  /** A provider instance in the Providers list. */
  readonly provider?: {
    readonly instanceId: string;
    readonly driver: string;
    readonly accentColor?: string;
    readonly displayName: string;
    readonly enabled: boolean;
    /** The instance the editor below the list shows. */
    readonly selected: boolean;
    /** The color of web's status dot. */
    readonly tone: "success" | "warning" | "danger" | "muted";
    /** The plan, the headline, or the running update's progress. */
    readonly status: string;
    readonly versionLabel?: string;
    /** An update or a problem with one, marked beside the version. */
    readonly versionNotice?: { readonly text: string; readonly warning: boolean };
  };
  /** A model in the selected provider's Models section. */
  readonly model?: {
    readonly instanceId: string;
    readonly slug: string;
    readonly name: string;
    readonly isCustom: boolean;
    readonly favorite: boolean;
    /** Hidden from the model picker. */
    readonly hidden: boolean;
    readonly capabilities: readonly string[];
    toggleFavorite?(): void;
    toggleHidden?(): void;
    moveUp?(): void;
    moveDown?(): void;
    edit?(): void;
    remove?(): void;
  };
  /** Left out of settings search: web's search has no item for it (an archived thread). */
  readonly searchable?: false;
  /** What search shows and matches in place of `label`, for a row that stands for another search item. */
  readonly searchTitle?: string;
  /** A second action, bound to `key` and drawn as `[label]` beside the control. */
  readonly secondary?: { readonly key: string; readonly label: string; run(): void };
  /** Enter or → on a provider row: show the instance in the editor. */
  open?(): void;
  run?(direction: 1 | -1): void;
  /** A save that resolves later keeps the draft open until it does; `false` keeps it for another try. */
  saveText?(value: string): void | boolean | Promise<boolean>;
}

interface RowInput {
  readonly id: string;
  readonly category: SettingsCategoryValue;
  readonly kind?: SettingRowKind;
  readonly label: string;
  readonly valueText?: string;
  readonly choiceLabels?: readonly string[];
  readonly description?: string;
  readonly searchTerms?: readonly string[];
  readonly textValue?: string;
  readonly validateText?: (value: string) => string | null;
  readonly normalizeDraft?: (previous: string, next: string) => string;
  readonly keybinding?: KeybindingRuleView;
  readonly dense?: boolean;
  readonly searchTitle?: string;
  readonly serverScoped?: boolean;
  readonly readOnly?: boolean;
  readonly reset?: () => void;
  readonly run?: (direction: 1 | -1) => void;
  readonly saveText?: (value: string) => void;
}

function row(input: RowInput): SettingRow {
  return {
    kind: "action",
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
    searchTerms: [label, valueText ?? "", description ?? ""],
  });
}

function action(
  category: SettingsCategoryValue,
  id: string,
  label: string,
  run: () => void,
  description: string,
): SettingRow {
  return row({
    id: `${category}:action:${id}`,
    category,
    kind: "action",
    label,
    description,
    searchTerms: [label, description],
    run,
  });
}

function clientResetFor(actions: TuiAppActions, key: string, current: unknown): { readonly reset?: () => void } {
  const fallback = (DEFAULT_CLIENT_SETTINGS as unknown as Record<string, unknown>)[key];
  if (fallback === undefined || Object.is(fallback, current)) return {};
  return { reset: () => updateClientSettings(actions, { [key]: fallback }) };
}

/** Server rows show where their value comes from, or why they cannot change, before the description. */
function scopedDescription(description: string, binding: ServerRowBinding): string {
  return binding.scopeNote === undefined ? description : `${binding.scopeNote} · ${description}`;
}

/**
 * A server row the page's scope cannot change keeps its value but loses every control. Selected
 * environments that disagree show "Mixed" instead of one of their values, as web's controls do.
 */
function boundRow(input: RowInput, binding: ServerRowBinding): SettingRow {
  const mixed = binding.mixed && (input.kind === "boolean" || input.kind === "choice" || input.kind === "text");
  const built = row({
    ...input,
    ...(mixed ? { valueText: MIXED_VALUE, ...(input.kind === "text" ? { textValue: "" } : {}) } : {}),
    serverScoped: true,
  });
  return binding.readOnly ? lockServerRow(built) : built;
}

export const MIXED_VALUE = "Mixed";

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
    searchTerms: [label, key, description],
    run: () => updateClientSettings(actions, { [key]: !current }),
    ...clientResetFor(actions, key, current),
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
  const binding = serverRowBinding(state, actions, category, { settingKeys: [key as keyof ServerSettings] });
  // A mixed switch reads as off, so flipping it turns every selected environment on (web ScopedSwitch).
  const current = !binding.mixed && (binding.settings as unknown as Record<string, unknown>)[key] === true;
  return boundRow({
    id: `server.${key}`,
    category,
    kind: "boolean",
    label,
    valueText: current ? "On" : "Off",
    description: scopedDescription(description, binding),
    searchTerms: [label, key, description],
    run: () => binding.write({ [key]: !current }),
    ...binding.resetFor(key, current),
  }, binding);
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
    searchTerms: [label, key, description, ...values, ...(labels ?? [])],
    run: (direction = 1) => {
      const next = values[(index + direction + values.length) % values.length] ?? current;
      updateClientSettings(actions, { [key]: next });
    },
    ...clientResetFor(actions, key, current),
  });
}

function serverChoice(
  state: TuiAppState,
  actions: TuiAppActions,
  category: SettingsCategoryValue,
  key: string,
  label: string,
  values: readonly string[],
  descriptions: string | readonly string[],
  fallback: string,
  labels?: readonly string[],
): SettingRow {
  const binding = serverRowBinding(state, actions, category, { settingKeys: [key as keyof ServerSettings] });
  const raw = (binding.settings as unknown as Record<string, unknown>)[key];
  const current = typeof raw === "string" && values.includes(raw) ? raw : fallback;
  const index = Math.max(0, values.indexOf(current));
  const display = labels?.[index] ?? current;
  const description = typeof descriptions === "string" ? descriptions : descriptions[index]!;
  return boundRow({
    id: `server.${key}`,
    category,
    kind: "choice",
    label,
    valueText: display,
    ...(labels === undefined ? {} : { choiceLabels: labels }),
    description: scopedDescription(description, binding),
    searchTerms: [label, key, description, ...values, ...(labels ?? [])],
    run: (direction = 1) => {
      const next = values[(index + direction + values.length) % values.length] ?? current;
      binding.write({ [key]: next });
    },
    ...binding.resetFor(key, current),
  }, binding);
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
  const binding = serverRowBinding(state, actions, category, { settingKeys: [key as keyof ServerSettings] });
  const raw = (binding.settings as unknown as Record<string, unknown>)[key];
  const current = typeof raw === "string" ? raw : "";
  return boundRow({
    id: `server.${key}`,
    category,
    kind: "text",
    label,
    valueText: current.length > 0 ? current : "empty",
    description: scopedDescription(description, binding),
    searchTerms: [label, key, description, current],
    textValue: current,
    ...(validateText === undefined ? {} : { validateText }),
    saveText: (value) => binding.write({ [key]: value.trim() }),
    ...binding.resetFor(key, current),
  }, binding);
}

const TIMESTAMP_FORMATS = ["locale", "12-hour", "24-hour"] as const;
const TIMESTAMP_LABELS = ["System default", "12-hour", "24-hour"] as const;
const NOTIFICATION_MODES = ["off", "notifications", "sound", "notifications-and-sound"] as const;
const NOTIFICATION_LABELS = ["Off", "Notifications only", "Sound only", "Notifications with sound"] as const;
/** Web's inline permission message: a terminal has no permission to ask for, only support it lacks. */
function notificationModeDescription(mode: ClientSettings["notificationMode"] | undefined): string {
  return (mode === "notifications" || mode === "notifications-and-sound") && resolveNotificationProtocol(process.env) === null
    ? "Notifications need iTerm2, Ghostty, WezTerm, Windows Terminal or kitty, outside tmux and screen. Sound only is still available."
    : "System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while T3 Code is open.";
}
const TOOL_CALL_VISIBILITIES = ["showAll", "hideSuccessful", "hideAll", "zen"] as const;
const TOOL_CALL_LABELS = ["Show all", "Hide successful", "Hide all", "Zen"] as const;
const SEND_SHORTCUTS = ["enter", "mod-enter-multiline", "mod-enter"] as const;
const SEND_SHORTCUT_MODIFIER = process.platform === "darwin" ? "⌘" : "Ctrl";
const SEND_SHORTCUT_LABELS = [
  "Enter",
  `${SEND_SHORTCUT_MODIFIER} + Enter for multiline prompts`,
  `${SEND_SHORTCUT_MODIFIER} + Enter always`,
] as const;
const SCREEN_READER_ANNOUNCEMENTS = ["status", "messages", "everything"] as const;
const SCREEN_READER_LABELS = ["Status only", "Status and messages", "Everything"] as const;
const SIDE_THREAD_OPEN_TARGETS = ["panel", "main"] as const;
const SIDE_THREAD_OPEN_LABELS = ["Side panel", "Main view"] as const;
const PROJECT_SORT_ORDERS = ["updated_at", "created_at", "manual"] as const;
const PROJECT_SORT_LABELS = ["Last user message", "Created at", "Manual"] as const;
const THREAD_ENV_MODES = ["local", "worktree"] as const;
const THREAD_ENV_LABELS = ["Current checkout", "New worktree"] as const;
const RUNTIME_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
const RUNTIME_MODE_LABELS = ["Supervised", "Auto-accept edits", "Auto", "Full access"] as const;
const RESPONSE_STREAMING_MODES = ["turn", "paragraph"] as const;
const RESPONSE_STREAMING_LABELS = ["Wait for the full response", "Show finished paragraphs"] as const;
const RESPONSE_STREAMING_DESCRIPTIONS = [
  "Text appears once the agent finishes its turn.",
  "Each paragraph or code block appears as soon as it is complete.",
] as const;
const WORKTREE_SUBMODULES = ["recursive", "top-level", "none"] as const;
const WORKTREE_SUBMODULE_LABELS = ["Recursive", "Top level only", "Skip"] as const;
const BRANCH_NAMING_MODES = ["static", "semantic", "custom"] as const;
const BRANCH_NAMING_LABELS = ["Static prefix", "Semantic prefix", "Custom instructions"] as const;
const MERGE_METHODS = ["last-selected", "merge", "squash", "rebase"] as const;
const MERGE_METHOD_LABELS = ["Last selected", "Merge", "Squash and merge", "Rebase and merge"] as const;
const BACKGROUND_ACTIVITY_PROFILES = ["balanced", "performance", "battery-saver"] as const;
const BACKGROUND_ACTIVITY_DESCRIPTIONS = [
  "Pauses probes for idle clients, locked hosts, or low power mode.",
  "Allows scoped background probes while any subscribed client remains connected.",
  "Also pauses background probes when the host or client is on battery.",
] as const;
const IDLE_COMPACTION_MODES = ["onReturn", "beforeCacheExpires", "off"] as const;
const IDLE_COMPACTION_LABELS = ["When you return", "Before the cache expires (beta)", "Never"] as const;

/**
 * Web's ScopedCompactIdleThreadsRow: the mode an older server keeps in `compactIdleThreads` reads
 * as one, and Reset writes the default mode, since `idleCompaction` itself has no default.
 */
function compactIdleThreadsRow(state: TuiAppState, actions: TuiAppActions): SettingRow {
  const binding = serverRowBinding(state, actions, "providers", { settingKeys: ["idleCompaction", "compactIdleThreads"] });
  const current = globalIdleCompaction(binding.settings);
  const { targets } = settingsScopeContextOf(state, settingsScopeModeOf("providers"));
  const scoped = T3Providers.ProviderAdvanced.scopedIdleCompaction(
    targets.length > 0 ? targets : [{ settings: binding.settings }],
  );
  // A server from before modes has only the on/off switch, so it cannot store "Never".
  const modes = IDLE_COMPACTION_MODES.filter((mode) => mode !== "off" || scoped.neverAvailable);
  const index = Math.max(0, modes.indexOf(current));
  const description =
    "When to compact an idle Claude thread over 200,000 tokens: after you return, just before its prompt cache expires, or never. Each Claude provider can override this.";
  return boundRow({
    id: "server.idleCompaction",
    category: "providers",
    kind: "choice",
    label: "Compact idle threads",
    valueText: IDLE_COMPACTION_LABELS[IDLE_COMPACTION_MODES.indexOf(current)] ?? current,
    choiceLabels: modes.map((mode) => IDLE_COMPACTION_LABELS[IDLE_COMPACTION_MODES.indexOf(mode)]!),
    description: scopedDescription(description, binding),
    searchTerms: ["Compact idle threads", "idleCompaction", description, ...IDLE_COMPACTION_MODES, ...IDLE_COMPACTION_LABELS],
    run: (direction = 1) => {
      const next = modes[(index + direction + modes.length) % modes.length];
      if (next !== undefined) binding.write({ idleCompaction: next });
    },
    ...binding.resetFor("idleCompaction", current, globalIdleCompaction(DEFAULT_SERVER_SETTINGS)),
  }, { ...binding, mixed: scoped.mixed });
}
const DIFF_COLOR_SCHEMES = ["red-green", "blue-orange"] as const;
const DIFF_COLOR_LABELS = ["Red & green (default)", "Blue & orange"] as const;
const CHAT_WIDTHS = ["comfortable", "wide", "full"] as const;
const CHAT_WIDTH_LABELS = ["Comfortable (default)", "Wide", "Full"] as const;
const PROJECT_GROUPING_MODES = ["repository", "repository_path", "separate"] as const;
const DEFAULT_AUTO_SETTLE_DAYS = 7;

/** Last non-`separate` project grouping, so flipping the switch off and on restores the previous mode. */
const lastEnabledProjectGroupingModes = new WeakMap<TuiAppActions, "repository" | "repository_path">();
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
    category: "tui",
    kind: "choice",
    label: "Theme Polarity",
    valueText: current === "system" ? "System" : current === "light" ? "Light" : "Dark",
    choiceLabels: ["System", "Light", "Dark"],
    description: "Use the terminal system polarity or force light or dark adaptive colors.",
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
    category: "tui",
    kind: "choice",
    label: "Icon Style",
    valueText: ICON_STYLE_LABELS[index] ?? "Unicode",
    choiceLabels: ICON_STYLE_LABELS,
    description: "Nerd Font glyphs need a patched terminal font; Unicode works everywhere. Saved on this device only.",
    searchTerms: ["icon style nerd font unicode glyphs symbols appearance terminal"],
    run: (direction = 1) => {
      const next = ICON_STYLES[(index + direction + ICON_STYLES.length) % ICON_STYLES.length] ?? "unicode";
      savePersistedTuiIconStyle(next);
      setActiveUiIconStyle(next, { overrideEnv: true });
    },
  });
}

/** The launch command `thread.popout` runs: terminal-local, like the icon style. */
function popoutCommandRow(): SettingRow {
  const current = readThreadPopoutCommand();
  return row({
    id: "tui.threads.popoutCommand",
    category: "tui",
    kind: "text",
    label: "Pop-out command",
    valueText: current.length > 0 ? current : "empty",
    description: "Run by Thread: Pop Out into Window to open a thread in another terminal, such as `tmux new-window`. Saved on this device only.",
    searchTerms: ["pop out popout window thread tmux terminal pane command"],
    textValue: current,
    saveText: (value) => saveThreadPopoutCommand(value),
  });
}

/** Cheap fingerprint of every non-`state` input that rows depend on; part of the UI row-memo key. */
export function settingsRowsVolatileKey(actions: TuiAppActions): string {
  const kitty = getActiveKittyGraphicsCapability(process.env);
  return `${readThreadPopoutCommand()}|${resolveUiIconStyle()}|${themePolarityOverrides.get(actions) ?? ""}|${kitty.probeStatus}|${tuiKeymapRevision()}`;
}

function diffLayoutRow(state: TuiAppState, actions: TuiAppActions): SettingRow {
  const current = state.settings.diffLayout;
  return row({
    id: "client.diffLayout",
    category: "diffs",
    kind: "choice",
    label: "Diff layout",
    valueText: current === "split" ? "Split" : "Stacked",
    description: "Show diffs stacked or side by side. The toggle in the diff toolbar changes this too.",
    searchTerms: ["diff layout unified split side by side stacked inline"],
    run: () => {
      const next = current === "split" ? "unified" : "split";
      actions.updateDiffLayout(next);
      updateClientSettings(actions, { diffLayout: next === "split" ? "split" : "stacked" });
    },
  });
}

function sidebarRowLayoutRows(clientSettings: ClientSettings, serverConfig: TuiAppState["serverConfig"], actions: TuiAppActions): SettingRow[] {
  const stored = effectiveSidebarRowLayout(clientSettings, serverConfig ?? null);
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
      category: "tui",
      kind: "choice",
      label: "Sidebar row layout",
      valueText: preset,
      choiceLabels: presets,
      description: "Preset arrangement of project, branch, pull request, and provider row items. Saved on this device only.",
      searchTerms: ["sidebar row layout thread rows preset branch project pull request"],
      run: (direction = 1) => {
        const index = Math.max(0, presets.indexOf(preset as (typeof presets)[number]));
        const next = presets[(index + direction + presets.length) % presets.length] ?? "Default";
        updateClientSettings(actions, { sidebarRowLayout: storedPreset(next), sidebarRowLayoutSetAt: sidebarRowLayoutSetAt(clientSettings, serverConfig ?? null) });
      },
    }),
    row({
      id: "client.sidebarBranchRow",
      category: "tui",
      kind: "boolean",
      label: "Sidebar branch row",
      valueText: branchHidden ? "Off" : "On",
      description: "Show branch and worktree information on sidebar thread rows.",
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
          sidebarRowLayoutSetAt: sidebarRowLayoutSetAt(clientSettings, serverConfig ?? null),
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
    readonly minimum?: number;
    readonly maximum?: number;
  },
): SettingRow {
  const binding = serverRowBinding(state, actions, input.category, { settingKeys: [input.key as keyof ServerSettings] });
  const raw = (binding.settings as unknown as Record<string, unknown>)[input.key];
  const current = typeof raw === "number" ? String(raw) : "";
  const validate = (value: string): string | null => {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return "Enter a whole number.";
    const parsed = Number.parseInt(trimmed, 10);
    if (input.minimum !== undefined && parsed < input.minimum) return `Enter at least ${input.minimum}.`;
    if (input.maximum !== undefined && parsed > input.maximum) return `Enter at most ${input.maximum}.`;
    return null;
  };
  return boundRow({
    id: `server.${input.key}`,
    category: input.category,
    kind: "text",
    label: input.label,
    valueText: current.length > 0 ? `${current}${input.suffix ?? ""}` : "empty",
    description: scopedDescription(input.description, binding),
    searchTerms: [input.label, input.key, input.description],
    textValue: current,
    validateText: validate,
    saveText: (value) => {
      const trimmed = value.trim();
      if (validate(trimmed) !== null) return;
      binding.write({ [input.key]: Number.parseInt(trimmed, 10) });
    },
    ...binding.resetFor(input.key, typeof raw === "number" ? raw : undefined),
  }, binding);
}

function environmentRows(state: TuiAppState, actions: TuiAppActions): SettingRow[] {
  const serverConfig = state.serverConfig ?? null;
  const capabilities = serverConfig
    ? Object.entries(serverConfig.environment.capabilities).filter(([, enabled]) => enabled === true).map(([name]) => name)
    : [];
  const rows: SettingRow[] = [
    section("environments", "connection", "Connection"),
    info("environments", "status", "Status", state.connection.phase, "Live connection state for the active environment."),
    info("environments", "server", "Server", state.connection.serverOrigin ?? "not configured", "WebSocket server origin currently in use."),
    info("environments", "environment", "Environment", state.connection.environmentName ?? state.settings.environmentName ?? "local", "Environment whose settings are being edited."),
    action("environments", "reconnect", "Reconnect now", () => actions.reconnect(), "Reconnect the active environment without restarting the TUI."),
    info("environments", "server-version", "Server version", serverConfig?.environment.serverVersion ?? "unknown", "Version reported by the connected T3 server."),
    info(
      "environments",
      "capabilities",
      "Capabilities",
      capabilities.length > 0 ? String(capabilities.length) : "not reported",
      capabilities.length > 0 ? `${capabilities.slice(0, 5).join(", ")}${capabilities.length > 5 ? ", …" : ""}` : undefined,
    ),
    section("environments", "environments", "Environments"),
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
      label: `${environment.environmentId === (state.activeEnvironmentId ?? environments[0]?.environmentId) ? "●" : "○"} ${environment.label ?? environment.environmentId}`,
      valueText: environment.phase,
      description: `${String(origin)} · choose to edit and browse this environment`,
      searchTerms: ["environment connection machine remote local reconnect", environment.label ?? "", environment.environmentId],
      run: () => actions.selectEnvironment?.(environment.environmentId),
    }));
  }
  return rows;
}

function maintenanceRows(state: TuiAppState, actions: TuiAppActions): SettingRow[] {
  return [
    section("maintenance", "background-activity", "Background activity"),
    serverChoice(state, actions, "maintenance", "backgroundActivityProfile", "Background activity", BACKGROUND_ACTIVITY_PROFILES, BACKGROUND_ACTIVITY_DESCRIPTIONS, "balanced", ["Balanced", "Performance", "Battery saver"]),
    serverBoolean(state, actions, "maintenance", "keepAwakeWhileAgentsWork", "Keep awake while agents work", "Stop the computer from going to sleep while agents are working, and let it sleep once they finish. Closing a laptop lid still puts it to sleep."),
  ];
}

/** Web's `LabsNotice` banner, gone once dismissed on this device. */
function labsNoticeRow(actions: TuiAppActions): SettingRow {
  return row({
    id: "client.labsWarningAccepted",
    category: "labs",
    kind: "action",
    label: "These are EXPERIMENTAL features.",
    valueText: "Dismiss",
    description: "Things here can break, change and disappear at any point",
    run: () => updateClientSettings(actions, { labsWarningAccepted: true }),
  });
}

/** Names the JavaScript runtime; a Porffor native binary reports itself instead of a stand-in Node version. */
function runtimeLabel(): string {
  const versions = process.versions as unknown as Record<string, string | undefined> | undefined;
  const porfforVersion = versions?.porffor;
  if (porfforVersion !== undefined) return `Porffor native ${porfforVersion}`;
  if (typeof Bun !== "undefined") return `Bun ${Bun.version}`;
  const executable = typeof process.execPath === "string" ? basename(process.execPath) : "";
  // The only non-Bun, non-Node way t3.tui runs is the compiled Porffor binary.
  if (executable.length > 0 && !/^(?:node|nodejs)(?:\.exe)?$/i.test(executable)) return `Porffor native binary (${process.platform}-${process.arch})`;
  return `Node ${process.version}`;
}

/** Every terminal-only item lives in the single TUI category; none of it exists in T3 Code web. */
function tuiRows(state: TuiAppState, actions: TuiAppActions): SettingRow[] {
  const kitty = getActiveKittyGraphicsCapability(process.env);
  const configDir = resolveTuiConfigDir(process.env);
  return [
    section("tui", "interface", "Interface"),
    themePolarityRow(state, actions),
    iconStyleRow(),
    ...sidebarRowLayoutRows(clientSettingsOf(state), state.serverConfig, actions),
    section("tui", "runtime", "Runtime"),
    info("tui", "version", "TUI version", TUI_VERSION, "Terminal interface for T3 Code."),
    info("tui", "runtime", "Runtime", runtimeLabel()),
    info("tui", "ffi", "Native backends", undefined, `rune-highlights ${resolveRuneHighlightsLibPath() ? "native" : "fallback"} · ghostty-vt ${resolveGhosttyVtLibPath() ? "native" : "fallback"}`),
    info("tui", "kitty", "Kitty graphics", undefined, `${kitty.probeStatus} — ${kitty.reason}`),
    section("tui", "storage", "Storage"),
    info("tui", "config", "Config dir", undefined, `${configDir} (isolated from T3 userdata)`),
    info("tui", "session", "Session storage", undefined, join(configDir, "local-session.json")),
    info("tui", "cache", "Cache dir", undefined, join(configDir, "cache")),
    section("tui", "threads", "Threads"),
    popoutCommandRow(),
  ];
}

export interface BuildSettingsRowsOptions {
  /** The Providers page's selection, filter and confirm; a detached page shows its first instance. */
  readonly providers?: ProvidersPageView;
  /** The Keybindings page's search text. */
  readonly keybindingsQuery?: string;
  /** The Archive page's search text. */
  readonly archivedQuery?: string;
}
/** Read once at module load; never touched per render frame. */
const TUI_VERSION: string = tuiPackage.version;

/** Server-written rows are unusable (not silently applied to defaults) while the environment is offline. */
function lockServerRow(row: SettingRow): SettingRow {
  const { run: _run, saveText: _saveText, reset: _reset, ...rest } = row;
  return { ...rest, readOnly: true, serverScoped: true } as SettingRow;
}

interface DefaultModelCandidate {
  readonly instanceId: string;
  readonly model: string;
  readonly label: string;
}

function defaultModelCandidates(state: TuiAppState): readonly DefaultModelCandidate[] {
  const providers = state.serverConfig?.providers ?? [];
  const serverSettings = serverSettingsOf(state);
  if (providers.length > 0) {
    return providers.flatMap((provider) => {
      const instance = serverSettings.providerInstances?.[provider.instanceId];
      if (!resolveProviderInstanceEnabled(instance ?? { driver: provider.driver })) return [];
      const providerName = provider.displayName ?? provider.instanceId;
      return provider.models.map((model) => ({
        instanceId: provider.instanceId,
        model: model.slug,
        label: `${model.name} · ${providerName}`,
      }));
    });
  }
  return (state.settings.providerModels ?? []).map((option) => ({
    instanceId: option.instanceId ?? option.provider,
    model: option.model,
    label: `${option.label} · ${option.providerLabel}`,
  }));
}

/** Web words some rows for the project or checkout being edited. */
function isProjectScope(state: TuiAppState): boolean {
  const { kind } = settingsScopeContextOf(state, "scoped").scope;
  return kind === "project" || kind === "checkout";
}

function defaultModelRow(state: TuiAppState, actions: TuiAppActions): SettingRow {
  const candidates = defaultModelCandidates(state);
  const binding = serverRowBinding(state, actions, "threads", { settingKeys: ["defaultModelSelection"] });
  const selection = unknownRecord(binding.settings.defaultModelSelection);
  const selectedInstance = typeof selection?.instanceId === "string" ? selection.instanceId : state.settings.defaultProvider;
  const selectedModel = typeof selection?.model === "string" ? selection.model : state.settings.defaultModel;
  const index = candidates.findIndex((candidate) =>
    candidate.model === selectedModel && (selectedInstance === undefined || candidate.instanceId === selectedInstance));
  const current = index >= 0 ? candidates[index] : undefined;
  const description = isProjectScope(state)
    ? "Model for new threads in this project."
    : selection === null
      ? "New threads use the current thread’s model or your last pick, then the model shown here. Projects can override this."
      : "Default model for new threads. Projects can override it.";
  return boundRow({
    id: "server.defaultModelSelection",
    category: "threads",
    kind: "choice",
    label: "Model",
    searchTitle: "Default model",
    valueText: current?.label ?? selectedModel ?? "Not selected",
    description: scopedDescription(description, binding),
    searchTerms: ["default model new threads provider selection", ...candidates.map((candidate) => candidate.label)],
    run: (direction = 1) => {
      if (candidates.length === 0) return;
      const next = candidates[(Math.max(0, index) + (index < 0 ? 0 : direction) + candidates.length) % candidates.length];
      if (!next) return;
      binding.write({ defaultModelSelection: { instanceId: next.instanceId, model: next.model } } as never);
    },
    ...binding.resetFor("defaultModelSelection", selection, null),
  }, binding);
}

function mergeMethodRow(state: TuiAppState, actions: TuiAppActions): SettingRow {
  const binding = serverRowBinding(state, actions, "source-control", { settingKeys: ["pullRequestMergeMethod"] });
  const raw: unknown = binding.settings.pullRequestMergeMethod;
  const current = typeof raw === "string" && (MERGE_METHODS as readonly string[]).includes(raw) && raw !== "last-selected" ? raw : "last-selected";
  const index = Math.max(0, (MERGE_METHODS as readonly string[]).indexOf(current));
  return boundRow({
    id: "server.pullRequestMergeMethod",
    category: "source-control",
    kind: "choice",
    label: "Default merge method",
    valueText: MERGE_METHOD_LABELS[index] ?? "Last selected",
    choiceLabels: MERGE_METHOD_LABELS,
    description: scopedDescription(
      isProjectScope(state)
        ? "Pull requests in this project start with this method."
        : "Pull requests start with this method. Last selected reuses whatever you chose most recently on this device.",
      binding,
    ),
    searchTerms: ["default merge method pull request squash rebase merge commit last selected", ...MERGE_METHOD_LABELS],
    run: (direction = 1) => {
      const next = MERGE_METHODS[(index + direction + MERGE_METHODS.length) % MERGE_METHODS.length] ?? "last-selected";
      binding.write({ pullRequestMergeMethod: next === "last-selected" ? null : next } as never);
    },
    ...binding.resetFor("pullRequestMergeMethod", current === "last-selected" ? null : current, null),
  }, binding);
}

function projectGroupingRow(clientSettings: ClientSettings, actions: TuiAppActions): SettingRow {
  const stored = clientSettings.sidebarProjectGroupingMode;
  const mode = (PROJECT_GROUPING_MODES as readonly string[]).includes(stored) ? stored : "repository";
  const grouped = mode !== "separate";
  if (grouped) lastEnabledProjectGroupingModes.set(actions, mode as "repository" | "repository_path");
  return row({
    id: "client.sidebarProjectGroupingMode",
    category: "general",
    kind: "boolean",
    label: "Project grouping",
    valueText: onOff(grouped),
    description: "Combine matching repositories across environments.",
    searchTerms: ["project grouping repository sidebar combine environments", "sidebarProjectGroupingMode"],
    run: () => updateClientSettings(actions, {
      sidebarProjectGroupingMode: grouped ? "separate" : lastEnabledProjectGroupingModes.get(actions) ?? "repository",
    }),
    ...clientResetFor(actions, "sidebarProjectGroupingMode", mode),
  });
}

/** Web's follow-up description names the chord that does the opposite, which depends on the send shortcut. */
function followUpDescription(sendShortcut: ClientSettings["sendShortcut"] | undefined): string {
  const mod = SEND_SHORTCUT_MODIFIER;
  const chord =
    sendShortcut === "mod-enter-multiline"
      ? `${mod} + Enter for single-line prompts or ${mod} + Shift + Enter for multiline prompts`
      : sendShortcut === "mod-enter"
        ? `${mod} + Shift + Enter`
        : `${mod} + Enter`;
  return `Queue follow-ups while the agent runs or steer the current run. Press ${chord} to do the opposite for one message.`;
}

function diffFileStateRow(clientSettings: ClientSettings, actions: TuiAppActions): SettingRow {
  const collapsed = clientSettings.diffFilesCollapsed === true;
  return row({
    id: "client.diffFilesCollapsed",
    category: "diffs",
    kind: "choice",
    label: "Default diff file state",
    valueText: collapsed ? "Collapsed" : "Expanded",
    choiceLabels: ["Expanded", "Collapsed"],
    description: "Start with files expanded or collapsed when opening diffs or a pull request's Code tab.",
    searchTerms: ["default diff file state expanded collapsed", "diffFilesCollapsed"],
    run: () => updateClientSettings(actions, { diffFilesCollapsed: !collapsed }),
    ...clientResetFor(actions, "diffFilesCollapsed", collapsed),
  });
}

function showWorktreesDirectory(context: SettingsScopeContext): boolean {
  return context.scope.kind !== "project" && context.scope.kind !== "checkout" && connectedEnvironmentsSupport(context, "worktreesDirectory");
}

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

  const notificationsOff = (clientSettings.notificationMode ?? "off") === "off";
  const onlyWhenNeeded = clientBoolean(clientSettings, actions, "general", "notificationsOnlyWhenNeeded", "Only when a thread needs you", "Approvals, questions and failures. Finished turns stay quiet.");
  const { run: _run, reset: _reset, ...disabledOnlyWhenNeeded } = onlyWhenNeeded;
  rows.push(
    section("general", "notifications", "Notifications"),
    clientChoice(clientSettings, actions, "general", "notificationMode", "Thread notifications", NOTIFICATION_MODES, notificationModeDescription(clientSettings.notificationMode), NOTIFICATION_LABELS),
    notificationsOff ? { ...disabledOnlyWhenNeeded, readOnly: true } : onlyWhenNeeded,
    clientBoolean(clientSettings, actions, "general", "inAppNotificationsEnabled", "In-app notifications", "Show a toast when another thread finishes, fails, or needs input or approval while this app has focus."),
    section("general", "sidebar", "Sidebar"),
    projectGroupingRow(clientSettings, actions),
    clientChoice(clientSettings, actions, "general", "sidebarProjectSortOrder", "Project order", PROJECT_SORT_ORDERS, "Order of projects in the sidebar project picker and command palette.", PROJECT_SORT_LABELS),
    clientBoolean(clientSettings, actions, "general", "sidebarWorkingShelfEnabled", "Working section", "Fold working and monitoring threads into a Working section. They return to the top of the inbox when they need you. The boring sidebar in Labs has no Working section."),
    section("general", "confirmations", "Confirmations"),
    clientBoolean(clientSettings, actions, "general", "confirmThreadUnpin", "Unpin confirmation", "Ask before unpinning a thread from the pinned section."),
    clientBoolean(clientSettings, actions, "general", "confirmThreadArchive", "Archive confirmation", "Require a second click on the inline archive action before a thread is archived."),
    clientBoolean(clientSettings, actions, "general", "confirmThreadDelete", "Delete confirmation", "Ask before deleting a thread and its chat history."),
    clientBoolean(clientSettings, actions, "general", "confirmTerminalClose", "Terminal close confirmation", "Ask before closing terminals and stopping their running processes."),
    section("general", "display", "Display"),
    clientChoice(clientSettings, actions, "general", "timestampFormat", "Time format", TIMESTAMP_FORMATS, "System default follows your browser or OS clock preference.", TIMESTAMP_LABELS),
  );

  rows.push(
    section("appearance", "interface", "Interface"),
    clientBoolean(clientSettings, actions, "appearance", "sharedPanelWidth", "Shared panel width", "Keep the right panel the same width on every thread."),
    clientChoice(clientSettings, actions, "appearance", "chatWidth", "Chat width", CHAT_WIDTHS, "Set how wide messages and the composer can grow on large screens.", CHAT_WIDTH_LABELS),
    clientBoolean(clientSettings, actions, "appearance", "wordWrap", "Word wrap", "Wrap long lines in code blocks, diffs, and file previews by default."),
    clientBoolean(clientSettings, actions, "appearance", "mathRenderingEnabled", "Render math", "Typeset LaTeX math, such as $x^2$ or \\[x^2\\], in messages and Markdown previews. The composer keeps TeX source editable."),
  );

  rows.push(
    section("chat", "opening-threads", "Opening threads"),
    clientBoolean(clientSettings, actions, "chat", "openThreadsAtLastUserMessage", "Open threads at your last message", "Show your last message at the top with the reply below it, instead of jumping to the end."),
    section("chat", "composer", "Composer"),
    clientBoolean(clientSettings, actions, "chat", "composerRichTextEnabled", "Rich text composer", "Show formatted Markdown as you type."),
    clientChoice(clientSettings, actions, "chat", "sendShortcut", "Send shortcut", SEND_SHORTCUTS, "Choose when Enter sends a prompt or inserts a new line", SEND_SHORTCUT_LABELS),
    clientBoolean(clientSettings, actions, "chat", "showSkillsInSlashMenu", "Show skills in slash menu", "Also include skills in the / command menu. Skills always appear when you type $."),
    section("chat", "follow-ups", "Follow-ups"),
    clientChoice(clientSettings, actions, "chat", "followUpBehavior", "Follow-up behavior", ["steer", "queue"], followUpDescription(clientSettings.sendShortcut), ["Steer", "Queue"]),
    section("chat", "side-chats", "Subagents and side chats"),
    clientChoice(clientSettings, actions, "chat", "sideThreadOpenTarget", "Open subagents and side chats in", SIDE_THREAD_OPEN_TARGETS, "Where a click opens a subagent, a side chat, or a thread on a linked environment.", SIDE_THREAD_OPEN_LABELS),
    section("chat", "file-links", "File links"),
    clientChoice(clientSettings, actions, "chat", "fileLinkOpenTarget", "Open file links in", ["dialog", "panel"], "Where a click on a file in the chat opens it. The dialog leaves the side panel as it is.", ["Dialog", "Side panel"]),
    section("chat", "activity", "Activity"),
    clientChoice(clientSettings, actions, "chat", "toolCallVisibility", "Tool calls in chat", TOOL_CALL_VISIBILITIES, "Hide the commands, edits, and searches agents run. Hide successful keeps failures. Zen shows only final answers. Approvals, questions, and errors always show.", TOOL_CALL_LABELS),
    section("chat", "screen-reader", "Screen reader"),
    clientChoice(clientSettings, actions, "chat", "screenReaderAnnouncements", "Screen reader announcements", SCREEN_READER_ANNOUNCEMENTS, "What a screen reader hears from the open thread: a turn starting, needing you, and ending. Status and messages adds what the agent writes before its last message. Everything adds each step.", SCREEN_READER_LABELS),
    clientBoolean(clientSettings, actions, "chat", "screenReaderWindowTitle", "Screen reader window title", "Start the window title with the thread's status, like Needs approval, and its name, so screen readers read them first when you switch apps. Taskbars, shared screens, and time trackers see it too."),
  );

  rows.push(
    ...providersPageRows(state, actions, options.providers ?? detachedProvidersPageView(), () => [
      section("providers", "advanced", "Advanced"),
      providerAutoUpdateRow(state, actions),
      providerHealthIntervalRow(state, actions),
      compactIdleThreadsRow(state, actions),
    ]),
  );
  rows.push(...keybindingsRows(state, actions, options.keybindingsQuery ?? ""));

  rows.push(
    section("diffs", "diffs", "Diffs"),
    diffLayoutRow(state, actions),
    clientBoolean(clientSettings, actions, "diffs", "diffIgnoreWhitespace", "Hide whitespace changes", "Set whether the diff panel ignores whitespace-only edits by default."),
    diffFileStateRow(clientSettings, actions),
    clientChoice(clientSettings, actions, "diffs", "diffColorScheme", "Diff colors", DIFF_COLOR_SCHEMES, "Choose colors for additions and deletions, including change counts.", DIFF_COLOR_LABELS),
    section("diffs", "pull-requests", "Pull requests"),
    clientBoolean(clientSettings, actions, "diffs", "proactivePanelsEnabled", "Open subagents, pull requests, and changes panels proactively", "Open active subagents and linked pull requests first. Otherwise, open Changes for edits to at least 3 files or 50 lines."),
    clientBoolean(clientSettings, actions, "diffs", "pullRequestLinksOpenInApp", "Open pull requests in T3 Code", "Clicking a pull request link opens it in T3 Code. Turn off to open pull request links like any other link, on your git host."),
  );

  rows.push(
    section("worktrees", "creation", "Creation"),
    // Web hides the row in a project scope and while an environment in scope cannot move its worktrees.
    ...(showWorktreesDirectory(settingsScopeContextOf(state, settingsScopeModeOf("worktrees")))
      ? [{
          ...serverText(state, actions, "worktrees", "worktreesDirectory", "Worktree location", "Folder where new worktrees are created, on any drive, such as D:\\worktrees or ~/worktrees. Existing worktrees stay where they are. Leave empty to use the T3 home folder."),
          normalizeDraft: T3Shared.PathShared.resolvePastedPath,
        }]
      : []),
    serverBoolean(state, actions, "worktrees", "newWorktreesStartFromOrigin", "Start from remote", "Uses the latest commit of the base branch’s tracked remote branch, even if its name differs. Otherwise uses the same-named branch on origin. Uses your local branch if that remote branch is missing."),
    serverChoice(state, actions, "worktrees", "worktreeSubmodules", "Submodules", WORKTREE_SUBMODULES, isProjectScope(state) ? "How new worktrees in this project populate git submodules." : "How new worktrees populate git submodules. Projects and their t3.json can override it.", "recursive", WORKTREE_SUBMODULE_LABELS),
    section("worktrees", "branches", "Branches"),
    serverChoice(state, actions, "worktrees", "branchNamingMode", "Worktree branch naming", BRANCH_NAMING_MODES, "Choose how new worktree branches are named from your first message.", "static", BRANCH_NAMING_LABELS),
    ...(serverSettings.branchNamingMode === "static"
      ? [serverText(state, actions, "worktrees", "branchNamePrefix", "Branch prefix", "For example, t3 or t3/ produces t3/add-search. Leave empty for no prefix.")]
      : []),
    ...(serverSettings.branchNamingMode === "custom"
      ? [serverText(state, actions, "worktrees", "branchNameInstructions", "Branch naming instructions", "Appended to the naming prompt. The model returns the complete branch name; no prefix or suffix is added. Paste preserves newlines; they appear as ⏎ in the terminal editor.")]
      : []),
  );

  const writingBinding = serverRowBinding(state, actions, "source-control", {
    settingKeys: ["sourceControlWritingStyle"],
    settingField: ["mode", "customInstructions"],
  });
  const instructionsBinding = serverRowBinding(state, actions, "source-control", {
    settingKeys: ["sourceControlWritingStyle"],
    settingField: "customInstructions",
  });
  const templatesBinding = serverRowBinding(state, actions, "source-control", {
    settingKeys: ["sourceControlWritingStyle"],
    settingField: "followChangeRequestTemplates",
  });
  const writingStyle = unknownRecord(writingBinding.settings.sourceControlWritingStyle) ?? {};
  const writingDefaults = DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle;
  const WRITING_MODES = ["repo_conventions", "conventional_commits", "custom"] as const;
  const writingMode = WRITING_MODES.find((mode) => mode === writingStyle.mode) ?? "repo_conventions";
  const writingModeIndex = WRITING_MODES.indexOf(writingMode);
  const customInstructions = typeof writingStyle.customInstructions === "string" ? writingStyle.customInstructions : "";
  const followTemplates = writingStyle.followChangeRequestTemplates !== false;
  // Web writes only the fields a control changes; the server and the project planner fill the rest.
  const writeWritingStyle = (binding: ServerRowBinding, patch: Record<string, unknown>) =>
    binding.write({ sourceControlWritingStyle: patch } as never);
  const WRITING_LABELS = ["Repository conventions", "Conventional Commits", "Custom instructions"] as const;
  const WRITING_DESCRIPTIONS = [
    "Commit messages and pull request titles and descriptions match each project's history.",
    "Conventional Commit prefixes, with short pull request titles and descriptions.",
    "Your instructions shape commit messages and pull request titles and descriptions.",
  ] as const;
  rows.push(
    section("source-control", "repositories", "Repositories"),
    serverBoolean(state, actions, "source-control", "defaultAutoPull", "Automatically pull", isProjectScope(state) ? "Keeps this project's default branch current when the checkout has no local changes or commits." : "Keeps the default branch current when the checkout has no local changes or commits. Projects can override it."),
    section("source-control", "commits-and-pull-requests", "Commits & pull requests"),
    mergeMethodRow(state, actions),
    serverBoolean(state, actions, "source-control", "removeAgentCreditsOnMerge", "Remove agent credits when merging", "Remove recognized agent credit lines from merge and squash messages on hosts that support it, keeping human co-authors. Includes auto-merge. Excludes merge queues, stack merges, and existing commits."),
    boundRow({
      id: "server.sourceControlWritingStyle",
      category: "source-control",
      kind: "choice",
      label: "Commit and pull request writing",
      valueText: WRITING_LABELS[writingModeIndex] ?? "Repository conventions",
      choiceLabels: WRITING_LABELS,
      description: scopedDescription(WRITING_DESCRIPTIONS[writingModeIndex]!, writingBinding),
      searchTerms: ["commit and pull request writing style conventional commits repository conventions custom instructions"],
      run: (direction = 1) => writeWritingStyle(writingBinding, {
        mode: WRITING_MODES[(writingModeIndex + direction + WRITING_MODES.length) % WRITING_MODES.length] ?? "repo_conventions",
        // The custom instructions field exists only in custom mode; leaving it carries its text along.
        ...(writingMode === "custom" ? { customInstructions: customInstructions.trim() } : {}),
      }),
      ...(writingBinding.reset === "override"
        ? writingBinding.resetFor("sourceControlWritingStyle", writingStyle)
        : writingBinding.reset === "own" && (writingMode !== writingDefaults.mode || customInstructions !== writingDefaults.customInstructions)
          ? { reset: () => writeWritingStyle(writingBinding, { mode: writingDefaults.mode, customInstructions: writingDefaults.customInstructions }) }
          : {}),
    }, writingBinding),
    ...(writingMode === "custom"
      ? [boundRow({
          id: "server.sourceControlWritingStyle.customInstructions",
          category: "source-control",
          kind: "text",
          label: "Custom instructions",
          valueText: customInstructions.length > 0 ? customInstructions : "empty",
          description: scopedDescription("Custom instructions for commit and pull-request text.", instructionsBinding),
          searchTerms: ["writing instructions custom commit pull request"],
          textValue: customInstructions,
          saveText: (value) => {
            const next = value.trim();
            if (next !== customInstructions) writeWritingStyle(instructionsBinding, { customInstructions: next });
          },
        }, instructionsBinding)]
      : []),
    boundRow({
      id: "server.sourceControlWritingStyle.followChangeRequestTemplates",
      category: "source-control",
      kind: "boolean",
      label: "Follow pull request templates",
      valueText: followTemplates ? "On" : "Off",
      description: scopedDescription("Use the repository's pull request template when it has one.", templatesBinding),
      searchTerms: ["pull request template follow change request"],
      run: () => writeWritingStyle(templatesBinding, { followChangeRequestTemplates: !followTemplates }),
      ...(templatesBinding.reset === "override"
        ? templatesBinding.resetFor("sourceControlWritingStyle", writingStyle)
        : templatesBinding.reset === "own" && (templatesBinding.mixed || followTemplates !== writingDefaults.followChangeRequestTemplates)
          ? { reset: () => writeWritingStyle(templatesBinding, { followChangeRequestTemplates: writingDefaults.followChangeRequestTemplates }) }
          : {}),
    }, templatesBinding),
    serverBoolean(state, actions, "source-control", "reviewGuidesEnabled", "Review guides (beta)", "Add a Guide tab to pull requests. An agent explains the changes and points out decisions that need review."),
    ...(serverSettings.reviewGuidesEnabled
      ? [serverText(state, actions, "source-control", "reviewGuideInstructions", "Review guide instructions", "Your preferences for review guides: what to show first, dwell on, or skip. The guide's format and coverage stay the same.")]
      : []),
  );

  const snoozeRows = serverSettings.snoozePresets.map((preset, index): SettingRow =>
    info(
      "threads",
      `snooze-${index}`,
      `Snooze preset ${index + 1}`,
      preset.kind === "after" ? `after ${preset.minutes}m` : `${preset.day} ${preset.time}`,
      "Choices in every snooze menu, listed soonest first. Weekdays mean the next one after today.",
    ),
  );

  const autoSettleBinding = serverRowBinding(state, actions, "threads", { settingKeys: ["sidebarAutoSettleAfterDays"] });
  const autoSettleDays = typeof autoSettleBinding.settings.sidebarAutoSettleAfterDays === "number"
    ? autoSettleBinding.settings.sidebarAutoSettleAfterDays
    : null;
  const projectScoped = isProjectScope(state);
  rows.push(
    section("threads", "new-projects", "New projects"),
    {
      ...serverText(state, actions, "threads", "addProjectBaseDirectory", "Add project starts in", "Leave empty to use \"~/\" when the Add Project browser opens."),
      normalizeDraft: T3Shared.PathShared.resolvePastedPath,
    },
    serverBoolean(state, actions, "threads", "ghqCloneLayout", "Clone into host folders", "Clones go to github.com/owner/repo under the folder above, like ghq."),
    section("threads", "new-threads", "New threads"),
    defaultModelRow(state, actions),
    serverChoice(state, actions, "threads", "defaultRuntimeMode", "Permissions", RUNTIME_MODES, projectScoped ? "Permissions for new threads in this project." : "Default permissions for new threads. Projects can override them.", "full-access", RUNTIME_MODE_LABELS),
    {
      ...serverChoice(state, actions, "threads", "defaultThreadEnvMode", "Workspace", THREAD_ENV_MODES, projectScoped ? "Where new threads in this project start." : "Where new threads start. Projects and their t3.json can override it.", "local", THREAD_ENV_LABELS),
      searchTitle: "Default workspace",
    },
    // Snooze presets are environment-wide, so a project scope leaves the section out.
    ...(projectScoped ? [] : [section("threads", "snooze", "Snooze"), ...snoozeRows]),
    section("threads", "usage-limits", "Usage limits"),
    serverBoolean(state, actions, "threads", "autoResumeLimitedThreads", "Resume after usage limits", "Automatically resume threads when their usage limits reset. You can cancel auto-resume in each thread."),
    serverBoolean(state, actions, "threads", "snoozeLimitedThreads", "Snooze until limits reset", "Snooze threads until their usage limits reset. Enable auto-resume to continue the agent after the reset."),
    section("threads", "auto-settle", "Auto-settle"),
    serverBoolean(state, actions, "threads", "sidebarAutoSettleOnMerge", "Auto-settle merged threads", "Settle a thread when its pull request merges. Closed pull requests still settle automatically."),
    boundRow({
      id: "server.sidebarAutoSettleAfterDays.enabled",
      category: "threads",
      kind: "boolean",
      label: "Auto-settle inactive threads",
      valueText: autoSettleDays === null ? "Off" : "On",
      description: scopedDescription("Sidebar threads with no activity for this long settle automatically.", autoSettleBinding),
      searchTerms: ["auto settle inactive threads sidebar days"],
      run: () => autoSettleBinding.write({ sidebarAutoSettleAfterDays: autoSettleDays === null ? DEFAULT_AUTO_SETTLE_DAYS : null } as never),
      ...autoSettleBinding.resetFor("sidebarAutoSettleAfterDays", autoSettleDays),
    }, autoSettleBinding),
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
    section("threads", "text-generation", "Text generation"),
    serverBoolean(state, actions, "threads", "promptSuggestionsEnabled", "Suggest next prompt", "Show a predicted next message in the empty composer after a turn, for providers that support it. Tab uses it on web and desktop, Space on mobile. Each is an extra cached request on your plan. Open threads may need a restart to pick up a change."),
    serverText(state, actions, "threads", "threadTitleInstructions", "Thread title instructions", "Appended to the prompt for new and regenerated thread titles. Paste preserves newlines; they appear as ⏎ in the terminal editor."),
    serverChoice(state, actions, "threads", "responseStreamingMode", "Response streaming", RESPONSE_STREAMING_MODES, RESPONSE_STREAMING_DESCRIPTIONS, "paragraph", RESPONSE_STREAMING_LABELS),
  );

  rows.push(...projectsRows(state, actions));
  rows.push(...environmentRows(state, actions));

  const labs = settingsScopeContextOf(state, settingsScopeModeOf("labs"));
  rows.push(
    ...(clientSettings.labsWarningAccepted === true ? [] : [labsNoticeRow(actions)]),
    section("labs", "beta", "Beta"),
    clientBoolean(clientSettings, actions, "labs", "foldBackgroundUpdates", "Fold background updates", "Fold short subagent and pull request updates once a newer reply replaces them. Expand the work duration to see them again."),
    clientBoolean(clientSettings, actions, "labs", "boringSidebarEnabled", "Boring sidebar (group by project)", "Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders."),
    ...(clientSettings.boringSidebarEnabled
      ? [clientBoolean(clientSettings, actions, "labs", "boringSidebarMultilineRows", "Two-line folder rows", "Show folder threads on two lines: the title, then the items you place on the sidebar thread card in Appearance.")]
      : []),
    serverBoolean(state, actions, "labs", "threadGroupsEnabled", "Thread groups", "In the sidebar, choose Add to group… or Move to group… (under Organize if shown). Forks and agent-started threads join automatically. Subagents stay separate."),
    serverBoolean(state, actions, "labs", "guestSharingEnabled", "Guest links", "Share a thread with a guest who watches it live in a browser and sends messages you approve. Needs T3 Connect: sign in and link this machine in Sharing & access. Turning it off stops every guest link."),
    serverBoolean(state, actions, "labs", "workflowsEnabled", "Workflows", "Run multi-step workflows from files in the workflows folder of this server's T3 home. Open them from the command palette. While off, nothing in that folder runs; runs wait until it is on again."),
    serverBoolean(state, actions, "labs", "backgroundCompactionEnabled", "Background compaction", formatMarkedText(T3State.ContractLabels.backgroundCompactionDescription)),
    // Web shows the row only while every machine in scope can delete them, and never for one project.
    ...(labs.scope.kind !== "project" && labs.scope.kind !== "checkout" && labs.connectedEnvironments.length > 0 && connectedEnvironmentsSupport(labs, "deleteOldToolCalls")
      ? [serverBoolean(state, actions, "labs", "deleteOldToolCalls", "Delete old tool calls", "Permanently delete tool calls and reasoning after a subagent is idle for 2 days or another thread for 30 days, and long tool input and output from before a compaction after 2 days. Messages and answers stay. Runs only when the database is over 1 GiB.")]
      : []),
  );

  rows.push(...maintenanceRows(state, actions));

  rows.push(
    section("about", "about", "App"),
    info("about", "version", "Version", TUI_VERSION, "Current version of the application."),
    section("about", "legal", "Legal"),
    info("about", "license", "License", "MIT (T3 Code); trademarks are not covered by the MIT license."),
  );

  rows.push(...archivedRows(state, actions, options.archivedQuery ?? ""));
  rows.push(...tuiRows(state, actions));
  return withSettingsScope(state, actions, rows);
}

/** Each scoped page opens with its scope picker; a scope it cannot edit replaces the page with why. */
function withSettingsScope(state: TuiAppState, actions: TuiAppActions, rows: readonly SettingRow[]): SettingRow[] {
  const scoped: SettingRow[] = [];
  const blocked = new Set<SettingsCategoryValue>();
  for (const { value } of SETTINGS_CATEGORIES) {
    scoped.push(...settingsScopeRows(state, actions, value));
    const notice = settingsScopeBoundaryNotice(state, value);
    if (notice === null) continue;
    blocked.add(value);
    scoped.push(info(value, "scope-unavailable", notice));
  }
  return [...scoped, ...rows.filter((candidate) => !blocked.has(candidate.category))];
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function searchScore(query: string, row: SettingRow): number | null {
  const needle = normalizeSearchText(query);
  if (!needle) return null;
  const title = normalizeSearchText(row.searchTitle ?? row.label);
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
    const groupLabel = category.groupHidden ? category.label : `${category.group} settings`;
    const haystack = normalizeSearchText(`${category.label} ${category.groupHidden ? "" : groupLabel}`);
    const needle = normalizeSearchText(trimmed);
    if (needle && haystack.includes(needle)) {
      results.set(`category:${category.value}`, {
        id: `category:${category.value}`,
        title: category.label,
        category: category.value,
        categoryLabel: category.label,
        categoryIcon: settingsCategoryIcon(category.value),
        description: groupLabel,
        score: 48,
      });
    }
  }
  for (const setting of rows) {
    if (setting.id === PROVIDERS_FILTER_ROW_ID || isSettingsScopeRow(setting) || setting.searchable === false) continue;
    const score = searchScore(trimmed, setting);
    if (score === null) continue;
    const existing = results.get(setting.id);
    if (existing && existing.score >= score) continue;
    results.set(setting.id, {
      id: `row:${setting.id}`,
      title: setting.searchTitle ?? setting.label,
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
