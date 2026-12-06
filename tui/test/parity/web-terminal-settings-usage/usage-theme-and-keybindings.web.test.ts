/**
 * @ported-from t3/apps/web/src/components/usage/usageBreakdown.test.ts — partial (cache-write miss and inclusive window behavior; gaps: hourly DST labels and unpriced-cost-per-million display)
 * @ported-from t3/apps/web/src/components/usage/usageProviders.test.ts — partial (provider metric ordering adapted to normalized usage rows)
 * @ported-from t3/apps/web/src/components/usage/UsageProviderChart.test.ts — partial (absolute daily provider/token chart data; gap: browser canvas tick generation)
 * @ported-from t3/apps/web/src/components/usage/UsageLimitsPooled.browser.test.tsx — partial (pooled warning windows/countdowns; gaps: external account links and elapsed next-refill presentation)
 * @ported-from t3/apps/web/src/hooks/useTheme.test.tsx — partial (explicit light/dark polarity and live terminal detection; DOM storage/system media are not portable)
 * @ported-from t3/apps/web/src/hooks/useDefaultTheme.test.ts — partial (gap: environment-published default theme generations/adoption are not implemented by the TUI)
 * @ported-from t3/apps/web/src/hooks/useEnvironmentTheme.test.ts — partial (gap: published custom environment palettes are not implemented by the TUI)
 * @ported-from t3/apps/web/src/themeBackground.test.ts — partial (gap: remote image background retry/loading is not implemented by the TUI)
 * @ported-from t3/apps/web/src/keybindings.test.ts — partial (server resolution, precedence, when clauses, and terminal-focus guards; gaps: browser physical-key fallback and several web-only commands)
 * @ported-from t3/apps/web/src/keybindingsFocus.test.ts — partial (editable/terminal focus guards; DOM active-element inference is not portable)
 * @ported-from t3/apps/web/src/shortcuts/dispatcher.test.ts — partial (command dispatch behavior adapted to the TUI global handler)
 * @ported-from t3/apps/web/src/shortcuts/chatRouteCommands.test.ts — partial (chat/terminal/panel command routing adapted to the TUI action surface)
 */
import { describe, expect, test } from "bun:test";
import type { Key } from "tui";
import {
  effectiveTuiKeybindings,
  resolveTuiKeybindingCommand,
} from "../../../src/platform/keybindings.ts";
import {
  adaptSyntaxHexForPolarity,
  detectTerminalPolaritySync,
  polarityFromOsc11Rgb,
  resolveT3ThemeMode,
  resolveTerminalPolarity,
} from "../../../src/platform/terminalTheme.ts";
import { T3Shared } from "../../../src/t3-bridge/index.ts";
import {
  normalizeUsageRateLimits,
  normalizeUsageSummary,
  usageWindowForRange,
} from "../../../src/state/workspaceProjection.ts";

function key(text: string, overrides: Partial<Key> = {}): Key {
  return {
    name: "char",
    text,
    base: text,
    event: "press",
    ctrl: true,
    alt: false,
    shift: false,
    alone: true,
    ...overrides,
  };
}

function resolvedCustom(...rules: readonly { key: string; command: string; when?: string }[]) {
  return T3Shared.Keybindings.compileResolvedKeybindingsConfig(
    rules.map((rule) => ({
      key: rule.key,
      command: rule.command as never,
      ...(rule.when === undefined ? {} : { when: rule.when }),
    })),
  );
}

