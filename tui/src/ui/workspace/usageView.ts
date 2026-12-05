import {
  drawMeter,
  drawSparkline,
  Listbox,
  Table,
  text,
  truncate,
  type Frame,
  type Rect,
} from "tui";
import {
  activeEnvironmentId,
  environmentConnection,
  normalizeUsageRateLimits,
  normalizeUsageSummary,
  summarizeUsage,
  type NormalizedUsageSummary,
  type UsageRangePreset,
  type UsageRateLimitWindow,
} from "../../state/workspaceProjection.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";

const RANGE_PRESETS: readonly UsageRangePreset[] = ["7d", "30d", "90d", "all"];

type UsageRangeActions = TuiAppActions & {
  readonly setUsageRange?: (range: UsageRangePreset) => void;
};

function isUsageRangePreset(value: unknown): value is UsageRangePreset {
  return typeof value === "string" && RANGE_PRESETS.some((preset) => preset === value);
}

function activeUsageRange(state: TuiAppState): UsageRangePreset | undefined {
  const direct = (state as TuiAppState & { readonly usageRange?: unknown }).usageRange;
  if (isUsageRangePreset(direct)) return direct;
  const configured = typeof state.clientSettings === "object" && state.clientSettings !== null
    ? (state.clientSettings as unknown as Record<string, unknown>).usageRange
    : undefined;
  return isUsageRangePreset(configured) ? configured : undefined;
}

function selectUsageRange(actions: TuiAppActions, range: UsageRangePreset): void {
  const setter = (actions as UsageRangeActions).setUsageRange;
  if (setter !== undefined) {
    setter(range);
    return;
  }
  actions.updateClientSettings?.({ usageRange: range });
}

function formatTokens(value: number): string {
  if (Math.abs(value) < 1000) return String(Math.round(value));
  const units = ["K", "M", "B", "T"] as const;
  let scaled = value;
  let unit = -1;
  do {
    scaled /= 1000;
    unit += 1;
  } while (Math.abs(scaled) >= 1000 && unit < units.length - 1);
  return `${scaled >= 100 ? scaled.toFixed(0) : scaled >= 10 ? scaled.toFixed(1) : scaled.toFixed(2)}${units[unit]}`;
}

function formatMoney(value: number): string {
  return `$${value.toFixed(value >= 100 ? 2 : 4)}`;
}

function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatCountdown(ms: number | undefined): string {
  if (ms === undefined) return "reset time unknown";
  if (ms <= 0) return "reset due";
  const minutes = Math.ceil(ms / 60_000);
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const mins = minutes % 60;
  if (days > 0) return `resets in ${days}d ${hours}h`;
  if (hours > 0) return `resets in ${hours}h ${mins}m`;
  return `resets in ${mins}m`;
}

function modelFilterLabel(state: TuiAppState, normalized: NormalizedUsageSummary): string | undefined {
  const filter = state.usageModelFilter ?? (state.usageSummary !== null && typeof state.usageSummary === "object"
    ? (state.usageSummary as Record<string, unknown>).modelFilter
    : undefined);
  if (filter === undefined || filter === null) return undefined;
  if (typeof filter === "string") return filter;
  if (Array.isArray(filter)) return filter.map((entry) => typeof entry === "string" ? entry : JSON.stringify(entry)).join(", ");
  const record = filter as Record<string, unknown>;
  const include = Array.isArray(record.include) ? record.include : [];
  const parts = include.map((entry) => {
    if (typeof entry === "string") return entry;
    if (entry !== null && typeof entry === "object") {
      const selector = entry as Record<string, unknown>;
      return [selector.provider, selector.model].filter((part): part is string => typeof part === "string" && part.length > 0).join("/");
    }
    return JSON.stringify(entry);
  }).filter((part) => part.length > 0);
  if (parts.length > 0) return parts.join(", ");
  const serialized = JSON.stringify(filter);
  return serialized === "{}" ? undefined : serialized;
}

function renderAction(
  frame: Frame,
  rect: Rect,
  id: string,
  label: string,
  run: () => void,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  Listbox.Root(
    frame,
    {
      id,
      label,
      items: [{ value: id, label }],
      onValueChange: run,
    },
    (list) => Listbox.Content(list, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 }),
  );
}

