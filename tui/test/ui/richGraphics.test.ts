import { describe, expect, test } from "bun:test";
import { createTestApp, text, type Frame } from "tui";
import {
  drawHeaderShaderAccent,
  drawProjectIcon,
  drawProviderIcon,
  getProjectIconGlyph,
  getProjectIconImage,
  getProviderIconGlyph,
  getProviderIconImage,
  headerGradientHexAt,
  paintHeaderGradientBg,
  projectAccentHex,
  projectMonogramLetter,
  renderHeaderGradientAccentBar,
  resolveProviderIconKind,
} from "../../src/ui/graphics/index.ts";

function makeGraphicsTestApp(
  graphics: boolean,
  draw: (frame: Frame) => void,
  columns = 24,
  rows = 6,
): ReturnType<typeof createTestApp> {
  return createTestApp({ columns, rows, graphics, view: draw });
}

describe("provider pixel icons", () => {
  test("resolves provider and model aliases to canonical icon kinds", () => {
    expect(resolveProviderIconKind("claude-sonnet-4.5")).toBe("claude");
    expect(resolveProviderIconKind("Anthropic")).toBe("claude");
    expect(resolveProviderIconKind("gpt-5-codex")).toBe("codex");
    expect(resolveProviderIconKind("openai-compatible")).toBe("codex");
    expect(resolveProviderIconKind("gemini-3-pro")).toBe("gemini");
    expect(resolveProviderIconKind("google")).toBe("gemini");
    expect(resolveProviderIconKind("cursor-agent")).toBe("cursor");
    expect(resolveProviderIconKind("github-copilot")).toBe("copilot");
    expect(resolveProviderIconKind("devin-cognition")).toBe("devin");
    expect(resolveProviderIconKind("unknown-model")).toBe("generic");
  });

  test("routes proxying hosts to themselves and keeps lookalikes generic", () => {
    expect(resolveProviderIconKind("gpt-oss-ollama")).toBe("ollama");
    expect(resolveProviderIconKind("openrouter/openai/gpt-4o")).toBe("openrouter");
    expect(resolveProviderIconKind("pi")).toBe("pi");
    expect(resolveProviderIconKind("pi-acp")).toBe("pi");
    expect(resolveProviderIconKind("pi-hole")).toBe("generic");
    expect(resolveProviderIconKind("pipeline")).toBe("generic");
  });

  test("accepts only strict #rgb and #rrggbb accents for generic providers", () => {
    const strict = getProviderIconImage("generic", "dark", "#ff0000");
    expect(getProviderIconImage("generic", "dark", "#f00").pixels).toEqual(strict.pixels);
    const base = getProviderIconImage("generic", "dark").pixels;
    expect(getProviderIconImage("generic", "dark", "#12345").pixels).toEqual(base);
    expect(getProviderIconImage("generic", "dark", "#ff000080").pixels).toEqual(base);
    expect(getProviderIconImage("generic", "dark", "red").pixels).toEqual(base);
    expect(strict.pixels).not.toEqual(base);
  });

  test("bounds the provider image cache", () => {
    const first = getProviderIconImage("generic", "dark", "#000001");
    for (let index = 2; index < 400; index += 1) {
      getProviderIconImage("generic", "dark", `#${index.toString(16).padStart(6, "0")}`);
    }
    expect(getProviderIconImage("generic", "dark", "#000001")).not.toBe(first);
  });

  test("caches one 32x32 RGBA image per provider and polarity", () => {
    const first = getProviderIconImage("claude", "dark");
    const second = getProviderIconImage("claude", "dark");
    const light = getProviderIconImage("claude", "light");
    expect(first).toBe(second);
    expect(first).not.toBe(light);
    expect(first.width).toBe(32);
    expect(first.height).toBe(32);
    expect(first.pixels.byteLength).toBe(32 * 32 * 4);
    expect(first.pixels.some((value, index) => index % 4 === 3 && value > 0)).toBe(true);
  });

  test("draws through the kitty graphics path when graphics are available", () => {
    let consumed = 0;
    const app = makeGraphicsTestApp(true, (frame) => {
      consumed = drawProviderIcon(frame, { x: 1, y: 1, columns: 8, rows: 1 }, "claude-sonnet");
    });

    expect(consumed).toBe(2);
    const graphics = app.graphics();
    expect(graphics).toContain("\x1b_G");
    expect(graphics).toContain("a=p");
    expect(graphics).toContain("c=2");
    expect(graphics).toContain("r=1");
  });

  test("draws a crisp colored monogram on the surface, never half-blocks, without kitty graphics", () => {
    let consumed = 0;
    const app = makeGraphicsTestApp(false, (frame) => {
      consumed = drawProviderIcon(frame, { x: 0, y: 0, columns: 6, rows: 1 }, "claude-sonnet", { surfaceBg: "#1c1f26" });
    });
    expect(consumed).toBe(2);
    expect(app.graphics()).toBe("");
    expect(app.cell(0, 0).text).toBe("A");
    expect(app.cell(0, 0).fg).toBe(getProviderIconGlyph("claude").fg);
    expect(app.cell(0, 0).bg).toBe("#1c1f26");
    expect(app.cell(1, 0).bg).toBe("#1c1f26");
    expect(app.screen()[0]).not.toMatch(/[▀▄█▌▐]/);
  });

  test("paints the surface behind kitty images so no default-background cell remains", () => {
    const app = makeGraphicsTestApp(true, (frame) => {
      drawProviderIcon(frame, { x: 0, y: 0, columns: 6, rows: 1 }, "claude-sonnet", { surfaceBg: "#1c1f26" });
    });
    expect(app.graphics()).toContain("a=p");
    expect(app.cell(0, 0).bg).toBe("#1c1f26");
    expect(app.cell(1, 0).bg).toBe("#1c1f26");
  });

  test("uses a bounded one-cell colored glyph when graphics are unavailable or narrow", () => {
    let consumed = 0;
    const app = makeGraphicsTestApp(false, (frame) => {
      consumed = drawProviderIcon(frame, { x: 0, y: 0, columns: 1, rows: 1 }, "claude-sonnet");
    });

    expect(consumed).toBe(1);
    expect(app.cell(0, 0).text).toBe("A");
    expect(app.cell(0, 0).fg).toBe(getProviderIconGlyph("claude").fg);
    expect(app.screen()[0]).toBe("A");
  });

  test("honors preferPixelImage false even in a kitty-capable frame", () => {
    let consumed = 0;
    const app = makeGraphicsTestApp(true, (frame) => {
      consumed = drawProviderIcon(
        frame,
        { x: 0, y: 0, columns: 4, rows: 1 },
        "gpt-5",
        { preferPixelImage: false },
      );
    });

    expect(consumed).toBe(1);
    expect(app.graphics()).toBe("");
    expect(app.cell(0, 0).text).toBe("O");
  });
});

