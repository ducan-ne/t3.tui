import { describe, expect, test } from "bun:test";
import { widthOf, type Rect } from "tui";

import { resolveAppLayout } from "../../src/ui/layout.ts";
import type {
  ProjectSummary,
  ThreadActivityStatus,
  ThreadFeedMessage,
  ThreadSummary,
  TuiAppState,
  WorkspaceViewKind,
} from "../../src/ui/types.ts";
import {
  createParityHarness,
  mountParityApp,
  type ParityHarness,
  type ParityTestApp,
} from "../parity/harness.ts";
import {
  arbBool,
  arbInt,
  arbMultilingualText,
  arbPick,
  arbTerminalSize,
  runOracle,
  type OracleStepContext,
  type OracleTerminalSize,
} from "./oracleKit.ts";

const exactResizeTransitions = [
  { columns: 120, rows: 34, band: "standard" },
  { columns: 68, rows: 22, band: "narrow" },
  { columns: 95, rows: 30, band: "standard" },
  { columns: 48, rows: 18, band: "narrow" },
  { columns: 160, rows: 44, band: "wide" },
] as const satisfies readonly OracleTerminalSize[];

interface GeometryFixture {
  readonly harness: ParityHarness;
  readonly threadIds: readonly string[];
}

function transcriptFor(title: string, oracle: OracleStepContext): readonly ThreadFeedMessage[] {
  const multilingual = Array.from({ length: 8 }, () => arbMultilingualText(oracle.rng)).join("\n\n");
  const longCode = `const vietnamese = "Đại chiến 3 phe trong hẻm núi"; const nfd = "${"Korsak phá tan đội dự bị".normalize("NFD")}"; const cjk="日本語テスト"; const emoji="🔥🚀👩‍💻";`;
  return [
    {
      id: `user-${title}`,
      role: "user",
      text: `Please inspect ${title}. ${arbMultilingualText(oracle.rng)}`,
      timestamp: "2026-12-05T12:00:00.000Z",
    },
    {
      id: `assistant-${title}`,
      role: "assistant",
      streaming: oracle.rng() < 0.35,
      timestamp: "2026-12-05T12:00:04.000Z",
      text: [
        `# ${title}`,
        multilingual,
        "```ts",
        longCode.repeat(3),
        "export const box = \"┌───────────────────────────────┐\";",
        "```",
        "| Vietnamese | CJK | Emoji | URL |",
        "| --- | --- | --- | --- |",
        `| Đại chiến 3 phe trong hẻm núi | 日本語テスト | 🔥🚀👩‍💻 | https://example.com/${"x".repeat(140)} |`,
        "A very long unbroken alphanumeric_and_underscore_ribbon_".repeat(4),
      ].join("\n"),
    },
  ];
}

function createGeometryFixture(oracle: OracleStepContext): GeometryFixture {
  const nfcOne = "Đại chiến 3 phe trong hẻm núi";
  const nfcTwo = "Korsak phá tan đội dự bị";
  const titles = [
    nfcOne,
    nfcTwo,
    nfcOne.normalize("NFD"),
    nfcTwo.normalize("NFD"),
    "日本語テスト: terminal resize",
    "🔥🚀👩‍💻 emoji launch thread",
    "┌─ box drawing ─┐ layout rules",
    `https://example.com/${"long-url-path/".repeat(10)}?q=${"ü".repeat(40)}`,
    arbMultilingualText(oracle.rng),
  ];
  const statuses: readonly ThreadActivityStatus[] = [
    "idle",
    "working",
    "waiting_approval",
    "waiting_input",
    "error",
    "settled",
  ];
  const threads: ThreadSummary[] = titles.map((title, index) => ({
    id: `thread-${index}`,
    projectId: index < 5 ? "project-main" : index < 8 ? "project-web" : "project-ops",
    environmentId: index === 8 ? "env-remote" : "env-local",
    title,
    branch: index % 2 === 0 ? "main" : `oracle/thread-${index}`,
    modelLabel: index % 2 === 0 ? "gpt-5.3" : "claude-sonnet-4.5",
    status: arbPick(oracle.rng, statuses),
    updatedAt: `2026-12-05T12:${String(index).padStart(2, "0")}:00.000Z`,
    unreadCount: arbInt(oracle.rng, 0, 9),
  }));
  const projects: ProjectSummary[] = [
    {
      id: "project-main",
      title: "t3code",
      workspaceRoot: "/workspace/t3code",
      environmentId: "env-local",
      threadIds: threads.filter((thread) => thread.projectId === "project-main").map((thread) => thread.id),
    },
    {
      id: "project-web",
      title: "website",
      workspaceRoot: "/workspace/website",
      environmentId: "env-local",
      threadIds: threads.filter((thread) => thread.projectId === "project-web").map((thread) => thread.id),
    },
    {
      id: "project-ops",
      title: "fleet-ops",
      workspaceRoot: "/workspace/fleet-ops",
      environmentId: "env-remote",
      threadIds: threads.filter((thread) => thread.projectId === "project-ops").map((thread) => thread.id),
    },
  ];
  const transcripts = new Map(threads.map((thread) => [thread.id, transcriptFor(thread.title, oracle)] as const));
  const harness = createParityHarness({
    projects,
    threads,
    activeProjectId: "project-main",
    activeThreadId: threads[0]?.id ?? null,
    messages: transcripts.get(threads[0]?.id ?? "") ?? [],
    workspaceFiles: [
      "src/oracle.ts",
      "src/Đại chiến 3 phe.ts",
      "docs/日本語テスト.md",
      `very/long/path/${"segment/".repeat(12)}file.tsx`,
    ],
  });

  const baseSelectThread = harness.actions.selectThread;
  harness.actions.selectThread = (threadId) => {
    baseSelectThread(threadId);
    const messages = transcripts.get(threadId);
    if (messages !== undefined) {
      harness.setState((current) => ({ ...current, messages }));
    }
  };
  harness.actions.resizeSidebar = (columns) => {
    harness.setState((current) => ({ ...current, sidebarWidth: columns }));
  };
  harness.actions.resizeDiffDrawer = (columns) => {
    harness.setState((current) => ({ ...current, diffDrawerWidth: columns }));
  };
  harness.actions.toggleTerminalDrawer = () => {
    harness.setState((current) => ({
      ...current,
      terminalDrawerVisible: current.terminalDrawerVisible !== true,
    }));
  };
  harness.actions.setActiveView = (view) => {
    harness.setState((current) => ({ ...current, activeView: view }));
  };
  harness.actions.stopActiveRun = () => {
    harness.setState((current) => ({ ...current, activeRunActive: false, canStopRun: false }));
  };
  return { harness, threadIds: threads.map((thread) => thread.id) };
}

