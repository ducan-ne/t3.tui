import { clusterAt, clusterEnd, clusterWidth } from "tui";
import { T3Shared } from "../t3-bridge/index.ts";
import type {
  TerminalEmulator,
  TerminalEmulatorOptions,
  TerminalScreenLine,
  TerminalScreenSnapshot,
  TerminalSpan,
  TerminalSpanStyle,
} from "./types.ts";

const DEFAULT_SCROLLBACK_LINES = 1_000;
const SHARED_TAIL_CHARS = T3Shared.TerminalOutput.TERMINAL_OUTPUT_TAIL_CHARS;

type Style = {
  fg?: TerminalSpanStyle["fg"];
  bg?: TerminalSpanStyle["bg"];
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strikethrough?: boolean;
};

type Cell = {
  text: string;
  width: number;
  style: Style;
};

type ParserState = "ground" | "esc" | "csi" | "osc" | "osc-esc";

function blank(style: Style = {}): Cell {
  return { text: " ", width: 1, style: { ...style } };
}

function blankLine(cols: number): Cell[] {
  return Array.from({ length: cols }, () => blank());
}

function cloneLine(line: readonly Cell[]): Cell[] {
  return line.map((cell) => ({ ...cell, style: { ...cell.style } }));
}

function sameStyle(left: Style, right: Style): boolean {
  return (
    left.fg === right.fg &&
    left.bg === right.bg &&
    left.bold === right.bold &&
    left.dim === right.dim &&
    left.italic === right.italic &&
    left.underline === right.underline &&
    left.inverse === right.inverse &&
    left.strikethrough === right.strikethrough
  );
}

/** Whether `styled` would give a style, without building one: find reads every row of the scrollback. */
function isStyled(style: Style): boolean {
  return Boolean(
    style.fg !== undefined || style.bg !== undefined || style.bold || style.dim || style.italic ||
      style.underline || style.inverse || style.strikethrough,
  );
}

function styled(style: Style): TerminalSpanStyle | undefined {
  const out: TerminalSpanStyle = {
    ...(style.fg !== undefined ? { fg: style.fg } : {}),
    ...(style.bg !== undefined ? { bg: style.bg } : {}),
    ...(style.bold ? { bold: true } : {}),
    ...(style.dim ? { dim: true } : {}),
    ...(style.italic ? { italic: true } : {}),
    ...(style.underline ? { underline: true } : {}),
    ...(style.inverse ? { inverse: true } : {}),
    ...(style.strikethrough ? { strikethrough: true } : {}),
  };
  return Object.keys(out).length === 0 ? undefined : out;
}

function indexedColor(index: number): number {
  return Math.max(0, Math.min(255, index | 0));
}

function rgbColor(red: number, green: number, blue: number): `#${string}` {
  const hex = (value: number) => Math.max(0, Math.min(255, value | 0)).toString(16).padStart(2, "0");
  return `#${hex(red)}${hex(green)}${hex(blue)}`;
}

function ansiPalette(code: number, brightBase: number, normalBase: number): number {
  return code >= brightBase ? code - brightBase + 8 : code - normalBase;
}

export class AnsiFallbackTerminalEmulator implements TerminalEmulator {
  readonly backendName = "t3-terminal-output" as const;
  cols: number;
  rows: number;

  private grid: Cell[][];
  private scrollback: Cell[][] = [];
  private readonly scrollbackLimit: number;
  private x = 0;
  private y = 0;
  private cursorVisible = true;
  private alternate = false;
  private titleText = "";
  private pen: Style = {};
  private saved: { x: number; y: number; pen: Style } | null = null;
  private primary: { grid: Cell[][]; scrollback: Cell[][]; x: number; y: number } | null = null;
  private parser: ParserState = "ground";
  private sequence = "";
  private pendingWrap = false;
  private scrollTop = 0;
  private scrollBottom: number;
  private decoder = new TextDecoder("utf-8", { fatal: false });
  private pendingHighSurrogate = "";
  private sharedState = T3Shared.TerminalOutput.EMPTY_TERMINAL_OUTPUT;
  private viewOffset = 0;
  private disposed = false;

