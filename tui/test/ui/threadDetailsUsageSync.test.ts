/** Web's `ThreadDetailsUsage`: limits grouped under their provider, warned when spent ahead of pace. */
import { describe, expect, test } from "bun:test";

import { selectedUsageMetric } from "../../src/ui/workspace/usageView.ts";
import { buildThreadDetailsPanelRows, deriveThreadDetailsModel } from "../../src/ui/threadDetails/index.ts";
import type { TuiAppActions, TuiAppState } from "../../src/ui/types.ts";
import { createHarness } from "./testUtils.ts";

const hours = (count: number) => new Date(Date.now() + count * 3_600_000).toISOString();

function state(windows: readonly Record<string, unknown>[], extra: Partial<TuiAppState> = {}): TuiAppState {
  return createHarness({
    clientSettings: { threadDetailsItems: { usage: true, context: true } } as never,
    composerControls: { provider: "codex", runtimeMode: "auto", interactionMode: "default" },
    usageSummary: { rateLimits: windows.map((window) => ({ provider: "codex", window })) },
    ...extra,
  }).state;
}

const usageRows = (value: TuiAppState, options: Parameters<typeof buildThreadDetailsPanelRows>[1] = {}) =>
  buildThreadDetailsPanelRows(value, options).filter((row) => row.block === "usage" && row.kind !== "divider");

const session = { id: "five_hour", kind: "session", label: "5h", usedPercent: 10 };
const weekly = { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 25 };

describe("usage limit groups", () => {
  test("a provider with a weekly limit shows only that figure until opened", () => {
    const value = state([session, weekly]);
    expect(usageRows(value).map((row) => [row.label, row.detail])).toEqual([["codex · Weekly", "75% ▸"]]);
    const opened = usageRows(value, { usageOpen: true });
    expect(opened.map((row) => [row.label, row.detail])).toEqual([
      ["codex", "75% ▾"],
      ["5h", "90% left"],
      ["Weekly", "75% left"],
    ]);
  });

  test("without a weekly limit it starts open, and a closed header counts what it leaves out", () => {
    const value = state([1, 2, 3, 4].map((n) => ({ id: `w${n}`, kind: "session", label: `L${n}`, usedPercent: n * 10 })));
    expect(usageRows(value).map((row) => row.label)).toEqual(["codex", "L1", "L2", "L3", "L4"]);
    expect(usageRows(value, { usageOpen: false }).map((row) => row.detail)).toEqual(["90% 80% +2 ▸"]);
  });

  test("a limit spent ahead of pace is warned even with room left", () => {
    // Half spent with 4 of its 5 hours to go.
    const ahead = { ...session, usedPercent: 50, windowDurationMins: 300, resetsAt: hours(4) };
    const even = { ...session, usedPercent: 50, windowDurationMins: 300, resetsAt: hours(2.5) };
    const tone = (window: Record<string, unknown>) => usageRows(state([window]))[1]?.tone ?? null;
    expect(tone(ahead)).toBe("warning");
    expect(tone(even)).toBe(null);
  });

  test("a meter opens the usage page on its limits", () => {
    const calls: unknown[] = [];
    const actions = { setActiveView: (view: string) => calls.push(view) } as unknown as TuiAppActions;
    const value = state([session]);
    usageRows(value)[1]!.action!({ state: value, actions });
    expect(calls).toEqual(["usage"]);
    expect(selectedUsageMetric(actions)).toBe("limits");
  });
});

describe("context window during a provider change", () => {
  const thread = (provider: string) =>
    ({
      activeProviderThreadId: "pt",
      providerThreads: [{ id: "pt", providerInstanceId: provider }],
      runs: [],
      plans: [],
      turnItems: [],
      visibleTurnItems: [],
      providerTurns: [],
      subagents: [],
      messages: [],
      nodes: [],
      attempts: [],
      thread: { id: "t1", activeProviderThreadId: "pt", lineage: { parentThreadId: null } },
    }) as never;
  const value = (from: string) =>
    state([session], {
      activeContextWindow: { usedTokens: 100, maxTokens: 1000 } as never,
      activeThreadProjection: thread(from),
      serverConfig: {
        environment: { capabilities: {}, platform: { os: "linux" } },
        settings: {},
        providers: [
          { instanceId: "codex", driver: "codex", enabled: true, installed: true, availability: "available", models: [] },
          { instanceId: "claude", driver: "claudeAgent", enabled: true, installed: true, availability: "available", models: [] },
        ],
      } as never,
    });

  test("it is hidden while the picked provider cannot carry the conversation on", () => {
    expect(deriveThreadDetailsModel(value("codex")).blocks.context).not.toBeNull();
    expect(deriveThreadDetailsModel(value("claude")).blocks.context).toBeNull();
  });
});