describe("web usage normalization parity", () => {
  test("counts cache writes as input misses while preserving cache reads, output, cost, and record totals", () => {
    const summary = {
      sinceDay: "2026-02-01",
      untilDay: "2026-02-01",
      timeZone: "UTC",
      buckets: [{
        day: "2026-02-01",
        provider: "codex",
        model: "mixed",
        costUsd: 6,
        records: 4,
        sessions: 1,
        totals: {
          uncachedInputTokens: 1_000_000,
          cachedInputTokens: 1_000_000,
          cacheCreationTokens: 2_000_000,
          outputTokens: 0,
          reasoningTokens: 0,
        },
      }],
    };
    const normalized = normalizeUsageSummary(summary);
    expect(normalized.totals.costUsd).toBe(6);
    expect(normalized.totals.totalTokens).toBe(4_000_000);
    expect(normalized.totals.inputTokens).toBe(1_000_000);
    expect(normalized.totals.cacheWriteTokens).toBe(2_000_000);
    expect(normalized.totals.cacheHitRatio).toBeCloseTo(0.25);
    expect(normalized.models[0]).toMatchObject({ provider: "codex", model: "mixed", cacheHitRatio: 0.25, costUsd: 6 });
  });

  test("sorts providers and models by cost then tokens without reordering equal-cost input rows", () => {
    const normalized = normalizeUsageSummary({
      buckets: [
        { day: "2026-02-01", provider: "claude", model: "sonnet", costUsd: 10, records: 1, totals: { uncachedInputTokens: 200, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 } },
        { day: "2026-02-01", provider: "codex", model: "gpt", costUsd: 20, records: 1, totals: { uncachedInputTokens: 100, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 } },
        { day: "2026-02-02", provider: "claude", model: "opus", costUsd: 10, records: 1, totals: { uncachedInputTokens: 400, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 } },
      ],
    });
    expect(normalized.providers.map((row) => row.provider)).toEqual(["claude", "codex"]);
    expect(normalized.providers[0]).toMatchObject({ costUsd: 20, totalTokens: 600 });
    expect(normalized.models.map((row) => row.model)).toEqual(["gpt", "opus", "sonnet"]);
    expect(normalized.daily.map((day) => [day.date, day.costUsd])).toEqual([["2026-02-01", 30], ["2026-02-02", 10]]);
  });

  test("computes inclusive range windows and pooled warning/limited countdowns with elapsed resets clamped to due", () => {
    // The UI presets are 24h (1d), 7d, 30d, 90d; "all" is no longer a preset but the window helper still supports it.
    expect(usageWindowForRange("1d", new Date("2026-02-08T12:00:00Z"))).toMatchObject({ sinceDay: "2026-02-08", untilDay: "2026-02-08" });
    expect(usageWindowForRange("7d", new Date("2026-02-08T12:00:00Z"))).toMatchObject({ sinceDay: "2026-02-02", untilDay: "2026-02-08" });
    expect(usageWindowForRange("30d", new Date("2026-02-08T12:00:00Z"))).toMatchObject({ sinceDay: "2026-01-10", untilDay: "2026-02-08" });
    expect(usageWindowForRange("90d", new Date("2026-02-08T12:00:00Z"))).toMatchObject({ sinceDay: "2025-11-11", untilDay: "2026-02-08" });
    expect(usageWindowForRange("all", new Date("2026-02-08T12:00:00Z"))).toMatchObject({ sinceDay: "2000-01-01", untilDay: "2026-02-08" });
    const now = Date.parse("2026-02-01T00:00:00Z");
    const limits = normalizeUsageRateLimits(null, [{
      instanceId: "claude",
      driver: "claude",
      displayName: "Claude",
      usageLimits: { windows: [
        { id: "session", kind: "session", label: "5h", usedPercent: 82, resetsAt: "2026-02-01T01:41:00Z" },
        { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 100, resetsAt: "2026-01-31T23:00:00Z" },
      ] },
    }], now);
    expect(limits[0]).toMatchObject({ status: "warning", usedPercent: 82, remainingPercent: 18, resetInMs: 6_060_000 });
    expect(limits[1]).toMatchObject({ status: "limited", usedPercent: 100, remainingPercent: 0, resetInMs: 0 });
  });
});

