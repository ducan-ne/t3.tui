import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createTestApp, text, type Frame, type Key } from "tui";
import { renderT3ComposerCard } from "../../src/composer/composer.ts";
import {
  deferComposerPopover,
  renderPendingComposerPopover,
  resolveComposerModelPickerRect,
} from "../../src/composer/controlsBar.ts";
import { isUnavailableAuthStatus, type ComposerModelPickerOption } from "../../src/composer/modelPicker.ts";
import {
  detectKittyGraphicsSupport,
  detectTruecolorSupport,
  parseKittyGraphicsProbeReply,
  probeKittyGraphicsApc,
} from "../../src/platform/kittyGraphics.ts";
import { getProviderIconImage, resolveProviderIconKind } from "../../src/ui/graphics/providerIcons.ts";
import { getProjectIconImage, resetProjectIconCache } from "../../src/ui/graphics/projectIcons.ts";
import { createHarness, type UiHarness } from "../ui/testUtils.ts";
import type { ComposerInteractionMode, ComposerRuntimeMode } from "../../src/ui/types.ts";

const MODELS: readonly ComposerModelPickerOption[] = [
  {
    provider: "claude",
    providerLabel: "Claude",
    model: "claude-sonnet-4",
    label: "Sonnet 4",
    contextWindow: 200000,
    capabilityBadges: ["reasoning"],
    supportsReasoningEffort: true,
    isFavorite: true,
  },
  {
    provider: "claude",
    providerLabel: "Claude",
    model: "claude-opus-4",
    label: "Opus 4",
    contextWindow: 1000000,
    capabilityBadges: ["reasoning"],
  },
  {
    provider: "codex",
    providerLabel: "Codex / OpenAI",
    model: "gpt-5.4",
    label: "GPT-5.4",
    contextWindow: 400000,
    capabilityBadges: ["reasoning"],
    supportsReasoningEffort: true,
  },
  {
    provider: "gemini",
    providerLabel: "Gemini",
    model: "gemini-3-pro",
    label: "Gemini 3 Pro",
    contextWindow: 1000000,
    unavailableReason: "authentication required",
  },
];

function updateControls(
  harness: UiHarness,
  patch: Partial<NonNullable<UiHarness["state"]["composerControls"]>>,
): void {
  harness.state = {
    ...harness.state,
    composerControls: {
      runtimeMode: "auto",
      interactionMode: "default",
      ...harness.state.composerControls,
      ...patch,
    },
  };
}

function installActions(harness: UiHarness): void {
  harness.actions.selectProviderModel = (provider, model) => {
    harness.calls.push(["selectProviderModel", provider, model]);
    updateControls(harness, { provider, model });
  };
  harness.actions.setEffort = (effort) => {
    harness.calls.push(["setEffort", effort]);
    updateControls(harness, { effort });
  };
  harness.actions.setRuntimeMode = (mode: ComposerRuntimeMode) => {
    harness.calls.push(["setRuntimeMode", mode]);
    updateControls(harness, { runtimeMode: mode });
  };
  harness.actions.setInteractionMode = (mode: ComposerInteractionMode) => {
    harness.calls.push(["setInteractionMode", mode]);
    updateControls(harness, { interactionMode: mode });
  };
  harness.actions.stopActiveRun = () => {
    harness.calls.push(["stopActiveRun"]);
  };
}

function webHarness(patch: Partial<UiHarness["state"]> = {}): UiHarness {
  const harness = createHarness();
  harness.state = {
    ...harness.state,
    ...patch,
    settings: {
      ...harness.state.settings,
      defaultProvider: "claude",
      defaultModel: "claude-sonnet-4",
      providerModels: MODELS,
    },
    composerControls: {
      provider: "claude",
      model: "claude-sonnet-4",
      effort: "medium",
      runtimeMode: "auto",
      interactionMode: "default",
      ...patch.composerControls,
    },
  };
  installActions(harness);
  return harness;
}

function webCardApp(harness: UiHarness, graphics = true) {
  return createTestApp({
    columns: 104,
    rows: 26,
    mouse: true,
    graphics,
    view(frame) {
      renderT3ComposerCard(frame, { x: 2, y: 17, columns: 100, rows: 7 }, {
        state: harness.state,
        actions: harness.actions,
      });
    },
  });
}

function openPicker(app: ReturnType<typeof webCardApp>, trigger = "Sonnet 4"): void {
  const point = app.find(trigger);
  expect(point).not.toBeNull();
  app.click(point!.x, point!.y);
  expect(app.focused()).toBe("t3-composer-card-controls/picker");
}

function redraw(app: ReturnType<typeof webCardApp>): void {
  app.frame.redraw();
  app.settle();
}

/** An opaque solid-color RGBA PNG whose compressed data is split across many IDAT chunks. */
function solidPng(width: number, height: number, [red, green, blue]: readonly [number, number, number], chunkSize = 64): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const at = y * (stride + 1) + 1 + x * 4;
      raw[at] = red;
      raw[at + 1] = green;
      raw[at + 2] = blue;
      raw[at + 3] = 255;
    }
  }
  const compressed = deflateSync(raw, { level: 0 });
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, "latin1");
    // The decoder does not verify CRCs.
    return Buffer.concat([head, body, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header)];
  for (let at = 0; at < compressed.length; at += chunkSize) parts.push(chunk("IDAT", compressed.subarray(at, at + chunkSize)));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function kittySequenceCount(value: string): number {
  return value.split("\x1b_G").length - 1;
}

