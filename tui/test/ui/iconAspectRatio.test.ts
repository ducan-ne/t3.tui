import { afterEach, describe, expect, test } from "bun:test";
import { createTestApp, type Frame } from "tui";
import {
  DEFAULT_TERMINAL_CELL_ASPECT_RATIO,
  resolveTerminalCellAspectRatio,
  setTerminalCellAspectRatioForTests,
} from "../../src/platform/liveTtyOutput.ts";
import {
  drawFileIcon,
  drawProjectIcon,
  drawProviderIcon,
  FILE_ICON_SIZE,
  getFileIconImage,
} from "../../src/ui/graphics/index.ts";
import { fileIconGlyph, fileIconKind } from "../../src/ui/graphics/fileIcons.ts";
import { getProviderIconImage, resolveProviderIconKind } from "../../src/ui/graphics/providerIcons.ts";
import { uiIcons } from "../../src/ui/icons.ts";
import { padSquareRgbaForSlot } from "../../src/ui/graphics/iconSlot.ts";
import { resetProjectIconCache } from "../../src/ui/graphics/projectIcons.ts";
import { resetProviderIconCache } from "../../src/ui/graphics/providerIcons.ts";
import { setActiveTerminalBackgroundHex } from "../../src/platform/terminalTheme.ts";

function makeSquareRgba(size: number, r = 200, g = 100, b = 50, a = 255): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = a;
  }
  return rgba;
}

/** Rendered aspect ratio (width / height) of the inner square inside a 2x1 Kitty slot. */
function renderedSquareAspect(paddedWidth: number, paddedHeight: number, cellAspectRatio: number, columns = 2, rows = 1): number {
  const slotBoxAspect = columns / (rows * cellAspectRatio);
  return slotBoxAspect * (paddedHeight / paddedWidth);
}

function captureFirstDrawnImage(graphics: boolean, draw: (frame: Frame) => void): { width: number; height: number; pixels: Uint8Array } | null {
  const app = createTestApp({
    columns: 16,
    rows: 4,
    graphics,
    view: draw,
  });
  const stream = app.graphics();
  const header = /\x1b_Ga=t,[^;]*s=(\d+),v=(\d+)[^;]*;([A-Za-z0-9+/=]+)\x1b\\/.exec(stream);
  if (!header?.[1] || !header[2] || !header[3]) return null;
  return {
    width: Number.parseInt(header[1], 10),
    height: Number.parseInt(header[2], 10),
    pixels: new Uint8Array(Buffer.from(header[3], "base64")),
  };
}

afterEach(() => {
  setTerminalCellAspectRatioForTests(null);
  setActiveTerminalBackgroundHex(null);
  resetProviderIconCache();
  resetProjectIconCache();
});

describe("padSquareRgbaForSlot", () => {
  test("keeps 1:1 dimensions when cellAspectRatio is 2.0 in a 2x1 slot", () => {
    const src = makeSquareRgba(32);
    const padded = padSquareRgbaForSlot(src, 32, 2.0, 2, 1);
    expect(padded.width).toBe(32);
    expect(padded.height).toBe(32);
    expect(padded.rgba).toBe(src);
    expect(Math.abs(renderedSquareAspect(padded.width, padded.height, 2.0) - 1.0)).toBeLessThanOrEqual(0.05);
  });

  test("pads vertically on Retina cells (cellAspect = 2.33) to preserve 1:1 square proportions", () => {
    const src = makeSquareRgba(32, 10, 20, 30, 255);
    const padded = padSquareRgbaForSlot(src, 32, 2.33, 2, 1);
    expect(padded.width).toBe(32);
    expect(padded.height).toBe(37);
    const aspect = renderedSquareAspect(padded.width, padded.height, 2.33);
    expect(Math.abs(aspect - 1.0)).toBeLessThanOrEqual(0.05);

    // Top and bottom padding rows must be transparent; center row must be opaque source.
    expect(padded.rgba[3]).toBe(0);
    expect(padded.rgba[(36 * 32 + 16) * 4 + 3]).toBe(0);
    const centerAt = (18 * 32 + 16) * 4;
    expect(padded.rgba[centerAt]).toBe(10);
    expect(padded.rgba[centerAt + 1]).toBe(20);
    expect(padded.rgba[centerAt + 2]).toBe(30);
    expect(padded.rgba[centerAt + 3]).toBe(255);
  });

  test("pads horizontally on wide cells (cellAspect = 1.7) to preserve 1:1 square proportions", () => {
    const src = makeSquareRgba(32, 40, 50, 60, 255);
    const padded = padSquareRgbaForSlot(src, 32, 1.7, 2, 1);
    expect(padded.width).toBe(38);
    expect(padded.height).toBe(32);
    const aspect = renderedSquareAspect(padded.width, padded.height, 1.7);
    expect(Math.abs(aspect - 1.0)).toBeLessThanOrEqual(0.05);

    // Left and right padding columns must be transparent; center pixel must be opaque source.
    expect(padded.rgba[3]).toBe(0);
    expect(padded.rgba[37 * 4 + 3]).toBe(0);
    const centerAt = (16 * 38 + 19) * 4;
    expect(padded.rgba[centerAt]).toBe(40);
    expect(padded.rgba[centerAt + 1]).toBe(50);
    expect(padded.rgba[centerAt + 2]).toBe(60);
    expect(padded.rgba[centerAt + 3]).toBe(255);
  });
});

