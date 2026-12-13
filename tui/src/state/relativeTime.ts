/**
 * Web's relative time (apps/web/src/timestampFormat.ts `relativeTimeElapsedMs`, `msUntilRelativeTimeChange`,
 * `formatRelativeTimeLabel`), the label web's `RelativeTime` component renders.
 * `tui/test/differential/relativeTime.test.ts` runs both on the same inputs.
 */
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function parseTimestampDate(isoDate: string): Date | null {
  const date = new Date(isoDate);
  return Number.isNaN(date.getTime()) ? null : date;
}

function relativeTimeUnitMs(elapsedMs: number): number {
  if (elapsedMs < HOUR_MS) return MINUTE_MS;
  if (elapsedMs < DAY_MS) return HOUR_MS;
  return DAY_MS;
}

/** Elapsed time floored to the label's precision; equal labels yield equal values. */
export function relativeTimeElapsedMs(isoDate: string, nowMs: number = Date.now()): number | null {
  const date = parseTimestampDate(isoDate);
  if (!date) return null;
  const elapsedMs = Math.max(0, nowMs - date.getTime());
  const unitMs = relativeTimeUnitMs(elapsedMs);
  return Math.floor(elapsedMs / unitMs) * unitMs;
}

/** When the label of `isoDate` next changes, capped at a day so a timer never exceeds 2^31-1. */
export function msUntilRelativeTimeChange(isoDate: string, nowMs: number = Date.now()): number | null {
  const date = parseTimestampDate(isoDate);
  if (!date) return null;
  const elapsedMs = Math.max(0, nowMs - date.getTime());
  const unitMs = relativeTimeUnitMs(elapsedMs);
  const nextChangeMs = date.getTime() + (Math.floor(elapsedMs / unitMs) + 1) * unitMs;
  return Math.min(nextChangeMs - nowMs, DAY_MS);
}

/** "just now", "5m ago", "3h ago", "2d ago"; empty for a timestamp that does not parse. */
export function relativeTimeLabel(isoDate: string, nowMs: number = Date.now()): string {
  const elapsedMs = relativeTimeElapsedMs(isoDate, nowMs);
  if (elapsedMs === null) return "";
  const seconds = Math.floor(elapsedMs / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