describe("Kitty graphics detection", () => {
  test("detects Ghostty, Kitty, WezTerm, and Konsole environments", () => {
    expect(detectKittyGraphicsSupport({ TERM: "xterm-ghostty" })).toBe(true);
    expect(detectKittyGraphicsSupport({ TERM_PROGRAM: "ghostty" })).toBe(true);
    expect(detectKittyGraphicsSupport({ GHOSTTY_RESOURCES_DIR: "/opt/ghostty" })).toBe(true);
    expect(detectKittyGraphicsSupport({ TERM: "xterm-kitty" })).toBe(true);
    expect(detectKittyGraphicsSupport({ KITTY_WINDOW_ID: "7" })).toBe(true);
    expect(detectKittyGraphicsSupport({ TERM_PROGRAM: "WezTerm" })).toBe(true);
    expect(detectKittyGraphicsSupport({ WEZTERM_EXECUTABLE: "/opt/wezterm" })).toBe(true);
    expect(detectKittyGraphicsSupport({ TERM_PROGRAM: "konsole" })).toBe(true);
    expect(detectKittyGraphicsSupport({ KONSOLE_VERSION: "24" })).toBe(true);
  });

  test("suppresses multiplexer detection and honors explicit overrides", () => {
    expect(detectKittyGraphicsSupport({ TERM: "xterm-kitty", TMUX: "/tmp/tmux" })).toBe(false);
    expect(detectKittyGraphicsSupport({ TERM: "screen.xterm-kitty" })).toBe(false);
    expect(detectKittyGraphicsSupport({ TERM: "xterm-256color" })).toBe(false);
    expect(detectKittyGraphicsSupport({ TERM: "xterm-256color", T3_TUI_KITTY_GRAPHICS: "1" })).toBe(true);
    expect(detectKittyGraphicsSupport({ TERM: "xterm-kitty", T3_TUI_KITTY_GRAPHICS: "0" })).toBe(false);
    expect(detectKittyGraphicsSupport({ TERM: "xterm-kitty", T3_TUI_KITTY_GRAPHICS: "false" })).toBe(false);
  });

  test("detects REx even when TERM is xterm-256color", () => {
    expect(detectKittyGraphicsSupport({ TERM_PROGRAM: "rex", TERM: "xterm-256color" })).toBe(true);
  });

  test("matches REx as a whole word in both the graphics and truecolor hints", () => {
    expect(detectKittyGraphicsSupport({ TERM_PROGRAM: "regex-term" })).toBe(false);
    expect(detectTruecolorSupport({ TERM_PROGRAM: "regex-term" })).toBe(false);
    expect(detectTruecolorSupport({ TERM_PROGRAM: "rex" })).toBe(true);
  });

  test("only an exact i=31 reply answers the probe", () => {
    expect(parseKittyGraphicsProbeReply("\x1b_Gi=31;OK\x1b\\")).toBe("supported");
    expect(parseKittyGraphicsProbeReply("\x1b_Gi=31;EINVAL:bad\x1b\\")).toBe("unsupported");
    expect(parseKittyGraphicsProbeReply("\x1b_G;OK\x1b\\")).toBeNull();
    expect(parseKittyGraphicsProbeReply("\x1b_Gi=7;OK\x1b\\")).toBeNull();
    expect(parseKittyGraphicsProbeReply("\x1b_Gi=310;OK\x1b\\")).toBeNull();
  });

  test("a confirming probe redraws even when the env hint already enabled graphics", async () => {
    const listeners: Array<(chunk: string | Uint8Array) => void> = [];
    let redraws = 0;
    const promise = probeKittyGraphicsApc({
      input: {
        isTTY: true,
        on: (_event, listener) => listeners.push(listener),
        removeListener: () => undefined,
      },
      output: { isTTY: true, write: () => true },
      env: { TERM: "xterm-256color", TERM_PROGRAM: "rex" },
      timeoutMs: 50,
      redraw: () => {
        redraws += 1;
      },
    });
    listeners.forEach((listener) => listener("\x1b_Gi=31;OK\x1b\\"));
    expect((await promise).probeStatus).toBe("supported");
    expect(redraws).toBe(1);
  });

  test("live APC probe handles OK, error, and timeout replies", async () => {
    function streams() {
      const listeners: Array<(chunk: string | Uint8Array) => void> = [];
      let written = "";
      return {
        input: {
          isTTY: true,
          on: (_event: "data", listener: (chunk: string | Uint8Array) => void) => listeners.push(listener),
          removeListener: (_event: "data", listener: (chunk: string | Uint8Array) => void) => {
            const index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
          },
        },
        output: {
          isTTY: true,
          write: (chunk: string) => {
            written += chunk;
            return true;
          },
        },
        emit: (chunk: string) => listeners.forEach((listener) => listener(chunk)),
        written: () => written,
      };
    }
    const env = { TERM: "xterm-256color", TERM_PROGRAM: "rex" };
    const ok = streams();
    const okPromise = probeKittyGraphicsApc({ input: ok.input, output: ok.output, env, timeoutMs: 25 });
    expect(ok.written()).toContain("\x1b_Gi=31");
    ok.emit("\x1b_Gi=31;OK\x1b\\");
    expect((await okPromise).probeStatus).toBe("supported");

    const bad = streams();
    const badPromise = probeKittyGraphicsApc({ input: bad.input, output: bad.output, env, timeoutMs: 25 });
    bad.emit("\x1b_Gi=31;EINVAL\x1b\\");
    expect((await badPromise).probeStatus).toBe("unsupported");

    const quiet = streams();
    const quietPromise = probeKittyGraphicsApc({ input: quiet.input, output: quiet.output, env: { TERM: "xterm-256color" }, timeoutMs: 12 });
    expect((await quietPromise).probeStatus).toBe("timeout");
  });
});

