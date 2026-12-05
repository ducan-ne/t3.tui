import { defaultTheme, type Frame, type Theme } from "tui";
import type { ThreadActivityStatus } from "./types.ts";

/**
 * Terminal-adaptive theme following `vercel-labs/tui`'s `defaultTheme` philosophy:
 * uses the terminal's own ANSI palette and default background (`bg: undefined`) so the
 * interface stays crisp on BOTH light and dark terminals with zero checkerboard artifacts.
 */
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
    primary: { fg: 4, bold: true },
    success: { fg: 2, bold: true },
    destructive: { fg: 1, bold: true },
    muted: { dim: true },
    highlight: { inverse: true },
    selected: { fg: 4, bold: true },
    code: { fg: 6 },
    link: { fg: 4, underline: true },
    heading: { bold: true },
    border: { dim: true },
    match: { fg: 3, bold: true, underline: true },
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
    background: style({}),
    header: style({}),
    headerAccent: style({ fg: 4, bold: true }),
    headerMuted: style({ dim: true }),
    pane: style({}),
    paneBorder: style({ dim: true }),
    paneBorderFocused: style({ fg: 4 }),
    paneTitle: style({ dim: true, bold: true }),
    text: style({}),
    muted: style({ dim: true }),
    subtle: style({ dim: true }),
    accent: style({ fg: 4, bold: true }),
    selected: style({ inverse: true }),
    sidebarSelected: style({ inverse: true }),
    sidebarActive: style({ fg: 4, bold: true }),
    sidebarProject: style({ bold: true }),
    sidebarMatch: style({ fg: 3, bold: true, underline: true }),
    userRole: style({ fg: 4, bold: true }),
    assistantRole: style({ fg: 5, bold: true }),
    systemRole: style({ dim: true, bold: true }),
    toolBorder: style({ dim: true }),
    toolTitle: style({ bold: true }),
    toolKind: style({ fg: 6 }),
    toolSummary: style({ dim: true }),
    toolDetail: style({ dim: true }),
    diffAddition: style({ fg: 2 }),
    diffDeletion: style({ fg: 1 }),
    diffHunk: style({ fg: 6 }),
    modalScrim: style({ dim: true }),
    modalFrame: style({}),
    modalTitle: style({ bold: true }),
    approval: style({ fg: 3, bold: true }),
    inputPrompt: style({ fg: 6, bold: true }),
    status: {
      idle: style({ dim: true }),
      working: style({ fg: 4 }),
      waiting_approval: style({ fg: 3, bold: true }),
      waiting_input: style({ fg: 6, bold: true }),
      error: style({ fg: 1, bold: true }),
      settled: style({ fg: 2 }),
    },
    connection: {
      connected: style({ fg: 2, bold: true }),
      pending: style({ fg: 3 }),
      error: style({ fg: 1, bold: true }),
      offline: style({ dim: true }),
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
