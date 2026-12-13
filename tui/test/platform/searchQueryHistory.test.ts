/**
 * The thread search's remembered queries (web's `searchQueryHistoryStore`, `rememberSearchQuery`), kept in
 * the TUI config directory instead of localStorage.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFileSearchQueryHistory, createMemorySearchQueryHistory } from "../../src/platform/searchQueryHistory.ts";

let root: string | null = null;
afterEach(() => {
  if (root !== null) rmSync(root, { recursive: true, force: true });
  root = null;
});
const env = () => {
  root = mkdtempSync(join(tmpdir(), "t3-search-history-"));
  return { T3_TUI_CONFIG_DIR: root } as NodeJS.ProcessEnv;
};

describe("remembering queries", () => {
  test("newest first, trimmed, de-duplicated, blank ignored, at most ten", () => {
    const history = createMemorySearchQueryHistory();
    history.remember("  alpha ");
    history.remember("beta");
    history.remember("alpha");
    history.remember("   ");
    expect(history.queries()).toEqual(["alpha", "beta"]);
    for (let index = 0; index < 12; index += 1) history.remember(`query ${index}`);
    expect(history.queries()).toHaveLength(10);
    expect(history.queries()[0]).toBe("query 11");
  });

  test("clearing empties it", () => {
    const history = createMemorySearchQueryHistory();
    history.remember("alpha");
    history.clear();
    expect(history.queries()).toEqual([]);
  });
});

describe("the file in the TUI config directory", () => {
  test("what is remembered is there for the next run, and clearing writes the empty list", () => {
    const environment = env();
    createFileSearchQueryHistory(environment).remember("alpha");
    const next = createFileSearchQueryHistory(environment);
    expect(next.queries()).toEqual(["alpha"]);
    next.clear();
    expect(createFileSearchQueryHistory(environment).queries()).toEqual([]);
    expect(JSON.parse(readFileSync(join(root!, "thread-search-history.json"), "utf8"))).toEqual([]);
  });

  test("an unreadable file is an empty history, and nothing is written until something is remembered", () => {
    const environment = env();
    writeFileSync(join(root!, "thread-search-history.json"), "not json");
    const history = createFileSearchQueryHistory(environment);
    expect(history.queries()).toEqual([]);
    history.clear();
    expect(readFileSync(join(root!, "thread-search-history.json"), "utf8")).toBe("not json");
    expect(existsSync(join(root!, "thread-search-history.json"))).toBe(true);
  });
});