describe("provider pixel icons", () => {
  test("resolves every supported provider family to a crisp 32x32 pixel image", () => {
    expect(resolveProviderIconKind("claude")).toBe("claude");
    expect(resolveProviderIconKind("claudeAgent")).toBe("claude");
    expect(resolveProviderIconKind("gpt-5")).toBe("codex");
    expect(resolveProviderIconKind("openai")).toBe("codex");
    expect(resolveProviderIconKind("openai-compatible")).toBe("codex");
    expect(resolveProviderIconKind("gemini")).toBe("gemini");
    expect(resolveProviderIconKind("acpRegistry_gemini")).toBe("gemini");
    expect(resolveProviderIconKind("antigravity")).toBe("antigravity");
    expect(resolveProviderIconKind("antigravity-acp")).toBe("antigravity");
    expect(resolveProviderIconKind("cursor")).toBe("cursor");
    expect(resolveProviderIconKind("github-copilot")).toBe("copilot");
    expect(resolveProviderIconKind("devin")).toBe("devin");
    expect(resolveProviderIconKind("pi-acp")).toBe("pi");
    expect(resolveProviderIconKind("opencode")).toBe("opencode");
    expect(resolveProviderIconKind("opencode-v2")).toBe("opencode");
    expect(resolveProviderIconKind("unknown")).toBe("generic");
    for (const kind of ["claude", "codex", "gemini", "antigravity", "cursor", "copilot", "devin", "pi", "opencode", "generic"] as const) {
      const image = getProviderIconImage(kind);
      expect(image.width).toBe(32);
      expect(image.height).toBe(32);
    }
  });
});

describe("workspace favicon project icons", () => {
  test("decodes real PNG and ICO workspace favicons into cached 32x32 images", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-favicon-test-"));
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGP4z8DwHxkzkC4AADxAH+HggXe0AAAAAElFTkSuQmCC", "base64");
    const ico = Buffer.from("AAABAAEABAQAAAEAIABLAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAAEAAAABAgGAAAAqfGefgAAABJJREFUeJxj+M/A8B8ZM5AuAAA8QB/h4IF3tAAAAABJRU5ErkJggg==", "base64");
    writeFileSync(join(root, "favicon.png"), png);
    writeFileSync(join(root, "favicon.ico"), ico);

    const fromPng = getProjectIconImage("workspace", "dark", { workspaceRoot: root, faviconPath: "favicon.png" });
    expect(fromPng.width).toBe(32);
    expect(fromPng.height).toBe(32);
    expect(fromPng.pixels[((16 * 32) + 16) * 4]).toBeGreaterThan(200);
    expect(getProjectIconImage("workspace", "dark", { workspaceRoot: root, faviconPath: "favicon.png" })).toBe(fromPng);

    resetProjectIconCache();
    const fromIco = getProjectIconImage("workspace", "dark", { workspaceRoot: root, faviconPath: "favicon.ico" });
    expect(fromIco.width).toBe(32);
    expect(fromIco.pixels[((16 * 32) + 16) * 4]).toBeGreaterThan(200);
  });

  test("decodes a large multi-IDAT 512px PNG without overflowing the stack", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-favicon-large-"));
    writeFileSync(join(root, "favicon.png"), solidPng(512, 512, [250, 10, 10], 512));
    const image = getProjectIconImage("large", "dark", { workspaceRoot: root, faviconPath: "favicon.png" });
    expect(image.width).toBe(32);
    expect(image.pixels[((16 * 32) + 16) * 4]).toBeGreaterThan(200);
    expect(image.pixels[((16 * 32) + 16) * 4 + 1]).toBeLessThan(60);
  });

  test("refreshes when a favicon changes on disk and ignores oversized or escaping favicons", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-favicon-refresh-"));
    const file = join(root, "favicon.png");
    writeFileSync(file, solidPng(8, 8, [250, 10, 10]));
    utimesSync(file, 1_000, 1_000);
    const red = getProjectIconImage("refresh", "dark", { workspaceRoot: root, faviconPath: "favicon.png" });
    expect(red.pixels[((16 * 32) + 16) * 4]).toBeGreaterThan(200);

    writeFileSync(file, solidPng(8, 8, [10, 10, 250]));
    utimesSync(file, 2_000, 2_000);
    const blue = getProjectIconImage("refresh", "dark", { workspaceRoot: root, faviconPath: "favicon.png" });
    expect(blue).not.toBe(red);
    expect(blue.pixels[((16 * 32) + 16) * 4 + 2]).toBeGreaterThan(200);

    const generated = getProjectIconImage("fallback", "dark", {}).pixels;
    const outside = mkdtempSync(join(tmpdir(), "t3-favicon-outside-"));
    writeFileSync(join(outside, "secret.png"), solidPng(8, 8, [250, 10, 10]));
    const nested = join(root, "nested");
    mkdirSync(nested);
    const escaping = getProjectIconImage("fallback", "dark", { workspaceRoot: nested, faviconPath: `../../${outside.split("/").pop()}/secret.png` });
    expect(Array.from(escaping.pixels)).toEqual(Array.from(generated));

    const wide = mkdtempSync(join(tmpdir(), "t3-favicon-wide-"));
    writeFileSync(join(wide, "favicon.png"), solidPng(1025, 2, [250, 10, 10]));
    const tooWide = getProjectIconImage("fallback", "dark", { workspaceRoot: wide });
    expect(Array.from(tooWide.pixels)).toEqual(Array.from(generated));
  });
});

