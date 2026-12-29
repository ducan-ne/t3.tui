import type { Color } from "tui";

export type TerminalBackendName = "libghostty-vt" | "t3-terminal-output";

export interface TerminalSpanStyle {
  readonly fg?: Color;
  readonly bg?: Color;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly inverse?: boolean;
  readonly strikethrough?: boolean;
}

export interface TerminalSpan {
  readonly text: string;
  readonly style?: TerminalSpanStyle;
}

export type TerminalScreenLine = readonly TerminalSpan[];

export interface TerminalCursorState {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
}

export interface TerminalScreenSnapshot {
  readonly backendName: TerminalBackendName;
  readonly cols: number;
  readonly rows: number;
  readonly lines: readonly TerminalScreenLine[];
  readonly cursor: TerminalCursorState;
  readonly scrollbackLines: number;
  readonly alternateScreen: boolean;
  readonly title?: string;
}

export interface TerminalEmulator {
  readonly backendName: TerminalBackendName;
  readonly cols: number;
  readonly rows: number;
  write(chunk: string | Uint8Array): void;
  resize(cols: number, rows: number): void;
  /** Rows the viewport is above the latest output; a scrolled viewport stays on its rows. */
  readonly viewportOffset: number;
  /** Positive scrolls up into the history; the viewport stops at both ends. */
  scrollViewport(delta: number): void;
  snapshot(): TerminalScreenSnapshot;
  /** The text of every scrollback and screen row, top to bottom, without moving the viewport. */
  history(): readonly string[];
  dispose(): void;
}

export interface TerminalEmulatorOptions {
  readonly cols: number;
  readonly rows: number;
  readonly scrollbackLines?: number;
  readonly libraryPath?: string;
  readonly preferNative?: boolean;
}

export type TerminalTabStatus = "starting" | "running" | "exited" | "error" | "closed" | "closing";
export type TerminalTabMode = "attached" | "observe" | "offline";

export interface TerminalTabState {
  readonly id: string;
  readonly title: string;
  readonly emulator: TerminalEmulator;
  readonly mode?: TerminalTabMode;
  readonly status?: TerminalTabStatus;
  readonly error?: string | null;
  readonly canRestart?: boolean;
  readonly hasRunningSubprocess?: boolean;
  readonly pid?: number | null;
  readonly outputVersion?: number;
}

export interface TerminalDrawerState {
  tabs: readonly TerminalTabState[];
  activeTabId: string;
  open: boolean;
  heightRows: number;
  error?: string | null;
}

export interface TerminalDrawerActions {
  onInput(tabId: string, data: string): void;
  onResize(tabId: string, cols: number, rows: number): void;
  onCreateTab(): void;
  onCloseTab(tabId: string): void;
  onSelectTab(tabId: string): void;
  onClear(tabId: string): void;
  onToggleDrawer(): void;
  onRestart?(tabId: string): void;
}

export interface CreateTerminalEmulatorOptions extends TerminalEmulatorOptions {
  readonly nativeLibraryPath?: string;
}
