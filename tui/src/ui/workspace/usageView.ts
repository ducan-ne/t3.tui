import {
  definePrimitive,
  drawMeter,
  drawSparkline,
  Table,
  text,
  truncate,
  widthOf,
  type Frame,
  type PrimitiveContext,
  type Rect,
  type RootProps,
} from "tui";
import {
  clearLocalUsageModelFilter,
  localUsageModelFilterSelection,
  selectLocalUsageModelFilter,
} from "../../state/index.ts";
import { mSource } from "gt-i18n";
import * as T3Shared from "../../t3-bridge/shared.ts";
import {
  activeEnvironmentId,
  environmentConnection,
  normalizeUsageRateLimits,
  normalizeUsageSummary,
  type NormalizedUsageSummary,
  type UsageRateLimitWindow,
} from "../../state/workspaceProjection.ts";
import { shortcuts } from "../../platform/shortcutDispatcher.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";

/** Same windows as the Web usage page: Past 24h, 7 days, 30 days, 90 days. */
export type UsageRange = "1d" | "7d" | "30d" | "90d";
const RANGE_PRESETS: readonly UsageRange[] = ["1d", "7d", "30d", "90d"];
const RANGE_LABELS: Readonly<Record<UsageRange, string>> = { "1d": "24h", "7d": "7d", "30d": "30d", "90d": "90d" };

export type UsageMetric = "limits" | "cost" | "tokens";
const METRICS: readonly { readonly value: UsageMetric; readonly label: string }[] = [
  { value: "limits", label: "Limits" },
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
];
const usageMetrics = new WeakMap<TuiAppActions, UsageMetric>();

function isUsageRangePreset(value: unknown): value is UsageRange {
  return typeof value === "string" && RANGE_PRESETS.some((preset) => preset === value);
}

function activeUsageRange(state: TuiAppState): UsageRange | undefined {
  const direct = (state as TuiAppState & { readonly usageRange?: unknown }).usageRange;
  if (isUsageRangePreset(direct)) return direct;
  const configured = typeof state.clientSettings === "object" && state.clientSettings !== null
    ? (state.clientSettings as unknown as Record<string, unknown>).usageRange
    : undefined;
  return isUsageRangePreset(configured) ? configured : undefined;
}

function selectUsageRange(actions: TuiAppActions, range: UsageRange): void {
  if (actions.setUsageRange !== undefined) {
    actions.setUsageRange(range);
    return;
  }
  actions.updateClientSettings?.({ usageRange: range });
}

/** `usage.cost`, `usage.tokens` and `usage.limits`: the metric the usage page shows for these actions. */
export function selectUsageMetric(actions: TuiAppActions, metric: UsageMetric): void {
  usageMetrics.set(actions, metric);
}

export function selectedUsageMetric(actions: TuiAppActions): UsageMetric {
  return usageMetrics.get(actions) ?? "cost";
}

/** `usage.period.*`: sets the window; the limits view has none, so there it does nothing (as on web). */
export function selectUsageWindow(actions: TuiAppActions, range: UsageRange): boolean {
  if ((usageMetrics.get(actions) ?? "cost") === "limits") return false;
  selectUsageRange(actions, range);
  return true;
}

/** What each `usage.*` command does; the usage page registers them as it draws, and the palette runs them. */
export const USAGE_COMMAND_ACTIONS = {
  "usage.cost": (actions: TuiAppActions) => {
    selectUsageMetric(actions, "cost");
    return true;
  },
  "usage.tokens": (actions: TuiAppActions) => {
    selectUsageMetric(actions, "tokens");
    return true;
  },
  "usage.limits": (actions: TuiAppActions) => {
    selectUsageMetric(actions, "limits");
    return true;
  },
  "usage.period.day": (actions: TuiAppActions) => selectUsageWindow(actions, "1d"),
  "usage.period.week": (actions: TuiAppActions) => selectUsageWindow(actions, "7d"),
  "usage.period.month": (actions: TuiAppActions) => selectUsageWindow(actions, "30d"),
  "usage.period.quarter": (actions: TuiAppActions) => selectUsageWindow(actions, "90d"),
} as const satisfies Record<string, (actions: TuiAppActions) => boolean>;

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

interface UsageModelSelector {
  readonly provider?: string;
  readonly model?: string;
  readonly label: string;
}