describe("web composer card and Kitty provider icons", () => {
  test("renders a rounded card, unified model trigger, clean footer, and real Kitty image placements", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    const screen = app.screen();
    const joined = screen.join("\n");
    expect(joined).toContain("╭");
    expect(joined).toContain("╰");
    expect(joined).toContain("├");
    expect(joined).toContain("Ask anything. @ files, $ skills, / commands");
    expect(joined).toContain("Sonnet 4 · medium ▾");
    expect(joined).toContain("[↑ Send]");
    expect(joined).not.toContain("[default]");
    expect(joined).not.toContain("[sandbox]");
    expect(joined).not.toContain("[plan]");
    expect(joined).not.toContain("[Sandbox]");
    const footer = screen[22] ?? "";
    expect(footer.indexOf("[↑ Send]")).toBeGreaterThan(footer.indexOf("Sonnet 4"));
    const graphics = app.graphics();
    expect(kittySequenceCount(graphics)).toBeGreaterThan(0);
    expect(graphics).toContain("a=t,f=32");
    expect(graphics).toContain("a=p");
    expect(graphics).toContain("c=2,r=1");
  });

  test("shows a non-default permission chip with its icon and name, and never a Plan pill", () => {
    const harness = webHarness({
      composerControls: {
        provider: "claude",
        model: "claude-sonnet-4",
        effort: "medium",
        runtimeMode: "approval-required",
        interactionMode: "plan",
      },
    });
    const app = webCardApp(harness);
    const footer = app.screen()[22] ?? "";
    expect(footer).not.toContain("[Plan]");
    expect(footer).toContain("[⚿ Supervised]");
    expect(footer).not.toContain("[default]");
    expect(footer).not.toContain("[sandbox]");

    updateControls(harness, { runtimeMode: "auto-accept-edits" });
    redraw(app);
    expect(app.screen()[22] ?? "").toContain("[✎ Auto-accept edits]");

    // Full access is the upstream default, so it earns no compact indicator.
    updateControls(harness, { runtimeMode: "full-access" });
    redraw(app);
    expect(app.screen()[22] ?? "").not.toContain("[Full access]");
  });

  test("uses disabled Stopping instead of Send while a run is stopping", () => {
    const harness = webHarness({ composerRunning: true, canStopRun: false });
    const app = webCardApp(harness);
    const footer = app.screen()[22] ?? "";
    expect(footer).toContain("[Stopping…]");
    expect(footer).not.toContain("[↑ Send]");
    const stopping = app.find("[Stopping…]");
    expect(stopping).not.toBeNull();
    app.click(stopping!.x, stopping!.y);
    expect(harness.calls).not.toContainEqual(["stopActiveRun"]);
  });

  test("opens the two-column picker with Kitty provider icons, search, badges, and docked controls", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    const footerGraphicsCount = kittySequenceCount(app.graphics());
    openPicker(app);
    const lines = app.screen();
    const screen = lines.join("\n");
    expect(screen).toContain("Providers");
    expect(screen).toContain("Favorites");
    expect(screen).toContain("Claude");
    expect(screen).toContain("Codex / OpenAI");
    expect(screen).toContain("Search models...");
    expect(screen).toContain("Sonnet 4");
    expect(lines.find((line) => line.includes("Sonnet 4")) ?? "").toContain("✓");
    expect(lines.find((line) => line.includes("Sonnet 4")) ?? "").toContain("★");
    expect(screen).not.toContain("200k reasoning");
    expect(screen).toContain("Effort");
    expect(screen).toContain("Permissions");
    expect(screen).not.toContain("Plan mode");
    const graphics = app.graphics();
    expect(kittySequenceCount(graphics)).toBeGreaterThanOrEqual(footerGraphicsCount + 2);
    expect(graphics).toContain("a=t,f=32");
    expect(graphics).toContain("a=p");
    expect(graphics).toContain("c=2,r=1");
  });

  test("typing filters across providers and Enter selects the highlighted model", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    app.type("gpt");
    expect(app.screen().join("\n")).not.toMatch(/\d+ \/ \d+ models/);
    // The rail steps aside while searching.
    expect(app.screen().join("\n")).not.toContain("Providers");
    expect(app.screen().join("\n")).toContain("GPT-5.4");
    expect(app.screen().join("\n")).not.toContain("Opus 4");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProviderModel", "codex", "gpt-5.4"]);
    // Docked web composers keep the picker open on effort-capable models and move straight to Effort.
    expect(app.focused()).toBe("t3-composer-card-controls/picker");
    expect(app.screen().join("\n")).toContain("Effort");
    app.press("escape");
    expect(app.screen()[22] ?? "").toContain("GPT-5.4 · medium ▾");
  });

  test("Left, Right, Up, and Down move between the provider rail and model list", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    // Opens on Favorites (Opus 4 is pinned): other providers' models are not listed yet.
    expect(app.screen().join("\n")).not.toContain("GPT-5.4");
    app.press("left");
    app.press("down"); // Claude
    app.press("down"); // Codex / OpenAI
    expect(app.screen().join("\n")).toContain("GPT-5.4");
    app.press("right");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProviderModel", "codex", "gpt-5.4"]);
  });

  test("Up returns to the previous provider and Enter selects the highlighted model row", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    app.press("left");
    app.press("down"); // Claude
    app.press("down"); // Codex / OpenAI
    expect(app.screen().join("\n")).toContain("GPT-5.4");
    app.press("up");
    expect(app.screen().join("\n")).toContain("Opus 4");
    app.press("right");
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProviderModel", "claude", "claude-opus-4"]);
  });

  test("docked footer keyboard controls adjust effort and permissions, with no plan row", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    app.press("right");
    app.press("right");
    expect(harness.calls).toContainEqual(["setEffort", "high"]);
    app.press("down");
    app.press("right");
    expect(harness.calls).toContainEqual(["setRuntimeMode", "full-access"]);
    expect(harness.calls.some(([name]) => name === "setInteractionMode")).toBe(false);
    app.press("escape");
    const footer = app.screen()[22] ?? "";
    expect(footer).toContain("Sonnet 4 · high ▾");
    expect(footer).not.toContain("[Full access]");
    expect(footer).not.toContain("[Plan]");
  });

  test("mouse clicks select rail providers, model rows, footer toggles, and favorite stars", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    const codex = app.find("Codex / OpenAI");
    expect(codex).not.toBeNull();
    app.click(codex!.x, codex!.y);
    expect(app.screen().join("\n")).toContain("GPT-5.4");

    const maxEffort = app.find("max");
    expect(maxEffort).not.toBeNull();
    app.click(maxEffort!.x, maxEffort!.y);
    expect(harness.calls).toContainEqual(["setEffort", "max"]);

    const permission = app.find("Supervised");
    expect(permission).not.toBeNull();
    app.click(permission!.x, permission!.y);
    expect(harness.calls).toContainEqual(["setRuntimeMode", "approval-required"]);

    const gpt = app.find("GPT-5.4");
    expect(gpt).not.toBeNull();
    app.click(gpt!.x, gpt!.y);
    expect(harness.calls).toContainEqual(["selectProviderModel", "codex", "gpt-5.4"]);

    // The first click kept the effort-capable picker open; clicking the same row again closes cleanly.
    app.click(gpt!.x, gpt!.y);
    expect(app.focused()).not.toBe("t3-composer-card-controls/picker");
    openPicker(app, "GPT-5.4");
    const rail = app.find("Codex / OpenAI");
    expect(rail).not.toBeNull();
    app.click(rail!.x, rail!.y);
    const lines = app.screen();
    const rowY = lines.findIndex((line) => line.includes("GPT-5.4"));
    expect(rowY).toBeGreaterThanOrEqual(0);
    const star = app.find("☆");
    expect(star).not.toBeNull();
    app.click(star!.x, star!.y);
    expect((app.screen()[rowY] ?? "").includes("★")).toBe(true);
  });
});

