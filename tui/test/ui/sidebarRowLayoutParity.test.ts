import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "../../src/t3-bridge/index.ts";
import type { SidebarRawProject, SidebarRawThread } from "../../src/state/sidebarProjection.ts";
import { renderSidebar } from "../../src/ui/sidebar.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import { renderT3App } from "../../src/ui/index.ts";
import type { ThreadSummary, TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const NOW = "2026-01-01T12:00:00.000Z";
const BASE = "2026-01-01T00:00:00.000Z";

function makeThread(id: string, title: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id,
    projectId: "p1",
    environmentId: "env",
    title,
    status: "idle",
    updatedAt: NOW,
    unreadCount: 0,
    ...overrides,
  };
}

function sidebarText(app: ReturnType<typeof createUiTestApp>, columns = 44): string {
  return app.screen().map((row) => row.slice(0, columns)).join("\n");
}

function findInSidebar(app: ReturnType<typeof createUiTestApp>, value: string, columns = 44): { x: number; y: number } {
  const rows = app.screen();
  for (let y = 1; y < rows.length; y += 1) {
    const line = rows[y] ?? "";
    const x = line.indexOf(value);
    if (x >= 0 && x < columns) return { x, y };
  }
  throw new Error(`missing sidebar text ${value}\n${screenText(app)}`);
}

function cardHarness(
  threads: readonly ThreadSummary[],
  initial: Partial<TuiAppState> = {},
): UiHarness {
  return createHarness({
    projects: [
      {
        id: "p1",
        title: "t3code",
        workspaceRoot: "/work/t3code",
        environmentId: "env",
        threadIds: threads.map((thread) => thread.id),
      },
    ],
    threads,
    activeProjectId: null,
    activeThreadId: null,
    sidebarWidth: 44,
    ...initial,
  });
}

function clientSettings(overrides: Partial<ClientSettings> = {}): ClientSettings {
  return { ...DEFAULT_CLIENT_SETTINGS, ...overrides };
}

function rawThread(id: string, overrides: Record<string, unknown> = {}): SidebarRawThread {
  return {
    environmentId: "env",
    id,
    projectId: "p1",
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: BASE,
    updatedAt: BASE,
    archivedAt: null,
    settledOverride: "active",
    settledAt: null,
    unsettledAt: BASE,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: null,
    ...overrides,
  } as unknown as SidebarRawThread;
}


function workingRuntime(updatedAt = BASE): NonNullable<SidebarRawThread["runtime"]> {
  return {
    status: "running",
    activeRunId: "run-1",
    activityStartedAt: updatedAt,
    providerInstanceId: "codex",
    providerName: "Codex",
    lastError: null,
    updatedAt,
  } as unknown as NonNullable<SidebarRawThread["runtime"]>;
}

function rawProject(id: string, title: string): SidebarRawProject {
  return {
    id,
    environmentId: "env",
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: BASE,
    updatedAt: BASE,
  } as unknown as SidebarRawProject;
}

function rawState(
  threads: readonly SidebarRawThread[],
  overrides: Partial<TuiAppState> = {},
): TuiAppState {
  return {
    ...createHarness().state,
    projects: [],
    threads: [],
    activeProjectId: null,
    activeThreadId: null,
    sidebarWidth: 44,
    rawProjects: [rawProject("p1", "Repo One")],
    rawThreadShells: threads,
    clientSettings: clientSettings(),
    ...overrides,
  };
}

