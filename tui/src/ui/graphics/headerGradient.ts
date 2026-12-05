import { drawShader, rgb, type Frame, type Rect, type StyleInput } from "tui";

export type HeaderGradientPolarity = "light" | "dark";

export interface HeaderGradientOptions {
  readonly polarity?: HeaderGradientPolarity;
  readonly accentHue?: number;
}

type RgbChannels = readonly [number, number, number];

const DARK_GRADIENT: readonly [RgbChannels, RgbChannels, RgbChannels] = [
  [0x17, 0x1b, 0x26],
  [0x1d, 0x23, 0x33],
  [0x1a, 0x1f, 0x2b],
];
const LIGHT_GRADIENT: readonly [RgbChannels, RgbChannels, RgbChannels] = [
  [0xee, 0xf2, 0xff],
  [0xf4, 0xf6, 0xfb],
  [0xee, 0xf2, 0xf7],
];

const PACKED_STYLE = 0x80000000;
const TRUECOLOR = 0x1000000;

function hexPart(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
}

function hexFromChannels(channels: RgbChannels): `#${string}` {
  return `#${channels.map(hexPart).join("")}` as `#${string}`;
}

function mixChannels(first: RgbChannels, second: RgbChannels, amount: number): RgbChannels {
  const weight = Math.max(0, Math.min(1, amount));
  return [
    (first[0] ?? 0) * (1 - weight) + (second[0] ?? 0) * weight,
    (first[1] ?? 0) * (1 - weight) + (second[1] ?? 0) * weight,
    (first[2] ?? 0) * (1 - weight) + (second[2] ?? 0) * weight,
  ];
}

function gradientChannels(t: number, polarity: HeaderGradientPolarity): RgbChannels {
  const [start, middle, end] = polarity === "light" ? LIGHT_GRADIENT : DARK_GRADIENT;
  const position = Math.max(0, Math.min(1, t));
  if (position <= 0.5) return mixChannels(start, middle, position * 2);
  return mixChannels(middle, end, (position - 0.5) * 2);
}

export function headerGradientHexAt(t: number, polarity: HeaderGradientPolarity = "dark"): `#${string}` {
  return hexFromChannels(gradientChannels(t, polarity));
}

function unpackPackedColor(id: number, background: boolean): number {
  const value = background ? id & 0x7fff : (id >>> 15) & 0x7fff;
  const red = (value >> 10) & 0x1f;
  const green = (value >> 5) & 0x1f;
  const blue = value & 0x1f;
  return (
    (((red << 3) | (red >> 2)) << 16) |
    (((green << 3) | (green >> 2)) << 8) |
    (blue << 3) |
    (blue >> 2)
  );
}

function hex24(value: number): `#${string}` {
  return `#${(value & 0xffffff).toString(16).padStart(6, "0")}` as `#${string}`;
}

function storedForeground(value: number): StyleInput["fg"] {
  if (value < 0) return undefined;
  if (value >= TRUECOLOR) return hex24(value);
  return value;
}

function styleWithBackground(frame: Frame, id: number, bg: `#${string}`): number {
  const unsigned = id >>> 0;
  if ((unsigned & PACKED_STYLE) !== 0) {
    return frame.styles.style({ fg: hex24(unpackPackedColor(unsigned, false)), bg });
  }

  const attributes = frame.styles.attributes[unsigned] ?? 0;
  const input: StyleInput = {
    fg: storedForeground(frame.styles.foregrounds[unsigned] ?? -1),
    bg,
    bold: (attributes & 1) !== 0,
    dim: (attributes & 2) !== 0,
    italic: (attributes & 4) !== 0,
    underline: (attributes & 8) !== 0,
    inverse: (attributes & 16) !== 0,
    strikethrough: (attributes & 32) !== 0,
  };
  const link = frame.styles.links[unsigned] ?? "";
  if (link) input.link = link;
  return frame.styles.style(input);
}

export function paintHeaderGradientBg(frame: Frame, rect: Rect, polarity: HeaderGradientPolarity = "dark"): void {
  const cells = frame.cells;
  const left = Math.max(0, rect.x | 0);
  const top = Math.max(0, rect.y | 0);
  const right = Math.min(cells.columns, (rect.x + rect.columns) | 0);
  const bottom = Math.min(cells.rows, (rect.y + rect.rows) | 0);
  const width = Math.max(1, rect.columns);

  for (let row = top; row < bottom; row += 1) {
    const rowStart = row * cells.columns;
    for (let column = left; column < right; column += 1) {
      const offset = column - rect.x;
      const t = width > 1 ? offset / (width - 1) : 0.5;
      const bg = headerGradientHexAt(t, polarity);
      const at = rowStart + column;
      cells.styles[at] = styleWithBackground(frame, cells.styles[at] ?? 0, bg);
    }
  }
}

function hslToRgb(hue: number, saturation: number, lightness: number): RgbChannels {
  const h = (((hue % 360) + 360) % 360) / 360;
  const s = Math.max(0, Math.min(1, saturation));
  const l = Math.max(0, Math.min(1, lightness));
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (offset: number): number => {
    let t = h + offset;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [channel(1 / 3) * 255, channel(0) * 255, channel(-1 / 3) * 255];
}

export function drawHeaderShaderAccent(frame: Frame, rect: Rect, options: HeaderGradientOptions = {}): void {
  const polarity = options.polarity ?? "dark";
  const accent = hslToRgb(options.accentHue ?? 222, polarity === "light" ? 0.72 : 0.78, polarity === "light" ? 0.48 : 0.62);
  const width = Math.max(1, rect.columns);
  drawShader(frame, rect, (x, y, time) => {
    const t = width > 1 ? x / (width - 1) : 0.5;
    const base = gradientChannels(t, polarity);
    const wave = 0.5 + 0.5 * Math.sin(t * Math.PI * 1.7 + time * 0.45);
    const accentWeight = (polarity === "light" ? 0.075 : 0.105) + wave * (polarity === "light" ? 0.045 : 0.065);
    const vertical = y % 2 === 0 ? 1.012 : 0.988;
    const mixed = mixChannels(base, accent, accentWeight);
    return rgb(
      (mixed[0] ?? 0) / 255 * vertical,
      (mixed[1] ?? 0) / 255 * vertical,
      (mixed[2] ?? 0) / 255 * vertical,
    );
  });
}

export function renderHeaderGradientAccentBar(frame: Frame, rect: Rect, options: HeaderGradientOptions = {}): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  drawHeaderShaderAccent(frame, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 }, options);
}