  constructor(options: TerminalEmulatorOptions) {
    this.cols = Math.max(1, options.cols | 0);
    this.rows = Math.max(1, options.rows | 0);
    this.scrollBottom = this.rows - 1;
    this.scrollbackLimit = Math.max(0, options.scrollbackLines ?? DEFAULT_SCROLLBACK_LINES);
    this.grid = Array.from({ length: this.rows }, () => blankLine(this.cols));
  }

  write(chunk: string | Uint8Array): void {
    if (this.disposed) return;
    const text = typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    let input = this.pendingHighSurrogate + text;
    this.pendingHighSurrogate = "";
    const last = input.charCodeAt(input.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      this.pendingHighSurrogate = input.slice(-1);
      input = input.slice(0, -1);
    }
    if (input.length === 0) return;
    this.sharedState = T3Shared.TerminalOutput.appendTerminalOutput(this.sharedState, input, SHARED_TAIL_CHARS);
    for (let index = 0; index < input.length; index += 1) {
      this.consume(input, index);
      if (this.parser === "ground") {
        const packed = clusterAt(input, index);
        const end = clusterEnd(packed);
        if (end > index + 1) {
          this.print(input.slice(index, end), clusterWidth(packed));
          index = end - 1;
        }
      }
    }
  }

  resize(cols: number, rows: number): void {
    if (this.disposed) return;
    const nextCols = Math.max(1, cols | 0);
    const nextRows = Math.max(1, rows | 0);
    if (nextCols === this.cols && nextRows === this.rows) return;
    const resizeLine = (line: Cell[]): Cell[] => {
      if (line.length > nextCols) return line.slice(0, nextCols).map((cell) => ({ ...cell, style: { ...cell.style } }));
      if (line.length === nextCols) return cloneLine(line);
      return [...cloneLine(line), ...Array.from({ length: nextCols - line.length }, () => blank())];
    };
    const nextGrid = this.grid.map(resizeLine);
    if (nextRows > this.rows) {
      const pull = Math.min(nextRows - this.rows, this.scrollback.length);
      const pulled = this.scrollback.splice(this.scrollback.length - pull, pull).map(resizeLine);
      nextGrid.unshift(...pulled);
      while (nextGrid.length < nextRows) nextGrid.push(blankLine(nextCols));
      this.y += pull;
    } else if (nextRows < this.rows) {
      const removed = nextGrid.splice(0, this.rows - nextRows);
      if (!this.alternate) {
        for (const line of removed) this.pushScrollback(line);
      }
      this.y = Math.max(0, this.y - (this.rows - nextRows));
    }
    this.cols = nextCols;
    this.rows = nextRows;
    this.grid = nextGrid.slice(0, nextRows);
    while (this.grid.length < nextRows) this.grid.push(blankLine(nextCols));
    this.scrollback = this.scrollback.map(resizeLine);
    this.scrollTop = 0;
    this.scrollBottom = nextRows - 1;
    this.x = Math.min(this.x, nextCols - 1);
    this.y = Math.min(this.y, nextRows - 1);
    this.pendingWrap = false;
  }

  get viewportOffset(): number {
    return Math.min(this.viewOffset, this.scrollback.length);
  }

  scrollViewport(delta: number): void {
    this.viewOffset = Math.max(0, Math.min(this.scrollback.length, this.viewportOffset + delta));
  }

  history(): readonly string[] {
    return [...this.scrollback, ...this.grid].map(lineText);
  }