function rectContained(rect: Rect, columns: number, rows: number): boolean {
  return (
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.columns >= 0 &&
    rect.rows >= 0 &&
    rect.x + rect.columns <= columns &&
    rect.y + rect.rows <= rows
  );
}

function rectsOverlap(left: Rect, right: Rect): boolean {
  return (
    left.columns > 0 &&
    left.rows > 0 &&
    right.columns > 0 &&
    right.rows > 0 &&
    left.x < right.x + right.columns &&
    right.x < left.x + left.columns &&
    left.y < right.y + right.rows &&
    right.y < left.y + left.rows
  );
}

function assertGeometryLaws(
  app: ParityTestApp,
  state: TuiAppState,
  columns: number,
  rows: number,
): void {
  const screen = app.screen();
  expect(screen.length).toBe(rows);
  for (const [index, line] of screen.entries()) {
    expect(widthOf(line), `screen row ${index} width ${widthOf(line)} <= ${columns}`).toBeLessThanOrEqual(columns);
  }

  const layout = resolveAppLayout({ x: 0, y: 0, columns, rows }, state);
  const allPanes = [
    ["sidebar", layout.sidebar],
    ["thread", layout.thread],
    ["right-panel", layout.diff],
    ["terminal", layout.terminal],
  ] as const;
  for (const [name, rect] of allPanes) {
    expect(
      rectContained(rect, columns, rows),
      `${name} rect ${JSON.stringify(rect)} contained in ${columns}x${rows}`,
    ).toBe(true);
  }

  const nonOverlappingPanes = [
    ...(layout.sidebarMode === "pane" ? [["sidebar", layout.sidebar] as const] : []),
    ["thread", layout.thread] as const,
    ...(layout.diffMode === "pane" ? [["right-panel", layout.diff] as const] : []),
    ...(layout.terminal.columns > 0 && layout.terminal.rows > 0
      ? [["terminal", layout.terminal] as const]
      : []),
  ];
  for (let leftIndex = 0; leftIndex < nonOverlappingPanes.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < nonOverlappingPanes.length; rightIndex += 1) {
      const left = nonOverlappingPanes[leftIndex];
      const right = nonOverlappingPanes[rightIndex];
      if (left === undefined || right === undefined) continue;
      expect(
        rectsOverlap(left[1], right[1]),
        `${left[0]} ${JSON.stringify(left[1])} must not overlap ${right[0]} ${JSON.stringify(right[1])}`,
      ).toBe(false);
    }
  }
}

interface GeometryActionPlan {
  readonly label: string;
  readonly run: () => void;
}

