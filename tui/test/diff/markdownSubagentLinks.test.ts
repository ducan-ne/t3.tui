import { describe, expect, test } from "bun:test";
import { createStyles, defaultTheme, type Line } from "tui";
import { createNativeHighlightedMarkdown } from "../../src/diff/markdownHighlight.ts";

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
