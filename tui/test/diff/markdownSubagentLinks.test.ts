import { describe, expect, test } from "bun:test";
import { createStyles, defaultTheme, type Line } from "tui";
import {
  createNativeHighlightedMarkdown,
  markdownCodeActionLineTargets,
  registerMarkdownShellRunner,
} from "../../src/diff/markdownHighlight.ts";
import { markdownCodeCopyLineTargets } from "../../src/diff/nativeMarkdown.ts";

function lineText(lines: readonly Line[]): string[] {
  return lines.map((line) => line.map((span) => span.text).join(""));
}

describe("markdown subagent and thread links", () => {
  test("resolves real titles via resolveThreadLink and normalizes subagent titles", () => {
    const styles = createStyles();
    const renderer = createNativeHighlightedMarkdown(styles, defaultTheme);

    const autolink = renderer.render("<t3-thread://v1/sub-1>", 80, {
      graphics: false,
      resolveThreadLink: (threadId) =>
        threadId === "sub-1"
          ? { title: "Subagent: /root/code_reviewer", isSubagent: true }
          : undefined,
      threadLinkVersion: "v1",
    });
    expect(lineText(autolink.lines).join("\n")).toContain("Code Reviewer");
    expect(lineText(autolink.lines).join("\n")).not.toContain("t3-thread://");

    const markdownLink = renderer.render("[Subagent: /root/test_runner](t3-thread://v1/sub-2)", 80, {
      graphics: false,
      resolveThreadLink: () => undefined,
      threadLinkVersion: "v1",
    });
    expect(lineText(markdownLink.lines).join("\n")).toContain("Test Runner");
    expect(lineText(markdownLink.lines).join("\n")).not.toContain("/root/");
  });

  test("never guesses provider from thread title or UUID; only emits avatar when driver or providerInstanceId is present", () => {
    const styles = createStyles();
    const renderer = createNativeHighlightedMarkdown(styles, defaultTheme);

    const withoutDriver = renderer.render("[Claude helper](t3-thread://v1/gemini-uuid-123)", 80, {
      graphics: true,
      resolveThreadLink: () => ({ title: "Claude helper", isSubagent: true }),
      threadLinkVersion: "no-driver",
    });
    expect(withoutDriver.imageOverlays ?? []).toEqual([]);

    const withDriver = renderer.render("<t3-thread://v1/sub-with-driver>", 80, {
      graphics: true,
      resolveThreadLink: () => ({
        title: "Subagent: Auth audit",
        isSubagent: true,
        driver: "codex",
        status: "running",
      }),
      threadLinkVersion: "with-driver",
    });
    expect(withDriver.imageOverlays).toEqual([
      {
        lineIndex: 0,
        startCol: 0,
        columns: 2,
        rows: 1,
        source: { kind: "avatar", provider: "codex", status: "running" },
      },
    ]);

    const withInstanceId = renderer.render("<t3-thread://v2/env-1/sub-with-instance>", 80, {
      graphics: true,
      resolveThreadLink: (threadId, environmentId) =>
        threadId === "sub-with-instance" && environmentId === "env-1"
          ? {
              title: "Research",
              providerInstanceId: "anthropic-claude",
              status: "completed",
            }
          : undefined,
      threadLinkVersion: "with-instance",
    });
    expect(withInstanceId.imageOverlays).toEqual([
      {
        lineIndex: 0,
        startCol: 0,
        columns: 2,
        rows: 1,
        source: { kind: "avatar", provider: "anthropic-claude", status: "completed" },
      },
    ]);
  });

  test("invalidates render cache when threadLinkVersion or graphics changes", () => {
    const styles = createStyles();
    const renderer = createNativeHighlightedMarkdown(styles, defaultTheme);
    const source = "<t3-thread://v1/sub-cache>";

    const first = renderer.render(source, 80, {
      graphics: false,
      threadLinkVersion: "v1",
      resolveThreadLink: () => ({ title: "Initial Title", driver: "claude", status: "running" }),
    });
    expect(lineText(first.lines).join("\n")).toContain("Initial Title");
    expect(first.imageOverlays ?? []).toEqual([]);

    // Same threadLinkVersion & graphics hits cache.
    const cachedHit = renderer.render(source, 80, {
      graphics: false,
      threadLinkVersion: "v1",
      resolveThreadLink: () => ({ title: "Should Not Be Read On Hit" }),
    });
    expect(lineText(cachedHit.lines).join("\n")).toContain("Initial Title");
    expect(renderer.cacheStats().hits).toBe(1);

    // Changing threadLinkVersion invalidates cache.
    const updatedVersion = renderer.render(source, 80, {
      graphics: false,
      threadLinkVersion: "v2",
      resolveThreadLink: () => ({ title: "Updated Title", driver: "claude", status: "completed" }),
    });
    expect(lineText(updatedVersion.lines).join("\n")).toContain("Updated Title");

    // Changing graphics invalidates cache.
    const withGraphics = renderer.render(source, 80, {
      graphics: true,
      threadLinkVersion: "v2",
      resolveThreadLink: () => ({ title: "Updated Title", driver: "claude", status: "completed" }),
    });
    expect(withGraphics.imageOverlays?.length).toBe(1);
    expect(withGraphics.imageOverlays?.[0]?.source).toEqual({
      kind: "avatar",
      provider: "claude",
      status: "completed",
    });
  });
});