function planGeometryAction(
  oracle: OracleStepContext,
  app: ParityTestApp,
  harness: ParityHarness,
  threadIds: readonly string[],
  columns: number,
  rows: number,
): GeometryActionPlan {
  const action = arbPick(oracle.rng, [
    "selectThread",
    "selectThread",
    "toggleSidebar",
    "toggleRightPanel",
    "commandPalette",
    "workspaceView",
    "terminalDrawer",
    "resizeSidebar",
    "randomClick",
    "randomKey",
    "typeMultilingual",
  ] as const);

  if (action === "selectThread") {
    const threadId = arbPick(oracle.rng, threadIds);
    return {
      label: `selectThread(${threadId})`,
      run: () => harness.actions.selectThread(threadId),
    };
  }
  if (action === "toggleSidebar") {
    return { label: "key(ctrl+b toggleSidebar)", run: () => app.press("ctrl+b") };
  }
  if (action === "toggleRightPanel") {
    return { label: "key(ctrl+d toggleRightPanel)", run: () => app.press("ctrl+d") };
  }
  if (action === "commandPalette") {
    return { label: "key(ctrl+k commandPalette)", run: () => app.press("ctrl+k") };
  }
  if (action === "workspaceView") {
    const view = arbPick(oracle.rng, [
      "threads",
      "pull-requests",
      "issues",
      "usage",
      "workflows",
    ] as const) satisfies WorkspaceViewKind;
    return {
      label: `workspaceView(${view})`,
      run: () => harness.actions.setActiveView?.(view),
    };
  }
  if (action === "terminalDrawer") {
    return { label: "key(ctrl+j terminalDrawer)", run: () => app.press("ctrl+j") };
  }
  if (action === "resizeSidebar") {
    const shortcut = arbBool(oracle.rng) ? "alt+left" : "alt+right";
    return { label: `key(${shortcut} resizeSidebar)`, run: () => app.press(shortcut) };
  }
  if (action === "randomClick") {
    const x = arbInt(oracle.rng, 0, columns - 1);
    const y = arbInt(oracle.rng, 0, rows - 1);
    return { label: `click(${x},${y})`, run: () => app.click(x, y) };
  }
  if (action === "randomKey") {
    const shortcut = arbPick(oracle.rng, ["up", "down", "left", "right", "pageup", "pagedown", "tab", "escape"] as const);
    return { label: `key(${shortcut})`, run: () => app.press(shortcut) };
  }
  const text = Array.from(arbMultilingualText(oracle.rng).replaceAll("\n", " ")).slice(0, 28).join("");
  return { label: `typeMultilingual(${JSON.stringify(text)})`, run: () => app.type(text) };
}

async function runScreenGeometryOracle(oracle: OracleStepContext): Promise<void> {
  const fixture = createGeometryFixture(oracle);
  const initialSize = arbTerminalSize(oracle.rng);
  let currentColumns = initialSize.columns;
  let currentRows = initialSize.rows;
  const app = mountParityApp(fixture.harness, {
    columns: currentColumns,
    rows: currentRows,
    integrated: { highlightBackend: null },
  });

  try {
    app.settle();
    assertGeometryLaws(app, fixture.harness.state, currentColumns, currentRows);
    const resizeStepIndexes: ReadonlyMap<number, OracleTerminalSize> = new Map<number, OracleTerminalSize>([
      [0, exactResizeTransitions[0]],
      [3, exactResizeTransitions[1]],
      [6, exactResizeTransitions[2]],
      [9, exactResizeTransitions[3]],
      [12, exactResizeTransitions[4]],
    ]);

    for (let stepIndex = 0; stepIndex < oracle.steps; stepIndex += 1) {
      const fixedResize = resizeStepIndexes.get(stepIndex);
      const randomResize = fixedResize === undefined && stepIndex > 12 && oracle.rng() < 0.18;
      if (fixedResize !== undefined || randomResize) {
        const target = fixedResize ?? arbTerminalSize(oracle.rng);
        await oracle.step(`resize(${currentColumns}x${currentRows} -> ${target.columns}x${target.rows})`, () => {
          app.resize(target.columns, target.rows);
          currentColumns = target.columns;
          currentRows = target.rows;
          app.settle();
          assertGeometryLaws(app, fixture.harness.state, currentColumns, currentRows);
        });
      } else {
        const plan = planGeometryAction(
          oracle,
          app,
          fixture.harness,
          fixture.threadIds,
          currentColumns,
          currentRows,
        );
        await oracle.step(plan.label, () => {
          plan.run();
          app.settle();
          assertGeometryLaws(app, fixture.harness.state, currentColumns, currentRows);
        });
      }
    }
  } finally {
    app.dispose();
  }
}

describe("screen geometry, Unicode width, and live resize oracle", () => {
  test("Law 1 — rendered rows never overflow and pane-mode layout rectangles stay contained and non-overlapping", async () => {
    await runOracle("screen-geometry-live-resize", { seeds: 25, steps: 32 }, runScreenGeometryOracle);
  }, 60_000);
});