describe("wave 6 mouse-first composer regressions", () => {
  test("autocomplete rows accept clicks and outside clicks dismiss without freezing the mouse", () => {
    const harness = webHarness();
    const app = createTestApp({
      columns: 104,
      rows: 26,
      mouse: true,
      graphics: true,
      view(frame) {
        renderT3ComposerCard(frame, { x: 2, y: 17, columns: 100, rows: 7 }, {
          state: harness.state,
          actions: harness.actions,
          composerProps: {
            suggestions: [
              { value: "settings", label: "/settings", replacement: "/settings ", description: "Open settings", iconProvider: { provider: "claude" } },
              { value: "sidebar", label: "/sidebar", replacement: "/sidebar ", description: "Toggle sidebar", iconProvider: { provider: "codex" } },
            ],
          },
        });
      },
    });
    app.type("/");
    expect(app.screen().join("\n")).toContain("/settings");
    app.click(0, 0);
    expect(app.screen().join("\n")).not.toContain("Open settings");

    app.press("backspace");
    app.type("/");
    const suggestion = app.find("/sidebar");
    expect(suggestion).not.toBeNull();
    app.click(suggestion!.x, suggestion!.y);
    expect(app.screen().join("\n")).toContain("/sidebar ");
    expect(app.screen().join("\n")).not.toContain("Toggle sidebar");
  });

  test("send click is disabled for a blank draft and keeps composer focus when enabled", () => {
    const harness = webHarness();
    harness.actions.submitComposer = (value) => {
      harness.calls.push(["submitComposer", value]);
    };
    const app = webCardApp(harness);
    const send = app.find("[↑ Send]");
    expect(send).not.toBeNull();
    app.click(send!.x, send!.y);
    expect(harness.calls).not.toContainEqual(["submitComposer", ""]);

    app.type("ship it");
    redraw(app);
    const enabled = app.find("[↑ Send]");
    expect(enabled).not.toBeNull();
    app.click(enabled!.x, enabled!.y);
    expect(harness.calls).toContainEqual(["submitComposer", "ship it"]);
    expect(app.focused()).toBe("t3-composer-card/field");
  });

  test("model picker surfaces are uniform and selected rows have no inverse black cells", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    const lines = app.screen();
    const selectedY = lines.findIndex((line) => line.includes("Sonnet 4"));
    const pickerY = lines.findIndex((line) => line.includes("Providers"));
    expect(selectedY).toBeGreaterThanOrEqual(0);
    expect(pickerY).toBeGreaterThanOrEqual(0);
    const pickerX = lines[pickerY]?.indexOf("│") ?? -1;
    expect(pickerX).toBeGreaterThanOrEqual(0);
    const surfaceBg = app.cell(pickerX + 1, pickerY).bg;
    expect(surfaceBg).not.toBe("default");
    for (let x = pickerX + 1; x < pickerX + 30; x += 1) {
      expect(app.cell(x, pickerY).bg).toBe(surfaceBg);
    }
    const selectedBg = app.cell(pickerX + 24, selectedY).bg;
    expect(selectedBg).not.toBe(surfaceBg);
    expect(selectedBg).not.toBe("default");
    for (let x = pickerX + 24; x < pickerX + 50; x += 1) {
      const cell = app.cell(x, selectedY);
      expect(cell.bg).toBe(selectedBg);
      expect(cell.inverse ?? false).toBe(false);
    }
  });

  test("icon slots reserve two cells plus a gap in trigger, rail, and model rows", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    const footerY = 22;
    // `[` + two icon cells + one clean gap, then the first model character.
    expect(app.cell(4, footerY).text).toBe("[");
    expect(app.cell(5, footerY).text).not.toBe(" ");
    expect(app.cell(7, footerY).text).toBe(" ");
    expect(app.cell(8, footerY).text).toBe("S");
    expect(app.cell(5, footerY).text).not.toBe("S");
    expect(app.cell(6, footerY).text).not.toBe("S");

    openPicker(app);
    const lines = app.screen();
    const railY = lines.findIndex((line) => line.includes("Claude") && line.includes("●"));
    expect(railY).toBeGreaterThanOrEqual(0);
    const railLine = lines[railY] ?? "";
    const railX = railLine.indexOf("Claude");
    expect(railX).toBeGreaterThan(0);
    expect((railLine[railX - 1] ?? "")).toBe(" ");

    const modelY = lines.findIndex((line) => line.includes("Sonnet 4"));
    expect(modelY).toBeGreaterThanOrEqual(0);
    const modelLine = lines[modelY] ?? "";
    const checkX = modelLine.indexOf("✓");
    const modelX = modelLine.indexOf("Sonnet 4");
    const separatorX = modelLine.lastIndexOf("│", modelX);
    expect(separatorX).toBeGreaterThanOrEqual(0);
    expect(modelX - separatorX).toBeGreaterThanOrEqual(5);
    expect(checkX).toBeGreaterThan(modelX);
  });

  test("unavailable providers and models never commit a selection", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    const gemini = app.find("Gemini");
    expect(gemini).not.toBeNull();
    app.click(gemini!.x, gemini!.y);
    const row = app.find("Gemini 3 Pro");
    expect(row).not.toBeNull();
    app.click(row!.x, row!.y);
    expect(harness.calls).not.toContainEqual(["selectProviderModel", "gemini", "gemini-3-pro"]);
    expect(app.screen()[22] ?? "").toContain("Sonnet 4 · medium ▾");
  });

  test("provider rail and model list wheel-scroll independently", () => {
    const manyProviders: ComposerModelPickerOption[] = [];
    for (let index = 0; index < 24; index += 1) {
      manyProviders.push({
        provider: `provider-${`${index}`.padStart(2, "0")}`,
        providerLabel: `provider-${`${index}`.padStart(2, "0")}`,
        model: `m-${index}`,
        label: `m-${index}`,
      });
    }
    const railHarness = webHarness();
    railHarness.state = {
      ...railHarness.state,
      settings: { ...railHarness.state.settings, providerModels: manyProviders },
      composerControls: { provider: "provider-00", model: "m-0", effort: "medium", runtimeMode: "auto", interactionMode: "default" },
    };
    const railApp = webCardApp(railHarness);
    openPicker(railApp, "m-0");
    expect(railApp.screen().join("\n")).toContain("provider-00");
    railApp.wheel(8, 8, "down");
    railApp.wheel(8, 8, "down");
    const scrolledRail = railApp.screen().join("\n");
    // The selected provider remains as the right-pane heading, but it leaves the top of the rail.
    expect((scrolledRail.match(/provider-00/g) ?? []).length).toBe(1);
    expect(scrolledRail).toContain("provider-03");
    expect(scrolledRail).toContain("▼");

    const manyModels: ComposerModelPickerOption[] = [];
    for (let index = 0; index < 60; index += 1) {
      manyModels.push({
        provider: "claude",
        providerLabel: "Claude",
        model: `model-${`${index}`.padStart(2, "0")}`,
        label: `model-${`${index}`.padStart(2, "0")}`,
      });
    }
    const listHarness = webHarness();
    listHarness.state = {
      ...listHarness.state,
      settings: { ...listHarness.state.settings, providerModels: manyModels },
      composerControls: { provider: "claude", model: "model-00", effort: "medium", runtimeMode: "auto", interactionMode: "default" },
    };
    const listApp = webCardApp(listHarness);
    openPicker(listApp, "model-00");
    expect(listApp.screen().join("\n")).toContain("model-00");
    for (let index = 0; index < 8; index += 1) listApp.wheel(70, 8, "down");
    const scrolled = listApp.screen().join("\n");
    expect((scrolled.match(/model-00/g) ?? []).length).toBe(1);
    expect(scrolled).toContain("model-");
    expect(scrolled).toContain("▲");
  });
});