describe("markdown code block actions", () => {
  function render(source: string, columns = 70) {
    const renderer = createNativeHighlightedMarkdown(createStyles(), defaultTheme);
    return renderer.render(source, columns, { graphics: false, messageId: "code-actions" });
  }

  test("a shell block shows [Run] [Wrap] [copy] with hit columns that match the header text", () => {
    const calls: string[] = [];
    registerMarkdownShellRunner((command) => calls.push(command));
    try {
      const result = render("```bash\necho hi\n```");
      const rows = lineText(result.lines);
      const header = rows[0]!;
      expect(header).toMatch(/\[Run\] \[Wrap\] \[copy\]/);
      const [hit] = markdownCodeCopyLineTargets(result.lines[0]!);
      expect(hit).toBeDefined();
      expect(result.copyTargets).toHaveLength(1);
      const buttons = markdownCodeActionLineTargets(hit!);
      expect(buttons.map((button) => button.label)).toEqual(["[Run]", "[Wrap]"]);
      for (const button of buttons) expect(header.slice(button.column, button.column + button.width)).toBe(button.label);
      buttons[0]!.activate();
      expect(calls).toEqual(["echo hi"]);
    } finally {
      registerMarkdownShellRunner(null);
    }
  });

  test("[Wrap] toggles per block between wrapping and clipping long lines", () => {
    registerMarkdownShellRunner(null);
    const source = `\`\`\`text\n${"y".repeat(120)}\n\`\`\``;
    const wrapped = lineText(render(source).lines);
    expect(wrapped.filter((row) => row.includes("yyyy")).length).toBeGreaterThan(1);
    expect(wrapped[0]).toContain("[Wrap]");
    expect(wrapped[0]).not.toContain("[Run]");
    const result = render(source);
    const buttons = markdownCodeActionLineTargets(markdownCodeCopyLineTargets(result.lines[0]!)[0]!);
    buttons[0]!.activate();
    const clipped = lineText(render(source).lines);
    expect(clipped[0]).toContain("[No wrap]");
    expect(clipped.filter((row) => row.includes("yyyy")).length).toBe(1);
    markdownCodeActionLineTargets(markdownCodeCopyLineTargets(render(source).lines[0]!)[0]!)[0]!.activate();
    expect(lineText(render(source).lines)[0]).toContain("[Wrap]");
  });

  test("narrow blocks keep [copy] and drop the extra buttons", () => {
    registerMarkdownShellRunner(() => {});
    try {
      const header = lineText(render("```sh\necho hi\n```", 22).lines)[0]!;
      expect(header).toContain("[copy]");
      expect(header).not.toContain("[Run]");
    } finally {
      registerMarkdownShellRunner(null);
    }
  });
});