function usageModelSelectors(filter: unknown): readonly UsageModelSelector[] {
  if (filter === undefined || filter === null) return [];
  if (typeof filter === "string") {
    const separator = filter.includes("/") ? "/" : filter.includes(":") ? ":" : null;
    const separatorIndex = separator === null ? -1 : filter.indexOf(separator);
    const provider = separatorIndex > 0 ? filter.slice(0, separatorIndex) : undefined;
    const model = separator === null ? filter : filter.slice(separatorIndex + 1);
    return [{
      ...(provider === undefined ? {} : { provider }),
      ...(model.length > 0 ? { model } : {}),
      label: filter,
    }];
  }
  if (Array.isArray(filter)) return filter.flatMap((entry) => usageModelSelectors(entry));
  if (typeof filter !== "object") return [];
  const record = filter as Record<string, unknown>;
  if (Array.isArray(record.include)) return usageModelSelectors(record.include);
  const provider = typeof record.provider === "string" && record.provider.length > 0 ? record.provider : undefined;
  const model = typeof record.model === "string" && record.model.length > 0 ? record.model : undefined;
  if (provider === undefined && model === undefined) return [];
  return [{
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    label: [provider, model].filter((part): part is string => part !== undefined).join("/"),
  }];
}

function selectedUsageModelFilter(state: TuiAppState, actions: TuiAppActions): {
  readonly value: unknown;
  readonly local: boolean;
} {
  const local = localUsageModelFilterSelection(actions);
  if (local !== undefined) return { value: local.filter ?? undefined, local: local.filter != null };
  return {
    value: state.usageModelFilter ?? (state.usageSummary !== null && typeof state.usageSummary === "object"
      ? (state.usageSummary as Record<string, unknown>).modelFilter
      : undefined),
    local: false,
  };
}

function modelFilterLabel(filter: unknown): string | undefined {
  const labels = usageModelSelectors(filter).map((selector) => selector.label).filter((label) => label.length > 0);
  if (labels.length > 0) return labels.join(", ");
  if (filter === undefined || filter === null) return undefined;
  const serialized = JSON.stringify(filter);
  return serialized === "{}" ? undefined : serialized;
}

function usageModelSelectorMatches(
  selector: UsageModelSelector,
  bucket: Record<string, unknown>,
): boolean {
  const provider = typeof bucket.provider === "string" ? bucket.provider : undefined;
  const model = typeof bucket.model === "string" ? bucket.model : undefined;
  if (selector.provider !== undefined && provider !== selector.provider) return false;
  if (selector.model !== undefined && model !== selector.model) return false;
  return selector.provider !== undefined || selector.model !== undefined;
}

function filterUsageSummary(summary: unknown, filter: unknown): unknown {
  const selectors = usageModelSelectors(filter);
  if (selectors.length === 0 || summary === null || typeof summary !== "object") return summary;
  const record = summary as Record<string, unknown>;
  if (!Array.isArray(record.buckets)) return summary;
  return {
    ...record,
    buckets: record.buckets.filter((bucket) =>
      typeof bucket === "object" && bucket !== null &&
      selectors.some((selector) => usageModelSelectorMatches(selector, bucket as Record<string, unknown>)),
    ),
  };
}

interface UsagePillButtonProps extends RootProps {
  readonly text: string;
  readonly textStyle: number;
  readonly onPress: () => void;
}

const UsagePillButton = definePrimitive({
  name: "t3-usage-pill-button",
  state: (_context: PrimitiveContext<UsagePillButtonProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Button = slot("button", {
      press: (part) => part.props.onPress(),
      draw: (part) => {
        text(part.frame, part.rect.x, part.rect.y, part.props.text, part.props.textStyle, part.rect);
      },
    });
    return { Root, Button };
  },
});

function renderPillButton(
  frame: Frame,
  rect: Rect,
  id: string,
  label: string,
  style: number,
  run: () => void,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  UsagePillButton.Root(
    frame,
    { id, text: label, textStyle: style, onPress: run },
    (root) => UsagePillButton.Button(root, rect, null, { value: "press", label }),
  );
}

function renderHeaderControls(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  filter: string | undefined,
): void {
  void filter;
  let x = rect.x;
  const refresh = "[refresh rates]";
  renderPillButton(frame, { x, y: rect.y, columns: refresh.length, rows: 1 }, "t3-usage-refresh", refresh, styles.text, () => {
    actions.refreshUsageRates?.(activeEnvironmentId(state));
  });
  x += refresh.length + 2;
  text(frame, x, rect.y, "Range", styles.muted, rect);
  x += 6;
  const activeRange = activeUsageRange(state);
  for (const preset of RANGE_PRESETS) {
    const label = `[${RANGE_LABELS[preset]}]`;
    renderPillButton(
      frame,
      { x, y: rect.y, columns: label.length, rows: 1 },
      `t3-usage-range-${preset}`,
      label,
      activeRange === preset ? styles.accent : styles.text,
      () => {
        selectUsageRange(actions, preset);
      },
    );
    x += label.length + 1;
  }
}