const SLASH_SUGGESTIONS = [
  { value: "settings", label: "/settings", replacement: "/settings ", description: "Open settings", iconProvider: { provider: "claude" } },
  { value: "sidebar", label: "/sidebar", replacement: "/sidebar ", description: "Toggle sidebar", iconProvider: { provider: "codex" } },
] as const;

function autocompleteApp(
  harness: UiHarness,
  options: {
    readonly keys?: (key: Key) => boolean;
    readonly cursors?: number[];
    readonly leadingControls?: boolean;
    readonly view?: (frame: Frame) => void;
    readonly deferPopover?: boolean;
  } = {},
) {
  return createTestApp({
    columns: 104,
    rows: 26,
    mouse: true,
    graphics: true,
    ...(options.keys === undefined ? {} : { keys: options.keys }),
    view(frame) {
      renderT3ComposerCard(frame, { x: 2, y: 17, columns: 100, rows: 7 }, {
        state: harness.state,
        actions: harness.actions,
        composerProps: {
          suggestions: SLASH_SUGGESTIONS,
          ...(options.cursors === undefined ? {} : { onCursorChange: (cursor: number) => options.cursors?.push(cursor) }),
        },
        ...(options.deferPopover === true ? { controls: { deferPopover: true } } : {}),
      });
      options.view?.(frame);
    },
  });
}

