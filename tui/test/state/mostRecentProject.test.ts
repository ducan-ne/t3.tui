/**
 * The project the app opens on: web's `sortScopedProjectsForSidebar(live projects, threads, "updated_at")[0]`
 * (`components/Sidebar.logic.ts`, used by `routes/_chat.index.tsx`), case by case; `differential/startupProject.test.ts`
 * compares it with the web function itself.
 */
import { describe, expect, test } from "bun:test";

import { mostRecentProject } from "../../src/state/startupLaunch.ts";

const project = (environmentId: string, id: string, title: string, updatedAt: string, archivedAt: string | null = null) => ({
  environmentId, id, title, createdAt: "2026-01-01T00:00:00.000Z", updatedAt, archivedAt, workspaceRoot: `/work/${id}`,
}) as never;
const thread = (environmentId: string, projectId: string, updatedAt: string, archivedAt: string | null = null) => ({
  environmentId, projectId, createdAt: "2026-01-01T00:00:00.000Z", updatedAt, archivedAt, latestUserMessageAt: null,
}) as never;

const idOf = (row: { environmentId: string; id: string } | null) => (row === null ? null : `${row.environmentId}/${row.id}`);

describe("mostRecentProject", () => {
  test("the project with the newest live thread wins over a newer project date", () => {
    expect(idOf(mostRecentProject(
      [project("e", "a", "alpha", "2026-12-01T00:00:00.000Z"), project("e", "b", "beta", "2026-06-01T00:00:00.000Z")],
      [thread("e", "b", "2026-12-10T00:00:00.000Z"), thread("e", "a", "2026-11-01T00:00:00.000Z")],
    ))).toBe("e/b");
  });

  test("an archived thread does not count, so the project date decides", () => {
    expect(idOf(mostRecentProject(
      [project("e", "a", "alpha", "2026-12-01T00:00:00.000Z"), project("e", "b", "beta", "2026-06-01T00:00:00.000Z")],
      [thread("e", "b", "2026-12-10T00:00:00.000Z", "2026-12-11T00:00:00.000Z")],
    ))).toBe("e/a");
  });

  test("a connected machine's project wins over a newer offline one; with none connected, recency decides (pickHomeProject)", () => {
    const projects = [project("off", "a", "alpha", "2026-12-01T00:00:00.000Z"), project("on", "b", "beta", "2026-06-01T00:00:00.000Z")];
    expect(idOf(mostRecentProject(projects, [], (environmentId) => String(environmentId) === "on"))).toBe("on/b");
    expect(idOf(mostRecentProject(projects, [], () => false))).toBe("off/a");
  });

  test("an archived project is never chosen", () => {
    expect(idOf(mostRecentProject(
      [project("e", "a", "alpha", "2026-12-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z"), project("e", "b", "beta", "2026-06-01T00:00:00.000Z")],
      [thread("e", "a", "2026-12-10T00:00:00.000Z")],
    ))).toBe("e/b");
  });

  test("ties fall back to the title, then the environment and the id", () => {
    expect(idOf(mostRecentProject(
      [project("e2", "x", "same", "2026-06-01T00:00:00.000Z"), project("e1", "y", "same", "2026-06-01T00:00:00.000Z"), project("e1", "a", "other", "2026-06-01T00:00:00.000Z")],
      [],
    ))).toBe("e1/a");
    expect(idOf(mostRecentProject(
      [project("e2", "x", "same", "2026-06-01T00:00:00.000Z"), project("e1", "y", "same", "2026-06-01T00:00:00.000Z")],
      [],
    ))).toBe("e1/y");
  });

  test("projects of two environments compete by activity", () => {
    expect(idOf(mostRecentProject(
      [project("e1", "a", "alpha", "2026-06-01T00:00:00.000Z"), project("e2", "b", "beta", "2026-06-01T00:00:00.000Z")],
      [thread("e2", "b", "2026-12-10T00:00:00.000Z")],
    ))).toBe("e2/b");
  });

  test("no projects, or only archived ones: nothing to open", () => {
    expect(mostRecentProject([], [])).toBeNull();
    expect(mostRecentProject([project("e", "a", "alpha", "2026-06-01T00:00:00.000Z", "2026-06-02T00:00:00.000Z")], [])).toBeNull();
  });
});
