import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createStyles, createTestApp, defaultTheme, widthOf, type Line } from "tui";
import { createIntegratedRenderOptions } from "../../src/app.ts";
import { createNativeHighlightedMarkdown } from "../../src/diff/index.ts";
import {
  decodePng,
  getFileIconImage,
  resolveSafeLocalPngPath,
  subagentAvatarImage,
} from "../../src/ui/graphics/index.ts";
import { uiIcons } from "../../src/ui/icons.ts";
import { resolveAppLayout } from "../../src/ui/layout.ts";
import { workLogIconGlyph } from "../../src/ui/threadFeed/render.ts";
import { renderT3App } from "../../src/ui/index.ts";
import { createHarness, screenText, type UiHarness } from "./testUtils.ts";

const PLACEHOLDER = "\u{10eeee}";
const at = "2026-01-01T09:32:00.000Z";
const scratch = mkdtempSync("/tmp/t3-w8c-kitty-");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function textOf(line: Line): string {
  return line.map((span) => span.text).join("");
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A valid `width` x `height` RGBA PNG filled with one color. */
function solidPng(width: number, height: number, [red, green, blue, alpha]: readonly [number, number, number, number]): Uint8Array {
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) raw.set([red, green, blue, alpha], y * (width * 4 + 1) + 1 + x * 4);
  }
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  return Buffer.concat(parts);
}

interface MountOptions {
  readonly graphics: boolean;
  readonly columns?: number;
  readonly rows?: number;
  readonly state?: Parameters<typeof createHarness>[0];
  readonly integrated?: boolean;
}

function mount(options: MountOptions) {
  const harness = createHarness({ sidebarVisible: false, messages: [], ...options.state });
  const integrated = options.integrated === false ? {} : createIntegratedRenderOptions();
  let renders = 0;
  const app = createTestApp({
    columns: options.columns ?? 120,
    rows: options.rows ?? 34,
    mouse: true,
    graphics: options.graphics,
    view: (frame) => {
      renders += 1;
      renderT3App(frame, harness.state, harness.actions, {
        highlighter: integrated.highlighter,
        renderMarkdownLines: integrated.renderMarkdownLines,
      } as never);
    },
  });
  return { harness, app, renders: () => renders };
}

function group(id: string, activities: readonly unknown[]) {
  return { type: "activity-group", id, createdAt: at, runId: null, activities } as never;
}

function activity(id: string, type: string, summary: string, icon: string, item: Record<string, unknown> = {}) {
  return {
    id,
    createdAt: at,
    summary,
    detail: null,
    icon,
    lifecycleStatus: "completed",
    live: false,
    prominent: false,
    status: "neutral",
    workEntry: { itemType: type, label: summary, toolLifecycleStatus: "completed" },
    projectedItem: { item: { id, type, status: "completed", ...item } },
  } as never;
}

function assistant(id: string, text: string, role: "assistant" | "user" = "assistant") {
  return {
    type: "message",
    id,
    createdAt: at,
    message: { id, role, text, attachments: [], runId: `run-${id}`, streaming: false, visibility: "visible" },
  } as never;
}

const DELEGATED_TITLE = "Global Audit R3 (1/3 Claude): Safety, Modals...";

