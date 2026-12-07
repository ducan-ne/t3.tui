import { describe, expect, test } from "bun:test";
import { createParityHarness, mountParityApp } from "../parity/harness.ts";
import { parsePatch } from "../../src/diff/parser.ts";
import { createTerminalEmulator } from "../../src/terminal/emulator.ts";
import {
  createHeavyDiffFiles,
  createHeavyWorkspaceOverrides,
  measureSamples,
  reportPerf,
} from "./fixtures.ts";

describe("t3.tui performance regression suite", () => {
  test("B1: full shell steady-state redraw and resize stay within frame budget", () => {
    const harness = createParityHarness(createHeavyWorkspaceOverrides());
    const app = mountParityApp(harness, { columns: 160, rows: 40 });

    const steady = measureSamples(40, () => {
      app.frame.redraw();
      app.screen();
    });
    reportPerf("B1 full-shell steady-state (160x40, 300 threads, 100 msgs)", steady);
    // Assert p50 with headroom for busy dev machines while catching O(N^2) regressions or stalls.
    expect(steady.p50Ms).toBeLessThan(40);

    const resize = measureSamples(
      20,
      (i) => {
        if (i % 2 === 0) app.resize(80, 24);
        else app.resize(160, 40);
      },
      2,
    );
    reportPerf("B1 full-shell resize (160x40 <-> 80x24)", resize);
    expect(resize.p50Ms).toBeLessThan(50);
  });

  test("B2: composer keystroke and autocomplete (/, $, @) stay responsive under heavy workspace", () => {
    const harness = createParityHarness(createHeavyWorkspaceOverrides({
      workspaceFileCount: 400,
      skillCount: 50,
    }));
    const app = mountParityApp(harness, { columns: 140, rows: 36 });

    const typingChars = "hello world perf check".split("");
    const typing = measureSamples(
      typingChars.length,
      (i) => {
        app.type(typingChars[i]!);
      },
      2,
    );
    reportPerf("B2 composer plain typing", typing);
    expect(typing.p50Ms).toBeLessThan(40);

    const triggers = ["/mod", "$perf", "@module"];
    const autocomplete = measureSamples(
      triggers.length * 4,
      (i) => {
        const query = triggers[i % triggers.length]!;
        harness.setState((s) => ({ ...s, composerDraft: "" }));
        app.frame.redraw();
        app.type(query);
      },
      1,
    );
    reportPerf("B2 composer autocomplete (/, $, @ with 400 files + 50 skills)", autocomplete);
    expect(autocomplete.p50Ms).toBeLessThan(150);
  });

  test("B3: long 100-message markdown transcript scroll stays smooth with render caching", () => {
    const harness = createParityHarness(createHeavyWorkspaceOverrides({
      messageCount: 100,
      threadCount: 50,
    }));
    const app = mountParityApp(harness, { columns: 140, rows: 36 });

    const scroll = measureSamples(
      30,
      (i) => {
        app.press(i % 2 === 0 ? "pageup" : "pagedown");
      },
      3,
    );
    reportPerf("B3 transcript scroll (100 rich markdown+tool msgs)", scroll);
    expect(scroll.p50Ms).toBeLessThan(40);
  });

  test("B4: large diff parsing (30 files) and Right Panel Diff/Files tree render stay fast", () => {
    const diffFiles = createHeavyDiffFiles(30);
    const parseStats = measureSamples(
      10,
      () => {
        let totalHunks = 0;
        for (const f of diffFiles) {
          const parsed = parsePatch(f.patch);
          totalHunks += parsed[0]?.hunks.length ?? 0;
        }
        expect(totalHunks).toBe(90);
      },
      1,
    );
    reportPerf("B4 parsePatch (30 files, 90 hunks)", parseStats);
    expect(parseStats.p50Ms).toBeLessThan(120);

    const harness = createParityHarness({
      ...createHeavyWorkspaceOverrides({ diffFileCount: 30, workspaceFileCount: 400 }),
      diffDrawerVisible: true,
    });
    const app = mountParityApp(harness, { columns: 160, rows: 40 });

    const panelRedraw = measureSamples(30, () => {
      app.frame.redraw();
      app.screen();
    });
    reportPerf("B4 right-panel diff + 400 workspace files redraw", panelRedraw);
    expect(panelRedraw.p50Ms).toBeLessThan(50);
  });

  test("B5: sidebar navigation and search across 300 threads stay within budget", () => {
    const harness = createParityHarness(createHeavyWorkspaceOverrides({
      projectCount: 30,
      threadCount: 300,
      messageCount: 10,
    }));
    const app = mountParityApp(harness, { columns: 140, rows: 36 });

    const nav = measureSamples(
      25,
      (i) => {
        const nextIdx = i % 30;
        harness.setState((s) => ({
          ...s,
          activeThreadId: `thread-${nextIdx}`,
        }));
        app.frame.redraw();
        app.screen();
      },
      2,
    );
    reportPerf("B5 sidebar thread switching (300 threads, 30 projects)", nav);
    expect(nav.p50Ms).toBeLessThan(50);
  });

  test("B6: terminal emulator processes 256 KB ANSI/SGR + Unicode stream at high throughput", () => {
    const emulator = createTerminalEmulator({
      cols: 120,
      rows: 36,
      scrollbackLines: 2000,
    });
    const line = "\x1b[38;2;120;200;255m[INFO]\x1b[0m \x1b[1mworker-01\x1b[0m processed batch ✓ tiếng Việt 0123456789abcdef\r\n";
    const chunk = line.repeat(256); // ~24 KB per chunk
    const chunksPerRun = 11; // ~264 KB per run
    const totalBytes = Buffer.byteLength(chunk) * chunksPerRun;

    const vt = measureSamples(
      5,
      () => {
        for (let c = 0; c < chunksPerRun; c += 1) emulator.write(chunk);
        const snap = emulator.snapshot();
        expect(snap.lines.length).toBeGreaterThan(0);
      },
      1,
    );
    const mbPerSec = (totalBytes / (1024 * 1024)) / Math.max(0.0001, vt.p50Ms / 1000);
    reportPerf("B6 terminal emulator 256KB ANSI+Unicode", vt, `backend=${emulator.backendName} throughput=${mbPerSec.toFixed(1)} MB/s`);
    emulator.dispose();
    expect(vt.p50Ms).toBeLessThan(250);
  });

  test("B7: steady-state redraw loop keeps heap growth bounded (no leak)", () => {
    const harness = createParityHarness(createHeavyWorkspaceOverrides({
      projectCount: 15,
      threadCount: 120,
      messageCount: 40,
      diffFileCount: 15,
    }));
    const app = mountParityApp(harness, { columns: 140, rows: 36 });

    // Warm up caches before snapshotting heap.
    for (let i = 0; i < 10; i += 1) {
      app.frame.redraw();
      app.screen();
    }
    if (typeof Bun !== "undefined" && typeof Bun.gc === "function") Bun.gc(true);
    const beforeHeapMb = process.memoryUsage().heapUsed / (1024 * 1024);

    for (let i = 0; i < 80; i += 1) {
      app.frame.redraw();
      app.screen();
    }
    if (typeof Bun !== "undefined" && typeof Bun.gc === "function") Bun.gc(true);
    const afterHeapMb = process.memoryUsage().heapUsed / (1024 * 1024);
    const deltaMb = afterHeapMb - beforeHeapMb;

    if (process.env.T3_PERF_REPORT === "1") {
      console.log(
        `[PERF] B7 steady-state heap (80 frames): before=${beforeHeapMb.toFixed(1)}MB after=${afterHeapMb.toFixed(1)}MB delta=${deltaMb >= 0 ? "+" : ""}${deltaMb.toFixed(2)}MB`,
      );
    }
    expect(deltaMb).toBeLessThan(35);
  });
});
