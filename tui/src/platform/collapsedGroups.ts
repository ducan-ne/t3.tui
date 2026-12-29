/**
 * The thread groups toggled from how their section starts (folded in Pinned and Active, unfolded in Snoozed and
 * Settled). Web keeps the list in localStorage (`t3code:sidebar:collapsed-groups`, `SidebarThreadGroup.tsx`); the TUI
 * keeps the same list in its own config directory. The keys and the cap are client-runtime's `toggleThreadGroupCollapse`.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { resolveTuiConfigDir } from "./index.ts";

const FILE = "sidebar-collapsed-groups.json";

export interface CollapsedGroups {
  ids(): readonly string[];
  save(ids: readonly string[]): void;
}

/** Kept for the session only: the sidebar's default where no store is given. */
export function createMemoryCollapsedGroups(): CollapsedGroups {
  let current: readonly string[] = [];
  return { ids: () => current, save: (ids) => void (current = ids) };
}

/** Best effort, as web's localStorage write: a failure only means the folds are not kept. */
export function createFileCollapsedGroups(env: NodeJS.ProcessEnv = process.env): CollapsedGroups {
  const path = join(resolveTuiConfigDir(env), FILE);
  let current: readonly string[] = [];
  try {
    if (existsSync(path)) {
      const saved: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (Array.isArray(saved)) current = saved.filter((id): id is string => typeof id === "string");
    }
  } catch {
    current = [];
  }
  return {
    ids: () => current,
    save(ids) {
      current = ids;
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const temporary = `${path}.${process.pid}.tmp`;
        writeFileSync(temporary, `${JSON.stringify(ids)}\n`, { encoding: "utf8", mode: 0o600 });
        chmodSync(temporary, 0o600);
        renameSync(temporary, path);
      } catch {
        // Not remembering is harmless.
      }
    },
  };
}
