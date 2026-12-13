export type UiIconStyle = "nerd" | "unicode";

export interface UiIcons {
  readonly style: UiIconStyle;
  readonly menu: string;
  readonly settings: string;
  readonly terminal: string;
  readonly search: string;
  readonly folder: string;
  readonly folderOpen: string;
  readonly file: string;
  readonly thread: string;
  readonly branch: string;
  readonly pullRequest: string;
  readonly issue: string;
  readonly pin: string;
  readonly snooze: string;
  readonly check: string;
  readonly close: string;
  readonly copy: string;
  readonly fork: string;
  readonly reply: string;
  readonly edit: string;
  readonly link: string;
  readonly tip: string;
  readonly more: string;
  readonly categoryGeneral: string;
  readonly categoryAppearance: string;
  readonly categoryChat: string;
  readonly categoryProviders: string;
  readonly categoryKeybindings: string;
  readonly categoryDiffs: string;
  readonly categoryWorktrees: string;
  readonly categorySourceControl: string;
  readonly categoryThreads: string;
  readonly categoryProjects: string;
  readonly categoryEnvironments: string;
  readonly categoryMaintenance: string;
  readonly categoryLabs: string;
  readonly categoryDiagnostics: string;
  readonly categoryAbout: string;
  readonly categoryArchive: string;
  readonly categoryTui: string;
}

/**
 * Every glyph in both icon sets is verified width-1 in `tui`'s `codePointWidth` table so no line
 * can ever suffer terminal cursor drift between `tui` and Ghostty/REx/Kitty.
 */
export const UNICODE_UI_ICONS: UiIcons = Object.freeze({
  style: "unicode",
  menu: "≡",
  settings: "⚙",
  terminal: "❯",
  search: "⌕",
  folder: "▸",
  folderOpen: "▾",
  file: "◫",
  thread: "◈",
  branch: "⎇",
  pullRequest: "⑂",
  issue: "◎",
  pin: "★",
  snooze: "◷",
  check: "✓",
  close: "×",
  copy: "⧉",
  fork: "⑂",
  reply: "↩",
  edit: "✎",
  link: "∞",
  tip: "✦",
  more: "…",
  categoryGeneral: "⚙",
  categoryAppearance: "◐",
  categoryChat: "◧",
  categoryProviders: "◆",
  categoryKeybindings: "⌨",
  categoryDiffs: "⊞",
  categoryWorktrees: "⎇",
  categorySourceControl: "⑂",
  categoryThreads: "≡",
  categoryProjects: "◫",
  categoryEnvironments: "◈",
  categoryMaintenance: "◎",
  categoryLabs: "✦",
  categoryDiagnostics: "◎",
  categoryAbout: "ℹ",
  categoryArchive: "▤",
  categoryTui: "❯",
});

export const NERD_UI_ICONS: UiIcons = Object.freeze({
  style: "nerd",
  menu: "\uEB94",
  settings: "\uEB51",
  terminal: "\uEA85",
  search: "\uEA6D",
  folder: "\uEA83",
  folderOpen: "\uEAF7",
  file: "\uEA7B",
  thread: "\uEA6B",
  branch: "\uF418",
  pullRequest: "\uF407",
  issue: "\uF41B",
  pin: "\uEBA0",
  snooze: "\uF43A",
  check: "\uEAB2",
  close: "\uEA76",
  copy: "\uEBCC",
  fork: "\uF418",
  reply: "\uEA7E",
  edit: "\uEA73",
  link: "\uEA82",
  tip: "\uEA61",
  more: "\uEA7C",
  categoryGeneral: "\uEB51",
  categoryAppearance: "\uEB60",
  categoryChat: "\uEA6B",
  categoryProviders: "\u{F06A9}",
  categoryKeybindings: "\uEA65",
  categoryDiffs: "\uEAE1",
  categoryWorktrees: "\uF418",
  categorySourceControl: "\uF407",
  categoryThreads: "\uEA6B",
  categoryProjects: "\uEA83",
  categoryEnvironments: "\uEBA3",
  categoryMaintenance: "\uEB95",
  categoryLabs: "\uEA79",
  categoryDiagnostics: "\uEB95",
  categoryAbout: "\uEA74",
  categoryArchive: "\uEA98",
  categoryTui: "\uEA85",
});

let activeUiIconStyle: UiIconStyle = "unicode";
let sessionUiIconOverride: UiIconStyle | null = null;

export function resolveUiIconStyle(input?: {
  readonly setting?: unknown;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): UiIconStyle {
  const setting = input?.setting;
  if (setting === "nerd" || setting === "unicode") return setting;
  if (sessionUiIconOverride !== null && input?.env === undefined) return sessionUiIconOverride;
  const env = input?.env ?? (typeof process === "undefined" ? undefined : process.env);
  const explicit = env?.T3_TUI_ICONS?.trim().toLowerCase();
  if (explicit === "nerd" || explicit === "1" || explicit === "true") return "nerd";
  if (explicit === "unicode" || explicit === "ascii" || explicit === "0" || explicit === "false") return "unicode";
  return activeUiIconStyle;
}

export function setActiveUiIconStyle(style: UiIconStyle, options?: { readonly overrideEnv?: boolean }): void {
  activeUiIconStyle = style;
  if (options?.overrideEnv === true) sessionUiIconOverride = style;
  else if (options?.overrideEnv === false) sessionUiIconOverride = null;
}

export function uiIcons(style?: UiIconStyle): UiIcons {
  return (style ?? resolveUiIconStyle()) === "nerd" ? NERD_UI_ICONS : UNICODE_UI_ICONS;
}
