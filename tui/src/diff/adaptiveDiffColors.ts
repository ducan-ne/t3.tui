import type { Color, StyleInput, Styles } from "tui";
import { resolveTerminalPolarity } from "../platform/terminalTheme.ts";
import { T3Shared } from "../t3-bridge/index.ts";

export type AdaptiveDiffColorMode = "light" | "dark" | "ansi-adaptive";
export type AdaptiveDiffColorModeInput = AdaptiveDiffColorMode | "system";
export type AdaptiveDiffFileBadge = "M" | "A" | "D" | "R";
export type AdaptiveDiffCheckpointStatus = "ready" | "missing" | "error" | "stale";

export interface AdaptiveDiffPalette {
  readonly mode: AdaptiveDiffColorMode;
  readonly text: Color;
  readonly muted: Color;
  readonly subtle: Color;
  readonly border: Color;
  readonly accent: Color;
  readonly selectedForeground: Color;
  readonly selectedBackground?: Color;
  readonly addition: Color;
  readonly deletion: Color;
  readonly hunk: Color;
  readonly additionBackground?: Color;
  readonly deletionBackground?: Color;
  readonly additionEmphasisBackground?: Color;
  readonly deletionEmphasisBackground?: Color;
  readonly modified: Color;
  readonly added: Color;
  readonly deleted: Color;
  readonly renamed: Color;
  readonly checkpointReady: Color;
  readonly checkpointMissing: Color;
  readonly checkpointError: Color;
  readonly checkpointStale: Color;
}

export interface AdaptiveDiffStyles {
  readonly background: number;
  readonly text: number;
  readonly muted: number;
  readonly subtle: number;
  readonly border: number;
  readonly accent: number;
  readonly selected: number;
  readonly tabActive: number;
  readonly tabInactive: number;
  readonly addition: number;
  readonly deletion: number;
  readonly hunk: number;
  readonly fileBadge: Record<AdaptiveDiffFileBadge, number>;
  readonly checkpointStatus: Record<AdaptiveDiffCheckpointStatus, number>;
}

const ANSI_GREEN = 2;
const ANSI_RED = 1;
const ANSI_YELLOW = 3;
const ANSI_BLUE = 4;
const ANSI_CYAN = 6;
const LIGHT_ADDITION = "#1a7f37";
const DARK_ADDITION = "#3fb950";
const LIGHT_RENAME = "#8250df";
const DARK_RENAME = "#d2a8ff";

function channels(hex: string): readonly [number, number, number] | null {
  const short = /^#([0-9a-f]{3})$/i.exec(hex);
  if (short?.[1]) {
    const [r, g, b] = short[1];
    return [Number.parseInt(`${r}${r}`, 16), Number.parseInt(`${g}${g}`, 16), Number.parseInt(`${b}${b}`, 16)];
  }
  const long = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!long?.[1]) return null;
  return [
    Number.parseInt(long[1].slice(0, 2), 16),
    Number.parseInt(long[1].slice(2, 4), 16),
    Number.parseInt(long[1].slice(4, 6), 16),
  ];
}

export function mixHexColors(
  color: `#${string}`,
  background: `#${string}`,
  weight: number,
): `#${string}` {
  const foreground = channels(color);
  const base = channels(background);
  if (!foreground || !base) return color;
  const amount = Math.max(0, Math.min(1, weight));
  const mixed = foreground.map((component, index) =>
    Math.round(component * amount + (base[index] ?? 0) * (1 - amount)),
  );
  return `#${mixed.map((component) => component.toString(16).padStart(2, "0")).join("")}` as `#${string}`;
}

export function inferAdaptiveDiffColorMode(themeName: string | undefined): AdaptiveDiffColorMode {
  const normalized = themeName?.trim().toLowerCase() ?? "";
  if (/(light|day|latte)/u.test(normalized)) return "light";
  if (/(dark|night|black|mocha)/u.test(normalized)) return "dark";
  return "ansi-adaptive";
}