  snapshot(): TerminalScreenSnapshot {
    const combined = [...this.scrollback, ...this.grid];
    const end = combined.length - this.viewportOffset;
    const start = Math.max(0, end - this.rows);
    return {
      backendName: this.backendName,
      cols: this.cols,
      rows: this.rows,
      lines: combined.slice(start, end).map((line) => lineToSpans(line)),
      cursor: { x: this.x, y: this.y, visible: this.cursorVisible && this.viewportOffset === 0 },
      scrollbackLines: this.scrollback.length,
      alternateScreen: this.alternate,
      ...(this.titleText.length > 0 ? { title: this.titleText } : {}),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.grid = [];
    this.scrollback = [];
  }

  private consume(input: string, index: number): void {
    const char = input[index]!;
    if (this.parser === "ground") {
      if (char === "\x1b") {
        this.parser = "esc";
        this.sequence = "";
        return;
      }
      const code = char.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) {
        this.control(code);
        return;
      }
      const packed = clusterAt(input, index);
      if (clusterEnd(packed) === index + 1) this.print(char, clusterWidth(packed));
      return;
    }

    if (this.parser === "esc") {
      if (char === "[") {
        this.parser = "csi";
        this.sequence = "";
      } else if (char === "]") {
        this.parser = "osc";
        this.sequence = "";
      } else if (char === "7") {
        this.saveCursor();
        this.parser = "ground";
      } else if (char === "8") {
        this.restoreCursor();
        this.parser = "ground";
      } else if (char === "M") {
        this.reverseIndex();
        this.parser = "ground";
      } else if (char === "D") {
        this.lineFeed();
        this.parser = "ground";
      } else if (char === "E") {
        this.x = 0;
        this.lineFeed();
        this.parser = "ground";
      } else if (char === "c") {
        this.reset();
        this.parser = "ground";
      } else if (char === "P" || char === "X" || char === "^" || char === "_") {
        this.parser = "osc";
        this.sequence = "";
      } else {
        this.parser = "ground";
      }
      return;
    }

    if (this.parser === "csi") {
      const code = char.charCodeAt(0);
      if (code >= 0x40 && code <= 0x7e) {
        this.csi(this.sequence, char);
        this.parser = "ground";
        this.sequence = "";
      } else {
        this.sequence += char;
      }
      return;
    }

    if (this.parser === "osc") {
      if (char === "\x07") {
        this.osc(this.sequence);
        this.parser = "ground";
        this.sequence = "";
      } else if (char === "\x1b") {
        this.parser = "osc-esc";
      } else {
        this.sequence += char;
      }
      return;
    }

    if (this.parser === "osc-esc") {
      if (char === "\\") this.osc(this.sequence);
      this.parser = char === "\x1b" ? "esc" : "ground";
      this.sequence = "";
    }
  }

  private control(code: number): void {
    if (code === 0x0a || code === 0x0b || code === 0x0c) this.lineFeed();
    else if (code === 0x0d) {
      this.x = 0;
      this.pendingWrap = false;
    } else if (code === 0x08) {
      if (this.pendingWrap) this.pendingWrap = false;
      else this.x = Math.max(0, this.x - 1);
    } else if (code === 0x09) {
      this.x = Math.min(this.cols - 1, (Math.floor(this.x / 8) + 1) * 8);
      this.pendingWrap = false;
    }
  }

  private print(text: string, width: number): void {
    if (width <= 0) return;
    if (width > this.cols) return;
    if (this.pendingWrap || this.x + width > this.cols) {
      this.x = 0;
      this.lineFeed();
    }
    const row = this.grid[this.y];
    if (!row) return;
    const clearAt = (at: number) => {
      if (at < 0 || at >= this.cols) return;
      row[at] = blank();
      if (row[at]?.width === 0 && at > 0) row[at - 1] = blank();
    };
    clearAt(this.x);
    if (width === 2 && this.x + 1 < this.cols) clearAt(this.x + 1);
    row[this.x] = { text, width, style: { ...this.pen } };
    if (width === 2 && this.x + 1 < this.cols) row[this.x + 1] = { text: "", width: 0, style: { ...this.pen } };
    this.x += width;
    if (this.x >= this.cols) {
      this.x = this.cols - 1;
      this.pendingWrap = true;
    }
  }

