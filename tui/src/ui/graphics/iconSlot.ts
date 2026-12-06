import { text, truncate, type Color, type Frame, type Rect, type StyleInput } from "tui";
import { resolveTerminalPolarity, type TerminalPolarity } from "../../platform/terminalTheme.ts";
import { isHexColor6 } from "./brandAssets.ts";

export interface IconSlotLayout {
  readonly iconWidth: number;
  readonly textX: number;
  readonly remainingColumns: number;
}

export interface IconSlotOptions {
  readonly polarity?: TerminalPolarity;
  readonly surfaceBg?: Color;
  readonly preferPixelImage?: boolean;
  readonly gap?: number;
}

/** Cells reserved for a pixel icon. */
export const ICON_COLUMNS = 2;

export function iconSlotLayout(rect: Rect, iconWidth: number, gap = 1): IconSlotLayout {
  const textX = rect.x + iconWidth + (iconWidth > 0 ? Math.max(1, gap) : 0);
  return {
    iconWidth,
    textX,
    remainingColumns: Math.max(0, rect.x + rect.columns - textX),
  };
}

/**
 * Draws an icon through `drawIcon` and reserves its exact width plus a mandatory one-cell gap.
 * A two-cell pixel icon therefore always consumes three cells before the first label character.
 */
export function drawIconWithGap(
  frame: Frame,
  rect: Rect,
  drawIcon: (iconRect: Rect, polarity: TerminalPolarity, surfaceBg?: Color) => number,
  options: IconSlotOptions = {},
): IconSlotLayout {
  if (rect.columns <= 0 || rect.rows <= 0) return { iconWidth: 0, textX: rect.x, remainingColumns: rect.columns };
  const polarity = options.polarity ?? resolveTerminalPolarity();
  const iconColumns = options.preferPixelImage !== false && rect.columns > ICON_COLUMNS ? ICON_COLUMNS : 1;
  const width = drawIcon(
    { x: rect.x, y: rect.y, columns: Math.min(iconColumns, rect.columns), rows: 1 },
    polarity,
    options.surfaceBg,
  );
  return iconSlotLayout(rect, width, options.gap ?? 1);
}

export function drawIconLabel(
  frame: Frame,
  layout: IconSlotLayout,
  y: number,
  label: string,
  style: number | StyleInput,
  clip: Rect,
): void {
  if (layout.remainingColumns <= 0) return;
  text(frame, layout.textX, y, truncate(label, layout.remainingColumns), style, clip);
}

/**
 * Repaints the background of the cells a Kitty image occupies with `surfaceBg`, keeping each
 * cell's foreground (which carries the image placeholder). No-op for non-`#rrggbb` surfaces.
 */
export function applyImageSurfaceBg(frame: Frame, rect: Rect, surfaceBg: string | number | undefined): void {
  if (!isHexColor6(surfaceBg)) return;
  const bg = Number.parseInt(surfaceBg.slice(1), 16);
  for (let row = 0; row < rect.rows; row += 1) {
    const y = rect.y + row;
    if (y < 0 || y >= frame.cells.rows) continue;
    for (let column = 0; column < rect.columns; column += 1) {
      const x = rect.x + column;
      if (x < 0 || x >= frame.cells.columns) continue;
      const at = y * frame.cells.columns + x;
      const fg = frame.styles.foregrounds[frame.cells.styles[at] ?? 0] ?? -1;
      frame.cells.styles[at] = frame.styles.colors(fg, bg);
    }
  }
}

/** A small insertion-ordered LRU for decoded images, so icon caches cannot grow without bound. */
export class LruCache<V> {
  private readonly entries = new Map<string, V>();

  constructor(private readonly capacity = 128) {}

  get(key: string): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: V): V {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return value;
  }

  clear(): void {
    this.entries.clear();
  }
}