function themedPalette(mode: "light" | "dark"): AdaptiveDiffPalette {
  const colors =
    mode === "light"
      ? T3Shared.ThemePalettes.T3_CODE_LIGHT_THEME_COLORS
      : T3Shared.ThemePalettes.T3_CODE_DARK_THEME_COLORS;
  const addition = mode === "light" ? LIGHT_ADDITION : DARK_ADDITION;
  const deletion = colors.errorForeground as `#${string}`;
  const renamed = mode === "light" ? LIGHT_RENAME : DARK_RENAME;
  const modified = (mode === "light" ? colors.warningForeground : colors.warning) as `#${string}`;
  const surface = colors.surface as `#${string}`;
  const additionWeight = mode === "light" ? 0.1 : 0.18;
  const emphasisWeight = mode === "light" ? 0.28 : 0.38;
  return {
    mode,
    text: colors.text as `#${string}`,
    muted: colors.textMuted as `#${string}`,
    subtle: colors.iconMuted as `#${string}`,
    border: colors.border as `#${string}`,
    accent: colors.accent as `#${string}`,
    selectedForeground: colors.text as `#${string}`,
    selectedBackground: mixHexColors(colors.accent as `#${string}`, surface, mode === "light" ? 0.14 : 0.3),
    addition,
    deletion,
    hunk: colors.accent as `#${string}`,
    additionBackground: mixHexColors(addition, surface, additionWeight),
    deletionBackground: mixHexColors(deletion as `#${string}`, surface, additionWeight),
    additionEmphasisBackground: mixHexColors(addition, surface, emphasisWeight),
    deletionEmphasisBackground: mixHexColors(deletion as `#${string}`, surface, emphasisWeight),
    modified,
    added: addition,
    deleted: deletion,
    renamed,
    checkpointReady: addition,
    checkpointMissing: deletion,
    checkpointError: deletion,
    checkpointStale: modified,
  };
}

function ansiPalette(): AdaptiveDiffPalette {
  return {
    mode: "ansi-adaptive",
    text: "default",
    muted: "default",
    subtle: "default",
    border: "default",
    accent: ANSI_BLUE,
    selectedForeground: "default",
    addition: ANSI_GREEN,
    deletion: ANSI_RED,
    hunk: ANSI_CYAN,
    modified: ANSI_YELLOW,
    added: ANSI_GREEN,
    deleted: ANSI_RED,
    renamed: ANSI_BLUE,
    checkpointReady: ANSI_GREEN,
    checkpointMissing: ANSI_RED,
    checkpointError: ANSI_RED,
    checkpointStale: ANSI_YELLOW,
  };
}

export function resolveAdaptiveDiffPalette(mode?: AdaptiveDiffColorModeInput): AdaptiveDiffPalette;
export function resolveAdaptiveDiffPalette(options: { readonly mode?: AdaptiveDiffColorModeInput }): AdaptiveDiffPalette;
export function resolveAdaptiveDiffPalette(
  input: AdaptiveDiffColorModeInput | { readonly mode?: AdaptiveDiffColorModeInput } = "ansi-adaptive",
): AdaptiveDiffPalette {
  const mode = typeof input === "string" ? input : input.mode ?? "ansi-adaptive";
  if (mode === "system") return themedPalette(resolveTerminalPolarity("system"));
  if (mode === "light" || mode === "dark") return themedPalette(mode);
  return ansiPalette();
}

export function adaptiveDiffStyleInputs(
  palette: AdaptiveDiffPalette,
): Record<"text" | "muted" | "subtle" | "border" | "accent" | "selected" | "tabActive" | "tabInactive", StyleInput> {
  const ansi = palette.mode === "ansi-adaptive";
  return {
    text: { fg: palette.text },
    muted: ansi ? { dim: true } : { fg: palette.muted },
    subtle: ansi ? { dim: true } : { fg: palette.subtle },
    border: ansi ? { dim: true } : { fg: palette.border },
    accent: { fg: palette.accent, bold: true },
    selected: ansi
      ? { inverse: true }
      : { fg: palette.selectedForeground, bg: palette.selectedBackground },
    tabActive: ansi
      ? { inverse: true, bold: true }
      : { fg: palette.selectedForeground, bg: palette.selectedBackground, bold: true },
    tabInactive: ansi ? { dim: true } : { fg: palette.muted },
  };
}

export function createAdaptiveDiffStyles(
  styles: Styles,
  palette: AdaptiveDiffPalette,
): AdaptiveDiffStyles {
  const base = adaptiveDiffStyleInputs(palette);
  return {
    background: styles.style({}),
    text: styles.style(base.text),
    muted: styles.style(base.muted),
    subtle: styles.style(base.subtle),
    border: styles.style(base.border),
    accent: styles.style(base.accent),
    selected: styles.style(base.selected),
    tabActive: styles.style(base.tabActive),
    tabInactive: styles.style(base.tabInactive),
    addition: styles.style({ fg: palette.addition, bold: true }),
    deletion: styles.style({ fg: palette.deletion, bold: true }),
    hunk: styles.style({ fg: palette.hunk, bold: true }),
    fileBadge: {
      M: styles.style({ fg: palette.modified, bold: true }),
      A: styles.style({ fg: palette.added, bold: true }),
      D: styles.style({ fg: palette.deleted, bold: true }),
      R: styles.style({ fg: palette.renamed, bold: true }),
    },
    checkpointStatus: {
      ready: styles.style({ fg: palette.checkpointReady, bold: true }),
      missing: styles.style({ fg: palette.checkpointMissing, bold: true }),
      error: styles.style({ fg: palette.checkpointError, bold: true }),
      stale: styles.style({ fg: palette.checkpointStale, bold: true }),
    },
  };
}