  private lineFeed(): void {
    this.pendingWrap = false;
    if (this.y === this.scrollBottom) {
      this.scrollUp(1);
    } else if (this.y < this.rows - 1) {
      this.y += 1;
    }
  }

  private reverseIndex(): void {
    this.pendingWrap = false;
    if (this.y === this.scrollTop) this.scrollDown(1);
    else this.y = Math.max(0, this.y - 1);
  }

  private pushScrollback(line: readonly Cell[]): void {
    if (this.scrollbackLimit === 0) return;
    this.scrollback.push(cloneLine(line));
    if (this.viewOffset > 0) this.viewOffset += 1;
    if (this.scrollback.length > this.scrollbackLimit) {
      this.scrollback.splice(0, this.scrollback.length - this.scrollbackLimit);
    }
  }

  private scrollUp(count: number): void {
    for (let index = 0; index < count; index += 1) {
      const removed = this.grid.splice(this.scrollTop, 1)[0] ?? blankLine(this.cols);
      if (!this.alternate && this.scrollTop === 0) this.pushScrollback(removed);
      this.grid.splice(this.scrollBottom, 0, blankLine(this.cols));
    }
  }

  private scrollDown(count: number): void {
    for (let index = 0; index < count; index += 1) {
      this.grid.splice(this.scrollBottom, 1);
      this.grid.splice(this.scrollTop, 0, blankLine(this.cols));
    }
  }

  private eraseLine(mode: number): void {
    const row = this.grid[this.y];
    if (!row) return;
    if (mode === 2) {
      this.grid[this.y] = blankLine(this.cols);
      return;
    }
    const start = mode === 1 ? 0 : this.x;
    const end = mode === 1 ? this.x : this.cols - 1;
    for (let col = start; col <= end; col += 1) row[col] = blank();
  }

  private eraseDisplay(mode: number): void {
    if (mode === 3) {
      this.scrollback = [];
      return;
    }
    if (mode === 2) {
      this.grid = Array.from({ length: this.rows }, () => blankLine(this.cols));
      return;
    }
    if (mode === 0) {
      this.eraseLine(0);
      for (let row = this.y + 1; row < this.rows; row += 1) this.grid[row] = blankLine(this.cols);
    } else if (mode === 1) {
      for (let row = 0; row < this.y; row += 1) this.grid[row] = blankLine(this.cols);
      this.eraseLine(1);
    }
  }

  private saveCursor(): void {
    this.saved = { x: this.x, y: this.y, pen: { ...this.pen } };
  }

  private restoreCursor(): void {
    if (!this.saved) return;
    this.x = Math.min(this.saved.x, this.cols - 1);
    this.y = Math.min(this.saved.y, this.rows - 1);
    this.pen = { ...this.saved.pen };
    this.pendingWrap = false;
  }

  private setAlternate(enabled: boolean, clear: boolean, save: boolean): void {
    if (enabled === this.alternate) return;
    if (enabled) {
      if (save) this.saveCursor();
      this.primary = { grid: this.grid.map(cloneLine), scrollback: this.scrollback.map(cloneLine), x: this.x, y: this.y };
      this.grid = Array.from({ length: this.rows }, () => blankLine(this.cols));
      this.scrollback = [];
      this.x = 0;
      this.y = 0;
      this.alternate = true;
    } else {
      const primary = this.primary;
      if (primary) {
        this.grid = primary.grid.map(cloneLine);
        this.scrollback = primary.scrollback.map(cloneLine);
        this.x = Math.min(primary.x, this.cols - 1);
        this.y = Math.min(primary.y, this.rows - 1);
      }
      this.primary = null;
      this.alternate = false;
      if (clear) this.grid = Array.from({ length: this.rows }, () => blankLine(this.cols));
    }
    this.pendingWrap = false;
  }

