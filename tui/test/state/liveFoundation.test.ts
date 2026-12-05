import { describe, expect, mock, test } from "bun:test";

import type { T3State } from "../../src/t3-bridge/index.ts";
import { projectEnvironmentSummaries } from "../../src/state/projections/environments.ts";
import { projectThreadShellSummary } from "../../src/state/projections/threadShells.ts";
import { createThreadVisitDispatcher } from "../../src/state/projections/visitTracker.ts";

function shellFixture(): T3State.ModelsState.EnvironmentThreadShell {
  return {
    environmentId: "env-a",
    id: "thread-a",
    projectId: "project-a",
    title: "Faithful thread",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    branch: "main",
    modelSelection: { provider: "codex", model: "gpt-5" },
    runtime: { mode: "sandbox" },
    lineage: { parentThreadId: "thread-parent" },
    latestRun: { id: "run-1", status: "completed" },
    activeOrderKey: "active-key",
    pinOrderKey: "pin-key",
    settledOverride: "settled",
    snoozedUntil: "2026-01-03T00:00:00.000Z",
    lastVisitedAt: "2026-01-01T12:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    tags: [],
  } as unknown as T3State.ModelsState.EnvironmentThreadShell;
}

describe("live foundation projections", () => {
  test("keeps the raw EnvironmentThreadShell untouched while deriving the terminal row", () => {
    const raw = shellFixture();
    const { summary, raw: projectedRaw } = projectThreadShellSummary(raw);

    const faithful = projectedRaw as unknown as Record<string, unknown>;
    expect(projectedRaw).toBe(raw);
    expect(faithful.lineage).toEqual({ parentThreadId: "thread-parent" });
    expect(faithful.latestRun).toEqual({ id: "run-1", status: "completed" });
    expect(faithful.runtime).toEqual({ mode: "sandbox" });
    expect(faithful.modelSelection).toEqual({ provider: "codex", model: "gpt-5" });
    expect(faithful.activeOrderKey).toBe("active-key");
    expect(faithful.pinOrderKey).toBe("pin-key");
    expect(faithful.settledOverride).toBe("settled");
    expect(faithful.snoozedUntil).toBe("2026-01-03T00:00:00.000Z");
    expect(faithful.lastVisitedAt).toBe("2026-01-01T12:00:00.000Z");
    expect(summary.id).toBe("thread-a");
    expect(summary.snoozedUntil).toBe("2026-01-03T00:00:00.000Z");
  });

  test("preserves every enabled environment instead of collapsing to the first", () => {
    const projected = projectEnvironmentSummaries([
      { environmentId: "env-a", label: "Local", phase: "connected", serverConfig: null },
      { environmentId: "env-b", label: "Remote", phase: "connecting", errorMessage: "waiting" },
    ]);

    expect(projected.map((environment) => environment.environmentId)).toEqual(["env-a", "env-b"]);
    expect(projected[1]?.label).toBe("Remote");
    expect(projected[1]?.errorMessage).toBe("waiting");
  });

  test("thread visit dispatcher delegates selection to the upstream tracker seam", () => {
    const track = mock(() => undefined);
    const dispatcher = createThreadVisitDispatcher(track);
    const ref = { environmentId: "env-a", threadId: "thread-a" } as never;

    dispatcher.selectThread(ref);

    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith(ref);
    expect(dispatcher.active()).toBe(ref);
  });
});
