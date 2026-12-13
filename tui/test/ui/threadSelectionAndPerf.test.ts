import { describe, expect, test } from "bun:test";

import { threadFeedCacheStats } from "../../src/ui/threadView.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const at = "2026-01-01T00:00:00.000Z";

function message(id: string, role: "user" | "assistant", text: string) {
  return {
    type: "message",
    id,
    createdAt: at,
    message: { id, role, text, attachments: [], runId: "run-1", streaming: false, visibility: "visible" },
  };
}

function htmlRender(id: string, url: string, html: string) {
  return {
    type: "html-render",
    id,
    createdAt: at,
    runId: "run-1",
    render: { title: "Preview HTML", summary: "Rendered artifact", html, url },
  };
}

const ASSISTANT_TEXT = "alpha beta gamma\n\ndelta epsilon zeta";

function feedEntries(): never[] {
  return [
    message("user-1", "user", "select this please"),
    message("assistant-1", "assistant", ASSISTANT_TEXT),
    htmlRender("html-1", "https://example.test/preview", "<h1>Hello</h1>"),
  ] as never[];
}

function mount(options: { readonly onOpenExternalUrl?: (url: string) => void } = {}) {
  const harness = createHarness({ sidebarVisible: false, messages: [], feedEntries: feedEntries() });
  const app = createUiTestApp(harness, {
    columns: 100,
    rows: 30,
    renderOptions: options.onOpenExternalUrl ? { onOpenExternalUrl: options.onOpenExternalUrl } : {},
  });
  return { harness, app };
}

type App = ReturnType<typeof mount>["app"];

function sgr(action: "press" | "drag" | "release", x: number, y: number): string {
  const code = action === "drag" ? 32 : 0;
  return `\x1b[<${code};${x + 1};${y + 1}${action === "release" ? "m" : "M"}`;
}

function mouse(app: App, action: "press" | "drag" | "release", x: number, y: number): void {
  app.input(sgr(action, x, y));
}

function cellOf(app: App, value: string): { x: number; y: number } {
  const position = app.find(value);
  if (!position) throw new Error(`text not visible: ${value}\n${screenText(app)}`);
  return position;
}

function drag(app: App, from: { x: number; y: number }, to: { x: number; y: number }): void {
  mouse(app, "press", from.x, from.y);
  mouse(app, "drag", to.x, to.y);
  mouse(app, "release", to.x, to.y);
}