describe("file, provider, and project icon aspect ratio & surface compositing", () => {
  test("FILE_ICON_SIZE is 32 and all generated file icons are 32x32 RGBA", () => {
    expect(FILE_ICON_SIZE).toBe(32);
    for (const kind of ["ts", "js", "rs", "json", "md", "py", "css", "html", "sh", "yml", "folder", "file"] as const) {
      const image = getFileIconImage(kind);
      expect(image.width).toBe(32);
      expect(image.height).toBe(32);
      expect(image.pixels.length).toBe(32 * 32 * 4);
    }
  });

  test("drawFileIcon applies padSquareRgbaForSlot and surfaceBg compositing", () => {
    setTerminalCellAspectRatioForTests(2.33);
    const image = captureFirstDrawnImage(true, (frame) => {
      drawFileIcon(frame, { x: 0, y: 0, columns: 4, rows: 1 }, "src/index.ts", { surfaceBg: "#1a202c" });
    });
    expect(image).not.toBeNull();
    expect(image!.width).toBe(32);
    expect(image!.height).toBe(37);
    // Corner pixel is composited onto #1a202c (0x1a=26, 0x20=32, 0x2c=44).
    expect(image!.pixels[0]).toBe(26);
    expect(image!.pixels[1]).toBe(32);
    expect(image!.pixels[2]).toBe(44);
    expect(image!.pixels[3]).toBe(255);
  });

  test("drawProviderIcon and drawProjectIcon pad to terminal cell aspect ratio", () => {
    setTerminalCellAspectRatioForTests(2.33);
    const providerImg = captureFirstDrawnImage(true, (frame) => {
      drawProviderIcon(frame, { x: 0, y: 0, columns: 4, rows: 1 }, "claude", { surfaceBg: "#111827" });
    });
    expect(providerImg?.width).toBe(32);
    expect(providerImg?.height).toBe(37);

    const projectImg = captureFirstDrawnImage(true, (frame) => {
      drawProjectIcon(frame, { x: 0, y: 0, columns: 4, rows: 1 }, "t3.tui", { surfaceBg: "#111827" });
    });
    expect(projectImg?.width).toBe(32);
    expect(projectImg?.height).toBe(37);
  });

  test("resolveTerminalCellAspectRatio falls back to 2.15 when non-TTY or unset", () => {
    setTerminalCellAspectRatioForTests(null);
    const ratio = resolveTerminalCellAspectRatio();
    expect(ratio).toBeGreaterThanOrEqual(1.4);
    expect(ratio).toBeLessThanOrEqual(3.2);
    if (!process.stdout?.isTTY) {
      expect(ratio).toBe(DEFAULT_TERMINAL_CELL_ASPECT_RATIO);
    }
  });

  test("Wave 10: muse/acp/gemini-driver provider icons, expanded file icons, 1-col fallback, and non-hex surfaceBg compositing", () => {
    expect(resolveProviderIconKind("muse")).toBe("muse");
    expect(resolveProviderIconKind("acp")).toBe("acp");
    expect(resolveProviderIconKind({ driver: "gemini" })).toBe("antigravity");
    expect(resolveProviderIconKind({ driver: "google" })).toBe("antigravity");
    expect(getProviderIconImage("muse", "dark").pixels.length).toBe(32 * 32 * 4);
    expect(getProviderIconImage("acp", "light").pixels.length).toBe(32 * 32 * 4);

    for (const [path, expectedKind] of [
      ["main.go", "go"],
      ["app.rb", "rb"],
      ["Main.java", "java"],
      ["App.kt", "kt"],
      ["App.swift", "swift"],
      ["lib.c", "c"],
      ["lib.cpp", "cpp"],
      ["lib.h", "h"],
      ["Program.cs", "cs"],
      ["index.php", "php"],
      ["schema.sql", "sql"],
      ["pom.xml", "xml"],
      ["logo.svg", "svg"],
      ["App.vue", "vue"],
      ["App.svelte", "svelte"],
      ["build.zig", "zig"],
      ["init.lua", "lua"],
      ["bun.lock", "lock"],
      [".env", "env"],
      ["Dockerfile", "docker"],
      ["Makefile", "make"],
    ] as const) {
      expect(fileIconKind(path)).toBe(expectedKind);
      expect(getFileIconImage(expectedKind).pixels.length).toBe(32 * 32 * 4);
      expect(fileIconGlyph(path).glyph.length).toBe(1);
    }

    // 1-column fallback renders glyph instead of nothing
    const oneColApp = createTestApp({
      columns: 8,
      rows: 2,
      graphics: true,
      view: (frame) => {
        drawFileIcon(frame, { x: 0, y: 0, columns: 1, rows: 1 }, "main.go");
      },
    });
    expect(oneColApp.screen()[0]?.slice(0, 1)).toBe("G");

    // Non-hex surfaceBg ("default") composites onto polarity fallback (#18181b dark / #ffffff light)
    const darkDefaultImg = captureFirstDrawnImage(true, (frame) => {
      drawFileIcon(frame, { x: 0, y: 0, columns: 2, rows: 1 }, "src/index.ts", { surfaceBg: "default", polarity: "dark" });
    });
    expect(darkDefaultImg).not.toBeNull();
    expect(darkDefaultImg!.pixels[0]).toBe(0x18);
    expect(darkDefaultImg!.pixels[1]).toBe(0x18);
    expect(darkDefaultImg!.pixels[2]).toBe(0x1b);
    expect(darkDefaultImg!.pixels[3]).toBe(255);

    setActiveTerminalBackgroundHex("#101314");
    const probedDefaultImg = captureFirstDrawnImage(true, (frame) => {
      drawFileIcon(frame, { x: 0, y: 0, columns: 2, rows: 1 }, "src/index.ts", { surfaceBg: "default", polarity: "dark" });
    });
    expect(probedDefaultImg).not.toBeNull();
    expect(probedDefaultImg!.pixels[0]).toBe(0x10);
    expect(probedDefaultImg!.pixels[1]).toBe(0x13);
    expect(probedDefaultImg!.pixels[2]).toBe(0x14);
    setActiveTerminalBackgroundHex(null);

    const lightDefaultImg = captureFirstDrawnImage(true, (frame) => {
      drawFileIcon(frame, { x: 0, y: 0, columns: 2, rows: 1 }, "src/index.ts", { surfaceBg: "default", polarity: "light" });
    });
    expect(lightDefaultImg).not.toBeNull();
    expect(lightDefaultImg!.pixels[0]).toBe(255);
    expect(lightDefaultImg!.pixels[1]).toBe(255);
    expect(lightDefaultImg!.pixels[2]).toBe(255);
    expect(lightDefaultImg!.pixels[3]).toBe(255);

    // Unicode icons: branch matches categoryWorktrees and pullRequest matches categorySourceControl
    const unicode = uiIcons("unicode");
    expect(unicode.branch).toBe(unicode.categoryWorktrees);
    expect(unicode.pullRequest).toBe(unicode.categorySourceControl);
  });
});
