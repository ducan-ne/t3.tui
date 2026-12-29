/** Web's `ChatMarkdown` link rules: what a link renders as, and where it leads. */
import { describe, expect, test } from "bun:test";
import { createStyles, defaultTheme } from "tui";

import { createNativeHighlightedMarkdown } from "../../src/diff/markdownHighlight.ts";

const render = (source: string, options: Record<string, unknown> = {}) => {
  const markdown = createNativeHighlightedMarkdown(createStyles(), defaultTheme);
  const result = markdown.render(source, 100, { workspaceCwd: "/work/app", ...options });
  return {
    text: result.lines.map((line) => line.map((span) => span.text).join("")).join("\n"),
    targets: result.linkTargets.map((link) => link.target),
  };
};

describe("file links", () => {
  test("a link with words of its own reads as those words; a path or file label stays a chip", () => {
    const worded = render("See [the config file](/work/app/src/config.ts#L4) now");
    expect(worded.text).toBe("See the config file now");
    expect(worded.targets).toMatchObject([{ kind: "workspace-file", path: "/work/app/src/config.ts", line: 4 }]);
    expect(render("See [config.ts](/work/app/src/config.ts) now").text).toContain("◫ config.ts");
  });

  test("a ~ path is read under the server's home folder", () => {
    expect(render("Open [notes](~/notes/a.md)", { homeDirectory: "/srv/agent" }).targets).toMatchObject([
      { kind: "workspace-file", path: "/srv/agent/notes/a.md" },
    ]);
  });

  test("a host that cannot open drive paths leaves them as text", () => {
    const source = "Edit `C:\\Users\\me\\a.ts` next";
    expect(render(source).targets).toMatchObject([{ kind: "workspace-file" }]);
    const elsewhere = render(source, { windowsDrivePaths: false });
    expect(elsewhere.targets).toEqual([]);
    expect(elsewhere.text).toBe("Edit C:\\Users\\me\\a.ts next");
  });
});

describe("links into the app", () => {
  test("a thread's web address on this server opens the thread", () => {
    const source = "[that thread](https://t3.example/env-1/thread-9)";
    expect(render(source).targets).toMatchObject([{ kind: "external-url" }]);
    expect(render(source, { appOrigins: ["https://t3.example"] }).targets).toMatchObject([{ kind: "thread", threadId: "thread-9" }]);
  });

  test("a workflow run link opens the workflows view", () => {
    expect(render("[the run](/workflows?env=env-1&run=run-7)").targets).toMatchObject([{ kind: "workflow-run", runId: "run-7" }]);
  });
});
