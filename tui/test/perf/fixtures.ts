import type {
  DiffFileEntry,
  ProjectSummary,
  ThreadFeedMessage,
  ThreadSummary,
  TuiAppState,
} from "../../src/ui/types.ts";
import type { TuiProviderSkill } from "../../src/state/providerSkills.ts";

export interface PerfStats {
  readonly count: number;
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly totalMs: number;
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export function measureSamples(
  iterations: number,
  fn: (index: number) => void,
  warmup = 5,
): PerfStats {
  for (let i = 0; i < warmup; i += 1) fn(i);
  const samples: number[] = [];
  let totalMs = 0;
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    fn(i);
    const dt = performance.now() - t0;
    samples.push(dt);
    totalMs += dt;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: iterations,
    minMs: sorted[0] ?? 0,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted[sorted.length - 1] ?? 0,
    meanMs: iterations > 0 ? totalMs / iterations : 0,
    totalMs,
  };
}

export function reportPerf(name: string, stats: PerfStats, extra = ""): void {
  if (process.env.T3_PERF_REPORT !== "1") return;
  const suffix = extra ? ` | ${extra}` : "";
  console.log(
    `[PERF] ${name}: p50=${stats.p50Ms.toFixed(2)}ms p95=${stats.p95Ms.toFixed(2)}ms max=${stats.maxMs.toFixed(2)}ms mean=${stats.meanMs.toFixed(2)}ms (n=${stats.count})${suffix}`,
  );
}

export interface HeavyFixtureOptions {
  readonly projectCount?: number;
  readonly threadCount?: number;
  readonly messageCount?: number;
  readonly diffFileCount?: number;
  readonly workspaceFileCount?: number;
  readonly skillCount?: number;
}

function buildUnifiedPatch(path: string, hunkCount: number, linesPerHunk: number): string {
  const out: string[] = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
  ];
  for (let h = 0; h < hunkCount; h += 1) {
    const start = h * 40 + 1;
    out.push(`@@ -${start},${linesPerHunk + 2} +${start},${linesPerHunk + 4} @@ export function section${h}() {`);
    out.push(`   const base = ${h};`);
    for (let l = 0; l < linesPerHunk; l += 1) {
      if (l % 4 === 1) {
        out.push(`-  const prev_${h}_${l} = computeLegacy(${l});`);
        out.push(`+  const next_${h}_${l} = computeOptimized(${l}, base);`);
      } else {
        out.push(`   const keep_${h}_${l} = ${l};`);
      }
    }
    out.push(`+  return { ok: true, section: ${h} };`);
    out.push(`+  // trailing invariant check ${h}`);
    out.push(` }`);
  }
  return `${out.join("\n")}\n`;
}

export function createHeavyDiffFiles(fileCount = 30): DiffFileEntry[] {
  const dirs = ["tui/src/ui", "tui/src/state", "tui/src/diff", "tui/src/composer", "tui/src/terminal"];
  const files: DiffFileEntry[] = [];
  for (let i = 0; i < fileCount; i += 1) {
    const dir = dirs[i % dirs.length]!;
    const path = `${dir}/module_${String(i).padStart(2, "0")}.ts`;
    const patch = buildUnifiedPatch(path, 3, 16);
    files.push({
      path,
      additions: 18,
      deletions: 12,
      patch,
    });
  }
  return files;
}

export function createHeavyWorkspaceFiles(count = 400): string[] {
  const roots = [
    "tui/src/ui",
    "tui/src/state",
    "tui/src/diff",
    "tui/src/composer",
    "tui/src/terminal",
    "tui/src/platform",
    "tui/test/ui",
    "tui/test/parity",
    "scripts",
    ".agents/skills/verify-t3-tui",
  ];
  const exts = [".ts", ".tsx", ".md", ".json", ".rs"];
  const files: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const root = roots[i % roots.length]!;
    const sub = i % 3 === 0 ? `sub_${i % 7}/` : "";
    const ext = exts[i % exts.length]!;
    files.push(`${root}/${sub}file_${String(i).padStart(3, "0")}${ext}`);
  }
  return files;
}

export function createHeavyProviderSkills(count = 50): TuiProviderSkill[] {
  const scopes = ["repo", "project", "personal", "app"] as const;
  const providers = ["claudeAgent", "codex", "antigravity"] as const;
  const skills: TuiProviderSkill[] = [];
  for (let i = 0; i < count; i += 1) {
    const scope = scopes[i % scopes.length]!;
    const provider = providers[i % providers.length]!;
    skills.push({
      provider,
      name: `perf-skill-${String(i).padStart(2, "0")}`,
      displayName: `Perf Skill ${i}`,
      shortDescription: `Benchmark skill ${i} for autocomplete ranking`,
      description: `Detailed description for perf skill ${i}`,
      scope,
      path: `/workspace/.agents/skills/perf-skill-${i}/SKILL.md`,
      source: "server",
    });
  }
  return skills;
}