describe("wave 6B composer autocomplete without a modal trap", () => {
  test("clicking inside the Field moves the cursor while the popup stays open", () => {
    const harness = webHarness();
    const cursors: number[] = [];
    const app = autocompleteApp(harness, { cursors });
    app.type("/se");
    expect(app.screen().join("\n")).toContain("Open settings");
    cursors.length = 0;
    app.click(5, 18);
    expect(cursors).toContain(1);
    expect(app.screen().join("\n")).toContain("Open settings");
    expect(app.focused()).toBe("t3-composer-card/field");
  });

  test("clicking the popup border or arrows never dismisses it, but an outside click does", () => {
    const harness = webHarness();
    const app = autocompleteApp(harness);
    app.type("/");
    const lines = app.screen();
    const rowY = lines.findIndex((line) => line.includes("Open settings"));
    expect(rowY).toBeGreaterThan(0);
    const borderX = (lines[rowY] ?? "").indexOf("│");
    expect(borderX).toBeGreaterThanOrEqual(0);
    app.click(borderX, rowY);
    expect(app.screen().join("\n")).toContain("Open settings");
    const topBorderY = rowY - 1;
    app.click(borderX + 1, topBorderY);
    expect(app.screen().join("\n")).toContain("Open settings");

    app.click(0, 0);
    expect(app.screen().join("\n")).not.toContain("Open settings");
  });

  test("an unfocused slash draft draws no popup and leaves app keys and the wheel alone", () => {
    const harness = webHarness({ composerDraft: "/" });
    const seen: string[] = [];
    const app = autocompleteApp(harness, {
      keys: (key) => {
        seen.push(key.mouse ? `mouse:${key.mouse.action}` : `${key.ctrl ? "ctrl+" : ""}${key.text || key.name}`);
        return true;
      },
      view(frame) {
        // A focusable that draws before the composer would normally own focus; focus the pill instead.
        frame.focused = "t3-composer-card-controls/model-pill";
      },
    });
    expect(app.focused()).toBe("t3-composer-card-controls/model-pill");
    expect(app.screen().join("\n")).not.toContain("Open settings");
    app.press("ctrl+k");
    app.press("ctrl+b");
    app.wheel(40, 5, "down");
    expect(seen).toContain("ctrl+k");
    expect(seen).toContain("ctrl+b");
    expect(seen).toContain("mouse:scroll-down");
  });

  test("a focused open popup still lets app shortcuts and outside wheel events through", () => {
    const harness = webHarness();
    const seen: string[] = [];
    const app = autocompleteApp(harness, {
      keys: (key) => {
        seen.push(key.mouse ? `mouse:${key.mouse.action}` : `${key.ctrl ? "ctrl+" : ""}${key.text || key.name}`);
        return true;
      },
    });
    app.type("/");
    expect(app.screen().join("\n")).toContain("Open settings");
    app.press("ctrl+b");
    app.wheel(40, 5, "down");
    expect(seen).toContain("ctrl+b");
    expect(seen).toContain("mouse:scroll-down");
    expect(app.screen().join("\n")).toContain("Open settings");
  });

  test("Up, Down, Right, Enter, and Escape drive the popup straight from the Field", () => {
    const harness = webHarness();
    const app = autocompleteApp(harness);
    app.type("/");
    app.press("down");
    // ArrowRight only moves the caret; Enter accepts the highlighted row.
    app.press("right");
    expect(harness.state.composerDraft).toBe("/");
    app.press("enter");
    expect(harness.state.composerDraft).toBe("/sidebar ");

    app.press("backspace");
    app.press("backspace");
    app.type("/");
    app.press("escape");
    expect(app.screen().join("\n")).not.toContain("Open settings");
  });

  test("a deferred popup draws above later content and only when drained", () => {
    const harness = webHarness();
    const undrained = autocompleteApp(harness, { deferPopover: true });
    undrained.type("/");
    expect(undrained.screen().join("\n")).not.toContain("Open settings");

    const drainedHarness = webHarness();
    const drained = autocompleteApp(drainedHarness, {
      deferPopover: true,
      view(frame) {
        for (let row = 10; row < 18; row += 1) text(frame, 0, row, "Z".repeat(frame.rect.columns));
        renderPendingComposerPopover(frame);
      },
    });
    drained.type("/");
    expect(drained.screen().join("\n")).toContain("Open settings");
    const rowY = drained.screen().findIndex((line) => line.includes("Open settings"));
    drained.click(drained.find("/sidebar")!.x, drained.find("/sidebar")!.y);
    expect(drainedHarness.state.composerDraft).toBe("/sidebar ");
    expect(rowY).toBeGreaterThanOrEqual(0);
  });

  test("deferred popovers deduplicate by id and never leak across frame generations", () => {
    const ran: string[] = [];
    const harness = webHarness();
    let drain = false;
    let round = 0;
    const app = createTestApp({
      columns: 20,
      rows: 4,
      view(frame) {
        round += 1;
        deferComposerPopover(frame, { id: "same", render: () => ran.push(`same-${round}-a`) });
        deferComposerPopover(frame, { id: "same", render: () => ran.push(`same-${round}-b`) });
        if (round === 1) deferComposerPopover(frame, { id: "stale", render: () => ran.push("stale") });
        if (drain) renderPendingComposerPopover(frame);
      },
    });
    app.frame.redraw();
    app.settle();
    drain = true;
    app.frame.redraw();
    app.settle();
    expect(ran.length).toBeGreaterThan(0);
    expect(ran).not.toContain("stale");
    expect(ran.filter((entry) => entry.endsWith("-a"))).toEqual([]);
    expect(ran.every((entry) => entry.endsWith("-b"))).toBe(true);
    expect(harness.calls).toEqual([]);
  });
});

