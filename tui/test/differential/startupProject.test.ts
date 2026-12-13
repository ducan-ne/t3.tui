/**
 * `mostRecentProject` (state/startupLaunch.ts) against what web's index route opens:
 * `sortScopedProjectsForSidebar(projects that are not archived, threads, "updated_at")[0]`
 * (`components/Sidebar.logic.ts`, used by `routes/_chat.index.tsx`), fed the same projects and threads.
 */
import { describe, expect, test } from "bun:test";

import { mostRecentProject } from "../../src/state/startupLaunch.ts";
import { importWebLogic } from "./webLogic.ts";
import { registerWebUiStubs } from "./webUiStubs.ts";

type WebFn = (...args: any[]) => any;
registerWebUiStubs();
const sidebar = await importWebLogic<Record<"sortScopedProjectsForSidebar", WebFn>>("components/Sidebar.logic.ts");

interface Project {
  environmentId: string;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string | null;
  archivedAt: string | null;
  workspaceRoot: string;
}
interface Thread {
  id: string;
  environmentId: string;
  projectId: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  latestUserMessageAt: string | null;
}

const webPick = (projects: readonly Project[], threads: readonly Thread[]): Project | null =>
  sidebar.sortScopedProjectsForSidebar(projects.filter((project) => project.archivedAt == null), threads, "updated_at")[0] ?? null;
const key = (project: { environmentId: string; id: string } | null) => (project === null ? null : `${project.environmentId}/${project.id}`);

/** Deterministic, so a failure names the same case every run. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function scenario(seed: number): { projects: Project[]; threads: Thread[] } {
  const next = random(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  // A small pool of dates, titles and ids makes ties, the case the tie-breaks decide, common.
  const dates = ["2026-01-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z", "2026-12-10T08:30:00.000Z", "2026-12-11T00:00:00.000Z"];
  const environments = ["env-a", "env-b"];
  const projects: Project[] = Array.from({ length: 1 + Math.floor(next() * 5) }, (_, index) => ({
    environmentId: pick(environments),
    id: `p${index % 3}`,
    title: pick(["alpha", "beta", "beta", "Gamma"]),
    createdAt: pick(dates),
    updatedAt: next() < 0.2 ? null : pick(dates),
    archivedAt: next() < 0.2 ? pick(dates) : null,
    workspaceRoot: `/work/p${index}`,
  }));
  const threads: Thread[] = Array.from({ length: Math.floor(next() * 7) }, (_, index) => {
    const project = next() < 0.85 && projects.length > 0 ? pick(projects) : { environmentId: pick(environments), id: "gone" };
    return {
      id: `t${index}`,
      environmentId: project.environmentId,
      projectId: project.id,
      createdAt: pick(dates),
      updatedAt: pick(dates),
      archivedAt: next() < 0.25 ? pick(dates) : null,
      latestUserMessageAt: next() < 0.5 ? pick(dates) : null,
    };
  });
  return { projects, threads };
}

describe("the project the app opens on (routes/_chat.index.tsx)", () => {
  test("agrees with web on 2000 generated sets of projects and threads", () => {
    for (let seed = 1; seed <= 2000; seed += 1) {
      const { projects, threads } = scenario(seed);
      expect([seed, key(mostRecentProject(projects as never, threads as never))]).toEqual([seed, key(webPick(projects, threads))]);
    }
  });

  test("agrees with web when nothing can be opened", () => {
    expect(mostRecentProject([], [])).toBeNull();
    expect(webPick([], [])).toBeNull();
    const archived: Project = {
      environmentId: "env-a", id: "p", title: "p", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: null,
      archivedAt: "2026-02-01T00:00:00.000Z", workspaceRoot: "/work/p",
    };
    expect(key(mostRecentProject([archived] as never, []))).toBe(key(webPick([archived], [])));
  });
});
