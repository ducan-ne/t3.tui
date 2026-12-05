import { defaultTheme, type Frame, type Theme } from "tui";
import { T3Shared } from "../t3-bridge/index.ts";
import type { ThreadActivityStatus } from "./types.ts";

const palette = T3Shared.ThemePalettes.T3_CODE_DARK_THEME_COLORS;
type HexColor = `#${string}`;
const hex = (value: string): HexColor => value as HexColor;

export const T3_COLORS = {
  canvas: hex(palette.canvas),
  surface: hex(palette.surface),
  surfaceRaised: hex(palette.surfaceRaised),
  text: hex(palette.text),
  muted: hex(palette.textMuted),
  border: hex(palette.border),
  borderFocused: hex(palette.focus),
  accent: hex(palette.accent),
  accentBright: hex(palette.updateForeground),
  success: "#3fb950",
  warning: hex(palette.warningForeground),
  error: hex(palette.errorForeground),
  addition: "#3fb950",
  deletion: "#ff6467",
  cyan: "#56d4dd",
  selectionBg: hex(palette.sidebarRowActive),
  hoverBg: hex(palette.sidebarRowHover),
  scrim: "#050505",
} as const;

export interface T3Styles {
  background: number;
  header: number;
  headerAccent: number;
  headerMuted: number;
  pane: number;
  paneBorder: number;
  paneBorderFocused: number;
  paneTitle: number;
  text: number;
  muted: number;
  subtle: number;
  accent: number;
  selected: number;
  sidebarSelected: number;
  sidebarActive: number;
  sidebarProject: number;
  sidebarMatch: number;
  userRole: number;
  assistantRole: number;
  systemRole: number;
  toolBorder: number;
  toolTitle: number;
  toolKind: number;
  toolSummary: number;
  toolDetail: number;
  diffAddition: number;
  diffDeletion: number;
  diffHunk: number;
  modalScrim: number;
  modalFrame: number;
  modalTitle: number;
  approval: number;
  inputPrompt: number;
  status: Record<ThreadActivityStatus, number>;
  connection: Record<"connected" | "pending" | "error" | "offline", number>;
}

export function createT3Theme(): Theme {
  return {
    ...defaultTheme,
    primary: { fg: T3_COLORS.accentBright, bold: true },
    success: { fg: T3_COLORS.success },
    destructive: { fg: T3_COLORS.error },
    muted: { fg: T3_COLORS.muted },
    highlight: { fg: T3_COLORS.text, bg: T3_COLORS.selectionBg },
    selected: { fg: T3_COLORS.accentBright, bold: true },
    code: { fg: hex(palette.codeForeground), bg: hex(palette.codeBackground) },
    link: { fg: T3_COLORS.cyan, underline: true },
    heading: { fg: T3_COLORS.text, bold: true },
    border: { fg: T3_COLORS.border },
    match: { fg: T3_COLORS.warning, bold: true },
  };
}

const t3Theme = createT3Theme();

export function ensureT3Theme(frame: Frame): Theme {
  if (frame.theme === defaultTheme) {
    frame.theme = t3Theme;
  }
  return frame.theme;
}

export function createT3Styles(frame: Frame): T3Styles {
  const style = frame.styles.style;
  return {
    background: style({ fg: T3_COLORS.text, bg: T3_COLORS.canvas }),
    header: style({ fg: hex(palette.toolbarForeground), bg: hex(palette.toolbar) }),
    headerAccent: style({ fg: T3_COLORS.accentBright, bg: hex(palette.toolbar), bold: true }),
    headerMuted: style({ fg: T3_COLORS.muted, bg: hex(palette.toolbar) }),
    pane: style({ fg: T3_COLORS.text, bg: T3_COLORS.canvas }),
    paneBorder: style({ fg: T3_COLORS.border }),
    paneBorderFocused: style({ fg: T3_COLORS.borderFocused }),
    paneTitle: style({ fg: T3_COLORS.muted, bold: true }),
    text: style({ fg: T3_COLORS.text }),
    muted: style({ fg: T3_COLORS.muted }),
    subtle: style({ fg: T3_COLORS.muted, dim: true }),
    accent: style({ fg: T3_COLORS.accentBright, bold: true }),
    selected: style({ fg: T3_COLORS.text, bg: T3_COLORS.selectionBg }),
    sidebarSelected: style({ fg: T3_COLORS.text, bg: T3_COLORS.selectionBg }),
    sidebarActive: style({ fg: T3_COLORS.accentBright, bold: true }),
    sidebarProject: style({ fg: T3_COLORS.text, bold: true }),
    sidebarMatch: style({ fg: T3_COLORS.warning, bold: true }),
    userRole: style({ fg: T3_COLORS.accentBright, bold: true }),
    assistantRole: style({ fg: "#bc8cff", bold: true }),
    systemRole: style({ fg: T3_COLORS.muted, bold: true }),
    toolBorder: style({ fg: T3_COLORS.border }),
    toolTitle: style({ fg: T3_COLORS.text, bold: true }),
    toolKind: style({ fg: T3_COLORS.cyan }),
    toolSummary: style({ fg: T3_COLORS.muted }),
    toolDetail: style({ fg: hex(palette.codeForeground), bg: hex(palette.codeBackground) }),
    diffAddition: style({ fg: T3_COLORS.addition }),
    diffDeletion: style({ fg: T3_COLORS.deletion }),
    diffHunk: style({ fg: T3_COLORS.cyan }),
    modalScrim: style({ bg: T3_COLORS.scrim, dim: true }),
    modalFrame: style({ fg: T3_COLORS.text, bg: T3_COLORS.surface }),
    modalTitle: style({ fg: T3_COLORS.text, bg: T3_COLORS.surface, bold: true }),
    approval: style({ fg: T3_COLORS.warning, bold: true }),
    inputPrompt: style({ fg: T3_COLORS.cyan, bold: true }),
    status: {
      idle: style({ fg: T3_COLORS.muted }),
      working: style({ fg: T3_COLORS.accentBright }),
      waiting_approval: style({ fg: T3_COLORS.warning, bold: true }),
      waiting_input: style({ fg: T3_COLORS.cyan, bold: true }),
      error: style({ fg: T3_COLORS.error, bold: true }),
      settled: style({ fg: T3_COLORS.success }),
    },
    connection: {
      connected: style({ fg: T3_COLORS.success }),
      pending: style({ fg: T3_COLORS.warning }),
      error: style({ fg: T3_COLORS.error }),
      offline: style({ fg: T3_COLORS.muted }),
    },
  };
}

const BRAILLE_SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export function brailleSpinner(frame: Frame): string {
  frame.animate();
  const index = Math.floor(frame.time / 80) % BRAILLE_SPINNER.length;
  return BRAILLE_SPINNER[index] ?? "⠋";
}

export function statusGlyph(status: ThreadActivityStatus, frame?: Frame): string {
  if (status === "working") return frame ? brailleSpinner(frame) : BRAILLE_SPINNER[0];
  if (status === "waiting_approval") return "!";
  if (status === "waiting_input") return "?";
  if (status === "error") return "✗";
  if (status === "settled") return "✓";
  return "○";
}

export function connectionKind(phase: string): "connected" | "pending" | "error" | "offline" {
  if (phase === "connected") return "connected";
  if (phase === "error") return "error";
  if (phase === "connecting" || phase === "authenticating" || phase === "discovering" || phase === "reconnecting") {
    return "pending";
  }
  return "offline";
}
