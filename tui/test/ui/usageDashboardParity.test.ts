import { describe, expect, test } from "bun:test";
import { normalizeUsageRateLimits, normalizeUsageSummary, usageWindowForRange } from "../../src/state/workspaceProjection.ts";
import { createT3Styles, type T3AppRenderOptions } from "../../src/ui/index.ts";
import { renderWorkspaceView } from "../../src/ui/workspaceViews.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const summary = {
  sinceDay: "2026-02-01",
  untilDay: "2026-02-07",
  timeZone: "UTC",
  buckets: [
    { day: "2026-02-01", provider: "claude", model: "sonnet", costUsd: 2, records: 2, sessions: 1, totals: { uncachedInputTokens: 700, cachedInputTokens: 300, cacheCreationTokens: 100, outputTokens: 200, reasoningTokens: 0 } },
    { day: "2026-02-02", provider: "codex", model: "gpt-5", costUsd: 1, records: 1, sessions: 1, totals: { uncachedInputTokens: 500, cachedInputTokens: 500, cacheCreationTokens: 0, outputTokens: 100, reasoningTokens: 0 } },
  ],
  sources: [],
  pricing: {},
  scanDurationMs: 1,
};

describe("usage dashboard parity", () => {
  test("normalizes totals, cache rate, providers, models, and daily series without loss", () => {
    const normalized = normalizeUsageSummary(summary);
    expect(normalized.totals.costUsd).toBe(3);
    expect(normalized.totals.totalTokens).toBe(2400);
    expect(normalized.totals.cacheHitRatio).toBeCloseTo(800 / 2400);
    expect(normalized.providers.map((row) => row.provider)).toEqual(["claude", "codex"]);
    expect(normalized.models[0]).toMatchObject({ model: "sonnet", share: 2 / 3 });
    expect(normalized.daily).toHaveLength(2);
  });

  test("normalizes pooled provider windows with warning state and countdown", () => {
    const now = Date.parse("2026-02-01T00:00:00Z");
    const limits = normalizeUsageRateLimits(null, [{
      instanceId: "claude", driver: "claude", displayName: "Claude", status: "ready", auth: {}, models: [], usageLimits: { checkedAt: "2026-02-01T00:00:00Z", windows: [{ id: "session", kind: "session", label: "5h", usedPercent: 82, resetsAt: "2026-02-01T01:41:00Z" }] },
    }], now);
    expect(limits[0]).toMatchObject({ provider: "Claude", usedPercent: 82, remainingPercent: 18, status: "warning", resetInMs: 6060000 });
  });

  test("computes exact inclusive day windows for interactive range presets", () => {
    expect(usageWindowForRange("7d", new Date("2026-02-08T12:00:00Z"))).toMatchObject({ sinceDay: "2026-02-02", untilDay: "2026-02-08" });
    expect(usageWindowForRange("all", new Date("2026-02-08T12:00:00Z"))).toMatchObject({ sinceDay: "2000-01-01" });
  });

  test("range controls prefer the structural usage-range action and fall back to client settings", () => {
    const renderOptions: T3AppRenderOptions = {
      renderWorkspaceView: (frame, rect, state, actions) => renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame)),
    };

    const actionHarness = createHarness({ activeView: "usage", usageSummary: summary } as never);
    const ranges: unknown[] = [];
    actionHarness.actions.setUsageRange = (range) => {
      ranges.push(range);
    };
    const actionApp = createUiTestApp(actionHarness, { columns: 110, rows: 34, renderOptions });
    const actionTarget = actionApp.find("[90d]");
    expect(actionTarget).not.toBeNull();
    actionApp.click(actionTarget!.x, actionTarget!.y);
    expect(ranges).toEqual(["90d"]);
    expect(actionHarness.calls.some(([name]) => name === "updateClientSettings")).toBe(false);

    const fallbackHarness = createHarness({ activeView: "usage", usageSummary: summary } as never);
    fallbackHarness.actions.updateClientSettings = (patch) => {
      fallbackHarness.calls.push(["updateClientSettings", patch]);
    };
    const fallbackApp = createUiTestApp(fallbackHarness, { columns: 110, rows: 34, renderOptions });
    const fallbackTarget = fallbackApp.find("[30d]");
    expect(fallbackTarget).not.toBeNull();
    fallbackApp.click(fallbackTarget!.x, fallbackTarget!.y);
    expect(fallbackHarness.calls).toContainEqual(["updateClientSettings", { usageRange: "30d" }]);
  });

  test("renders controls, KPI cards, chart labels, gauges, and cost-sorted model table", () => {
    const harness = createHarness({ activeView: "usage", usageSummary: summary, usageModelFilter: "claude/sonnet" } as never);
    const app = createUiTestApp(harness, { columns: 110, rows: 34, renderOptions: { renderWorkspaceView: (frame, rect, state, actions) => renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame)) } });
    const screen = screenText(app);
    for (const expected of ["[24h]", "[7d]", "[30d]", "[90d]", "model: claude/sonnet", "[refresh rates]", "Total Cost", "Total Tokens", "Cache Hit %", "Active Window", "Daily cost & tokens", "Pooled rate limits", "Model", "Cache%", "Share", "sonnet", "gpt-5"]) {
      expect(screen).toContain(expected);
    }
    expect(screen).not.toContain("[all]");
    expect(screen).not.toContain("Input tokens:");
    expect(screen.indexOf("sonnet")).toBeLessThan(screen.indexOf("gpt-5"));
  });

  test("cache savings sum the buckets and say when they are partial or unavailable, as on web", () => {
    const render = (buckets: readonly object[], columns = 160) => {
      const harness = createHarness({ activeView: "usage", usageSummary: { ...summary, buckets } } as never);
      return screenText(createUiTestApp(harness, { columns, rows: 36, renderOptions: { renderWorkspaceView: (frame, rect, state, actions) => renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame)) } }));
    };
    const priced = { ...summary.buckets[0]!, cacheSavingsUsd: 1.25, pricedCachedInputTokens: 300, costSource: "modelPriced", unpricedRecords: 0 };
    const unpriced = { ...summary.buckets[1]!, cacheSavingsUsd: 0, pricedCachedInputTokens: 0, costSource: "unpriced", unpricedRecords: 1 };
    expect(render([priced])).toContain("Cache savings $1.25");
    expect(render([priced])).not.toContain("(partial)");
    expect(render([priced, unpriced])).toContain("Cache savings $1.25 (partial)");
    expect(render([unpriced])).toContain("Cache savings Unavailable");
    // A narrow card drops words from the label before it loses the qualifier.
    expect(render([priced, unpriced], 120)).toContain("$1.25 (partial)");
  });
});
