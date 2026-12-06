import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { detectBasicComposerTrigger } from "../src/composer/index.ts";
import { resolveTuiConfigDir } from "../src/platform/index.ts";
import { createLocalTuiStore } from "../src/state/index.ts";
import { T3Connection, T3Shared, T3State, T3WorkLog } from "../src/t3-bridge/index.ts";
import { renderT3App } from "../src/ui/index.ts";

describe("t3.tui base scaffold smoke tests", () => {
  test("t3-bridge resolves @t3tools/* workspace packages cleanly", () => {
    expect(typeof T3Connection.Connection.layerWithOptions).toBe("function");
    expect(typeof T3Shared.ComposerTrigger.detectComposerPullRequestTrigger).toBe("function");
    expect(typeof T3Shared.ToolActivity.classifyToolActivity).toBe("function");
    expect(typeof T3State.ShellState).toBe("object");
    expect(typeof T3WorkLog.ToolPresentation.extractToolActivityPresentation).toBe("function");
  });

  test("platform config directory stays isolated from ~/.t3/userdata", () => {
    const dir = resolveTuiConfigDir({ T3_HOME: "/tmp/test-t3" });
    expect(dir).toBe("/tmp/test-t3/tui");
    const explicit = resolveTuiConfigDir({ T3_TUI_CONFIG_DIR: "/tmp/custom-tui" });
    expect(explicit).toBe("/tmp/custom-tui");
  });

  test("composer trigger bridge detects PR triggers via @t3tools/shared", () => {
    const trigger = detectBasicComposerTrigger("check #123", 10);
    expect(trigger?.kind).toBe("pull-request");
    expect(trigger?.query).toBe("123");
  });

  test("vercel-labs/tui renders T3 shell headlessly via createTestApp", () => {
    const store = createLocalTuiStore();
    const app = createTestApp({
      columns: 100,
      rows: 24,
      view: (frame) => renderT3App(frame, store.getState(), store.actions),
    });

    expect(app.screen().join("\n")).toContain("T3 Code");
    expect(app.screen().join("\n")).toContain("Projects & Threads");

    app.type("hello t3");
    app.press("enter");
    expect(app.screen().join("\n")).toContain("hello t3");

    store.dispose();
  });
});
