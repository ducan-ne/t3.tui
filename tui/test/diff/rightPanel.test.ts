import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestApp } from "tui";
import {
  inferAdaptiveDiffColorMode,
  resolveAdaptiveDiffPalette,
} from "../../src/diff/adaptiveDiffColors.ts";
import { createPlainHighlighter } from "../../src/diff/highlighter.ts";
import {
  orderRightPanelDiffFiles,
  renderRightPanel,
  type RightPanelRenderOptions,
} from "../../src/diff/rightPanel.ts";
import { createRightPanelStore, rightPanelThreadKeyFor } from "../../src/state/rightPanelStore.ts";
import type { T3ThreadCheckpointSummary } from "../../src/ui/types.ts";
import {
  createParityHarness,
  createParityState,
  screenText,
} from "../parity/harness.ts";

type CheckpointOverrides = Omit<Partial<T3ThreadCheckpointSummary>, "runId" | "checkpointRef"> & {
  readonly runId?: string;
  readonly checkpointRef?: string;
};

function checkpoint(overrides: CheckpointOverrides): T3ThreadCheckpointSummary {
  return {
    runId: "run-1",
    checkpointTurnCount: 1,
    checkpointRef: "checkpoint/1",
    status: "ready",
    files: [],
    assistantMessageId: null,
    completedAt: "2026-12-05T12:00:00.000Z",
    ...overrides,
  } as unknown as T3ThreadCheckpointSummary;
}

function fixtureOverrides() {
  const base = createParityState();
  return {
    threads: base.threads.map((thread) =>
      thread.id === "thread-working"
        ? { ...thread, branch: "feature/right-panel", worktreePath: "/tmp/right-panel-worktree" }
        : thread,
    ),
    workspaceFiles: ["src/example.ts", "docs/guide.md", "src/unmodified.ts"],
    checkpoints: [
      checkpoint({
        runId: "run-2",
        checkpointTurnCount: 2,
        checkpointRef: "checkpoint/2",
        status: "ready",
        files: [
          { path: "src/example.ts", kind: "modified", additions: 4, deletions: 1 },
          { path: "lib/answer.py", kind: "modified", additions: 2, deletions: 1 },
        ],
        filesTotal: { count: 3, additions: 8, deletions: 2 },
      }),
      checkpoint({
        runId: "run-1",
        checkpointTurnCount: 1,
        checkpointRef: "checkpoint/1",
        status: "stale",
        files: [{ path: "README.md", kind: "added", additions: 5, deletions: 0 }],
      }),
    ],
  } satisfies Parameters<typeof createParityHarness>[0];
}

function mountPanel(
  overrides: Parameters<typeof createParityHarness>[0] = fixtureOverrides(),
  options: RightPanelRenderOptions = {},
) {
  const harness = createParityHarness(overrides);
  const app = createTestApp({
    columns: 110,
    rows: 28,
    mouse: true,
    view: (frame) =>
      renderRightPanel(frame, frame.rect, harness.state, harness.actions, {
        highlighter: createPlainHighlighter(),
        colorMode: "ansi-adaptive",
        ...options,
      }),
  });
  const dispose = harness.subscribe(() => app.frame.redraw());
  return { app, harness, dispose };
}

function clickText(app: ReturnType<typeof createTestApp>, value: string): void {
  const position = app.find(value);
  if (!position) throw new Error(`text not visible: ${value}\n${screenText(app)}`);
  app.click(position.x, position.y);
}