function renderMetricSwitcher(
  frame: Frame,
  rect: Rect,
  metric: UsageMetric,
  actions: TuiAppActions,
  styles: T3Styles,
  filter: string | undefined,
): void {
  let x = rect.x;
  text(frame, x, rect.y, "Show", styles.muted, rect);
  x += 5;
  for (const option of METRICS) {
    const label = `[${option.label}]`;
    renderPillButton(
      frame,
      { x, y: rect.y, columns: label.length, rows: 1 },
      `t3-usage-metric-${option.value}`,
      label,
      metric === option.value ? styles.accent : styles.text,
      () => {
        usageMetrics.set(actions, option.value);
      },
    );
    x += label.length + 1;
  }
  if (filter !== undefined) {
    const chip = `[model: ${truncate(filter, 18)} ×]`;
    renderPillButton(
      frame,
      { x: x + 1, y: rect.y, columns: chip.length, rows: 1 },
      "t3-usage-model-filter-clear",
      chip,
      styles.muted,
      () => {
        clearLocalUsageModelFilter(actions);
        actions.clearUsageModelFilter?.();
      },
    );
  }
}

function metricCard(frame: Frame, rect: Rect, title: string, value: string, detail: string, styles: T3Styles): void {
  if (rect.columns < 4 || rect.rows < 3) return;
  text(frame, rect.x, rect.y, truncate(title, rect.columns), styles.muted, rect);
  text(frame, rect.x, rect.y + 1, truncate(value, rect.columns), styles.accent, rect);
  text(frame, rect.x, rect.y + 2, truncate(detail, rect.columns), styles.text, rect);
}

/** Summed from the buckets with web's rule for when the figure is partial or unavailable. */
function cacheSavingsLabel(summary: unknown): string {
  const buckets = (summary as { readonly buckets?: unknown } | null)?.buckets;
  const savings = new T3Shared.UsageMerge.CacheSavings();
  if (Array.isArray(buckets)) {
    for (const bucket of buckets) if (bucket?.totals) savings.add(bucket);
  }
  return T3Shared.UsageFormatCopy.formatCacheSavings(
    { cacheSavingsUsd: savings.amount, cacheSavingsStatus: savings.status } as never,
    mSource,
    "en-US",
  );
}

function renderKpis(
  frame: Frame,
  rect: Rect,
  normalized: NormalizedUsageSummary,
  savings: string,
  styles: T3Styles,
): void {
  const gap = 2;
  const width = Math.max(12, Math.floor((rect.columns - gap * 3) / 4));
  const cards = [
    ["Total Cost", formatMoney(normalized.totals.costUsd), `${normalized.totals.sessions.toLocaleString()} sessions · ${normalized.totals.records.toLocaleString()} records`],
    ["Total Tokens", formatTokens(normalized.totals.totalTokens), `${formatTokens(normalized.totals.inputTokens)} in · ${formatTokens(normalized.totals.outputTokens)} out`],
    ["Cache Hit %", formatPercent(normalized.totals.cacheHitRatio), [`Cache savings ${savings}`, `Saved ${savings}`, savings].find((label) => widthOf(label) <= width) ?? savings],
    ["Active Window", `${normalized.totals.activeDays || normalized.daily.length}d`, `${normalized.totals.activeDays > 0 ? formatMoney(normalized.totals.costUsd / normalized.totals.activeDays) : formatMoney(0)}/day avg`],
  ] as const;
  cards.forEach(([title, value, detail], index) => {
    metricCard(frame, { x: rect.x + index * (width + gap), y: rect.y, columns: index === 3 ? rect.x + rect.columns - (rect.x + index * (width + gap)) : width, rows: Math.min(3, rect.rows) }, title, value, detail, styles);
  });
}