function renderHeaderControls(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  normalized: NormalizedUsageSummary,
): void {
  let x = rect.x;
  const refresh = "[refresh rates]";
  renderAction(frame, { x, y: rect.y, columns: refresh.length + 3, rows: 1 }, "t3-usage-refresh", refresh, () => {
    actions.refreshUsageRates?.(activeEnvironmentId(state));
  });
  x += refresh.length + 2;
  text(frame, x, rect.y, "Range", styles.muted, rect);
  x += 6;
  const activeRange = activeUsageRange(state);
  for (const preset of RANGE_PRESETS) {
    const label = `[${preset}]`;
    renderAction(frame, { x, y: rect.y, columns: label.length + 3, rows: 1 }, `t3-usage-range-${preset}`, label, () => {
      selectUsageRange(actions, preset);
    });
    if (activeRange === preset) text(frame, x, rect.y, label, styles.accent, rect);
    x += label.length + 1;
  }
  const filter = modelFilterLabel(state, normalized);
  if (filter !== undefined) {
    const chip = `[model: ${truncate(filter, 18)} ×]`;
    renderAction(frame, { x: x + 1, y: rect.y, columns: chip.length + 3, rows: 1 }, "t3-usage-model-filter-clear", chip, () => {
      actions.updateServerSettings?.({ usageModelFilter: undefined }, activeEnvironmentId(state));
    });
    x += chip.length + 2;
  }
}

function metricCard(frame: Frame, rect: Rect, title: string, value: string, detail: string, styles: T3Styles): void {
  if (rect.columns < 4 || rect.rows < 3) return;
  text(frame, rect.x, rect.y, truncate(title, rect.columns), styles.muted, rect);
  text(frame, rect.x, rect.y + 1, truncate(value, rect.columns), styles.accent, rect);
  text(frame, rect.x, rect.y + 2, truncate(detail, rect.columns), styles.text, rect);
}

function renderKpis(frame: Frame, rect: Rect, normalized: NormalizedUsageSummary, styles: T3Styles): void {
  const gap = 2;
  const width = Math.max(12, Math.floor((rect.columns - gap * 3) / 4));
  const cards = [
    ["Total Cost", formatMoney(normalized.totals.costUsd), `${normalized.totals.records.toLocaleString()} records`],
    ["Total Tokens", formatTokens(normalized.totals.totalTokens), `${formatTokens(normalized.totals.inputTokens)} in · ${formatTokens(normalized.totals.outputTokens)} out`],
    ["Cache Hit %", formatPercent(normalized.totals.cacheHitRatio), `${formatTokens(normalized.totals.cacheReadTokens)} read · ${formatTokens(normalized.totals.cacheWriteTokens)} write`],
    ["Active Window", `${normalized.totals.activeDays || normalized.daily.length}d`, `${normalized.totals.activeDays > 0 ? formatMoney(normalized.totals.costUsd / normalized.totals.activeDays) : formatMoney(0)}/day avg`],
  ] as const;
  cards.forEach(([title, value, detail], index) => {
    metricCard(frame, { x: rect.x + index * (width + gap), y: rect.y, columns: index === 3 ? rect.x + rect.columns - (rect.x + index * (width + gap)) : width, rows: Math.min(3, rect.rows) }, title, value, detail, styles);
  });
}

function renderDailyChart(frame: Frame, rect: Rect, normalized: NormalizedUsageSummary, styles: T3Styles): void {
  if (rect.rows < 4 || rect.columns < 12) return;
  text(frame, rect.x, rect.y, "Daily cost & tokens", styles.paneTitle, rect);
  const values = normalized.daily.map((day) => day.costUsd);
  if (values.length === 0) {
    text(frame, rect.x, rect.y + 1, "No daily usage in this window.", styles.muted, rect);
    return;
  }
  const chartRect = { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: Math.max(2, rect.rows - 3) };
  drawSparkline(frame, chartRect, values, { min: 0, style: styles.accent });
  const peak = normalized.daily.reduce((best, day) => day.costUsd > best.costUsd ? day : best, normalized.daily[0]!);
  const footer = `${normalized.daily[0]?.date ?? ""} → ${normalized.daily.at(-1)?.date ?? ""} · peak ${peak.date} ${formatMoney(peak.costUsd)} / ${formatTokens(peak.totalTokens)} tokens · min $0.00`;
  text(frame, rect.x, rect.y + rect.rows - 1, truncate(footer, rect.columns), styles.muted, rect);
}

