import { defaultTheme, type Color, type Frame, type StyleInput, type Theme } from "tui";
import {
  resolveTerminalPolarity,
  type T3ThemeModeInput,
  type TerminalPolarity,
} from "../platform/terminalTheme.ts";
import type { ThreadActivityStatus } from "./types.ts";

/**
 * Terminal-adaptive theme following `vercel-labs/tui`'s `defaultTheme` philosophy:
 * uses the terminal's own ANSI palette and default background (`bg: undefined`) so the
 * interface stays crisp on BOTH light and dark terminals with zero checkerboard artifacts.
 */
export type T3SurfaceTone =
  | "modalFrame"
  | "popoverSurface"
  | "popoverSelected"
  | "codeBlockBg"
  | "codeBlockHeader"
  | "pillSurface";

export interface T3SurfacePalette {
  readonly bg: Color;
  readonly base: number;
  readonly text: number;
  readonly muted: number;
  readonly subtle: number;
  readonly bold: number;
  readonly accent: number;
  readonly success: number;
  readonly warning: number;
  readonly danger: number;
  readonly selected: number;
  readonly match: number;
  readonly border: number;
  readonly rule: number;
}

export interface T3SurfacePalettes {
  readonly modal: T3SurfacePalette;
  readonly popover: T3SurfacePalette;
  readonly popoverSelected: T3SurfacePalette;
  readonly pill: T3SurfacePalette;
  readonly codeBlock: T3SurfacePalette;
  readonly codeHeader: T3SurfacePalette;
}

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
  popoverSurface: number;
  popoverSelected: number;
  codeBlockBg: number;
  codeBlockHeader: number;
  pillSurface: number;
  surfaces: T3SurfacePalettes;
  polarity: TerminalPolarity;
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

export interface T3ElevatedSurfaceInputs {
  readonly modalFrame: StyleInput;
  readonly popoverSurface: StyleInput;
  readonly popoverSelected: StyleInput;
  readonly codeBlockBg: StyleInput;
  readonly codeBlockHeader: StyleInput;
  readonly pillSurface: StyleInput;
}

export function createT3ElevatedSurfaceInputs(polarity: TerminalPolarity): T3ElevatedSurfaceInputs {
  if (polarity === "light") {
    return {
      modalFrame: { bg: "#f4f5f7", fg: "#1f2328" },
      popoverSurface: { bg: "#f4f5f7", fg: "#1f2328" },
      popoverSelected: { bg: "#dbeafe", fg: "#1e3a8a", bold: true },
      codeBlockBg: { bg: "#f6f8fa", fg: "#1f2328" },
      codeBlockHeader: { bg: "#eaeef2", fg: "#57606a" },
      pillSurface: { bg: "#e8ecf0", fg: "#1f2328" },
    };
  }
  return {
    modalFrame: { bg: "#1c1f26", fg: "#e6edf3" },
    popoverSurface: { bg: "#1c1f26", fg: "#e6edf3" },
    popoverSelected: { bg: "#2d4a7a", fg: "#ffffff", bold: true },
    codeBlockBg: { bg: "#161920", fg: "#e6edf3" },
    codeBlockHeader: { bg: "#222732", fg: "#9da7b3" },
    pillSurface: { bg: "#262b36", fg: "#e6edf3" },
  };
}

const t3Theme = createT3Theme();

export function ensureT3Theme(frame: Frame): Theme {
  if (frame.theme === defaultTheme) {
    frame.theme = t3Theme;
  }
  return frame.theme;
}

export interface T3StyleHost {
  readonly styles: Pick<Frame["styles"], "style">;
}

export function styleOnSurface(
  frame: T3StyleHost,
  input: StyleInput,
  surfaceBg: Color | undefined,
): number {
  return frame.styles.style(surfaceBg !== undefined ? { ...input, bg: surfaceBg } : input);
}