describe("adaptiveDiffColors", () => {
  test("resolves T3 light/dark palettes and a clean ANSI-adaptive fallback", () => {
    const light = resolveAdaptiveDiffPalette("light");
    const dark = resolveAdaptiveDiffPalette("dark");
    const ansi = resolveAdaptiveDiffPalette("ansi-adaptive");

    expect(light.mode).toBe("light");
    expect(dark.mode).toBe("dark");
    expect(light.additionBackground).toMatch(/^#/u);
    expect(light.additionBackground).not.toBe(dark.additionBackground);
    expect(light.deletion).not.toBe(dark.deletion);

    expect(ansi.addition).toBe(2);
    expect(ansi.deletion).toBe(1);
    expect(ansi.modified).toBe(3);
    expect(ansi.additionBackground).toBeUndefined();
    expect(ansi.deletionBackground).toBeUndefined();
    expect(ansi.selectedBackground).toBeUndefined();

    expect(inferAdaptiveDiffColorMode("t3-light")).toBe("light");
    expect(inferAdaptiveDiffColorMode("t3-dark")).toBe("dark");
    expect(inferAdaptiveDiffColorMode("default")).toBe("ansi-adaptive");
  });
});

describe("RightPanel", () => {
  test("orders changed files canonically for review", () => {
    const files = createParityState().diffFiles;
    expect(files.map((file) => file.path)).toEqual(["src/example.ts", "lib/answer.py"]);
    expect(orderRightPanelDiffFiles(files).map((file) => file.path)).toEqual([
      "lib/answer.py",
      "src/example.ts",
    ]);
  });

  test("renders diff, compact git status, aggregate stats, and tab counts", () => {
    const { app, dispose } = mountPanel();
    const screen = screenText(app);
    expect(screen).toContain("Diff (2)");
    expect(screen).toContain("Files (2)");
    expect(screen).toContain("Turns (2)");
    expect(screen).toContain("feature/right-panel");
    expect(screen).toContain("worktree");
    expect(screen).toContain("+5 -4");
    expect(screen).toContain("[unified|split]");
    expect(screen).toContain("[open modal]");
    expect(screen).toContain("export const line5 = 500;");
    dispose();
  });

  test("switches tabs with number and bracket keyboard shortcuts", () => {
    const { app, dispose } = mountPanel();
    app.press("2");
    expect(screenText(app)).toContain("Changed (2)");
    expect(screenText(app)).toContain("Workspace (2)");

    app.press("3");
    expect(screenText(app)).toContain("Turn 2");
    expect(screenText(app)).toContain("ready");

    app.press("1");
    expect(screenText(app)).toContain("export const line5 = 500;");

    app.press("]");
    expect(screenText(app)).toContain("Changed (2)");
    app.press("]");
    expect(screenText(app)).toContain("Turn 2");
    app.press("[");
    expect(screenText(app)).toContain("Changed (2)");
    dispose();
  });

  test("switches tabs by clicking the top tab bar", () => {
    const { app, dispose } = mountPanel();
    clickText(app, "Files (2)");
    expect(screenText(app)).toContain("Changed (2)");

    clickText(app, "Turns (2)");
    expect(screenText(app)).toContain("Turn 2");

    clickText(app, "Diff (2)");
    expect(screenText(app)).toContain("export const line5 = 500;");
    dispose();
  });

  test("clicking a changed file opens the Diff tab focused on that file", () => {
    const { app, dispose } = mountPanel();
    clickText(app, "Files (2)");
    clickText(app, "src/example.ts");

    const screen = screenText(app);
    expect(screen).toContain("src/example.ts");
    expect(screen).toContain("export const line5 = 500;");
    expect(screen).not.toContain("Changed (2)");
    dispose();
  });

  test("pressing Enter on a changed file opens its diff", () => {
    const { app, dispose } = mountPanel();
    app.press("2");
    app.press("enter");
    const screen = screenText(app);
    expect(screen).toContain("lib/answer.py");
    expect(screen).toContain("return 42");
    dispose();
  });

  test("slash-filtering narrows changed and workspace files", () => {
    const { app, dispose } = mountPanel();
    app.press("2");
    app.press("/");
    app.type("example");

    const screen = screenText(app);
    expect(screen).toContain("/example");
    expect(screen).toContain("src/example.ts");
    expect(screen).not.toContain("lib/answer.py");
    expect(screen).not.toContain("src/unmodified.ts");

    app.press("escape");
    expect(screenText(app)).toContain("lib/answer.py");
    dispose();
  });

  test("clicking layout and modal buttons invokes their actions", () => {
    const { app, harness, dispose } = mountPanel();
    clickText(app, "[unified|split]");
    expect(harness.calls.some((call) => call[0] === "updateDiffLayout" && call[1] === "split")).toBe(true);
    expect(harness.state.settings.diffLayout).toBe("split");

    clickText(app, "[open modal]");
    expect(harness.state.modal).toEqual({ kind: "diff", filePath: "src/example.ts" });
    expect(harness.calls.some((call) => call[0] === "setModal")).toBe(true);
    dispose();
  });

  test("uses preferredFilePath as the initial diff selection", () => {
    const { app, dispose } = mountPanel(fixtureOverrides(), { preferredFilePath: "src/example.ts" });
    expect(screenText(app)).toContain("[1/2] src/example.ts");
    expect(screenText(app)).toContain("export const line5 = 500;");
    dispose();
  });

  test("shows checkpoint turn summaries and expands one to inspect changed files", () => {
    const { app, dispose } = mountPanel();
    app.press("3");
    const initial = screenText(app);
    expect(initial).toContain("Turn 2");
    expect(initial).toContain("ready");
    expect(initial).toContain("3 files");
    expect(initial).toContain("+8 -2");
    expect(initial).toContain("Turn 1");
    expect(initial).toContain("stale");

    clickText(app, "Turn 2");
    const expanded = screenText(app);
    expect(expanded).toContain("src/example.ts");
    expect(expanded).toContain("lib/answer.py");
    expect(expanded).toContain("… 1 more files");
    dispose();
  });

  test("pressing Enter inspects checkpoint files and can jump back to a matching diff", () => {
    const { app, dispose } = mountPanel();
    app.press("3");
    app.press("enter");
    expect(screenText(app)).toContain("src/example.ts");

    app.press("down");
    app.press("enter");
    expect(screenText(app)).toContain("export const line5 = 500;");
    expect(screenText(app)).not.toContain("Turn 2 ready");
    dispose();
  });


  test("pressing Tab cycles through the right-panel tabs", () => {
    const { app, dispose } = mountPanel();
    app.press("tab");
    expect(screenText(app)).toContain("Changed (2)");

    app.press("tab");
    expect(screenText(app)).toContain("Turn 2");

    app.press("tab");
    expect(screenText(app)).toContain("export const line5 = 500;");
    dispose();
  });

  test("clicking the diff viewport keeps right-panel keyboard shortcuts available", () => {
    const { app, dispose } = mountPanel();
    const position = app.find("export const line5 = 500;");
    expect(position).not.toBeNull();
    app.click(position!.x, position!.y);

    app.press("2");
    expect(screenText(app)).toContain("Changed (2)");
    dispose();
  });

  test("opens the compact diff file selector and selects another file", () => {
    const { app, dispose } = mountPanel();
    clickText(app, "[1/2] src/example.ts");
    expect(screenText(app)).toContain("lib/answer.py");

    clickText(app, "lib/answer.py");
    expect(screenText(app)).toContain("[2/2] lib/answer.py");
    expect(screenText(app)).toContain("return 42");
    dispose();
  });


  test("keyboard navigation works inside the compact diff file selector", () => {
    const { app, dispose } = mountPanel();
    app.press("f");
    expect(screenText(app)).toContain("src/example.ts");

    app.press("down");
    app.press("enter");
    expect(screenText(app)).toContain("[2/2] lib/answer.py");
    expect(screenText(app)).toContain("return 42");
    dispose();
  });

  test("ANSI-adaptive file badges and stats use terminal colors without painted backgrounds", () => {
    const { app, dispose } = mountPanel();
    app.press("2");
    app.press("down");

    const badge = app.find("M lib/answer.py");
    expect(badge).not.toBeNull();
    expect(app.cell(badge!.x, badge!.y).fg).toBe(3);
    expect(app.cell(badge!.x, badge!.y).bg).toBe("default");

    const addition = app.find("+2");
    expect(addition).not.toBeNull();
    expect(app.cell(addition!.x, addition!.y).fg).toBe(2);
    expect(app.cell(addition!.x, addition!.y).bg).toBe("default");
    dispose();
  });

  test("renders clean empty states for diff, files, checkpoints, and git status", () => {
    const base = createParityState();
    const { app, dispose } = mountPanel({
      threads: [],
      activeThreadId: null,
      diffFiles: [],
      checkpoints: [],
      workspaceFiles: [],
      messages: base.messages,
    });

    expect(screenText(app)).toContain("No changed files");
    expect(screenText(app)).toContain("detached");
    expect(screenText(app)).toContain("+0 -0");

    app.press("2");
    expect(screenText(app)).toContain("No files available");
    app.press("3");
    expect(screenText(app)).toContain("No checkpoints yet");
    dispose();
  });

  test("clicking folder segments in the Files tab breadcrumb filters to that folder and clicking workspace clears it", () => {
    const { app, dispose } = mountPanel();
    app.press("2");
    expect(screenText(app)).toContain("workspace / lib");
    expect(screenText(app)).toContain("src/example.ts");

    const breadcrumbLine = app.screen().findIndex((line) => line.includes("workspace / lib"));
    expect(breadcrumbLine).toBeGreaterThanOrEqual(0);
    const libX = app.screen()[breadcrumbLine]!.indexOf("lib");
    app.click(libX, breadcrumbLine);

    expect(screenText(app)).toContain("/lib/");
    expect(screenText(app)).toContain("lib/answer.py");
    expect(screenText(app)).not.toContain("src/example.ts");

    const rootX = app.screen()[breadcrumbLine]!.indexOf("workspace");
    app.click(rootX, breadcrumbLine);
    expect(screenText(app)).toContain("src/example.ts");
    dispose();
  });
});

describe("RightPanel file viewer reads real workspace files safely", () => {
  function mountWorkspaceFile(files: Readonly<Record<string, string | Uint8Array>>, open: string) {
    const root = mkdtempSync(join(tmpdir(), "t3-rightpanel-files-"));
    for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
    const base = createParityState();
    const store = createRightPanelStore();
    const mounted = mountPanel(
      {
        projects: base.projects.map((project) => (project.id === "project-t3" ? { ...project, workspaceRoot: root } : project)),
        threads: base.threads.map((thread) => {
          const { worktreePath: _worktreePath, ...withoutWorktree } = thread;
          return thread.id === "thread-working" ? withoutWorktree : thread;
        }),
      },
      { rightPanelStore: store },
    );
    store.openFile(rightPanelThreadKeyFor(mounted.harness.state), open, null);
    mounted.app.frame.redraw();
    return { ...mounted, root, cleanup: () => { mounted.dispose(); rmSync(root, { recursive: true, force: true }); } };
  }

  test("a NUL-byte file renders a binary summary card instead of mojibake", () => {
    const bytes = new Uint8Array(4096);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff], 0);
    const { app, cleanup } = mountWorkspaceFile({ "blob.dat": bytes }, "blob.dat");
    const screen = screenText(app);
    expect(screen).toContain("Binary file");
    expect(screen).toContain("4.0 KB");
    expect(screen).toContain("[Open externally]");
    expect(screen).not.toContain("\uFFFD");
    app.press("y");
    app.press("c");
    expect(app.copied()).toEqual([]);
    cleanup();
  });

  test("a .webm file renders a media card without reading it as text", () => {
    const { app, cleanup } = mountWorkspaceFile({ "clip.webm": new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]) }, "clip.webm");
    const screen = screenText(app);
    expect(screen).toContain("Binary video file");
    expect(screen).toContain("WEBM");
    expect(screen).toContain("[Open externally]");
    cleanup();
  });

  test("a huge text file is truncated to its prefix", () => {
    const line = "export const value = 1;\n";
    const huge = line.repeat(Math.ceil((2 * 1024 * 1024) / line.length));
    const { app, cleanup } = mountWorkspaceFile({ "huge.ts": huge }, "huge.ts");
    const screen = screenText(app);
    expect(screen).toContain("(truncated)");
    expect(screen).toContain("export const value = 1;");
    cleanup();
  });

  test("a small text file is shown whole without a truncation marker", () => {
    const { app, cleanup } = mountWorkspaceFile({ "small.ts": "export const small = 1;\n" }, "small.ts");
    const screen = screenText(app);
    expect(screen).toContain("export const small = 1;");
    expect(screen).not.toContain("(truncated)");
    cleanup();
  });
});