function limitStyle(limit: UsageRateLimitWindow, styles: T3Styles): number {
  if (limit.status === "limited") return styles.status.error;
  if (limit.status === "warning") return styles.status.waiting_approval;
  return styles.connection.connected;
}

function renderRateLimits(frame: Frame, rect: Rect, limits: readonly UsageRateLimitWindow[], styles: T3Styles): void {
  text(frame, rect.x, rect.y, "Pooled rate limits", styles.paneTitle, rect);
  if (limits.length === 0) {
    text(frame, rect.x, rect.y + 1, "No provider rate-limit windows reported.", styles.muted, rect);
    return;
  }
  const rows = Math.min(limits.length, Math.max(0, rect.rows - 1));
  for (let index = 0; index < rows; index++) {
    const limit = limits[index]!;
    const y = rect.y + 1 + index;
    const labelWidth = Math.min(24, Math.max(12, Math.floor(rect.columns * 0.32)));
    const label = truncate(`${limit.provider} ${limit.label}`, labelWidth);
    text(frame, rect.x, y, label, styles.text, rect);
    const meterWidth = Math.max(8, Math.min(24, rect.columns - labelWidth - 34));
    const meterX = rect.x + labelWidth + 1;
    drawMeter(frame, { x: meterX, y, columns: meterWidth, rows: 1 }, limit.usedPercent / 100, {
      style: limitStyle(limit, styles),
      track: styles.muted,
    });
    const detail = `${Math.round(limit.usedPercent)}% · ${formatCountdown(limit.resetInMs)}`;
    text(frame, meterX + meterWidth + 1, y, truncate(detail, Math.max(0, rect.x + rect.columns - meterX - meterWidth - 1)), limitStyle(limit, styles), rect);
  }
}

function renderProviderTable(frame: Frame, rect: Rect, normalized: NormalizedUsageSummary): void {
  Table.Root(frame, {
    id: "t3-usage-provider-table",
    label: "Provider usage breakdown",
    columns: [
      { label: "Provider" },
      { label: "Cost", width: 10, align: "right" },
      { label: "Tokens", width: 9, align: "right" },
      { label: "Share", width: 7, align: "right" },
    ],
    rows: normalized.providers.map((provider) => ({
      value: provider.provider,
      cells: [provider.provider, formatMoney(provider.costUsd), formatTokens(provider.totalTokens), formatPercent(provider.share)],
    })),
  }, (table) => Table.Content(table, rect));
}

function renderModelTable(
  frame: Frame,
  rect: Rect,
  normalized: NormalizedUsageSummary,
  state: TuiAppState,
  actions: TuiAppActions,
): void {
  Table.Root(frame, {
    id: "t3-usage-model-table",
    label: "Model usage breakdown",
    columns: [
      { label: "Model" },
      { label: "Cost", width: 10, align: "right" },
      { label: "Tokens", width: 9, align: "right" },
      { label: "Cache%", width: 7, align: "right" },
      { label: "Share", width: 7, align: "right" },
    ],
    rows: normalized.models.map((model) => ({
      value: model.key,
      cells: [model.model, formatMoney(model.costUsd), formatTokens(model.totalTokens), formatPercent(model.cacheHitRatio), formatPercent(model.share)],
    })),
    onValueChange: (value) => {
      const model = normalized.models.find((candidate) => candidate.key === value);
      if (!model) return;
      actions.updateServerSettings?.({
        usageModelFilter: { include: [{ provider: model.provider, model: model.model }] },
      }, activeEnvironmentId(state));
    },
  }, (table) => Table.Content(table, rect));
}