export function createSurfacePalette(
  frame: T3StyleHost,
  bg: Color,
  polarity: TerminalPolarity,
  selectedBg?: Color,
): T3SurfacePalette {
  const style = frame.styles.style;
  const isLight = polarity === "light";
  const fgText: Color = isLight ? "#1f2328" : "#e6edf3";
  const fgMuted: Color = isLight ? "#57606a" : "#8b949e";
  const fgSubtle: Color = isLight ? "#6e7781" : "#6e7681";
  const fgAccent: Color = isLight ? "#0969da" : "#58a6ff";
  const fgSuccess: Color = isLight ? "#1a7f37" : "#3fb950";
  const fgWarning: Color = isLight ? "#9a6700" : "#d29922";
  const fgDanger: Color = isLight ? "#cf222e" : "#f85149";
  const fgBorder: Color = isLight ? "#afb8c1" : "#484f58";
  const fgRule: Color = isLight ? "#d0d7de" : "#30363d";
  const selBg: Color = selectedBg ?? (isLight ? "#dbeafe" : "#2d4a7a");
  const selFg: Color = isLight ? "#1e3a8a" : "#ffffff";
  return {
    bg,
    base: style({ bg, fg: fgText }),
    text: style({ bg, fg: fgText }),
    muted: style({ bg, fg: fgMuted }),
    subtle: style({ bg, fg: fgSubtle }),
    bold: style({ bg, fg: fgText, bold: true }),
    accent: style({ bg, fg: fgAccent, bold: true }),
    success: style({ bg, fg: fgSuccess, bold: true }),
    warning: style({ bg, fg: fgWarning, bold: true }),
    danger: style({ bg, fg: fgDanger, bold: true }),
    selected: style({ bg: selBg, fg: selFg, bold: true }),
    match: style({ bg, fg: fgWarning, bold: true, underline: true }),
    border: style({ bg, fg: fgBorder }),
    rule: style({ bg, fg: fgRule }),
  };
}

export function createT3Styles(frame: T3StyleHost, mode?: T3ThemeModeInput): T3Styles {
  const style = frame.styles.style;
  const polarity = resolveTerminalPolarity(mode);
  const surfaces = createT3ElevatedSurfaceInputs(polarity);
  const modalBg: Color = surfaces.modalFrame.bg ?? (polarity === "light" ? "#f4f5f7" : "#1c1f26");
  const popoverBg: Color = surfaces.popoverSurface.bg ?? modalBg;
  const popoverSelBg: Color = surfaces.popoverSelected.bg ?? (polarity === "light" ? "#dbeafe" : "#2d4a7a");
  const pillBg: Color = surfaces.pillSurface.bg ?? (polarity === "light" ? "#e8ecf0" : "#262b36");
  const codeBg: Color = surfaces.codeBlockBg.bg ?? (polarity === "light" ? "#f6f8fa" : "#161920");
  const codeHeaderBg: Color = surfaces.codeBlockHeader.bg ?? (polarity === "light" ? "#eaeef2" : "#222732");
  const surfacePalettes: T3SurfacePalettes = {
    modal: createSurfacePalette(frame, modalBg, polarity, popoverSelBg),
    popover: createSurfacePalette(frame, popoverBg, polarity, popoverSelBg),
    popoverSelected: createSurfacePalette(frame, popoverSelBg, polarity, popoverSelBg),
    pill: createSurfacePalette(frame, pillBg, polarity, popoverSelBg),
    codeBlock: createSurfacePalette(frame, codeBg, polarity, popoverSelBg),
    codeHeader: createSurfacePalette(frame, codeHeaderBg, polarity, popoverSelBg),
  };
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
    selected: style(surfaces.popoverSelected),
    sidebarSelected: style(surfaces.popoverSelected),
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
    modalFrame: style(surfaces.modalFrame),
    modalTitle: style({ bold: true }),
    popoverSurface: style(surfaces.popoverSurface),
    popoverSelected: style(surfaces.popoverSelected),
    codeBlockBg: style(surfaces.codeBlockBg),
    codeBlockHeader: style(surfaces.codeBlockHeader),
    pillSurface: style(surfaces.pillSurface),
    surfaces: surfacePalettes,
    polarity,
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
const SPINNER_CADENCE_MS = 125;

interface SpinnerScheduler {
  timer: ReturnType<typeof setTimeout> | null;
  lastTickMs: number;
}

const spinnerSchedulers = new WeakMap<Frame, SpinnerScheduler>();

export function scheduleThrottledSpinnerRedraw(frame: Frame): void {
  if (typeof process !== "undefined" && (process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1" || process.env.T3_TUI_TEST === "1")) {
    return;
  }
  let scheduler = spinnerSchedulers.get(frame);
  if (!scheduler) {
    scheduler = { timer: null, lastTickMs: 0 };
    spinnerSchedulers.set(frame, scheduler);
  }
  if (scheduler.timer !== null) return;
  const now = Date.now();
  const delay = Math.max(SPINNER_CADENCE_MS, SPINNER_CADENCE_MS - (now - scheduler.lastTickMs));
  scheduler.timer = setTimeout(() => {
    scheduler.timer = null;
    scheduler.lastTickMs = Date.now();
    frame.redraw();
  }, delay);
  (scheduler.timer as { unref?: () => void }).unref?.();
}

export function brailleSpinner(frame: Frame): string {
  // Never call frame.animate() (60 fps full-screen loop); use a throttled 125ms tick instead.
  scheduleThrottledSpinnerRedraw(frame);
  const now = frame.time > 0 ? frame.time : Date.now();
  const index = Math.floor(now / SPINNER_CADENCE_MS) % BRAILLE_SPINNER.length;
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