describe("wave 6B composer card and picker surfaces", () => {
  test("the composer card has no default-background cutouts anywhere", () => {
    const harness = webHarness();
    const app = webCardApp(harness, false);
    for (let y = 17; y < 24; y += 1) {
      for (let x = 2; x < 102; x += 1) {
        expect(`${x},${y}:${app.cell(x, y).bg}`).not.toBe(`${x},${y}:default`);
      }
    }
    app.type("hello @file");
    for (let y = 17; y < 24; y += 1) {
      for (let x = 2; x < 102; x += 1) {
        expect(`${x},${y}:${app.cell(x, y).bg}`).not.toBe(`${x},${y}:default`);
      }
    }
  });

  test("the open picker is one opaque surface from corner to corner", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    const lines = app.screen();
    const top = lines.findIndex((line) => line.includes("╭") && line.includes("×"));
    const bottom = lines.findIndex((line, index) => index > top && line.includes("╰"));
    const left = (lines[top] ?? "").indexOf("╭");
    const right = (lines[top] ?? "").lastIndexOf("╮");
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeGreaterThan(top);
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) {
        expect(`${x},${y}:${app.cell(x, y).bg}`).not.toBe(`${x},${y}:default`);
      }
    }
  });

  test("a focused provider rail row keeps one selected background under its glyphs and status dot", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    app.press("left");
    app.press("down"); // Favorites -> Claude
    const lines = app.screen();
    const y = lines.findIndex((line) => line.includes("Claude") && line.includes("●"));
    expect(y).toBeGreaterThan(0);
    const start = (lines[y] ?? "").indexOf("│") + 1;
    const label = app.find("Claude")!;
    const selectedBg = app.cell(label.x, y).bg;
    expect(selectedBg).not.toBe("default");
    const sibling = lines.findIndex((line) => line.includes("Codex / OpenAI") && line.includes("●"));
    expect(app.cell(start + 2, sibling).bg).not.toBe(selectedBg);
    for (let x = start; x < start + 21; x += 1) {
      expect(`${x}:${app.cell(x, y).bg}`).toBe(`${x}:${selectedBg}`);
    }
  });

  test("the focused footer row is one band and the active option stays visibly marked", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    app.press("right");
    const lines = app.screen();
    const y = lines.findIndex((line) => line.includes("Effort"));
    expect(y).toBeGreaterThan(0);
    expect(lines[y]).toContain("[medium]");
    expect(lines[y]).not.toContain("[low]");
    const left = (lines[y] ?? "").indexOf("│") + 1;
    const bg = app.cell(left, y).bg;
    expect(bg).not.toBe("default");
    for (let x = left; x < left + 96; x += 1) {
      expect(`${x}:${app.cell(x, y).bg}`).toBe(`${x}:${bg}`);
    }
    const mediumX = (lines[y] ?? "").indexOf("[medium]");
    expect(app.cell(mediumX + 1, y).bold).toBe(true);
    const lowX = (lines[y] ?? "").indexOf("low");
    expect(app.cell(lowX, y).fg).not.toBe(app.cell(mediumX + 1, y).fg);

    app.press("down");
    const permissions = app.screen().find((line) => line.includes("Permissions")) ?? "";
    expect(permissions).toContain("[Auto]");
    expect(permissions).toContain("Supervised");
    expect(permissions).toContain("Auto-accept edits");
    expect(permissions).toContain("Full access");
  });

  test("scroll arrows use their own column and never cover stars or toggle favorites", () => {
    const manyModels: ComposerModelPickerOption[] = [];
    for (let index = 0; index < 60; index += 1) {
      manyModels.push({
        provider: "claude",
        providerLabel: "Claude",
        model: `model-${`${index}`.padStart(2, "0")}`,
        label: `model-${`${index}`.padStart(2, "0")}`,
      });
    }
    const harness = webHarness();
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, providerModels: manyModels },
      composerControls: { provider: "claude", model: "model-00", effort: "medium", runtimeMode: "auto", interactionMode: "default" },
    };
    const app = webCardApp(harness);
    openPicker(app, "model-00");
    const lines = app.screen();
    const rows = lines.filter((line) => line.includes("model-"));
    expect(rows.length).toBeGreaterThan(3);
    // The star column sits left of the arrow column; ☆ shows only on the selected/hovered row, never ★.
    for (const row of rows) expect(row).toMatch(/[☆ ][▼▲ ]│/);
    expect(rows.some((row) => /[☆ ]▼│/.test(row))).toBe(true);

    const bottomY = lines.findIndex((line) => /[☆ ]▼│/.test(line));
    const arrowX = (lines[bottomY] ?? "").indexOf("▼");
    const before = app.screen()[bottomY];
    app.click(arrowX, bottomY);
    expect(app.screen()[bottomY]).toBe(before);
    expect(app.screen()[bottomY]).not.toContain("★");
  });

  test("clearing the search restores the first match and wheel over controls never moves the list", () => {
    const manyModels: ComposerModelPickerOption[] = [];
    for (let index = 0; index < 60; index += 1) {
      manyModels.push({
        provider: "claude",
        providerLabel: "Claude",
        model: `model-${`${index}`.padStart(2, "0")}`,
        label: `model-${`${index}`.padStart(2, "0")}`,
      });
    }
    const harness = webHarness();
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, providerModels: manyModels },
      composerControls: { provider: "claude", model: "model-00", effort: "medium", runtimeMode: "auto", interactionMode: "default" },
    };
    const app = webCardApp(harness);
    openPicker(app, "model-00");
    app.type("model-5");
    app.press("down");
    const clear = app.find("[×]");
    expect(clear).not.toBeNull();
    app.click(clear!.x, clear!.y);
    expect(app.screen().join("\n")).not.toMatch(/\d+ \/ \d+ models/);
    expect(app.screen().join("\n")).toContain("Providers");
    app.press("enter");
    expect(harness.calls.at(-1)).toEqual(["selectProviderModel", "claude", "model-00"]);

    openPicker(app, "model-00");
    // These models report no effort control, so the docked controls are just Permissions.
    const control = app.find("Supervised");
    expect(control).not.toBeNull();
    app.wheel(control!.x, control!.y, "down");
    app.wheel(control!.x, control!.y, "down");
    app.press("enter");
    expect(harness.calls.at(-1)).toEqual(["selectProviderModel", "claude", "model-00"]);
  });

  test("a long query is clipped before the clear button and no match counter is drawn", () => {
    const harness = webHarness();
    const app = webCardApp(harness);
    openPicker(app);
    app.type("claude-sonnet-4-extra-long-query-that-keeps-going-and-going-and-going-and-going-on-and-on");
    const line = app.screen().find((entry) => entry.includes("[×]")) ?? "";
    expect(line).toContain("[×]");
    expect(line).not.toMatch(/\d+ \/ \d+ models/);
    expect(line.trimEnd().endsWith("│")).toBe(true);
    expect(line.indexOf("[×]")).toBeLessThan(line.lastIndexOf("│"));
  });

  test("short terminals keep the picker above the composer card", () => {
    const frame = { x: 0, y: 0, columns: 80, rows: 22 };
    const rect = resolveComposerModelPickerRect(frame, { x: 2, y: 15, columns: 76, rows: 7 }, 6);
    expect(rect.y + rect.rows).toBeLessThanOrEqual(15);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    const tall = resolveComposerModelPickerRect({ x: 0, y: 0, columns: 100, rows: 40 }, { x: 2, y: 30, columns: 96, rows: 7 }, 6);
    expect(tall.rows).toBe(16);
  });

  test("unauthenticated, required, setup, and disabled all count as unavailable", () => {
    for (const status of ["unauthenticated", "required", "setup", "disabled"]) {
      expect(isUnavailableAuthStatus(status)).toBe(true);
    }
    expect(isUnavailableAuthStatus("authenticated")).toBe(false);
    expect(isUnavailableAuthStatus(undefined)).toBe(false);

    const harness = webHarness();
    harness.state = {
      ...harness.state,
      settings: {
        ...harness.state.settings,
        providerModels: [
          ...MODELS,
          { provider: "gemini", providerLabel: "Gemini", model: "gemini-flash", label: "Gemini Flash", authStatus: "unauthenticated" },
        ],
      },
    };
    const app = webCardApp(harness);
    openPicker(app);
    const gemini = app.find("Gemini");
    app.click(gemini!.x, gemini!.y);
    const row = app.find("Gemini Flash");
    expect(row).not.toBeNull();
    app.click(row!.x, row!.y);
    expect(harness.calls).not.toContainEqual(["selectProviderModel", "gemini", "gemini-flash"]);
  });
});