function renderProjectTable(frame: Frame, rect: Rect, normalized: NormalizedUsageSummary): void {
  Table.Root(frame, {
    id: "t3-usage-project-table",
    label: "Project usage breakdown",
    columns: [
      { label: "Project" },
      { label: "Cost", width: 10, align: "right" },
      { label: "Tokens", width: 9, align: "right" },
      { label: "Share", width: 7, align: "right" },
    ],
    rows: normalized.projects.map((project) => ({
      value: project.key,
      cells: [project.name, formatMoney(project.costUsd), formatTokens(project.totalTokens), formatPercent(project.share)],
    })),
  }, (table) => Table.Content(table, rect));
}

function legacyUsageLines(state: TuiAppState): readonly string[] {
  const legacy = summarizeUsage(state.usageSummary);
  return [
    `Input tokens: ${legacy.inputTokens.toLocaleString()} · Output tokens: ${legacy.outputTokens.toLocaleString()} · Total: ${legacy.totalTokens.toLocaleString()}`,
    `Cost: $${legacy.costUsd.toFixed(4)} · Records: ${legacy.records}`,
  ];
}

export function renderUsageDashboard(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (rect.columns < 12 || rect.rows < 6) return;
  const normalized = normalizeUsageSummary(state.usageSummary);
  const rateLimits = normalizeUsageRateLimits(state.usageSummary, state.serverConfig?.providers ?? []);
  const connection = environmentConnection(state);
  renderHeaderControls(frame, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 }, state, actions, styles, normalized);
  const environment = state.connection.environmentName ?? state.serverConfig?.environment.label ?? state.settings.environmentName ?? "local";
  const filter = modelFilterLabel(state, normalized);
  text(
    frame,
    rect.x,
    rect.y + 1,
    truncate(`Environment: ${environment} · ${filter === undefined ? "Model filter: all models" : `Model filter: ${filter}`} · ${normalized.sinceDay ?? "?"} → ${normalized.untilDay ?? "?"}`, rect.columns),
    styles.muted,
    rect,
  );

  if (connection.status !== "connected") {
    text(frame, rect.x, rect.y + 3, connection.status === "error" ? "⚠ Environment error" : "⚠ Environment disconnected", styles.status.error, rect);
    text(frame, rect.x, rect.y + 4, truncate(connection.error ?? "Usage data is unavailable until the environment reconnects.", rect.columns), styles.muted, rect);
    return;
  }
  if (state.usageSummary == null) {
    const serverProviderCount = Array.isArray(state.serverConfig?.providers) ? state.serverConfig.providers.length : 0;
    const providerCount = state.settings.providerModels
      ? new Set(state.settings.providerModels.map((option) => option.provider)).size
      : serverProviderCount > 0
        ? serverProviderCount
        : state.settings.defaultProvider
          ? 1
          : 0;
    const modelCount = state.settings.providerModels?.length ?? state.settings.availableModels.length;
    const working = state.threads.filter((thread) => thread.status === "working" || thread.status === "waiting_approval" || thread.status === "waiting_input").length;
    const active = state.threads.filter((thread) => thread.status !== "settled" && thread.status !== "error").length;
    const settled = state.threads.filter((thread) => thread.status === "settled").length;
    const errored = state.threads.filter((thread) => thread.status === "error").length;
    text(frame, rect.x, rect.y + 3, "Loading usage summary…", styles.accent, rect);
    const lines = [
      `Providers: ${providerCount} · Models: ${modelCount}`,
      `Threads — Active: ${active} · Working: ${working} · Settled: ${settled} · Error: ${errored}`,
      `Active runs: ${state.activeRunActive === true ? 1 : 0}`,
      "Threads by project:",
    ];
    lines.forEach((line, index) => {
      if (rect.y + 4 + index < rect.y + rect.rows) text(frame, rect.x, rect.y + 4 + index, truncate(line, rect.columns), styles.text, rect);
    });
    const barStart = rect.y + 4 + lines.length;
    const projectRows = state.projects.map((project) => ({
      project,
      count: Math.max(project.threadIds.length, state.threads.filter((thread) => thread.projectId === project.id).length),
    }));
    const maximum = Math.max(1, ...projectRows.map((row) => row.count));
    projectRows.slice(0, Math.max(0, rect.y + rect.rows - barStart)).forEach((row, index) => {
      const y = barStart + index;
      const label = truncate(row.project.title, Math.min(20, Math.max(8, rect.columns - 24)));
      text(frame, rect.x, y, label, styles.text, rect);
      const barX = rect.x + Math.min(22, Math.max(10, Math.floor(rect.columns * 0.35)));
      const barWidth = Math.max(4, rect.x + rect.columns - barX - 6);
      if (barX + barWidth <= rect.x + rect.columns) {
        drawMeter(frame, { x: barX, y, columns: barWidth, rows: 1 }, row.count / maximum, { style: styles.accent, track: styles.muted });
        text(frame, rect.x + rect.columns - 4, y, String(row.count), styles.muted, rect);
      }
    });
    if (projectRows.length === 0 && barStart < rect.y + rect.rows) {
      text(frame, rect.x, barStart, "No project thread distribution reported yet.", styles.muted, rect);
    }
    return;
  }
  if (!normalized.valid) {
    text(frame, rect.x, rect.y + 3, "⚠ Usage data error", styles.status.error, rect);
    text(frame, rect.x, rect.y + 4, "The usage payload was malformed; showing every valid row that could be read.", styles.muted, rect);
  }

  renderKpis(frame, { x: rect.x, y: rect.y + 3, columns: rect.columns, rows: 3 }, normalized, styles);
  let y = rect.y + 7;
  for (const [index, line] of legacyUsageLines(state).entries()) {
    if (y + index < rect.y + rect.rows) text(frame, rect.x, y + index, truncate(line, rect.columns), styles.text, rect);
  }
  y += 2;

  const remaining = rect.y + rect.rows - y;
  if (remaining <= 0) return;
  const chartsWide = rect.columns >= 70;
  const chartRows = Math.max(4, Math.min(7, Math.floor(remaining * 0.34)));
  if (chartsWide) {
    const leftColumns = Math.floor((rect.columns - 2) / 2);
    renderDailyChart(frame, { x: rect.x, y, columns: leftColumns, rows: chartRows }, normalized, styles);
    renderRateLimits(frame, { x: rect.x + leftColumns + 2, y, columns: rect.columns - leftColumns - 2, rows: chartRows }, rateLimits, styles);
    y += chartRows + 1;
  } else {
    const dailyRows = Math.max(4, Math.min(5, Math.ceil(remaining / 2)));
    renderDailyChart(frame, { x: rect.x, y, columns: rect.columns, rows: dailyRows }, normalized, styles);
    y += dailyRows;
    const limitRows = Math.max(0, Math.min(chartRows, rect.y + rect.rows - y - 1));
    if (limitRows > 0) {
      renderRateLimits(frame, { x: rect.x, y, columns: rect.columns, rows: limitRows }, rateLimits, styles);
      y += limitRows + 1;
    }
  }
  if (y >= rect.y + rect.rows) return;

  const providerRows = Math.max(4, Math.min(8, rect.y + rect.rows - y));
  const tablesWide = rect.columns >= 116;
  if (tablesWide) {
    const half = Math.floor((rect.columns - 2) / 2);
    renderProviderTable(frame, { x: rect.x, y, columns: half, rows: providerRows }, normalized);
    renderModelTable(frame, { x: rect.x + half + 2, y, columns: rect.columns - half - 2, rows: providerRows }, normalized, state, actions);
    y += providerRows + 1;
  } else {
    renderProviderTable(frame, { x: rect.x, y, columns: rect.columns, rows: Math.min(5, providerRows) }, normalized);
    y += Math.min(5, providerRows) + 1;
    if (y < rect.y + rect.rows) {
      const rows = Math.min(8, rect.y + rect.rows - y);
      renderModelTable(frame, { x: rect.x, y, columns: rect.columns, rows }, normalized, state, actions);
      y += rows + 1;
    }
  }

  if (normalized.projects.length > 0 && y < rect.y + rect.rows) {
    renderProjectTable(frame, { x: rect.x, y, columns: rect.columns, rows: Math.min(6, rect.y + rect.rows - y) }, normalized);
  } else if (normalized.models.length === 0 && normalized.providers.length === 0 && y < rect.y + rect.rows) {
    text(frame, rect.x, y, "No billable model usage in this window.", styles.muted, rect);
  }
}
