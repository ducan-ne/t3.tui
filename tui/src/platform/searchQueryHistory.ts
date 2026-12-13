/**
 * The thread search's remembered queries. Web keeps them in localStorage (`searchQueryHistoryStore.ts`,
 * `t3code:thread-search-history:v1`); the TUI keeps the same list in its own config directory. Which
 * queries are kept, and how many, is the shared `rememberSearchQuery`.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { T3Features } from "../t3-bridge/index.ts";
import { resolveTuiConfigDir } from "./index.ts";

const FILE = "thread-search-history.json";

export interface SearchQueryHistory {
  queries(): readonly string[];
  remember(query: string): void;
  clear(): void;
}

function createSearchQueryHistory(initial: unknown, save: (queries: readonly string[]) => void): SearchQueryHistory {
  let queries = T3Features.SearchQueryHistory.readSearchQueryHistory(initial);
  const update = (next: readonly string[]) => {
    queries = next;
    save(next);
  };
  return {
    queries: () => queries,
    remember: (query) => {
      const next = T3Features.SearchQueryHistory.rememberSearchQuery(queries, query);
      if (next !== queries) update(next);
    },
    clear: () => {
      if (queries.length > 0) update([]);
    },
  };
}

export function createMemorySearchQueryHistory(): SearchQueryHistory {
  return createSearchQueryHistory([], () => {});
}

/** Best effort, as web's localStorage write: a failure only means the history is not kept. */
export function createFileSearchQueryHistory(env: NodeJS.ProcessEnv = process.env): SearchQueryHistory {
  const path = join(resolveTuiConfigDir(env), FILE);
  let saved: unknown = [];
  try {
    if (existsSync(path)) saved = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    saved = [];
  }
  return createSearchQueryHistory(saved, (queries) => {
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(queries)}\n`, { encoding: "utf8", mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, path);
    } catch {
      // Not remembering is harmless.
    }
  });
}
