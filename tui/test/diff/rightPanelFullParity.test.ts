import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createTestApp, widthOf } from "tui";
import { renderRightPanel, type RightPanelRenderOptions } from "../../src/diff/rightPanel.ts";
import { createFileViewerState, drawFileViewer } from "../../src/diff/fileViewer.ts";
import { createRightPanelStore, rightPanelThreadKeyFor } from "../../src/state/rightPanelStore.ts";
import { createParityHarness, createParityState, screenText } from "../parity/harness.ts";
import type { T3ThreadCheckpointSummary, TuiAppState } from "../../src/ui/types.ts";

function clickText(app: ReturnType<typeof createTestApp>, value: string): void {
  const position = app.find(value);
  if (!position) throw new Error(`text not visible: ${value}\n${screenText(app)}`);
  app.click(position.x, position.y);
}

function makeCheckpoint(overrides: Partial<T3ThreadCheckpointSummary>): T3ThreadCheckpointSummary {
  return {
    runId: "run-1" as T3ThreadCheckpointSummary["runId"],
    checkpointTurnCount: 1,
    checkpointRef: "checkpoint/1" as T3ThreadCheckpointSummary["checkpointRef"],
    status: "ready",
    files: [{ path: "src/app.ts", kind: "modified", additions: 2, deletions: 1 }],
    assistantMessageId: null,
    completedAt: "2026-12-05T12:00:00.000Z",
    ...overrides,
  };
}

function mountPanel(
  overrides: Partial<TuiAppState> = {},
  options: RightPanelRenderOptions = {},
  size = { columns: 120, rows: 28 },
) {
  const base = createParityState();
  const harness = createParityHarness({
    ...base,
    activeThreadId: "thread-working",
    activeProjectId: "project-a",
    projects: [{
      id: "project-a",
      environmentId: "env-local",
      title: "Project A",
      workspaceRoot: "/tmp/project-a",
      threadIds: ["thread-working"],
    }],
    threads: [{
      id: "thread-working",
      environmentId: "env-local",
      projectId: "project-a",
      title: "Feature Thread",
      status: "idle",
      updatedAt: "2026-12-05T12:00:00.000Z",
      unreadCount: 0,
      branch: "feature/parity",
      provider: "codex",
    }],
    messages: [
      { id: "m1", role: "user", text: "Please review the diff", streaming: false },
      { id: "m2", role: "assistant", text: "Looks clean and well-tested.", streaming: false },
    ],
    diffFiles: [
      {
        path: "src/app.ts",
        additions: 2,
        deletions: 1,
        patch: [
          "--- a/src/app.ts",
          "+++ b/src/app.ts",
          "@@ -1,2 +1,3 @@",
          " const a = 1;",
          "-const b = 2;",
          "+const b = 3;",
          "+const longLine = \"012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789\";",
          "@@ -20,1 +21,1 @@",
          "-const ws = 1;",
          "+const ws = 2;",
        ].join("\n"),
      },
      {
        path: "src/wsOnly.ts",
        additions: 1,
        deletions: 1,
        patch: [
          "--- a/src/wsOnly.ts",
          "+++ b/src/wsOnly.ts",
          "@@ -1,1 +1,1 @@",
          "-const x = 1;",
          "+const   x   =   1;",
        ].join("\n"),
      },
      {
        path: "src/app.test.ts",
        additions: 1,
        deletions: 0,
        patch: [
          "--- a/src/app.test.ts",
          "+++ b/src/app.test.ts",
          "@@ -1,1 +1,2 @@",
          " test('ok', () => {});",
          "+test('more', () => {});",
        ].join("\n"),
      },
    ],
    workspaceFiles: ["src/app.ts", "src/wsOnly.ts", "src/app.test.ts", "docs/readme.md", "src/nested/util.ts"],
    checkpoints: [makeCheckpoint({})],
    ...overrides,
  });

  const app = createTestApp({
    mouse: true,
    view: (frame) => {
      renderRightPanel(frame, frame.rect, harness.state, harness.actions, options);
    },
    ...size,
  });
  return {
    app,
    harness,
    dispose: () => {
      // createTestApp has no dispose; helper kept for symmetry
    },
  };
}

