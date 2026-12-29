import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeHighlightedMarkdown } from "../../src/diff/markdownHighlight.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../../src/state/rightPanelStore.ts";
import { buildSettingsRows } from "../../src/ui/settings/catalog.ts";
import type { T3AppRenderOptions, TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const workspace = mkdtempSync(join(tmpdir(), "t3-tui-file-preview-"));
mkdirSync(join(workspace, "src"));
writeFileSync(join(workspace, "src/app.ts"), Array.from({ length: 80 }, (_, index) => `const line${index + 1} = ${index + 1};`).join("\n"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const renderOptions: T3AppRenderOptions = {
  renderMarkdownLines: (source, columns, frame, _highlighter, options) =>
    createNativeHighlightedMarkdown(frame.styles, frame.theme).lines(source, columns, options),
};

function open(clientSettings: Record<string, unknown> = {}) {
  const at = "2026-01-01T00:00:00.000Z";
  const harness = createHarness({
    sidebarVisible: false,
    messages: [],
    feedEntries: [{
      type: "message",
      id: "a1",
      createdAt: at,
      message: { id: "a1", role: "assistant", text: `See [app.ts](${workspace}/src/app.ts#L40) now`, attachments: [], runId: "run-1", streaming: false, visibility: "visible" },
    }] as never,
  });
  harness.state = {
    ...harness.state,
    projects: harness.state.projects.map((project) => ({ ...project, workspaceRoot: workspace })),
    threads: harness.state.threads.map(({ worktreePath: _worktreePath, ...thread }) => thread),
    clientSettings: { ...harness.state.clientSettings, ...clientSettings } as TuiAppState["clientSettings"],
  };
  const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions });
  const link = app.find("app.ts");
  if (!link) throw new Error(screenText(app));
  app.click(link.x + 1, link.y);
  app.frame.redraw();
  const panelFile = () =>
    getRightPanelStoreForIntegrationKey(harness.actions)
      .surfaces(rightPanelThreadKeyFor(harness.state))
      .find((surface) => surface.kind === "file");
  return { app, harness, panelFile };
}

describe("chat file links", () => {
  test("open the file in a dialog at the linked line, leaving the side panel as it is", () => {
    const { app, harness, panelFile } = open();
    expect(harness.state.modal).toMatchObject({ kind: "file-preview", relativePath: "src/app.ts", line: 40 });
    expect(screenText(app)).toContain("src/app.ts");
    expect(screenText(app)).toContain("const line40 = 40;");
    expect(panelFile()).toBeUndefined();
    expect(harness.calls.some(([name]) => name === "toggleDiffDrawer")).toBe(false);
    app.press("escape");
    expect(harness.state.modal).toEqual({ kind: "none" });
  });

  test("the dialog scrolls with the wheel and the arrow keys", () => {
    const { app } = open();
    const row = app.find("const line40 = 40;")!;
    for (let tick = 0; tick < 12; tick += 1) app.wheel(row.x, row.y, "down");
    app.frame.redraw();
    expect(screenText(app)).toContain("const line70 = 70;");
    for (let tick = 0; tick < 30; tick += 1) app.press("up");
    app.frame.redraw();
    expect(screenText(app)).toContain("const line46 = 46;");
    expect(screenText(app)).not.toContain("const line70 = 70;");
  });

  test("the dialog hands the file over to the side panel", () => {
    const { app, harness, panelFile } = open();
    const button = app.find("[Open in side panel]");
    expect(button).not.toBeNull();
    app.click(button!.x + 1, button!.y);
    expect(harness.state.modal).toEqual({ kind: "none" });
    expect(panelFile()).toMatchObject({ relativePath: "src/app.ts", revealLine: 40 });
    expect(harness.calls).toContainEqual(["toggleDiffDrawer"]);
  });

  test("the side panel setting opens the file there directly", () => {
    const { harness, panelFile } = open({ fileLinkOpenTarget: "panel" });
    expect(harness.state.modal).toEqual({ kind: "none" });
    expect(panelFile()).toMatchObject({ relativePath: "src/app.ts", revealLine: 40 });
  });

  test("the Chat settings offer where they open, dialog by default", () => {
    const harness = createHarness({ modal: { kind: "settings" } });
    const row = buildSettingsRows(harness.state, harness.actions).find((candidate) => candidate.id === "client.fileLinkOpenTarget");
    expect(row).toMatchObject({ category: "chat", label: "Open file links in", choiceLabels: ["Dialog", "Side panel"], valueText: "Dialog" });
  });
});