  private reset(): void {
    this.grid = Array.from({ length: this.rows }, () => blankLine(this.cols));
    this.scrollback = [];
    this.x = 0;
    this.y = 0;
    this.pen = {};
    this.saved = null;
    this.pendingWrap = false;
    this.cursorVisible = true;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
  }

  private numbers(params: string): number[] {
    const clean = params.replace(/^[?>!]/u, "");
    if (clean.length === 0) return [];
    return clean.split(";").map((part) => {
      const value = Number(part.split(":")[0]);
      return Number.isFinite(value) ? value : 0;
    });
  }

  private csi(params: string, final: string): void {
    if (final === "m" && !params.startsWith("?") && !params.startsWith(">")) {
      this.applySgr(this.numbers(params));
      return;
    }
    const values = this.numbers(params);
    const count = Math.max(1, values[0] || 1);
    const isPrivate = params.startsWith("?");
    switch (final) {
      case "A": this.y = Math.max(this.scrollTop, this.y - count); break;
      case "B": this.y = Math.min(this.scrollBottom, this.y + count); break;
      case "C": this.x = Math.min(this.cols - 1, this.x + count); break;
      case "D": this.x = Math.max(0, this.x - count); break;
      case "E": this.y = Math.min(this.scrollBottom, this.y + count); this.x = 0; break;
      case "F": this.y = Math.max(this.scrollTop, this.y - count); this.x = 0; break;
      case "G": case "`": this.x = Math.max(0, Math.min(this.cols - 1, count - 1)); break;
      case "d": this.y = Math.max(0, Math.min(this.rows - 1, count - 1)); break;
      case "H": case "f":
        this.y = Math.max(0, Math.min(this.rows - 1, (values[0] || 1) - 1));
        this.x = Math.max(0, Math.min(this.cols - 1, (values[1] || 1) - 1));
        break;
      case "J": this.eraseDisplay(values[0] ?? 0); break;
      case "K": this.eraseLine(values[0] ?? 0); break;
      case "L": for (let index = 0; index < count; index += 1) { this.grid.splice(this.scrollBottom, 1); this.grid.splice(this.y, 0, blankLine(this.cols)); } break;
      case "M": for (let index = 0; index < count; index += 1) { this.grid.splice(this.y, 1); this.grid.splice(this.scrollBottom, 0, blankLine(this.cols)); } break;
      case "S": this.scrollUp(count); break;
      case "T": this.scrollDown(count); break;
      case "s": this.saveCursor(); break;
      case "u": this.restoreCursor(); break;
      case "r": this.scrollTop = Math.max(0, Math.min(this.rows - 1, (values[0] || 1) - 1)); this.scrollBottom = Math.max(this.scrollTop, Math.min(this.rows - 1, (values[1] || this.rows) - 1)); this.x = 0; this.y = 0; break;
      case "h": case "l": this.mode(values, final === "h", isPrivate); break;
      case "@": this.insertBlank(count); break;
      case "P": this.deleteCells(count); break;
      case "X": this.eraseCells(count); break;
      default: break;
    }
    if ("ABCDEFGH`df".includes(final)) this.pendingWrap = false;
  }

  private mode(values: number[], enabled: boolean, isPrivate: boolean): void {
    if (!isPrivate) return;
    for (const value of values) {
      if (value === 25) this.cursorVisible = enabled;
      else if (value === 1048) {
        if (enabled) this.saveCursor();
        else this.restoreCursor();
      } else if (value === 1047) this.setAlternate(enabled, true, false);
      else if (value === 1049) this.setAlternate(enabled, true, true);
    }
  }

  private insertBlank(count: number): void {
    const row = this.grid[this.y];
    if (!row) return;
    row.splice(this.x, 0, ...Array.from({ length: count }, () => blank()));
    row.length = this.cols;
  }

  private deleteCells(count: number): void {
    const row = this.grid[this.y];
    if (!row) return;
    row.splice(this.x, count);
    while (row.length < this.cols) row.push(blank());
  }

