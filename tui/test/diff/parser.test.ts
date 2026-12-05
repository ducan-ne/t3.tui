import { describe, expect, test } from "bun:test";
import {
  computeIntralineDiffRanges,
  createDiffFromContents,
  normalizePatchPath,
  stripGitTransportPrefix,
  parseDiffFileEntries,
  parsePatch,
} from "../../src/diff/index.ts";

const MULTI_FILE_PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@ function alpha
 context one
-old value alpha
+new value alpha
 context two
 context three
diff --git a/lib/new.py b/lib/new.py
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/lib/new.py
@@ -0,0 +1,2 @@
+def answer():
+    return 42
`;

describe("diff parser", () => {
  test("parses multi-file patches with paths, filetypes, stats, hunks, and line numbers", () => {
    const files = parsePatch(MULTI_FILE_PATCH);
    expect(files).toHaveLength(2);

    const first = files[0]!;
    expect(first.path).toBe("src/a.ts");
    expect(first.filetype).toBe("typescript");
    expect(first.language).toBe("typescript");
    expect(first.changeType).toBe("change");
    expect(first.additions).toBe(1);
    expect(first.deletions).toBe(1);
    expect(first.hunks).toHaveLength(1);
    expect(first.hunks[0]?.header).toBe("@@ -1,4 +1,4 @@ function alpha");
    expect(first.hunks[0]?.context).toBe("function alpha");
    expect(first.hunks[0]?.lines.map((line) => line.kind)).toEqual([
      "context",
      "deletion",
      "addition",
      "context",
      "context",
    ]);
    expect(first.hunks[0]?.lines[1]?.oldLineNo).toBe(2);
    expect(first.hunks[0]?.lines[1]?.newLineNo).toBeUndefined();
    expect(first.hunks[0]?.lines[2]?.newLineNo).toBe(2);
    expect(first.hunks[0]?.lines[4]?.oldLineNo).toBe(4);

    const second = files[1]!;
    expect(second.path).toBe("lib/new.py");
    expect(second.filetype).toBe("python");
    expect(second.changeType).toBe("new");
    expect(second.additions).toBe(2);
    expect(second.deletions).toBe(0);
    expect(second.hunks[0]?.lines.map((line) => line.newLineNo)).toEqual([1, 2]);
  });

  test("marks precise word-level intraline ranges for modified line pairs", () => {
    const [file] = parsePatch(MULTI_FILE_PATCH);
    const deletion = file?.hunks[0]?.lines.find((line) => line.kind === "deletion");
    const addition = file?.hunks[0]?.lines.find((line) => line.kind === "addition");
    expect(deletion?.paired).toBe(true);
    expect(addition?.paired).toBe(true);
    expect(deletion?.intralineRanges).toEqual([{ start: 0, end: 3 }]);
    expect(addition?.intralineRanges).toEqual([{ start: 0, end: 3 }]);

    const ranges = computeIntralineDiffRanges("old value alpha beta", "new value alpha gamma");
    expect(ranges.deletion).toEqual([
      { start: 0, end: 3 },
      { start: 16, end: 20 },
    ]);
    expect(ranges.addition).toEqual([
      { start: 0, end: 3 },
      { start: 16, end: 21 },
    ]);
  });

  test("detects pure renames and normalizes quoted patch paths", () => {
    const renamePatch = `diff --git a/old/name.ts b/new/name.ts
similarity index 100%
rename from old/name.ts
rename to new/name.ts
`;
    const [renamed] = parsePatch(renamePatch);
    expect(renamed?.changeType).toBe("rename-pure");
    expect(renamed?.oldPath).toBe("old/name.ts");
    expect(renamed?.path).toBe("new/name.ts");
    expect(normalizePatchPath('"tab\\tfile.txt"')).toBe("tab\tfile.txt");
    expect(normalizePatchPath("a/src/file.ts")).toBe("a/src/file.ts");
    expect(stripGitTransportPrefix("a/src/file.ts")).toBe("src/file.ts");
  });

  test("records T3 cut-line notes on truncated diff lines", () => {
    const patch = `diff --git a/long.ts b/long.ts
index 1111111..2222222 100644
--- a/long.ts
+++ b/long.ts
@@ -1 +1 @@
-const short = 1
+const long = 1 …[1,000 more characters]
`;
    const [file] = parsePatch(patch);
    const addition = file?.hunks[0]?.lines.find((line) => line.kind === "addition");
    expect(addition?.cutNoteStart).toBe(15);
  });

  test("creates a structured diff from two file contents", () => {
    const file = createDiffFromContents("const answer = 41\n", "const answer = 42\n", "src/answer.ts");
    expect(file.path).toBe("src/answer.ts");
    expect(file.filetype).toBe("typescript");
    expect(file.isPartial).toBe(false);
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
    expect(file.hunks[0]?.lines.find((line) => line.kind === "addition")?.intralineRanges).toEqual([
      { start: 15, end: 17 },
    ]);
  });

  test("parses DiffFileEntry patches and preserves entry fallback metadata", () => {
    const files = parseDiffFileEntries([
      {
        path: "src/a.ts",
        additions: 1,
        deletions: 1,
        patch: MULTI_FILE_PATCH.split("diff --git a/lib/new.py")[0] ?? MULTI_FILE_PATCH,
      },
      {
        path: "empty.ts",
        additions: 0,
        deletions: 0,
        patch: "",
      },
    ]);
    expect(files).toHaveLength(2);
    expect(files[0]?.path).toBe("src/a.ts");
    expect(files[0]?.additions).toBe(1);
    expect(files[1]?.path).toBe("empty.ts");
    expect(files[1]?.hunks).toEqual([]);
  });
});