describe("transcript mouse text selection", () => {
  test("dragging across multi-line markdown selects, highlights, and auto-copies the exact text", () => {
    const { app } = mount();
    const start = cellOf(app, "alpha");
    const zeta = cellOf(app, "zeta");
    const before = app.cell(start.x, start.y).bg;

    mouse(app, "press", start.x, start.y);
    mouse(app, "drag", zeta.x + 3, zeta.y);
    // While dragging, the selected cells carry a solid highlight background (not inverse).
    expect(app.cell(start.x, start.y).bg).not.toBe(before);
    expect(app.cell(start.x, start.y).inverse).toBe(false);
    mouse(app, "release", zeta.x + 3, zeta.y);

    const copied = app.copied();
    expect(copied).toHaveLength(1);
    const text = copied[0] ?? "";
    expect(text.startsWith("alpha beta gamma\n")).toBe(true);
    expect(text.endsWith("delta epsilon zeta")).toBe(true);
    expect(text.split("\n").length).toBe(3);
    expect(text).not.toContain("select this please");

    const screen = screenText(app);
    expect(screen).toContain(`✓ [Copied ${[...text].length} chars]`);
    expect(screen).toContain("[×]");
  });

  test("a selection dragged backwards copies the same text and trims trailing whitespace per line", () => {
    const { app } = mount();
    const start = cellOf(app, "alpha");
    const zeta = cellOf(app, "zeta");
    drag(app, { x: zeta.x + 3, y: zeta.y }, start);
    const text = app.copied().at(-1) ?? "";
    expect(text.startsWith("alpha beta gamma")).toBe(true);
    expect(text.split("\n").every((line) => line === line.trimEnd())).toBe(true);
  });

  test("double-click selects and copies the word; triple-click selects and copies the line", () => {
    const { app } = mount();
    const beta = cellOf(app, "beta");
    app.click(beta.x + 1, beta.y);
    app.click(beta.x + 1, beta.y);
    expect(app.copied().at(-1)).toBe("beta");

    // Fresh press on another cell resets the click count; three rapid clicks pick the line.
    const delta = cellOf(app, "delta epsilon");
    app.click(delta.x, delta.y);
    app.click(delta.x, delta.y);
    app.click(delta.x, delta.y);
    expect((app.copied().at(-1) ?? "").trim()).toBe("delta epsilon zeta");
  });

  test("the [×] indicator and Escape clear the selection", () => {
    const { app } = mount();
    const start = cellOf(app, "alpha");
    drag(app, start, { x: start.x + 4, y: start.y });
    expect(app.copied().at(-1)).toBe("alpha");
    expect(screenText(app)).toContain("✓ [Copied 5 chars]");

    const close = cellOf(app, "[×]");
    app.click(close.x, close.y);
    expect(screenText(app)).not.toContain("[Copied");

    drag(app, start, { x: start.x + 4, y: start.y });
    expect(screenText(app)).toContain("✓ [Copied 5 chars]");
    app.press("escape");
    expect(screenText(app)).not.toContain("[Copied");
  });

  test("zero-drag clicks still trigger [copy] and [open] feed actions", () => {
    const opened: string[] = [];
    const { app } = mount({ onOpenExternalUrl: (url) => opened.push(url) });

    const open = cellOf(app, "[open]");
    app.click(open.x + 1, open.y);
    expect(opened).toEqual(["https://example.test/preview"]);

    const copy = cellOf(app, "[copy]");
    app.click(copy.x + 1, copy.y);
    expect(app.copied().at(-1)).toBe("<h1>Hello</h1>");
    // A plain click never leaves a selection indicator behind.
    expect(screenText(app)).not.toContain("[Copy ");
    expect(screenText(app)).not.toContain("[Copied ");
  });

  test("a drag that starts on a clickable target selects text instead of activating it", () => {
    const opened: string[] = [];
    const { app } = mount({ onOpenExternalUrl: (url) => opened.push(url) });
    const open = cellOf(app, "[open]");
    drag(app, { x: open.x + 4, y: open.y }, { x: open.x + 1, y: open.y });
    expect(opened).toEqual([]);
    expect(app.copied().at(-1)).toBe("open");
  });

  test("typing 'c' in the composer, a pending question's answer field, is not swallowed while a transcript selection exists", () => {
    const harness = createHarness({
      sidebarVisible: false,
      messages: [],
      feedEntries: feedEntries(),
      pendingUserInput: {
        id: "req-1",
        requestId: "req-1",
        prompt: "Enter animal",
        questions: [{
          id: "q1",
          header: "Name",
          question: "Enter animal",
          options: [],
          allowCustomAnswer: true,
        }],
      },
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const start = cellOf(app, "alpha");
    drag(app, start, { x: start.x + 4, y: start.y });
    expect(app.copied()).toEqual(["alpha"]);

    const answerPlaceholder = cellOf(app, "Ask anything...");
    app.click(answerPlaceholder.x, answerPlaceholder.y);
    app.type("cat");
    expect(app.copied()).toEqual(["alpha"]);
    expect(screenText(app)).toContain("cat");
  });

  test("a fresh click after a lost drag release activates underlying targets on the first click", () => {
    const opened: string[] = [];
    const { app } = mount({ onOpenExternalUrl: (url) => opened.push(url) });
    const start = cellOf(app, "alpha");
    const open = cellOf(app, "[open]");
    mouse(app, "press", start.x, start.y);
    mouse(app, "drag", start.x + 3, start.y);
    // Simulate a lost release: click [open] directly without releasing the prior drag first.
    app.click(open.x + 1, open.y);
    expect(opened).toEqual(["https://example.test/preview"]);
  });
});

describe("thread feed memoization", () => {
  test("scrolling and redrawing reuse the cached feed lines; changed content rebuilds them", () => {
    const { harness, app } = mount();
    const start = { ...threadFeedCacheStats };

    app.frame.redraw();
    app.settle();
    app.wheel(40, 10, "down");
    app.wheel(40, 10, "up");
    const mid = cellOf(app, "alpha");
    drag(app, mid, { x: mid.x + 3, y: mid.y });
    app.frame.redraw();
    app.settle();

    expect(threadFeedCacheStats.misses).toBe(start.misses);
    expect(threadFeedCacheStats.hits).toBeGreaterThan(start.hits);

    const afterReuse = { ...threadFeedCacheStats };
    harness.state = {
      ...harness.state,
      feedEntries: [...feedEntries(), message("assistant-2", "assistant", "fresh answer")] as never[],
    };
    app.frame.redraw();
    app.settle();
    expect(threadFeedCacheStats.misses).toBe(afterReuse.misses + 1);
    expect(screenText(app)).toContain("fresh answer");
  });

  test("another thread's update or a composer keystroke reuses the cached feed lines", () => {
    const { harness, app } = mount();
    app.frame.redraw();
    app.settle();
    const start = { ...threadFeedCacheStats };

    harness.state = { ...harness.state, threads: harness.state.threads.map((thread) => ({ ...thread })) };
    app.frame.redraw();
    app.settle();
    harness.state = { ...harness.state, composerDraft: "typing" };
    app.frame.redraw();
    app.settle();

    expect(threadFeedCacheStats.misses).toBe(start.misses);
  });

  test("a new message renders only that message; earlier entries keep their rows", () => {
    const rendered: string[] = [];
    const harness = createHarness({ sidebarVisible: false, messages: [], feedEntries: feedEntries() });
    const app = createUiTestApp(harness, {
      columns: 100,
      rows: 30,
      renderOptions: {
        renderMarkdownLines: (source) => {
          rendered.push(source);
          return [[{ text: source, style: 0 }]];
        },
      },
    });
    app.frame.redraw();
    app.settle();
    expect(rendered).toContain(ASSISTANT_TEXT);

    rendered.length = 0;
    harness.state = {
      ...harness.state,
      feedEntries: [...harness.state.feedEntries!, message("assistant-2", "assistant", "fresh answer")] as never[],
    };
    app.frame.redraw();
    app.settle();

    expect(rendered).toEqual(["fresh answer"]);
    expect(screenText(app)).toContain("fresh answer");
  });

  test("the 8-entry feed cache uses LRU recency rather than FIFO eviction", () => {
    const entriesById = Array.from({ length: 9 }, (_, i) => [
      message(`u-${i}`, "user", `thread ${i} prompt`),
      message(`a-${i}`, "assistant", `thread ${i} answer`),
    ] as never[]);
    const harness = createHarness({
      sidebarVisible: false,
      activeThreadId: "lru-t0",
      messages: [],
      feedEntries: entriesById[0]!,
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const show = (index: number) => {
      harness.state = {
        ...harness.state,
        activeThreadId: `lru-t${index}`,
        feedEntries: entriesById[index]!,
      };
      app.frame.redraw();
      app.settle();
    };
    for (let i = 1; i <= 7; i += 1) show(i);
    // Revisit t0 (cache hit) -> refreshes t0 as most-recently used; t1 is now LRU.
    const beforeRevisit0 = { ...threadFeedCacheStats };
    show(0);
    expect(threadFeedCacheStats.misses).toBe(beforeRevisit0.misses);
    // Render t8 -> should evict t1 (LRU), NOT t0!
    show(8);
    const beforeReturn0 = { ...threadFeedCacheStats };
    show(0);
    expect(threadFeedCacheStats.misses).toBe(beforeReturn0.misses);
    expect(threadFeedCacheStats.hits).toBeGreaterThan(beforeReturn0.hits);
  });
});