describe("web terminal theme polarity parity", () => {
  test("explicit settings and environment overrides win before system detection", () => {
    expect(resolveT3ThemeMode({ theme: "dark" }, { T3_TUI_THEME: "light" })).toBe("light");
    expect(resolveT3ThemeMode({ theme: "light" }, {})).toBe("light");
    expect(resolveTerminalPolarity("system", { env: { T3_TUI_THEME: "dark" }, platform: "linux" })).toBe("dark");
    expect(resolveTerminalPolarity("light", { env: { COLORFGBG: "15;0" }, platform: "linux" })).toBe("light");
  });

  test("COLORFGBG, macOS interface style, and OSC 11 luminance resolve terminal polarity", () => {
    expect(detectTerminalPolaritySync({ env: { COLORFGBG: "15;0" }, platform: "linux" })).toBe("dark");
    expect(detectTerminalPolaritySync({ env: { COLORFGBG: "0;15" }, platform: "linux" })).toBe("light");
    expect(detectTerminalPolaritySync({ env: {}, platform: "darwin", readMacOSInterfaceStyle: () => "Dark\n" })).toBe("dark");
    expect(detectTerminalPolaritySync({ env: {}, platform: "darwin", readMacOSInterfaceStyle: () => null })).toBe("light");
    expect(polarityFromOsc11Rgb("rgb:ffff/ffff/ffff")).toBe("light");
    expect(polarityFromOsc11Rgb("rgb:0000/0000/0000")).toBe("dark");
  });

  test("light polarity adapts dark syntax colors to readable terminal ink", () => {
    expect(adaptSyntaxHexForPolarity("#ff7b72", "light")).toBe("#cf222e");
    expect(adaptSyntaxHexForPolarity("#79c0ff", "light")).toBe("#0550ae");
    expect(adaptSyntaxHexForPolarity("#ff7b72", "dark")).toBe("#ff7b72");
    expect(adaptSyntaxHexForPolarity("#ffffff", "light")).not.toBe("#ffffff");
  });
});

describe("web server keybinding resolution parity", () => {
  test("server overrides replace defaults while missing fallback commands are retained", () => {
    const custom = resolvedCustom(
      { key: "ctrl+x", command: "commandPalette.toggle" },
      { key: "ctrl+g", command: "sidebar.toggle" },
    );
    expect(resolveTuiKeybindingCommand(key("x"), custom, { platform: "Linux" })).toBe("commandPalette.toggle");
    expect(resolveTuiKeybindingCommand(key("g"), custom, { platform: "Linux" })).toBe("sidebar.toggle");
    expect(resolveTuiKeybindingCommand(key("k"), custom, { platform: "Linux" })).toBeNull();
    expect(resolveTuiKeybindingCommand(key("j"), custom, { platform: "Linux" })).toBe("terminal.toggle");
    const effective = effectiveTuiKeybindings(custom);
    expect(effective.filter((binding) => binding.command === "commandPalette.toggle")).toHaveLength(1);
  });

  test("when clauses arbitrate shared chords across terminal and panel focus", () => {
    const custom = resolvedCustom(
      { key: "ctrl+d", command: "terminal.close", when: "terminalFocus" },
      { key: "ctrl+d", command: "diff.toggle", when: "!terminalFocus" },
    );
    expect(resolveTuiKeybindingCommand(key("d"), custom, { platform: "Linux", terminalFocus: true })).toBe("terminal.close");
    expect(resolveTuiKeybindingCommand(key("d"), custom, { platform: "Linux", terminalFocus: false })).toBe("diff.toggle");
    expect(resolveTuiKeybindingCommand(key("d", { event: "release" }), custom, { platform: "Linux" })).toBeNull();
  });

  test("macOS terminal Ctrl acts as Mod while literal Ctrl server rules still match", () => {
    const custom = resolvedCustom({ key: "ctrl+x", command: "commandPalette.toggle" });
    expect(resolveTuiKeybindingCommand(key("x"), custom, { platform: "MacIntel" })).toBe("commandPalette.toggle");
    expect(resolveTuiKeybindingCommand(key("b"), custom, { platform: "MacIntel" })).toBe("sidebar.toggle");
  });
});