describe("subagent and delegated task cards", () => {
  const delegated = activity("notif-1", "notification", `Delegated task "${DELEGATED_TITLE}" finished`, "hammer", {
    summary: `Delegated task "${DELEGATED_TITLE}" finished`,
    outcome: "completed",
    source: { kind: "delegated_task", taskIds: ["task-1"], childThreadId: "child-1" },
    detail: "**Audit** passed with `3` findings",
  });
  const worker = activity("sub-1", "subagent", "Research worker", "hammer", {
    prompt: "Research",
    childThreadId: "t2",
    result: "**done** with the report",
    driver: "claudeAgent",
  });
  const plainTool = activity("tool-1", "command_execution", "Use hammer tool", "hammer");
  const feedEntries = [group("g1", [delegated]), group("g2", [worker]), group("g3", [plainTool])];

  test("renders avatar slot, bold title, right-aligned Finished + chevron, and a preview line", () => {
    const { app } = mount({ graphics: true, state: { feedEntries } });
    const rows = app.screen();
    const titleRow = rows.findIndex((row) => row.includes(DELEGATED_TITLE));
    expect(titleRow).toBeGreaterThanOrEqual(0);
    const title = rows[titleRow] ?? "";
    expect(title).not.toContain("Delegated task");
    expect(title).toContain(PLACEHOLDER);
    expect(title).toMatch(/Finished {2}.*9:32 AM {2}>/);
    const preview = rows[titleRow + 1] ?? "";
    expect(preview).toContain("Audit passed with 3 findings");
    expect(preview).not.toContain("**");
    const x = widthOf(title.slice(0, title.indexOf(DELEGATED_TITLE)));
    expect(app.cell(x, titleRow).text).toBe(DELEGATED_TITLE[0]!);
    expect(app.cell(x, titleRow).bold).toBe(true);
    expect(app.graphics()).toContain("a=p");
  });

  test("falls back to width-1 status dot + agent glyph without Kitty graphics", () => {
    const { app } = mount({ graphics: false, state: { feedEntries } });
    const rows = app.screen();
    const title = rows.find((row) => row.includes(DELEGATED_TITLE)) ?? "";
    expect(title).not.toContain(PLACEHOLDER);
    expect(title).toContain(`● ${uiIcons().thread} ${DELEGATED_TITLE}`);
    expect(rows.find((row) => row.includes("Research worker")) ?? "").toContain("Finished");
  });

  test("never prints raw Lucide icon names", () => {
    for (const graphics of [true, false]) {
      const { app } = mount({ graphics, state: { feedEntries } });
      const screen = screenText(app);
      expect(screen).not.toContain("hammer".concat(" ·"));
      expect(screen).toContain("Use hammer tool");
      // Only the activity summary mentions the word; the icon column never does.
      expect(screen.match(/hammer/g)?.length).toBe(1);
    }
    for (const name of ["agent", "alert", "browser", "computer", "code", "check", "command", "edit", "eye", "globe", "search", "stop", "hammer", "lock", "message", "warning", "wrench", "zap", "unknown-name"]) {
      const glyph = workLogIconGlyph(name);
      expect(glyph).not.toBe(name);
      expect(widthOf(glyph)).toBe(1);
    }
  });

  test("clicking anywhere on the 2-row card opens the child thread", () => {
    const { app, harness } = mount({ graphics: false, state: { feedEntries } });
    const rows = app.screen();
    const titleRow = rows.findIndex((row) => row.includes(DELEGATED_TITLE));
    app.click(40, titleRow + 1);
    expect(harness.calls).toContainEqual(["selectThread", "child-1"]);
    harness.calls.length = 0;
    app.click(60, titleRow);
    expect(harness.calls).toContainEqual(["selectThread", "child-1"]);
  });

  test("avatars and file icons are cached images", () => {
    expect(subagentAvatarImage("claude", "completed")).toBe(subagentAvatarImage("claude", "completed"));
    expect(subagentAvatarImage("claude", "completed")).not.toBe(subagentAvatarImage("claude", "failed"));
    expect(getFileIconImage("ts")).toBe(getFileIconImage("ts"));
    const completed = subagentAvatarImage("claude", "completed").pixels;
    const failed = subagentAvatarImage("claude", "failed").pixels;
    // The status dot sits in the top-right corner, so the two avatars differ there.
    const corner = (pixels: Uint8Array) => Array.from(pixels.subarray((7 * 32 + 25) * 4, (7 * 32 + 25) * 4 + 3));
    expect(corner(completed)).not.toEqual(corner(failed));
  });
});