describe("RightPanel full parity", () => {
  test("panel close [×] button invokes toggleDiffDrawer", () => {
    let toggled = 0;
    const { app, harness } = mountPanel();
    harness.actions.toggleDiffDrawer = () => {
      toggled += 1;
    };
    app.frame.redraw();
    const lines = app.screen();
    const topLine = lines[0] ?? "";
    const closeIdx = topLine.lastIndexOf("[×]");
    expect(closeIdx).toBeGreaterThan(0);
    app.click(closeIdx, 0);
    expect(toggled).toBe(1);
  });

  test("rightPanelStore supports closeOtherTabs, closeTabsToRight, closeAllTabs, and moveTab", () => {
    const store = createRightPanelStore();
    const key = "local:t1";
    store.ensureThread(key);
    store.openFile(key, "a.ts");
    store.openFile(key, "b.ts");
    expect(store.surfaces(key).map((s) => s.id)).toEqual(["diff", "files", "checkpoints", "file:a.ts", "file:b.ts"]);

    expect(store.moveTab(key, "file:b.ts", "left")).toBe(true);
    expect(store.surfaces(key).map((s) => s.id)).toEqual(["diff", "files", "checkpoints", "file:b.ts", "file:a.ts"]);

    expect(store.closeTabsToRight(key, "checkpoints")).toBe(true);
    expect(store.surfaces(key).map((s) => s.id)).toEqual(["diff", "files", "checkpoints"]);

    expect(store.closeOtherTabs(key, "files")).toBe(true);
    expect(store.surfaces(key).map((s) => s.id)).toEqual(["files"]);

    expect(store.closeAllTabs(key)).toBe(true);
    expect(store.surfaces(key)).toEqual([]);
    store.dispose();
  });

  test("tab context menu opens via m on tab bar and executes Close others, and + menu shows availability hints", () => {
    const store = createRightPanelStore();
    const { app } = mountPanel(
      { connection: { phase: "disconnected" } },
      { rightPanelStore: store },
    );
    clickText(app, "[+]");
    let screen = screenText(app);
    expect(screen).toContain("Add Surface");
    expect(screen).toContain("3 changed");
    expect(screen).toContain("disconnected");
    app.press("escape");

    // Focus tab bar and open tab context menu with 'm'
    app.frame.focused = "t3-right-panel/tab-bar";
    app.press("m");
    screen = screenText(app);
    expect(screen).toContain("Close other tabs");
    expect(screen).toContain("Move tab right");
    clickText(app, "Close other tabs");
    expect(store.surfaces("env-local:thread-working").map((s) => s.id)).toEqual(["diff"]);
    store.dispose();
  });

  test("Files tab renders collapsible nested directory tree, expand/collapse, live filter, and file preview toolbar", () => {
    let openedFile: string | undefined;
    let insertedText: string | undefined;
    const { app, harness } = mountPanel(
      {},
      {
        fileContents: { "src/nested/util.ts": "export const util = 1;\nexport const two = 2;\n" },
        onOpenFile: (path) => { openedFile = path; },
      },
    );
    harness.actions.insertComposerText = (txt: string) => { insertedText = txt; };
    app.press("2");
    let screen = screenText(app);
    expect(screen).toContain("[Expand all]");
    expect(screen).toContain("[Collapse all]");
    expect(screen).toContain("nested (1)");
    expect(screen).toContain("util.ts");

    // Collapse all hides nested util.ts
    clickText(app, "[Collapse all]");
    screen = screenText(app);
    expect(screen).not.toContain("util.ts");

    // Live filter auto-expands matching directories
    app.press("/");
    app.type("util");
    screen = screenText(app);
    expect(screen).toContain("src/nested/util.ts");

    // Open file in File viewer and check File Preview Toolbar
    clickText(app, "src/nested/util.ts");
    screen = screenText(app);
    expect(screen).toContain("[← Tree]");
    expect(screen).toContain("[Copy path]");
    expect(screen).toContain("[Open]");
    expect(screen).toContain("[+ Chat]");

    clickText(app, "[+ Chat]");
    expect(insertedText).toBe("@src/nested/util.ts ");

    clickText(app, "[Open]");
    expect(openedFile).toBe("/tmp/project-a/src/nested/util.ts");

    clickText(app, "[← Tree]");
    expect(screenText(app)).toContain("Workspace (");
  });

  test("Diff toolbar toggles [wrap], [ignore-ws], [hide-tests], [collapse-all], and hunk nav", () => {
    const { app } = mountPanel({}, {}, { columns: 100, rows: 24 });
    let screen = screenText(app);
    expect(screen).toContain("[wrap]");
    expect(screen).toContain("[ignore-ws]");
    expect(screen).toContain("[hide-tests]");
    expect(screen).toContain("[collapse-all]");
    expect(screen).toContain("[↑ Hunk]");
    expect(screen).toContain("[↓ Hunk]");

    // Toggle word wrap
    clickText(app, "[wrap]");
    screen = screenText(app);
    expect(screen).toContain("789");

    // Toggle hide-tests
    expect(screen).toContain("[1/3] src/app.ts");
    clickText(app, "[hide-tests]");
    expect(screenText(app)).toContain("[1/2] src/app.ts");

    // Switch to wsOnly.ts and toggle ignore-ws
    clickText(app, "[1/2] src/app.ts");
    clickText(app, "src/wsOnly.ts");
    clickText(app, "[ignore-ws]");
    expect(screenText(app)).toContain("(no visible changes)");

    // Collapse all
    clickText(app, "[collapse-all]");
    expect(screenText(app)).toContain("[expand-all]");
  });

  test("Pull Request 4 sub-tabs, Issue details, Turns actions, and Side Chat [Open in main view]", () => {
    const store = createRightPanelStore();
    let openedUrl: string | undefined;
    let selectedThread: string | undefined;
    let insertedText: string | undefined;

    const { app, harness } = mountPanel(
      {
        pullRequestEntries: [
          {
            key: "project-a:acme/api:7",
            projectId: "project-a",
            repository: "acme/api",
            number: 7,
            title: "Add right panel parity",
            state: "open",
            headBranch: "feat/rp",
            baseBranch: "main",
            author: "alice",
            additions: 10,
            deletions: 2,
            url: "https://github.com/acme/api/pull/7",
            raw: {
              body: "Full PR description body.",
              checks: [{ name: "ci/build", conclusion: "success", duration: "12s" }],
              reviews: [{ author: "bob", state: "APPROVED", body: "Ship it!" }],
              files: [{ path: "src/app.ts", additions: 2, deletions: 1 }],
            },
          },
        ],
        issueEntries: [
          {
            key: "T3-99",
            displayKey: "T3-99",
            projectId: "project-a",
            title: "Parity issue",
            state: "open",
            author: "carol",
            assignee: "dave",
            url: "https://linear.app/acme/issue/T3-99",
            comments: [{ id: "c1", author: "eve", body: "Reproduced on macOS" }],
            raw: {
              body: "Detailed issue body.",
              labels: ["ui", "parity"],
            },
          },
        ],
      },
      {
        rightPanelStore: store,
        onOpenExternalUrl: (url) => { openedUrl = url; },
      },
    );
    harness.actions.selectThread = (id: string) => { selectedThread = id; };
    harness.actions.insertComposerText = (txt: string) => { insertedText = txt; };

    const threadKey = rightPanelThreadKeyFor(harness.state);
    store.openPullRequest(threadKey, { key: "project-a:acme/api:7", number: 7, repository: "acme/api" });
    app.frame.redraw();
    let screen = screenText(app);
    expect(screen).toContain("Summary");
    expect(screen).toContain("Full PR description body.");
    expect(screen).toContain("bob: APPROVED");

    clickText(app, "Checks (1)");
    expect(screenText(app)).toContain("ci/build");
    clickText(app, "Timeline");
    expect(screenText(app)).toContain("Ship it!");
    clickText(app, "Files (1)");
    expect(screenText(app)).toContain("src/app.ts");

    clickText(app, "[Open URL]");
    expect(openedUrl).toBe("https://github.com/acme/api/pull/7");

    // Issue surface
    store.openIssue(threadKey, { key: "T3-99" });
    app.frame.redraw();
    screen = screenText(app);
    expect(screen).toContain("[ui] [parity]");
    expect(screen).toContain("Detailed issue body.");
    expect(screen).toContain("eve: Reproduced on macOS");
    clickText(app, "[Insert in chat]");
    expect(insertedText).toBe("T3-99 Parity issue ");

    // Turns / Checkpoints actions
    app.press("3");
    clickText(app, "Turn 1");
    screen = screenText(app);
    expect(screen).toContain("[Copy summary]");
    expect(screen).toContain("[Inspect diff]");
    clickText(app, "[Inspect diff]");
    expect(store.activeSurface(threadKey)?.kind).toBe("diff");

    // Side Chat surface
    store.openThread(threadKey, "thread-working", "Feature Thread");
    app.frame.redraw();
    screen = screenText(app);
    expect(screen).toContain("Please review the diff");
    expect(screen).toContain("Looks clean and well-tested.");
    clickText(app, "[Open in main view]");
    expect(selectedThread).toBe("thread-working");

    store.dispose();
  });

  test("hide-tests reconciles selectedFile, active tab stays visible at 40 cols, and close-all suppresses diff keys", () => {
    let modalOpened = false;
    const store = createRightPanelStore();
    const { app, harness } = mountPanel(
      {
        diffFiles: [
          {
            path: "src/app.test.ts",
            additions: 1,
            deletions: 0,
            patch: "@@ -1,1 +1,2 @@\n const a = 1;\n+const b = 2;",
          },
          {
            path: "src/app.ts",
            additions: 1,
            deletions: 0,
            patch: "@@ -1,1 +1,2 @@\n const x = 1;\n+const y = 2;",
          },
        ],
      },
      { rightPanelStore: store },
      { columns: 100, rows: 24 },
    );
    const threadKey = rightPanelThreadKeyFor(harness.state);
    harness.actions.setModal = () => {
      modalOpened = true;
    };
    const copied: string[] = [];
    app.frame.copy = (text: string) => {
      copied.push(text);
    };
    // Initially src/app.test.ts is selected; toggling [hide-tests] reconciles selection to src/app.ts.
    clickText(app, "[hide-tests]");
    clickText(app, "[Copy path]");
    expect(copied.at(-1)).toBe("src/app.ts");

    // Narrow 40-col panel with 5 file tabs keeps active tab visible.
    for (const f of ["one.ts", "two.ts", "three.ts", "four.ts", "five.ts"]) {
      store.openFile(threadKey, `src/${f}`, null);
    }
    app.resize(40, 20);
    app.frame.redraw();
    expect(screenText(app)).toContain("five.ts");

    // Closing all tabs prevents diff keys (like `m`) from triggering diff modal.
    store.closeAllTabs(threadKey);
    app.frame.redraw();
    expect(screenText(app)).toContain("No right-panel tabs are open");
    app.type("m");
    expect(modalOpened).toBe(false);
    store.dispose();
  });

  test("Wave 10: right-anchored sheet, closable built-in tabs, add menu shortcuts, diff scope & c comment, files refresh, binary guard, PR/Issue markdown & actions", () => {
    const store = createRightPanelStore();
    const inserted: string[] = [];
    const refreshed: string[] = [];
    const startedThreads: string[] = [];
    let markdownCalls = 0;
    const baseState = createParityState();
    const state: TuiAppState = {
      ...baseState,
      activeProjectId: "project-a",
      pullRequestEntries: [{
        key: "project-a:acme/api:7",
        projectId: "project-a",
        repository: "acme/api",
        number: 7,
        title: "Fix diff",
        state: "open",
        author: "alice",
        url: "https://example.test/pr/7",
        raw: { body: "PR **markdown** body" },
      }],
      issueEntries: [{
        key: "API-12",
        displayKey: "API-12",
        projectId: "project-a",
        title: "Issue title",
        state: "open",
        url: "https://example.test/issues/12",
        comments: [],
        raw: { body: "Issue **markdown** body" },
      }],
      checkpoints: [{
        turnId: "turn-1",
        checkpointTurnCount: 1,
        status: "ready",
        files: [{ path: "src/example.ts", kind: "modified", additions: 3, deletions: 2 }],
      } as unknown as T3ThreadCheckpointSummary],
      clientSettings: {
        ...baseState.clientSettings,
        diffColorScheme: "blue-orange",
        diffFilesCollapsed: true,
      } as TuiAppState["clientSettings"],
    };
    const threadKey = rightPanelThreadKeyFor(state);
    store.setMode(threadKey, "sheet");

    const harness = createParityHarness(state);
    const actions = {
      ...harness.actions,
      insertComposerText: (txt: string) => inserted.push(txt),
      searchWorkspaceFiles: (q: string) => refreshed.push(q),
      createThreadFromPr: (num: number, title: string) => startedThreads.push(`pr:${num}:${title}`),
      createThreadFromIssue: (key: string, title: string) => startedThreads.push(`issue:${key}:${title}`),
    };

    const app = createTestApp({
      columns: 160,
      rows: 30,
      mouse: true,
      view: (frame) => {
        renderRightPanel(
          frame,
          { x: 80, y: 0, columns: 80, rows: 30 },
          harness.state,
          actions,
          {
            rightPanelStore: store,
            renderMarkdownLines: (src, _cols, f) => {
              markdownCalls += 1;
              return src.split("\n").map((line) => [{ text: `MD:${line}`, style: f.styles.style({}) }]);
            },
          },
        );
      },
    });

    // Right-anchored sheet: right edge reaches column 159, top border at y=1, left edge > 0 (not centered over left sidebar)
    const sheetTopLeft = app.find("╭");
    expect(sheetTopLeft).not.toBeNull();
    expect(sheetTopLeft!.y).toBe(1);
    expect(sheetTopLeft!.x).toBeGreaterThan(70);

    store.setMode(threadKey, "inline");
    app.frame.redraw();

    // Initial diffFilesCollapsed=true shows collapsed file list and [expand-all]
    expect(screenText(app)).toContain("[expand-all]");
    expect(screenText(app)).toContain("[Unstaged]");
    expect(screenText(app)).toContain("[Branch]");
    expect(screenText(app)).toContain("[Turn 1]");

    // Expand diff, focus body, and type 'c' to draft inline review comment citation
    clickText(app, "[expand-all]");
    app.frame.focused = "t3-right-panel/body";
    app.type("c");
    expect(inserted.some((txt) => txt.includes("In "))).toBe(true);

    // Switch to Files tab and click [Refresh]
    clickText(app, "Files (");
    clickText(app, "[Refresh]");
    expect(refreshed.length).toBe(1);

    // Built-in tabs have × close buttons; closing Diff removes it
    expect(store.surfaces(threadKey).some((s) => s.id === "diff")).toBe(true);
    const tabRow = app.screen()[0] ?? "";
    expect(tabRow).toContain("×");

    // Open + Add Surface menu and verify shortcut hints [T], [F], [D], [P], [L], [S]
    clickText(app, "[+]");
    const menuScreen = screenText(app);
    for (const hint of ["[D]", "[F]", "[L]", "[T]", "[P]", "[S]"]) {
      expect(menuScreen).toContain(hint);
    }
    app.press("escape");

    // Open PR & Issue surfaces and verify markdown rendering + [Start thread] / [Copy ref]
    store.openPullRequest(threadKey, { key: "project-a:acme/api:7", number: 7, repository: "acme/api" });
    app.frame.redraw();
    expect(screenText(app)).toContain("[Copy ref]");
    expect(screenText(app)).toContain("[Start thread]");
    clickText(app, "[Start thread]");
    expect(startedThreads.some((s) => s.startsWith("pr:7:"))).toBe(true);

    store.openIssue(threadKey, { key: "API-12" });
    app.frame.redraw();
    expect(screenText(app)).toContain("[Start thread]");
    expect(markdownCalls).toBeGreaterThan(0);

    // Binary guard inside drawFileViewer never renders "1 "
    const binApp = createTestApp({
      columns: 40,
      rows: 8,
      view: (frame) => {
        drawFileViewer(frame, frame.rect, {
          content: { path: "img.png", text: "", binary: { sizeBytes: 42 } },
          state: createFileViewerState(),
          styles: {
            background: frame.styles.style({}),
            text: frame.styles.style({}),
            muted: frame.styles.style({}),
            subtle: frame.styles.style({}),
            accent: frame.styles.style({}),
            selected: frame.styles.style({}),
          },
        });
      },
    });
    expect(screenText(binApp)).toContain("Binary file (42 bytes)");
    expect(binApp.screen()[2]).not.toContain("1 ");

    store.dispose();
  });

  test("threads open on the diff scope picked last, keep their own pick, and offer no turn without one", () => {
    const store = createRightPanelStore();
    const { app, harness } = mountPanel({}, { rightPanelStore: store });
    const openThread = (threadId: string, checkpoints = [makeCheckpoint({})]) => {
      Object.assign(harness.state, { activeThreadId: threadId, checkpoints });
      app.frame.redraw();
    };
    expect(screenText(app)).toContain("[1/3] src/app.ts");

    clickText(app, "[Turn 1]");
    expect(screenText(app)).toContain("[1/1] src/app.ts");

    openThread("thread-second");
    expect(screenText(app)).toContain("[1/1] src/app.ts");
    clickText(app, "[Unstaged]");
    expect(screenText(app)).toContain("[1/3] src/app.ts");

    openThread("thread-working");
    expect(screenText(app)).toContain("[1/1] src/app.ts");

    openThread("thread-third");
    expect(screenText(app)).toContain("[1/3] src/app.ts");

    // Without a turn there is nothing to offer, and a latest-turn pick falls back to the branch.
    openThread("thread-working", []);
    expect(screenText(app)).not.toContain("[Turn");
    expect(screenText(app)).toContain("[1/3] src/app.ts");
    store.dispose();
  });

  test("the collapsed-files setting applies to every thread the panel shows", () => {
    const base = createParityState();
    const { app, harness } = mountPanel({
      clientSettings: { ...base.clientSettings, diffFilesCollapsed: true } as TuiAppState["clientSettings"],
    });
    expect(screenText(app)).toContain("[expand-all]");
    Object.assign(harness.state, { activeThreadId: "thread-second" });
    app.frame.redraw();
    expect(screenText(app)).toContain("[expand-all]");
  });

  test("code hygiene: zero inverse:true, zero forbidden casts/imports, and only width-1 non-ASCII glyphs", () => {
    const ownedFiles = [
      "tui/src/diff/rightPanel.ts",
      "tui/src/diff/diffView.ts",
      "tui/src/diff/fileViewer.ts",
      "tui/src/state/rightPanelStore.ts",
    ];
    for (const rel of ownedFiles) {
      const source = readFileSync(resolve(import.meta.dir, "../../..", rel), "utf8");
      expect(source).not.toContain("inverse: true");
      expect(source).not.toContain("as any");
      expect(source).not.toContain("@ts-ignore");
      expect(source).not.toContain("@ts-expect-error");
      expect(source).not.toContain("@t3tools/");
      for (const ch of source) {
        if (ch.charCodeAt(0) > 127) {
          expect(widthOf(ch)).toBe(1);
        }
      }
    }
  });
});