  private eraseCells(count: number): void {
    const row = this.grid[this.y];
    if (!row) return;
    for (let col = this.x; col < Math.min(this.cols, this.x + count); col += 1) row[col] = blank();
  }

  private applySgr(values: number[]): void {
    if (values.length === 0) values = [0];
    for (let index = 0; index < values.length; index += 1) {
      const code = values[index]!;
      if (code === 0 || Number.isNaN(code)) this.pen = {};
      else if (code === 1) this.pen.bold = true;
      else if (code === 2) this.pen.dim = true;
      else if (code === 3) this.pen.italic = true;
      else if (code === 4) this.pen.underline = true;
      else if (code === 7) this.pen.inverse = true;
      else if (code === 9) this.pen.strikethrough = true;
      else if (code === 22) { delete this.pen.bold; delete this.pen.dim; }
      else if (code === 23) delete this.pen.italic;
      else if (code === 24) delete this.pen.underline;
      else if (code === 27) delete this.pen.inverse;
      else if (code === 29) delete this.pen.strikethrough;
      else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) this.pen.fg = ansiPalette(code, 90, 30);
      else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) this.pen.bg = ansiPalette(code, 100, 40);
      else if (code === 39) delete this.pen.fg;
      else if (code === 49) delete this.pen.bg;
      else if (code === 38 || code === 48) {
        const target = code === 38 ? "fg" : "bg";
        const mode = values[index + 1];
        if (mode === 5 && values[index + 2] !== undefined) {
          this.pen[target] = indexedColor(values[index + 2]!);
          index += 2;
        } else if (mode === 2 && values[index + 4] !== undefined) {
          this.pen[target] = rgbColor(values[index + 2]!, values[index + 3]!, values[index + 4]!);
          index += 4;
        }
      }
    }
  }

  private osc(sequence: string): void {
    const separator = sequence.indexOf(";");
    if (separator < 0) return;
    const command = sequence.slice(0, separator);
    const value = sequence.slice(separator + 1);
    if (command === "0" || command === "2") this.titleText = value;
  }
}

/** Where the row's drawn part ends: trailing unstyled blanks are not drawn. */
function lastSignificantCell(line: readonly Cell[]): number {
  for (let index = line.length - 1; index >= 0; index -= 1) {
    const cell = line[index]!;
    if (cell.width !== 0 && (cell.text !== " " || isStyled(cell.style))) return index;
  }
  return -1;
}

/** The row as `lineToSpans` reads, without its styles. */
function lineText(line: readonly Cell[]): string {
  const last = lastSignificantCell(line);
  let text = "";
  for (let index = 0; index <= last; index += 1) text += line[index]!.text;
  return text;
}

function lineToSpans(line: readonly Cell[]): TerminalScreenLine {
  const lastSignificant = lastSignificantCell(line);
  const spans: TerminalSpan[] = [];
  for (let index = 0; index <= lastSignificant; index += 1) {
    const cell = line[index]!;
    if (cell.width === 0) continue;
    const style = styled(cell.style);
    const last = spans.at(-1);
    const mergeable =
      last !== undefined &&
      ((style === undefined && last.style === undefined) ||
        (style !== undefined && last.style !== undefined &&
          style.fg === last.style.fg && style.bg === last.style.bg &&
          style.bold === last.style.bold && style.dim === last.style.dim &&
          style.italic === last.style.italic && style.underline === last.style.underline &&
          style.inverse === last.style.inverse && style.strikethrough === last.style.strikethrough));
    if (mergeable) spans[spans.length - 1] = { ...last, text: last.text + cell.text };
    else spans.push(style === undefined ? { text: cell.text } : { text: cell.text, style });
  }
  return spans;
}

export function createAnsiFallbackTerminalEmulator(options: TerminalEmulatorOptions): TerminalEmulator {
  return new AnsiFallbackTerminalEmulator(options);
}