describe("markdown Kitty annotations", () => {
  const styles = createStyles();
  const source = "Open [index.ts](/repo/src/index.ts) and [release](t3-thread://v2/env/thread-9).";

  function render(markdown: string, columns: number, options: Record<string, unknown>) {
    const renderer = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, { themeMode: "dark" });
    return renderer.render(markdown, columns, options);
  }

  test("emits file-type and agent overlays when frame.graphics is true", () => {
    const result = render(source, 80, {
      graphics: true,
      workspaceCwd: "/repo",
      resolveThreadLink: (threadId: string) =>
        threadId === "thread-9" ? { title: "release", driver: "codex" } : undefined,
    });
    const kinds = (result.imageOverlays ?? []).map((overlay) => overlay.source.kind);
    expect(kinds).toEqual(["file", "avatar"]);
    const file = result.imageOverlays?.[0];
    expect(file?.source).toEqual({ kind: "file", path: "/repo/src/index.ts" });
    expect(file?.columns).toBe(2);
    const avatar = result.imageOverlays?.[1];
    expect(avatar?.source).toEqual({ kind: "avatar", provider: "codex" });
    const row = textOf(result.lines[file?.lineIndex ?? 0] ?? []);
    expect(row.slice(file?.startCol, (file?.startCol ?? 0) + 2)).toBe("  ");
    expect(row).toContain("index");
    expect(row).not.toContain(uiIcons().file);
  });

  test("prepends width-1 glyphs instead when frame.graphics is false", () => {
    const result = render(source, 80, { graphics: false, workspaceCwd: "/repo" });
    expect(result.imageOverlays ?? []).toEqual([]);
    const row = textOf(result.lines[0] ?? []);
    expect(row).toContain(`${uiIcons().file} index`);
    expect(row).toContain(`${uiIcons().thread} release`);
    expect(widthOf(uiIcons().file)).toBe(1);
    expect(widthOf(uiIcons().thread)).toBe(1);
  });

  test("renders a local PNG as a Kitty image overlay and falls back to [image: alt]", () => {
    const png = join(scratch, "shot.png");
    writeFileSync(png, solidPng(48, 24, [200, 30, 30, 255]));
    const decoded = decodePng(solidPng(4, 2, [1, 2, 3, 255]));
    expect(decoded).toMatchObject({ width: 4, height: 2 });
    expect(Array.from(decoded!.pixels.subarray(0, 4))).toEqual([1, 2, 3, 255]);

    const withGraphics = render(`before\n\n![shot](${png})\n\nafter`, 60, { graphics: true, workspaceCwd: scratch });
    const image = withGraphics.imageOverlays?.find((overlay) => overlay.source.kind === "image");
    expect(image).toBeDefined();
    expect(image!.columns).toBeLessThanOrEqual(24);
    expect(image!.rows).toBeLessThanOrEqual(8);
    expect(image!.rows).toBeGreaterThanOrEqual(1);
    expect(withGraphics.lines.map(textOf).join("\n")).not.toContain("[image:");

    const without = render(`![shot](${png})`, 60, { graphics: false, workspaceCwd: scratch });
    expect(without.imageOverlays ?? []).toEqual([]);
    expect(without.lines.map(textOf).join("\n")).toContain("[image: shot]");

    const missing = render("![gone](/tmp/t3-w8c-does-not-exist.png)", 60, { graphics: true, workspaceCwd: scratch });
    expect(missing.lines.map(textOf).join("\n")).toContain("[image: gone]");
  });

  test("rejects symlinks that escape the workspace and /tmp, and non-PNG files", () => {
    const workspace = join(scratch, "workspace");
    mkdirSync(workspace);
    const outside = mkdtempSync(join(tmpdir(), "t3-w8c-outside-"));
    try {
      const secret = join(outside, "secret.png");
      writeFileSync(secret, solidPng(4, 4, [1, 1, 1, 255]));
      symlinkSync(secret, join(workspace, "evil.png"));
      writeFileSync(join(workspace, "ok.png"), solidPng(4, 4, [1, 1, 1, 255]));
      writeFileSync(join(workspace, "fake.png"), "not a png");
      expect(resolveSafeLocalPngPath("ok.png", workspace)).toBe(realpathSync(join(workspace, "ok.png")));
      if (!realpathSync(outside).startsWith(realpathSync("/tmp"))) {
        expect(resolveSafeLocalPngPath("evil.png", workspace)).toBeNull();
        expect(resolveSafeLocalPngPath(secret, workspace)).toBeNull();
      }
      expect(resolveSafeLocalPngPath("https://example.test/a.png", workspace)).toBeNull();
      expect(resolveSafeLocalPngPath("../../etc/hosts.png", workspace)).toBeNull();
      const result = render("![fake](fake.png)", 60, { graphics: true, workspaceCwd: workspace });
      expect(result.lines.map(textOf).join("\n")).toContain("[image: fake]");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("the thread viewport draws the overlays through Kitty placeholders", () => {
    const png = join(scratch, "inline.png");
    writeFileSync(png, solidPng(48, 24, [30, 120, 200, 255]));
    const text = `See [index.ts](/work/t3code/src/index.ts) now.\n\n![inline](${png})\n\nDone.`;
    const feedEntries = [assistant("a1", text)];
    const graphical = mount({ graphics: true, state: { feedEntries } });
    const screen = screenText(graphical.app);
    expect(screen).toContain(PLACEHOLDER);
    const placeholders = screen.split(PLACEHOLDER).length - 1;
    // Two cells for the file icon plus the inline image's box.
    expect(placeholders).toBeGreaterThan(2);
    const out = graphical.app.graphics();
    expect(out).toContain("a=t");
    expect(out).toContain("a=p");

    const plain = mount({ graphics: false, state: { feedEntries } });
    expect(screenText(plain.app)).not.toContain(PLACEHOLDER);
    expect(screenText(plain.app)).toContain(`${uiIcons().file} index`);
  });
});

describe("markdown word wrapping", () => {
  const styles = createStyles();
  const sentence =
    "Chúng ta cần Porffor thay thế nhánh tổng hợp để chạy nhanh hơn, vì Porffor biên dịch thẳng sang native và thay đổi nhánh chính.";
  const words = new Set(sentence.split(/\s+/));

  function rows(markdown: string, columns: number): string[] {
    const renderer = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, { themeMode: "dark" });
    return renderer.render(markdown, columns).lines.map(textOf);
  }

  test("English and Vietnamese words never break mid-word", () => {
    for (const columns of [14, 17, 20, 23, 26, 31, 40]) {
      const wrapped = rows(sentence, columns);
      for (const row of wrapped) {
        expect(widthOf(row)).toBeLessThanOrEqual(columns);
        for (const word of row.split(/\s+/).filter(Boolean)) expect(words.has(word)).toBe(true);
      }
      const tokens = wrapped.join(" ").split(/\s+/);
      for (const expected of ["Porffor", "thay", "nhánh", "tổng"]) expect(tokens).toContain(expected);
    }
  });

  test("keeps a word split across styled pieces together and only breaks overlong words by grapheme", () => {
    const styled = rows("aaaa bbbb **ccc**dd eeee", 12);
    expect(styled.join("\n")).toContain("cccdd");
    expect(styled.every((row) => !row.endsWith("ccc") || !row.includes("dd"))).toBe(true);
    const long = rows("short supercalifragilistic end", 10);
    expect(long.every((row) => widthOf(row) <= 10)).toBe(true);
    expect(long.join("")).toContain("supercalifragilistic".slice(0, 5));
    expect(long.join("").replace(/\s+/g, "")).toContain("supercalifragilistic");
  });
});

describe("PaneSplitter hover indicator", () => {
  function mountSplitter() {
    const state = createHarness({ sidebarVisible: true, diffDrawerVisible: true });
    const calls: number[] = [];
    state.actions.resizeSidebar = (columns) => {
      calls.push(columns);
    };
    state.actions.resizeDiffDrawer = (columns) => {
      calls.push(columns);
    };
    let renders = 0;
    const app = createTestApp({
      columns: 160,
      rows: 40,
      mouse: true,
      view: (frame) => {
        renders += 1;
        renderT3App(frame, state.state, state.actions);
      },
    });
    const layout = resolveAppLayout(app.frame.rect, state.state);
    return { state, app, layout, calls, renders: () => renders };
  }

  const move = (x: number, y: number): string => `\x1b[<35;${x + 1};${y + 1}M`;

  function column(app: ReturnType<typeof mountSplitter>["app"], x: number, rows: number, from: number): string[] {
    return Array.from({ length: rows }, (_, index) => app.cell(x, from + index).text);
  }

  test("draws nothing at rest", () => {
    const { app, layout } = mountSplitter();
    const divider = layout.sidebarDivider;
    expect(divider.columns).toBe(1);
    for (const glyph of column(app, divider.x, divider.rows, divider.y)) expect(["", " "]).toContain(glyph);
    const diff = layout.diffDivider;
    for (const glyph of column(app, diff.x, diff.rows, diff.y)) expect(["", " "]).toContain(glyph);
  });

  test("draws a centered 5-row ┃ pill only while hovered or dragged", () => {
    const { app, layout, renders } = mountSplitter();
    const divider = layout.sidebarDivider;
    const middle = divider.y + Math.floor(divider.rows / 2);

    app.input(move(divider.x, middle));
    app.settle();
    const hovered = column(app, divider.x, divider.rows, divider.y);
    const pill = hovered.flatMap((glyph, index) => (glyph === "┃" ? [divider.y + index] : []));
    expect(pill).toEqual([middle - 2, middle - 1, middle, middle + 1, middle + 2]);

    // Staying on the handle is not a new redraw.
    const before = renders();
    app.input(move(divider.x, middle + 1));
    app.settle();
    expect(renders()).toBe(before);

    // Leaving the handle clears the pill with a single redraw.
    app.input(move(divider.x + 20, middle));
    app.settle();
    expect(column(app, divider.x, divider.rows, divider.y).filter((glyph) => glyph === "┃")).toEqual([]);
    expect(renders()).toBeGreaterThan(before);

    // Dragging shows the pill in the accent color and resizes through the capture region.
    app.input(`\x1b[<0;${divider.x + 1};${middle + 1}M`);
    app.settle();
    expect(column(app, divider.x, divider.rows, divider.y).filter((glyph) => glyph === "┃")).toHaveLength(5);
    app.input(`\x1b[<32;${divider.x + 4};${middle + 1}M`);
    app.input(`\x1b[<0;${divider.x + 4};${middle + 1}m`);
  });

  test("idle moves that cross no hover edge trigger zero redraws", () => {
    const { app, layout, renders } = mountSplitter();
    app.settle();
    let before = renders();
    for (let step = 0; step < 25; step += 1) app.input(move(layout.thread.x + 5 + step, layout.thread.y + 3 + (step % 4)));
    app.settle();
    expect(renders()).toBe(before);

    // Coming onto a sidebar row draws its hover buttons (web's row :hover); moving about inside it draws nothing more.
    // The top bar shows the same title; the row is the one inside the sidebar.
    const lines = app.screen();
    const rowY = lines.findIndex(
      (line, index) => index >= layout.sidebar.y && line.slice(0, layout.sidebar.columns).includes("Implement TUI shell"),
    );
    expect(rowY).toBeGreaterThan(layout.sidebar.y);
    const rowX = lines[rowY]!.indexOf("Implement TUI shell");
    app.input(move(rowX, rowY));
    app.settle();
    expect(renders()).toBeGreaterThan(before);
    before = renders();
    for (let step = 0; step < 10; step += 1) app.input(move(rowX + step, rowY));
    app.settle();
    expect(renders()).toBe(before);
  });
});

describe("Load earlier turns inside the scrollable transcript", () => {
  const messages = Array.from({ length: 24 }, (_, index) => assistant(`m-${index}`, `answer number ${index}`, "user"));

  test("is hidden at the bottom of a long thread and visible and clickable at offset 0", () => {
    const { app, harness } = mount({
      graphics: false,
      integrated: false,
      columns: 110,
      rows: 26,
      state: { feedEntries: messages, hasEarlierHistory: true },
    });
    harness.actions.loadEarlierHistory = () => {
      harness.calls.push(["loadEarlierHistory"]);
    };
    expect(screenText(app)).toContain("answer number 23");
    expect(screenText(app)).not.toContain("↑ Load earlier turns");

    for (let step = 0; step < 40; step += 1) app.wheel(50, 8, "up");
    const banner = app.find("↑ Load earlier turns");
    expect(banner).not.toBeNull();
    expect(banner!.y).toBe(1);
    app.click(banner!.x, banner!.y);
    expect(harness.calls).toContainEqual(["loadEarlierHistory"]);
  });

  test("the main thread view has no Thread title and no settled header row", () => {
    const { app } = mount({ graphics: false, integrated: false, columns: 110, rows: 26, state: { feedEntries: messages } });
    const screen = screenText(app);
    expect(screen).not.toMatch(/[╭┌] Thread/);
    expect(screen).not.toContain("settled");
    expect(screen).not.toContain("─".repeat(40).concat("╮"));
    expect((app.screen()[1] ?? "").trim()).not.toBe("");
  });

  test("an empty draft renders the hero above the composer", () => {
    const reopened: unknown[] = [];
    const { app, harness } = mount({
      graphics: false,
      integrated: false,
      columns: 110,
      rows: 26,
      state: {
        activeThreadId: null,
        activeDraft: {
          draftId: "d1",
          projectId: "p1",
          environmentId: "env",
          projectTitle: "t3code",
          envMode: "worktree",
          branch: "main",
          worktreePath: null,
        },
      },
    });
    harness.actions.openNewThreadDialog = (options) => {
      reopened.push(options);
    };
    const screen = screenText(app);
    expect(screen).toContain("What should we build in [t3code ▾]?");
    expect(screen).not.toContain("Connected to T3 Code");
    const pill = app.find("[t3code ▾]");
    expect(pill).not.toBeNull();
    app.click(pill!.x, pill!.y);
    expect(reopened).toEqual([{ forcePicker: true, retargetDraftId: "d1", initialProjectId: "p1" }]);
  });

  test("error history banner renders a single [Retry] button without [[Retry] and dispatches loadEarlierHistory", () => {
    let retried = 0;
    const { app, harness } = mount({
      graphics: false,
      state: {
        historyError: "boom",
        feedEntries: [assistant("a1", "hello")],
      },
    });
    harness.actions.loadEarlierHistory = () => {
      retried += 1;
    };
    const screen = screenText(app);
    expect(screen).not.toContain("[[Retry]");
    const retry = app.find("[Retry]");
    expect(retry).not.toBeNull();
    app.click(retry!.x, retry!.y);
    expect(retried).toBe(1);
  });

  test("subagent idle shows Idle · resumable and pending ticks live spinner", async () => {
    const { threadFeedHasLiveSpinner } = await import("../../src/ui/threadFeed/render.ts");
    const idleWorker = activity("sub-idle", "subagent", "Idle worker", "sparkles", {
      status: "idle",
      title: "Idle worker",
      childThreadId: "child-idle",
    });
    const { app } = mount({ graphics: false, state: { feedEntries: [group("g-idle", [idleWorker])] } });
    expect(screenText(app)).toContain("Idle · resumable");
    const pendingWorker = activity("sub-pending", "subagent", "Queued worker", "sparkles", {
      status: "pending",
      title: "Queued worker",
    });
    const hasPendingSpinner = threadFeedHasLiveSpinner({
      entries: [group("g-pending", [pendingWorker])],
      activeWorkStartedAt: null,
    } as never);
    expect(hasPendingSpinner).toBe(true);
  });

  test("a notification that reports no status draws no dot: Updated for updated, Finished for unknown", () => {
    const updatedNotif = activity("notif-upd", "notification", `Delegated task "Progress ping" updated`, "hammer", {
      status: "completed",
      outcome: "updated",
      source: { kind: "delegated_task", childThreadId: "child-upd" },
      detail: "Step 2 finished",
    });
    const unknownNotif = activity("notif-unk", "notification", `Delegated task "Status notice"`, "hammer", {
      status: "completed",
      outcome: "unknown",
      source: { kind: "delegated_task", childThreadId: "child-unk" },
      detail: "Waiting",
    });
    const { app } = mount({
      graphics: false,
      state: { feedEntries: [group("g-upd", [updatedNotif]), group("g-unk", [unknownNotif])] },
    });
    const rows = app.screen();
    const updRow = rows.find((row) => row.includes("Progress ping")) ?? "";
    const unkRow = rows.find((row) => row.includes("Status notice")) ?? "";
    expect(updRow).toContain("Updated");
    expect(updRow).not.toContain("Finished");
    expect(updRow).not.toContain("●");
    expect(unkRow).toContain("Finished");
    expect(unkRow).not.toContain("Updated");
    expect(unkRow).not.toContain("●");
  });
});

describe("glyph hygiene", () => {
  test("generated file icons are 32x32 RGBA", () => {
    for (const kind of ["ts", "js", "rs", "json", "md", "py", "css", "html", "sh", "yml", "folder", "file"] as const) {
      const image = getFileIconImage(kind);
      expect(image.width).toBe(32);
      expect(image.height).toBe(32);
      expect(image.pixels.length).toBe(32 * 32 * 4);
      expect(Array.from(image.pixels).some((value, index) => index % 4 === 3 && value > 0)).toBe(true);
    }
  });
});

export type { UiHarness };