describe("sidebar row layout parity", () => {
  test("renders the desktop default card structure with environment and provider metadata", () => {
    const harness = createHarness(rawState([
      rawThread("t1", {
        title: "Implement TUI shell",
        branch: "main",
        activeOrderKey: "1",
        runtime: workingRuntime(),
      }),
    ], {
      clientSettings: clientSettings({ sidebarWorkingShelfEnabled: false }),
    }));
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const position = findInSidebar(app, "Implement TUI shell");
    const rows = app.screen();
    const top = rows[position.y - 1] ?? "";
    const middle = rows[position.y] ?? "";
    const after = rows[position.y + 1] ?? "";

    expect(top).toContain("Repo One");
    expect(top).toContain("● Working");
    expect(top).not.toContain("[Repo One]");
    expect(middle).toContain("Implement TUI shell");
    expect(after).toContain("▣");
    expect(after).toContain("O");
    expect(sidebarText(app)).not.toContain("[main]");
    expect(sidebarText(app)).not.toContain("[Repo One]");
  });

  test("expands the bottom line for terminal, subagent, pull request, and issue metadata", () => {
    const harness = cardHarness([
      makeThread("t1", "Metadata thread", {
        modelLabel: "gpt-5",
        branch: "feature/cards",
        runningTerminalCount: 2,
        runningSubagentCount: 1,
        pullRequestNumber: 42,
        pullRequestState: "open",
        linkedIssueCount: 3,
      }),
    ]);
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const position = findInSidebar(app, "Metadata thread");
    const bottom = app.screen()[position.y + 1] ?? "";

    expect(bottom).toContain("▸_ 2");
    expect(bottom).toContain("◈ 1");
    expect(bottom).toContain("#42");
    expect(bottom).toContain("⊙ 3");
    expect(bottom).not.toContain("[feature/cards]");
  });

  test("shows the environment label when multiple environments are present", () => {
    const harness = cardHarness(
      [makeThread("t1", "Environment thread", { modelLabel: "gpt-5" })],
      {
        environments: [
          { environmentId: "env", label: "Local Mac", phase: "connected" },
          { environmentId: "env-remote", label: "Build VPS", phase: "connected" },
        ],
      },
    );
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const position = findInSidebar(app, "Environment thread");
    const bottom = app.screen()[position.y + 1] ?? "";

    expect(bottom).toContain("Local Mac");
  });

  test("keeps branch hidden by default and renders it cleanly when placed on the bottom line", () => {
    const harness = cardHarness(
      [
        makeThread("t1", "Branch layout thread", {
          branch: "feature/cards",
          modelLabel: "gpt-5",
        }),
      ],
      {
        clientSettings: clientSettings({
          sidebarRowLayout: {
            bottom: ["branch", "spacer", "agents"],
          },
        }),
      },
    );
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const position = findInSidebar(app, "Branch layout thread");
    const bottom = app.screen()[position.y + 1] ?? "";

    expect(bottom).toContain("⎇ feature/cards");
    expect(bottom).not.toContain("[feature/cards]");
  });

  test("clicking the top, middle, or bottom row of a card selects the same thread", () => {
    const harness = cardHarness([
      makeThread("t1", "Clickable card", {
        modelLabel: "gpt-5",
        runningTerminalCount: 1,
      }),
    ]);
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const position = findInSidebar(app, "Clickable card");

    for (const y of [position.y - 1, position.y, position.y + 1]) {
      harness.calls.length = 0;
      app.click(position.x, y);
      expect(harness.calls).toContainEqual(["selectThread", "t1"]);
    }
  });


  test("wraps a configured title onto one additional card row", () => {
    const title = "Wrap alpha beta gamma delta epsilon zeta eta theta iota omega";
    const harness = cardHarness(
      [makeThread("t1", title, { modelLabel: "gpt-5" })],
      {
        clientSettings: clientSettings({
          sidebarRowLayout: {
            middle: ["title:wrap"],
          },
        }),
      },
    );
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const position = findInSidebar(app, "Wrap alpha");
    const continuation = app.screen()[position.y + 1] ?? "";

    expect(continuation).toContain("omega");
    expect(continuation).not.toContain("⊙");
  });

  test("paints the selected card across every row and creates a thread from the project plus button", () => {
    const harness = cardHarness(
      [
        makeThread("t1", "Highlighted card", {
          modelLabel: "gpt-5",
          pullRequestNumber: 7,
          pullRequestState: "open",
        }),
      ],
      { activeProjectId: "p1", activeThreadId: "t1" },
    );
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const position = findInSidebar(app, "Highlighted card");
    app.click(position.x, position.y);

    for (const y of [position.y - 1, position.y, position.y + 1]) {
      const expectedBg = app.cell(1, y).bg;
      for (let x = 1; x <= 42; x += 1) {
        expect(app.cell(x, y).bg).toBe(expectedBg);
      }
    }

    const plus = findInSidebar(app, "[+]");
    app.click(plus.x, plus.y);
    expect(harness.calls).toContainEqual(["createThread", "p1"]);
  });

  test("emits Kitty graphics sequences for project and provider icons", () => {
    const harness = cardHarness([
      makeThread("t1", "Graphics card", {
        provider: "gemini",
        providerStack: ["gemini"],
      }),
    ]);
    const app = createTestApp({
      columns: 100,
      rows: 24,
      mouse: true,
      graphics: true,
      view: (frame) => renderT3App(frame, harness.state, harness.actions),
    });
    app.screen();
    const graphics = app.graphics();

    expect(graphics).toContain("\x1b_G");
    expect((graphics.match(/\x1b_G/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  test("preserves inbox shelves, boring project grouping, and variable-height keyboard scrolling", () => {
    const rawThreads = [
      rawThread("pinned", { title: "Pinned thread", pinnedAt: BASE, pinOrderKey: "1" }),
      rawThread("active", { title: "Active thread", activeOrderKey: "1" }),
      ...Array.from({ length: 8 }, (_, index) =>
        rawThread(`settled-${index}`, {
          title: `Settled ${index}`,
          settledOverride: "settled",
          settledAt: BASE,
          pullRequests: [
            {
              host: "github.com",
              repository: "acme/repo",
              number: index + 1,
              url: "https://github.com/acme/repo/pull/1",
              source: "manual",
              linkedAt: BASE,
              snapshot: null,
              stack: null,
            },
          ],
        }),
      ),
    ];
    const harness = createHarness({
      ...rawState(rawThreads, {
        clientSettings: clientSettings({ boringSidebarEnabled: false, sidebarWorkingShelfEnabled: false }),
      }),
    });
    harness.actions.updateClientSettings = (patch) => {
      harness.calls.push(["updateClientSettings", patch]);
      harness.state = {
        ...harness.state,
        clientSettings: clientSettings({ ...harness.state.clientSettings, ...patch }),
      };
    };
    const app = createUiTestApp(harness, { columns: 100, rows: 22 });
    let sidebar = sidebarText(app);
    expect(sidebar).not.toContain("Pinned (");
    expect(sidebar).not.toContain("Active (");
    expect(sidebar).toContain("Settled  8");
    expect(sidebar).not.toContain("[Repo One]");

    const settledShelf = findInSidebar(app, "Settled  8");
    app.click(settledShelf.x, settledShelf.y);
    const firstSettled = findInSidebar(app, "Settled 0");
    expect(app.screen()[firstSettled.y + 1] ?? "").toContain("Settled 1");
    app.click(firstSettled.x, firstSettled.y);
    for (let index = 0; index < 7; index += 1) app.press("down");
    const last = findInSidebar(app, "Settled 7");
    expect((app.screen()[last.y - 1] ?? "").length).toBeGreaterThan(0);

    app.press("home");
    app.press("g");
    sidebar = sidebarText(app);
    expect(sidebar).toContain("Repo One");
    expect(sidebar).toContain("[+]");
    const nested = findInSidebar(app, "Active thread");
    expect(app.screen()[nested.y] ?? "").not.toContain("Repo One");
  });

  test("wheel scrolling moves the variable-height list without moving the cursor selection", () => {
    const threads = Array.from({ length: 10 }, (_, index) =>
      makeThread(`t${index}`, `Wheel thread ${index}`, {
        modelLabel: "gpt-5",
        pullRequestNumber: index + 1,
        pullRequestState: "open",
      }),
    );
    const harness = cardHarness(threads);
    const app = createUiTestApp(harness, { columns: 100, rows: 20 });
    const before = sidebarText(app);
    const first = findInSidebar(app, "Wheel thread 0");
    const wheelPosition = findInSidebar(app, "Wheel thread 2");

    app.wheel(wheelPosition.x, wheelPosition.y, "down");
    app.wheel(wheelPosition.x, wheelPosition.y, "down");

    const after = sidebarText(app);
    expect(after).not.toBe(before);
    expect(after).not.toContain("Wheel thread 0");
    expect(first.y).toBeGreaterThan(0);
  });


  test("renders snoozed and settled inbox rows as dense one-line slim rows", () => {
    const threads = [
      rawThread("active", { title: "Active card", activeOrderKey: "1" }),
      rawThread("snoozed", {
        title: "Snoozed slim",
        snoozedUntil: "2999-01-01T00:00:00.000Z",
        snoozedAt: BASE,
      }),
      rawThread("settled", { title: "Settled slim", settledOverride: "settled", settledAt: BASE }),
    ];
    const harness = createHarness(rawState(threads, {
      clientSettings: clientSettings({ boringSidebarEnabled: false, sidebarWorkingShelfEnabled: false }),
    }));
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const settledShelf = findInSidebar(app, "Settled  1");
    app.click(settledShelf.x, settledShelf.y);
    const active = findInSidebar(app, "Active card");
    const snoozed = findInSidebar(app, "Snoozed slim");
    const settled = findInSidebar(app, "Settled slim");
    expect(active.y + 1).not.toBe(snoozed.y);
    expect(Math.abs(snoozed.y - settled.y)).toBeLessThanOrEqual(2);
    expect(app.screen()[snoozed.y] ?? "").toContain("Snoozed slim");
    expect(app.screen()[snoozed.y + 1] ?? "").not.toContain("▣ env");
  });

  test("renders boring project rows as folder or folder-multiline variants", () => {
    const threads = [
      rawThread("one", { title: "Folder one", activeOrderKey: "1" }),
      rawThread("two", { title: "Folder two", activeOrderKey: "2" }),
    ];
    const compact = createHarness(rawState(threads, {
      clientSettings: clientSettings({ boringSidebarEnabled: true, boringSidebarMultilineRows: false }),
    }));
    const compactApp = createUiTestApp(compact, { columns: 100, rows: 24 });
    const one = findInSidebar(compactApp, "Folder one");
    const two = findInSidebar(compactApp, "Folder two");
    expect(two.y - one.y).toBe(1);

    const multiline = createHarness(rawState(threads, {
      clientSettings: clientSettings({ boringSidebarEnabled: true, boringSidebarMultilineRows: true }),
    }));
    const multilineApp = createUiTestApp(multiline, { columns: 100, rows: 24 });
    const multiOne = findInSidebar(multilineApp, "Folder one");
    const multiTwo = findInSidebar(multilineApp, "Folder two");
    expect(multiTwo.y - multiOne.y).toBe(2);
    expect(multilineApp.screen()[multiOne.y] ?? "").not.toContain("Repo One");
  });

  test("keeps filter clicks focused after variable-height rows are clipped by scrolling", () => {
    const threads = Array.from({ length: 9 }, (_, index) =>
      makeThread(`t${index}`, `Clipped thread ${index}`, {
        modelLabel: "gpt-5",
        pullRequestNumber: index + 1,
        pullRequestState: "open",
      }),
    );
    const harness = cardHarness(threads);
    const app = createUiTestApp(harness, { columns: 100, rows: 18 });
    const row = findInSidebar(app, "Clipped thread 2");
    app.wheel(row.x, row.y, "down");
    const filter = findInSidebar(app, "Search");
    app.click(1, filter.y);
    app.type("nothing-matches");
    expect(sidebarText(app)).not.toContain("Clipped thread 0");
  });

  test("sidebar header controls, filter clear, and row action trigger are mouse clickable", () => {
    const harness = createHarness(rawState([
      rawThread("active", { title: "Mouse row", activeOrderKey: "1" }),
    ], {
      clientSettings: clientSettings({ boringSidebarEnabled: false, sidebarWorkingShelfEnabled: false }),
    }));
    harness.actions.updateClientSettings = (patch) => {
      harness.calls.push(["updateClientSettings", patch]);
      harness.state = {
        ...harness.state,
        clientSettings: clientSettings({ ...harness.state.clientSettings, ...patch }),
      };
    };
    harness.actions.openThreadSearch = () => harness.calls.push(["openThreadSearch"]);
    harness.actions.openNewThreadDialog = () => harness.calls.push(["openNewThreadDialog"]);
    harness.actions.pinThread = (threadId, pinned) => harness.calls.push(["pinThread", threadId, pinned]);
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });

    const scopeTrigger = findInSidebar(app, "[◫]");
    app.click(scopeTrigger.x + 1, scopeTrigger.y);
    const foldersBtn = findInSidebar(app, "[Folders]", 100);
    app.click(foldersBtn.x + 1, foldersBtn.y);
    expect(harness.calls).toContainEqual(["updateClientSettings", { boringSidebarEnabled: true }]);
    app.press("escape");

    const create = findInSidebar(app, "[+]");
    app.click(create.x, create.y);
    expect(harness.calls).toContainEqual(["openNewThreadDialog"]);

    const filter = findInSidebar(app, "Search");
    app.click(filter.x, filter.y);
    app.type("Mouse row");
    const clear = findInSidebar(app, "[×]");
    app.click(clear.x + 1, clear.y);
    expect(sidebarText(app)).toContain("Mouse row");
    expect(sidebarText(app)).not.toContain("[×]");

    const row = findInSidebar(app, "Mouse row");
    app.click(row.x, row.y);
    const trigger = findInSidebar(app, "[⋯]");
    app.click(trigger.x + 1, trigger.y);
    expect(sidebarText(app)).toContain("Pin thread");
  });

  test("renders upstream status words, day-only timestamps, and working durations", () => {
    const now = Date.now();
    const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
    const threads = [
      rawThread("setup", {
        title: "Setup row",
        activeOrderKey: "1",
        runtime: { ...workingRuntime(iso(20_000)), status: "preparing" },
      }),
      rawThread("limited", {
        title: "Limited row",
        activeOrderKey: "2",
        runtime: { ...workingRuntime(iso(30_000)), status: "failed", lastErrorClass: "usage_limit" },
      }),
      rawThread("woke", {
        title: "Woke row",
        snoozedUntil: iso(60_000),
        snoozedAt: iso(3_600_000),
      }),
      rawThread("old", {
        title: "Old row",
        activeOrderKey: "4",
        updatedAt: iso(45 * 24 * 60 * 60 * 1000),
      }),
      rawThread("working", {
        title: "Duration row",
        activeOrderKey: "3",
        runtime: workingRuntime(iso(65_000)),
      }),
    ];
    const harness = createHarness(rawState(threads, {
      clientSettings: clientSettings({ boringSidebarEnabled: false }),
    }));
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    const sidebar = sidebarText(app);
    expect(sidebar).toContain("Setting up");
    expect(sidebar).toContain("Limited");
    expect(sidebar).toContain("Woke");
    expect(sidebar).toContain("45d");
    expect(sidebar).toMatch(/Working 1m/);
  });

  test("24-col sidebar [◫] and [+] clicks do not collide with Search", () => {
    const harness = createHarness(rawState([rawThread("t1", { title: "Narrow row" })], {
      clientSettings: clientSettings({ boringSidebarEnabled: false }),
    }));
    harness.actions.openNewThreadDialog = () => harness.calls.push(["openNewThreadDialog"]);
    const app = createTestApp({
      columns: 26,
      rows: 20,
      mouse: true,
      view: (frame) => {
        const styles = createT3Styles(frame);
        renderSidebar(frame, frame.rect, harness.state, harness.actions, styles);
      },
    });
    const text = sidebarText(app, 26);
    expect(text).toContain("Search");
    expect(text).toContain("[◫]");
    expect(text).toContain("[+]");

    const create = findInSidebar(app, "[+]", 26);
    app.click(create.x, create.y);
    expect(harness.calls).toContainEqual(["openNewThreadDialog"]);

    const scope = findInSidebar(app, "[◫]", 26);
    app.click(scope.x + 1, scope.y);
    expect(app.screen().join("\n")).toContain("All projects");
  });

  test("[⋯] click on row 2 or bottom row selects thread without opening menu", () => {
    const harness = cardHarness([
      makeThread("t1", "First card", {
        branch: "feat/one",
        provider: "claude",
        runningTerminalCount: 1,
      }),
      makeThread("t2", "Second card", {
        branch: "feat/two",
        provider: "codex",
        runningTerminalCount: 2,
      }),
    ], {
      activeThreadId: "t1",
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const first = findInSidebar(app, "First card");
    const firstTrigger = findInSidebar(app, "[⋯]");
    app.click(firstTrigger.x + 1, first.y + 1);
    expect(sidebarText(app)).not.toContain("Pin thread");

    const second = findInSidebar(app, "Second card");
    app.click(firstTrigger.x + 1, second.y + 1);
    expect(harness.state.activeThreadId).toBe("t2");
    expect(sidebarText(app)).not.toContain("Pin thread");
  });

  test("uniform bg on collapsed folder header status dot and hovered folder-multiline rows", () => {
    const threads = [
      rawThread("t1", {
        title: "Needs input",
        runtime: workingRuntime(NOW),
      }),
    ];
    const harness = createHarness(rawState(threads, {
      activeProjectId: "p1",
      clientSettings: clientSettings({
        boringSidebarEnabled: true,
        boringSidebarMultilineRows: true,
      }),
    }));
    harness.actions.pinThread = (threadId, pinned) => harness.calls.push(["pinThread", threadId, pinned]);
    const app = createTestApp({
      columns: 40,
      rows: 20,
      mouse: true,
      view: (frame) => {
        const styles = createT3Styles(frame);
        renderSidebar(frame, frame.rect, harness.state, harness.actions, styles);
      },
    });
    const projectRow = findInSidebar(app, "Repo One", 40);
    app.click(projectRow.x, projectRow.y);
    const collapsedRow = findInSidebar(app, "●", 40);
    const cellBg = (x: number, y: number) => {
      const styleId = app.frame.cells.styles[y * app.frame.cells.columns + x] ?? 0;
      return app.frame.styles.backgrounds[styleId] ?? -1;
    };
    const rowBg = cellBg(projectRow.x, projectRow.y);
    expect(rowBg).not.toBe(-1);
    expect(cellBg(collapsedRow.x, collapsedRow.y)).toBe(rowBg);

    app.click(projectRow.x, projectRow.y);
    const metaRow = findInSidebar(app, "▣ env", 40);
    app.wheel(metaRow.x, metaRow.y, "up");
    expect(cellBg(metaRow.x, metaRow.y)).toBe(cellBg(metaRow.x, metaRow.y - 1));
  });

  test("folder-multiline clipped at top still renders row 2 metadata", () => {
    const threads = Array.from({ length: 6 }, (_, index) =>
      rawThread(`t-${index}`, {
        title: `Folder row ${index}`,
        activeOrderKey: String(index + 1),
        branch: `feat/branch-${index}`,
      }),
    );
    const harness = createHarness(rawState(threads, {
      clientSettings: clientSettings({
        boringSidebarEnabled: true,
        boringSidebarMultilineRows: true,
      }),
    }));
    const app = createTestApp({
      columns: 40,
      rows: 10,
      mouse: true,
      view: (frame) => {
        const styles = createT3Styles(frame);
        renderSidebar(frame, frame.rect, harness.state, harness.actions, styles);
      },
    });
    const first = findInSidebar(app, "Folder row 0", 40);
    app.wheel(first.x, first.y, "down");
    app.wheel(first.x, first.y, "down");
    expect(sidebarText(app, 40)).not.toContain("Folder row 2");
    expect(app.screen()[3]).toContain("▣ env");
    expect(sidebarText(app, 40)).toContain("Folder row 3");
  });

  test("filter Input.Field supports cursor click placement and [×] clear without overlap", () => {
    const harness = cardHarness([
      makeThread("t1", "alpha"),
      makeThread("t2", "aXlpha"),
    ]);
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const filter = findInSidebar(app, "Search");
    app.click(filter.x, filter.y);
    app.type("alpha");
    const typed = findInSidebar(app, "alpha");
    const clear = findInSidebar(app, "[×]");
    expect(typed.x + "alpha".length).toBeLessThan(clear.x);

    app.click(typed.x + 1, typed.y);
    app.type("X");
    expect(sidebarText(app)).toContain("aXlpha");

    const clearAfter = findInSidebar(app, "[×]");
    app.click(clearAfter.x + 1, clearAfter.y);
    expect(sidebarText(app)).not.toContain("[×]");
    expect(sidebarText(app)).toContain("alpha");
  });

});