function renderDailyChart(
  frame: Frame,
  rect: Rect,
  normalized: NormalizedUsageSummary,
  metric: UsageMetric,
  styles: T3Styles,
): void {
  if (rect.rows < 4 || rect.columns < 12) return;
  const byTokens = metric === "tokens";
  text(frame, rect.x, rect.y, byTokens ? "Daily tokens" : "Daily cost & tokens", styles.paneTitle, rect);
  const values = normalized.daily.map((day) => byTokens ? day.totalTokens : day.costUsd);
  if (values.length === 0) {
    text(frame, rect.x, rect.y + 1, "No daily usage in this window.", styles.muted, rect);
    return;
  }
  const chartRect = { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: Math.max(2, rect.rows - 3) };
  drawSparkline(frame, chartRect, values, { min: 0, style: styles.accent });
  const weight = (day: (typeof normalized.daily)[number]) => byTokens ? day.totalTokens : day.costUsd;
  const peak = normalized.daily.reduce((best, day) => weight(day) > weight(best) ? day : best, normalized.daily[0]!);
  const footer = `${normalized.daily[0]?.date ?? ""} → ${normalized.daily.at(-1)?.date ?? ""} · peak ${peak.date} ${formatMoney(peak.costUsd)} / ${formatTokens(peak.totalTokens)} tokens${byTokens ? "" : " · min $0.00"}`;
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
      selectLocalUsageModelFilter(actions, { include: [{ provider: model.provider, model: model.model }] });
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

export function renderUsageDashboard(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (rect.columns < 12 || rect.rows < 6) return;
  shortcuts.registerDrawn(
    frame,
    Object.fromEntries(Object.entries(USAGE_COMMAND_ACTIONS).map(([command, run]) => [command, () => run(actions)])),
  );
  const filterSelection = selectedUsageModelFilter(state, actions);
  const filterValue = filterSelection.value;
  const filteredUsageSummary = filterSelection.local
    ? filterUsageSummary(state.usageSummary, filterValue)
    : state.usageSummary;
  const normalized = normalizeUsageSummary(filteredUsageSummary);
  const rateLimits = normalizeUsageRateLimits(state.usageSummary, state.serverConfig?.providers ?? []);
  const connection = environmentConnection(state);
  const filter = modelFilterLabel(filterValue);
  const metric = usageMetrics.get(actions) ?? "cost";
  renderHeaderControls(frame, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 }, state, actions, styles, filter);
  const environment = state.connection.environmentName ?? state.serverConfig?.environment.label ?? state.settings.environmentName ?? "local";
  text(
    frame,
    rect.x,
    rect.y + 1,
    truncate(`Environment: ${environment} · ${filter === undefined ? "Model filter: all models" : `Model filter: ${filter}`} · ${normalized.sinceDay ?? "?"} → ${normalized.untilDay ?? "?"}`, rect.columns),
    styles.muted,
    rect,
  );
  renderMetricSwitcher(frame, { x: rect.x, y: rect.y + 2, columns: rect.columns, rows: 1 }, metric, actions, styles, filter);

  if (connection.status !== "connected") {
    text(frame, rect.x, rect.y + 4, connection.status === "error" ? "⚠ Environment error" : "⚠ Environment disconnected", styles.status.error, rect);
    text(frame, rect.x, rect.y + 5, truncate(connection.error ?? "Usage data is unavailable until the environment reconnects.", rect.columns), styles.muted, rect);
    return;
  }
  if (state.usageSummary == null) {
    if (state.usageLoading === true) {
      text(frame, rect.x, rect.y + 4, "Loading usage summary…", styles.accent, rect);
    } else {
      text(frame, rect.x, rect.y + 4, "No usage data reported for this window.", styles.muted, rect);
      text(frame, rect.x, rect.y + 5, "Try a longer range or refresh once threads have run.", styles.muted, rect);
    }
    return;
  }
  if (!normalized.valid) {
    text(frame, rect.x, rect.y + 4, "⚠ Usage data error", styles.status.error, rect);
    text(frame, rect.x, rect.y + 5, "The usage payload was malformed; showing every valid row that could be read.", styles.muted, rect);
  }

  renderKpis(frame, { x: rect.x, y: rect.y + 4, columns: rect.columns, rows: 3 }, normalized, cacheSavingsLabel(filteredUsageSummary), styles);
  let y = rect.y + 8;

  const remaining = rect.y + rect.rows - y;
  if (remaining <= 0) return;
  const chartsWide = rect.columns >= 70;
  const chartRows = Math.max(4, Math.min(7, Math.floor(remaining * 0.34)));
  if (metric === "limits") {
    const limitRows = Math.max(0, Math.min(Math.max(chartRows, rateLimits.length + 1), rect.y + rect.rows - y - 1));
    if (limitRows > 0) {
      renderRateLimits(frame, { x: rect.x, y, columns: rect.columns, rows: limitRows }, rateLimits, styles);
      y += limitRows + 1;
    }
  } else if (chartsWide) {
    const leftColumns = Math.floor((rect.columns - 2) / 2);
    renderDailyChart(frame, { x: rect.x, y, columns: leftColumns, rows: chartRows }, normalized, metric, styles);
    renderRateLimits(frame, { x: rect.x + leftColumns + 2, y, columns: rect.columns - leftColumns - 2, rows: chartRows }, rateLimits, styles);
    y += chartRows + 1;
  } else {
    const dailyRows = Math.max(4, Math.min(5, Math.ceil(remaining / 2)));
    renderDailyChart(frame, { x: rect.x, y, columns: rect.columns, rows: dailyRows }, normalized, metric, styles);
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