export function createHeavyWorkspaceOverrides(options: HeavyFixtureOptions = {}): Partial<TuiAppState> {
  const projectCount = options.projectCount ?? 30;
  const threadCount = options.threadCount ?? 300;
  const messageCount = options.messageCount ?? 100;
  const diffFileCount = options.diffFileCount ?? 30;
  const workspaceFileCount = options.workspaceFileCount ?? 400;
  const skillCount = options.skillCount ?? 50;

  const projects: ProjectSummary[] = [];
  const threadIdsByProject = new Map<string, string[]>();
  for (let p = 0; p < projectCount; p += 1) {
    const id = `proj-${p}`;
    threadIdsByProject.set(id, []);
    projects.push({
      id,
      title: `project-${String(p).padStart(2, "0")}`,
      environmentId: "env-local",
      workspaceRoot: `/workspace/project-${p}`,
      threadIds: threadIdsByProject.get(id)!,
    });
  }

  const statuses: ThreadSummary["status"][] = ["idle", "working", "waiting_input", "waiting_approval", "error", "settled"];
  const threads: ThreadSummary[] = [];
  const baseMs = Date.UTC(2026, 11, 5, 12, 0, 0);
  for (let t = 0; t < threadCount; t += 1) {
    const project = projects[t % projectCount]!;
    const id = `thread-${t}`;
    threadIdsByProject.get(project.id)!.push(id);
    const status = t < 6 ? "working" : t >= 30 ? "settled" : statuses[t % statuses.length]!;
    const updatedAt = new Date(baseMs - t * 600_000).toISOString();
    threads.push({
      id,
      projectId: project.id,
      environmentId: "env-local",
      title: `Perf thread ${t} refactoring ${project.title} rendering pipeline`,
      status,
      updatedAt,
      unreadCount: t % 11 === 0 ? 1 : 0,
      latestUserMessageAt: updatedAt,
      branch: t % 4 === 0 ? `feat/perf-${t}` : "main",
      provider: t % 2 === 0 ? "claudeAgent" : "codex",
      modelLabel: t % 2 === 0 ? "Claude Sonnet 5.5" : "GPT-5",
      pinned: t < 3,
      unseenCompletion: t % 11 === 0,
    });
  }

  const messages: ThreadFeedMessage[] = [];
  for (let m = 0; m < messageCount; m += 1) {
    const isUser = m % 2 === 0;
    const createdAt = new Date(baseMs - (messageCount - m) * 60_000).toISOString();
    if (isUser) {
      messages.push({
        id: `msg-${m}`,
        role: "user",
        text: `Turn ${m}: inspect [module_${String(m % 10).padStart(2, "0")}.ts](file:///workspace/project-0/tui/src/ui/module_${String(m % 10).padStart(2, "0")}.ts) and optimize frame latency.`,
        timestamp: createdAt,
      });
    } else {
      messages.push({
        id: `msg-${m}`,
        role: "assistant",
        text: [
          `### Step ${m} Summary`,
          "",
          `Updated layout cache and verified zero extra allocations in \`renderFrame_${m}\`.`,
          "",
          "```ts",
          `export function renderFrame_${m}(cols: number, rows: number): number {`,
          `  return Math.max(1, cols * rows - ${m});`,
          "}",
          "```",
          "",
          `- Checked **p95** budget for turn ${m}`,
          `- Verified [file_${String(m % 20).padStart(3, "0")}.ts](file:///workspace/project-0/tui/src/ui/file_${String(m % 20).padStart(3, "0")}.ts)`,
        ].join("\n"),
        timestamp: createdAt,
        tools: [
          {
            id: `tool-${m}-1`,
            title: "Read file",
            kind: "file_read",
            status: "completed",
            summary: `Read tui/src/ui/module_${String(m % 10).padStart(2, "0")}.ts`,
          },
          {
            id: `tool-${m}-2`,
            title: "Run tests",
            kind: "command_execution",
            status: "completed",
            summary: `bun test tui/test/perf`,
            detail: "1255 pass, 0 fail",
          },
        ],
      });
    }
  }

  const diffFiles = createHeavyDiffFiles(diffFileCount);
  const workspaceFiles = createHeavyWorkspaceFiles(workspaceFileCount);

  return {
    projects,
    threads,
    activeProjectId: projects[0]!.id,
    activeThreadId: threads[0]!.id,
    messages,
    diffFiles,
    workspaceFiles,
    workspaceEntries: workspaceFiles.map((path) => ({
      path,
      kind: "file" as const,
    })),
    sidebarVisible: true,
    diffDrawerVisible: false,
  };
}