describe("project pixel icons", () => {
  test("hashes project accents deterministically and adapts them by polarity", () => {
    expect(projectAccentHex("t3code", "dark")).toBe(projectAccentHex("t3code", "dark"));
    expect(projectAccentHex("t3code", "light")).toBe(projectAccentHex("t3code", "light"));
    expect(projectAccentHex("t3code", "dark")).not.toBe(projectAccentHex("t3code", "light"));
    expect(projectAccentHex("t3code", "dark")).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("creates cached rounded-square monogram badges", () => {
    const first = getProjectIconImage("t3code", "dark");
    expect(first).toBe(getProjectIconImage("t3code", "dark"));
    expect(first.width).toBe(32);
    expect(first.height).toBe(32);
    expect(first.pixels.byteLength).toBe(32 * 32 * 4);
    expect(projectMonogramLetter("t3code")).toBe("T");
    expect(getProjectIconGlyph("t3code", "dark").glyph).toBe("T");
  });

  test("draws project badges through kitty graphics and consumes two columns", () => {
    let consumed = 0;
    const app = makeGraphicsTestApp(true, (frame) => {
      consumed = drawProjectIcon(frame, { x: 0, y: 0, columns: 8, rows: 1 }, "t3code");
    });

    expect(consumed).toBe(2);
    expect(app.graphics()).toContain("\x1b_G");
  });

  test("draws a crisp project monogram on the surface in a two-cell non-graphics slot", () => {
    let consumed = 0;
    const app = makeGraphicsTestApp(false, (frame) => {
      consumed = drawProjectIcon(frame, { x: 0, y: 0, columns: 6, rows: 1 }, "t3code", { surfaceBg: "#1c1f26", polarity: "dark" });
    });
    expect(consumed).toBe(2);
    expect(app.graphics()).toBe("");
    expect(app.cell(0, 0).text).toBe("T");
    expect(app.cell(0, 0).fg).toBe(projectAccentHex("t3code", "dark"));
    expect(app.cell(0, 0).bg).toBe("#1c1f26");
    expect(app.cell(1, 0).bg).toBe("#1c1f26");
    expect(app.screen()[0]).not.toMatch(/[▀▄█▌▐]/);
  });

  test("paints the surface behind kitty project icons", () => {
    const app = makeGraphicsTestApp(true, (frame) => {
      drawProjectIcon(frame, { x: 0, y: 0, columns: 6, rows: 1 }, "t3code", { surfaceBg: "#1c1f26", polarity: "dark" });
    });
    expect(app.graphics()).toContain("a=p");
    expect(app.cell(0, 0).bg).toBe("#1c1f26");
    expect(app.cell(1, 0).bg).toBe("#1c1f26");
  });

  test("accepts a whole project summary and lets explicit fields win", () => {
    const project = {
      id: "p1",
      title: "Zed",
      environmentId: "env",
      threadIds: [],
      projectIcon: { kind: "monogram", value: "Q", color: "#112233" },
    } as const;
    const fromProject = makeGraphicsTestApp(false, (frame) => {
      drawProjectIcon(frame, { x: 0, y: 0, columns: 1, rows: 1 }, "Zed", { project });
    });
    expect(fromProject.cell(0, 0).text).toBe("Q");
    expect(fromProject.cell(0, 0).fg).toBe("#112233");
    const overridden = makeGraphicsTestApp(false, (frame) => {
      drawProjectIcon(frame, { x: 0, y: 0, columns: 1, rows: 1 }, "Zed", {
        project,
        projectIcon: { kind: "monogram", value: "R", color: "#445566" },
      });
    });
    expect(overridden.cell(0, 0).text).toBe("R");
    expect(overridden.cell(0, 0).fg).toBe("#445566");
  });

  test("draws project initials inside narrow non-graphics rects without overflow", () => {
    let consumed = 0;
    const app = makeGraphicsTestApp(false, (frame) => {
      consumed = drawProjectIcon(frame, { x: 0, y: 0, columns: 1, rows: 1 }, "t3code", { polarity: "dark" });
    });

    expect(consumed).toBe(1);
    expect(app.cell(0, 0).text).toBe("T");
    expect(app.cell(0, 0).fg).toBe(projectAccentHex("t3code", "dark"));
    expect(app.screen()[0]).toBe("T");
  });
});

describe("header gradient graphics", () => {
  test("paints exact endpoint-to-endpoint subtle gradients in dark and light polarities", () => {
    expect(headerGradientHexAt(0, "dark")).toBe("#171b26");
    expect(headerGradientHexAt(0.5, "dark")).toBe("#1d2333");
    expect(headerGradientHexAt(1, "dark")).toBe("#1a1f2b");
    expect(headerGradientHexAt(0, "light")).toBe("#eef2ff");
    expect(headerGradientHexAt(0.5, "light")).toBe("#f4f6fb");
    expect(headerGradientHexAt(1, "light")).toBe("#eef2f7");
  });

  test("keeps existing header text and foreground styling intact while adding a truecolor background", () => {
    const app = makeGraphicsTestApp(false, (frame) => {
      const rect = { x: 0, y: 0, columns: 12, rows: 1 };
      text(frame, 0, 0, "T3", { fg: "#ffffff", bold: true }, rect);
      paintHeaderGradientBg(frame, rect, "dark");
    });

    expect(app.cell(0, 0).text).toBe("T");
    expect(app.cell(1, 0).text).toBe("3");
    expect(app.cell(0, 0).fg).toBe("#ffffff");
    expect(app.cell(0, 0).bold).toBe(true);
    expect(app.cell(0, 0).bg).toBe("#171b26");
    expect(app.cell(11, 0).bg).toBe("#1a1f2b");
    expect(app.cell(6, 0).bg).toBe(headerGradientHexAt(6 / 11, "dark"));
  });

  test("leaves text drawn after the background legible at narrow and wide widths", () => {
    for (const width of [1, 4, 80]) {
      const app = makeGraphicsTestApp(false, (frame) => {
        const rect = { x: 0, y: 0, columns: width, rows: 1 };
        paintHeaderGradientBg(frame, rect, "light");
        text(frame, 0, 0, "TopBar", { fg: "#1f2328", bold: true }, rect);
      }, Math.max(8, width), 2);

      const expected = width === 1 ? "T" : width === 4 ? "TopB" : "TopBar";
      expect(app.cell(0, 0).text).toBe("T");
      expect(app.cell(0, 0).fg).toBe("#1f2328");
      expect(app.screen()[0]).toBe(expected);
      if (width === 80) expect(app.cell(79, 0).bg).toBe("#eef2f7");
    }
  });

  test("draws shader accents as half-block strip pixels in both polarities", () => {
    for (const polarity of ["light", "dark"] as const) {
      const app = makeGraphicsTestApp(false, (frame) => {
        drawHeaderShaderAccent(frame, { x: 0, y: 0, columns: 10, rows: 1 }, { polarity });
      }, 12, 3);
      expect(app.cell(0, 0).text).toBe("▀");
      expect(app.cell(9, 0).text).toBe("▀");
      expect(app.cell(0, 0).fg).toMatch(/^#[0-9a-f]{6}$/);
      expect(app.cell(0, 0).bg).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  test("confines the accent bar to one row so it cannot overwrite header text rows", () => {
    const app = makeGraphicsTestApp(false, (frame) => {
      renderHeaderGradientAccentBar(frame, { x: 0, y: 1, columns: 10, rows: 3 }, { polarity: "dark" });
      text(frame, 0, 2, "safe text", {}, { x: 0, y: 2, columns: 10, rows: 1 });
    }, 12, 5);

    expect(app.cell(0, 1).text).toBe("▀");
    expect(app.screen()[2]).toContain("safe text");
    expect(app.cell(0, 2).text).toBe("s");
    expect(app.cell(0, 3).text).not.toBe("▀");
  });
});
