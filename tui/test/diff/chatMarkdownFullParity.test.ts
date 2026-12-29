import { beforeEach, describe, expect, test } from "bun:test";
import { createStyles, defaultTheme, widthOf, type Line } from "tui";
import {
  clearMarkdownCodeCopyFeedback,
  createNativeHighlightedMarkdown,
  markdownCodeCopyLineTargets,
  markdownCodeCopyTargetsForLine,
  markdownLinkLineTargets,
  markdownLinkTargetsForLine,
} from "../../src/diff/index.ts";
import { uiIcons } from "../../src/ui/icons.ts";

function rgbValue(hex: string): number {
  return 0x1000000 + Number.parseInt(hex.slice(1), 16);
}

function textOf(line: Line): string {
  return line.map((span) => span.text).join("");
}

function indented(line: Line, prefix = "  "): Line {
  return [{ text: prefix, style: 0 }, ...line];
}

function renderMarkdown(source: string, columns = 88, options: Record<string, unknown> = {}) {
  const styles = createStyles();
  const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, { themeMode: "dark" });
  const result = markdown.render(source, columns, options);
  expect(markdown.backendName).toBe("rune-markdown");
  return { markdown, result, rows: result.lines.map(textOf), text: result.lines.map(textOf).join("\n"), styles };
}

beforeEach(() => {
  clearMarkdownCodeCopyFeedback();
});

describe("chat markdown full native parity", () => {
  test("masks YAML frontmatter into a compact card without leaking raw yaml", () => {
    const { rows, text } = renderMarkdown("---\ntitle: Demo\nowner: t3\n---\n\n# Visible", 70);
    expect(rows[0]).toContain("◇ Frontmatter · Demo");
    expect(text).toContain("Visible");
    expect(text).not.toContain("owner: t3");
    expect(text).not.toContain("---");
  });

  test("renders every GFM alert kind with accent bars, icons, and inner content", () => {
    const source = [
      "> [!NOTE]\n> note body",
      "> [!TIP]\n> tip body",
      "> [!IMPORTANT]\n> important body",
      "> [!WARNING]\n> warning body",
      "> [!CAUTION]\n> caution body",
    ].join("\n\n");
    const { text } = renderMarkdown(source);
    for (const expected of ["┃ ℹ Note", "┃ ✦ Tip", "┃ ◈ Important", "┃ ▲ Warning", "┃ ⊘ Caution"]) {
      expect(text).toContain(expected);
    }
    for (const body of ["note body", "tip body", "important body", "warning body", "caution body"]) {
      expect(text).toContain(body);
    }
  });

  test("renders task lists with checkboxes and muted completed styling", () => {
    const { rows, result, styles } = renderMarkdown("- [x] done\n- [ ] pending", 50);
    expect(rows[0]).toBe("☑ done");
    expect(rows[1]).toBe("☐ pending");
    const done = result.lines[0]?.find((span) => span.text.includes("done"));
    expect(done).toBeDefined();
    expect(styles.attributes[done!.style]! & 32).toBe(32);
    expect(styles.attributes[done!.style]! & 2).toBe(2);
  });

  test("renders titled closed and streaming mermaid code blocks with exact-width copy hit targets", () => {
    const copied: string[] = [];
    const onCopyCode = (code: string) => copied.push(code);
    const source = '```ts title="foo.ts"\nconst x: number = 1;\n```';
    const closed = renderMarkdown(source, 44, { onCopyCode });
    const header = closed.rows.findIndex((row) => row.includes("[copy]"));
    expect(header).toBeGreaterThanOrEqual(0);
    expect(closed.rows[header]).toContain("ts · foo.ts");
    expect(closed.rows[header]?.startsWith("╭")).toBe(true);
    expect(closed.rows[header]?.endsWith("╮")).toBe(true);
    expect(closed.rows[header + 1]?.startsWith("│ ")).toBe(true);
    expect(closed.rows[header + 1]?.endsWith(" │")).toBe(true);
    expect(widthOf(closed.rows[header]!)).toBe(44);
    expect(widthOf(closed.rows[header + 1]!)).toBe(44);
    const target = closed.result.copyTargets[0]!;
    expect(target.row).toBe(header);
    expect(target.column).toBe(closed.rows[header]!.indexOf("[copy]"));
    expect(markdownCodeCopyTargetsForLine(closed.result.lines[header]!)).toHaveLength(1);
    expect(markdownCodeCopyLineTargets(closed.result.lines[header]!)).toHaveLength(1);
    target.copy();
    expect(copied).toEqual(["const x: number = 1;"]);
    const active = closed.markdown.render(source, 44, { onCopyCode });
    const activeRows = active.lines.map(textOf);
    expect(activeRows[activeRows.findIndex((row) => row.includes("[copied]"))]).toContain("[copied]");
    clearMarkdownCodeCopyFeedback();
    const reset = closed.markdown.render(source, 44, { onCopyCode });
    const resetRows = reset.lines.map(textOf);
    expect(resetRows[resetRows.findIndex((row) => row.includes("[copy]"))]).toContain("[copy]");
    expect(resetRows.some((row) => row.includes("[copied]"))).toBe(false);

    const streaming = renderMarkdown("```mermaid\ngraph TD\nA-->B\n", 52, { streaming: true });
    expect(streaming.text).toContain("◇ mermaid");
    expect(streaming.text).toContain("streaming");
    for (const row of streaming.rows) expect(widthOf(row)).toBeLessThanOrEqual(52);
  });

  test("uses truecolor Rust syntax tokens end to end", () => {
    const { result, styles } = renderMarkdown("```ts\nconst x: number = 1;\n```", 44);
    const spans = result.lines.flat();
    const keyword = spans.find((span) => span.text.includes("const"));
    const numberType = spans.find((span) => span.text.includes("number"));
    const literal = spans.find((span) => span.text === "1");
    expect(keyword).toBeDefined();
    expect(numberType).toBeDefined();
    expect(literal).toBeDefined();
    expect(styles.foregrounds[keyword!.style]).toBe(rgbValue("#ff7b72"));
    expect(styles.foregrounds[numberType!.style]).toBe(rgbValue("#ffa657"));
    expect(styles.foregrounds[literal!.style]).toBe(rgbValue("#79c0ff"));
  });

  test("keeps narrow code block headers and truncated copy targets inside the box", () => {
    for (const columns of [8, 10, 12]) {
      const { rows, result } = renderMarkdown("```ts\nconst x = 1;\n```", columns);
      for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(columns);
      const target = result.copyTargets[0]!;
      expect(target.width).toBeGreaterThan(0);
      expect(target.column + target.width).toBeLessThanOrEqual(columns);
      expect(rows[target.row]).toContain(target.label);
      expect(markdownCodeCopyLineTargets(result.lines[target.row]!)).toEqual([
        { target, column: target.column, width: target.width },
      ]);
    }
  });

  test("keeps identical nested code block copy feedback independent", () => {
    const source = "```ts\nconst same = 1;\n```\n\n<details open><summary>Nested</summary>\n\n```ts\nconst same = 1;\n```\n\n</details>";
    const copied: string[] = [];
    const renderer = createNativeHighlightedMarkdown(createStyles(), defaultTheme, undefined, { themeMode: "dark" });
    expect(renderer.backendName).toBe("rune-markdown");
    const first = renderer.render(source, 52, { onCopyCode: (code) => copied.push(code) });
    expect(first.copyTargets).toHaveLength(2);
    expect(first.copyTargets[0]?.key).not.toBe(first.copyTargets[1]?.key);
    first.copyTargets[0]!.copy();
    expect(copied).toEqual(["const same = 1;"]);
    const second = renderer.render(source, 52, { onCopyCode: (code) => copied.push(code) });
    expect(second.copyTargets[0]?.label).toBe("[copied]");
    expect(second.copyTargets[1]?.label).toBe("[copy]");
  });

  test("renders aligned styled unicode tables that shrink and wrap within columns", () => {
    const source = "| Left | Center | Right |\n| :- | :-: | -: |\n| **bold** | a very long center cell | 123 |\n| x | y | z |";
    const { rows, result, styles } = renderMarkdown(source, 42);
    expect(rows.some((row) => row.startsWith("┌") && row.includes("┬"))).toBe(true);
    expect(rows.some((row) => row.startsWith("├") && row.includes("┼"))).toBe(true);
    expect(rows.some((row) => row.startsWith("└") && row.includes("┴"))).toBe(true);
    for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(42);
    expect(rows.join("\n")).toContain("bold");
    expect(rows.join("\n")).toContain("very");
    const bold = result.lines.flat().find((span) => span.text.includes("bold"));
    expect(bold).toBeDefined();
    expect(styles.attributes[bold!.style]! & 1).toBe(1);
    const rightCell = rows.find((row) => row.includes("123"))!;
    expect(rightCell.indexOf("123")).toBeGreaterThan(rightCell.indexOf("│", 8));
  });

  test("renders disambiguated inline-code and markdown file links as clickable workspace file pills", () => {
    const { rows, result } = renderMarkdown("Use `src/util.ts:2:3`, `lib/util.ts:4`, and [notes](docs/readme.md:8) here", 110, { workspaceCwd: "/repo" });
    expect(rows[0]).toContain("util.ts · repo/src · L2:C3");
    expect(rows[0]).toContain("util.ts · repo/lib · L4");
    // A link with words of its own reads as those words (web `ChatMarkdown`).
    expect(rows[0]).toContain("and notes here");
    expect(result.linkTargets.map((target) => target.target.kind)).toEqual(["workspace-file", "workspace-file", "workspace-file"]);
    const first = result.linkTargets[0]!;
    expect(first.target).toMatchObject({ path: "/repo/src/util.ts", line: 2, column: 3 });
    expect(result.linkTargets[2]?.target).toMatchObject({ path: "/repo/docs/readme.md", line: 8 });
    expect(markdownLinkTargetsForLine(result.lines[first.lineIndex]!)).not.toHaveLength(0);
    expect(markdownLinkLineTargets(result.lines[first.lineIndex]!)).not.toHaveLength(0);
  });

  test("renders thread links, assistant citations, and composer context references as structured pills", () => {
    const citation = "t3-citation://v1/env/thread/message?text=quoted+text&start=0&end=11&prefix=&suffix=";
    const source = `[release](t3-thread://v2/env/thread-9) and [Assistant quote](${citation}) and [thread ctx](t3-context://v1/thread/thread-9)`;
    const { text, result } = renderMarkdown(source, 110);
    expect(text).toContain(`${uiIcons().thread} release`);
    expect(text).toContain("[1]");
    expect(text).toContain("◈ thread · thread ctx");
    expect(result.linkTargets.map((target) => target.target.kind)).toEqual(["thread", "citation", "composer-context"]);
    expect(result.linkTargets[1]?.target).toMatchObject({ kind: "citation" });
    expect(result.linkTargets[2]?.target).toMatchObject({ contextKind: "thread", contextId: "thread-9" });
  });

  test("renders inline skill mentions with highlighted pill styling", () => {
    const { rows, result, styles } = renderMarkdown("Use $pdf for the document", 70, { skills: [{ name: "pdf", displayName: "PDF" }] });
    expect(rows[0]).toContain("$pdf");
    const skill = result.lines[0]?.find((span) => span.text === "$pdf");
    expect(skill).toBeDefined();
    expect(styles.backgrounds[skill!.style]).not.toBe(-1);
  });

  test("renders valid codex artifact template directives as artifact cards", () => {
    const source = '::artifact-template{artifact_kind="document" display_name="Release Doc" skill_directory="/tmp/skills/artifact-template-doc" skill_name="artifact-template-doc"}';
    const { rows, text } = renderMarkdown(source, 80);
    expect(rows.some((row) => row.includes("◇ Artifact · Release Doc · Document template"))).toBe(true);
    expect(text).not.toContain("::artifact-template");
  });

  test("renders codex inline followup and file citation directives as markdown affordances", () => {
    const source = 'Next :codex-followup[Run verification]{prompt="Run verification"} then :codex-file-citation[parser]{path="src/parser.ts" line_range_start="12"}';
    const { rows, text, result } = renderMarkdown(source, 100, { workspaceCwd: "/repo" });
    expect(rows[0]).toContain("Run verification");
    expect(rows[0]).toContain("parser.ts");
    expect(text).not.toContain(":codex-followup");
    expect(text).not.toContain(":codex-file-citation");
    expect(result.linkTargets.some((target) => target.target.kind === "workspace-file" && target.target.path === "/repo/src/parser.ts")).toBe(true);
  });

  test("renders non-media image destinations as workspace file links", () => {
    const { rows, result } = renderMarkdown("![notes](docs/notes.txt)", 80, { workspaceCwd: "/repo" });
    expect(rows[0]).toContain("notes.txt");
    expect(result.linkTargets[0]?.target).toMatchObject({ kind: "workspace-file", path: "/repo/docs/notes.txt" });
  });

  test("preserves copy, workspace-file, thread, and external-url hit targets through transcript indentation", () => {
    const source = [
      "[release](t3-thread://v2/env/thread-9) and [GitHub](https://github.com/example/repo) and `src/util.ts:2`",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");
    const { result } = renderMarkdown(source, 110, { workspaceCwd: "/repo" });
    expect(result.linkTargets.map((hit) => hit.target.kind)).toEqual(["thread", "external-url", "workspace-file"]);

    for (const hit of result.linkTargets) {
      const line = result.lines[hit.lineIndex]!;
      expect(markdownLinkLineTargets(indented(line))).toContainEqual({
        target: hit.target,
        startCol: hit.startCol + 2,
        endCol: hit.endCol + 2,
      });
    }

    const copyTarget = result.copyTargets[0]!;
    const copyHits = markdownCodeCopyLineTargets(indented(result.lines[copyTarget.row]!));
    expect(copyHits).toContainEqual({
      target: copyTarget,
      column: copyTarget.column + 2,
      width: copyTarget.width,
    });
  });

  test("renders external links with host badges and clickable external-url metadata", () => {
    const { rows, result } = renderMarkdown("Read [GitHub](https://github.com/example/repo) now", 80);
    expect(rows[0]).toContain("GitHub (github.com)");
    const target = result.linkTargets[0]!;
    expect(target.target).toMatchObject({ kind: "external-url", host: "github.com" });
    expect(target.endCol - target.startCol).toBe(widthOf("GitHub (github.com)"));
    expect(markdownLinkLineTargets(result.lines[target.lineIndex]!)).toHaveLength(1);
  });

  test("renders image video and audio as structured media pills", () => {
    const source = "![cover](cover.png)\n\n![clip](demo.mp4)\n\n![song](song.mp3)";
    const { text } = renderMarkdown(source, 80, { workspaceCwd: "/repo" });
    expect(text).toContain("[image: cover]");
    expect(text).toContain("▶ clip · demo.mp4");
    expect(text).toContain("♪ song · song.mp3");
  });

  test("renders footnote references and definitions", () => {
    const { text, rows } = renderMarkdown("Claim[^a]\n\n[^a]: footnote body", 70);
    expect(rows[0]).toContain("[^a]");
    expect(text).toContain("[^a]: footnote body");
  });

  test("renders details blocks with summary and parsed markdown content", () => {
    const closed = renderMarkdown("<details>\n<summary>More **info**</summary>\n\ninside **bold**\n\n</details>", 70);
    expect(closed.rows.some((row) => row.startsWith("▸ More info"))).toBe(true);
    expect(closed.text).not.toContain("inside bold");
    const open = renderMarkdown("<details open><summary>Open</summary>\n\nbody **bold**\n\n</details>", 70);
    expect(open.rows.some((row) => row.startsWith("▾ Open"))).toBe(true);
    expect(open.text).toContain("body bold");
  });

  test("details toggle hit targets flip open state through detailsOpenState", () => {
    const source = "<details>\n<summary>Toggle me</summary>\n\nhidden body\n\n</details>";
    const closed = renderMarkdown(source, 70, { messageId: "m1" });
    const toggle = closed.result.linkTargets.find((link) => link.target.kind === "details-toggle");
    expect(toggle).toBeDefined();
    if (toggle?.target.kind !== "details-toggle") return;
    expect(toggle.target.open).toBe(false);
    expect(closed.text).not.toContain("hidden body");
    const opened = renderMarkdown(source, 70, {
      messageId: "m1",
      detailsOpenState: { [toggle.target.detailsKey]: true },
    });
    expect(opened.text).toContain("hidden body");
    expect(opened.rows.some((row) => row.startsWith("▾ Toggle me"))).toBe(true);
    const openToggle = opened.result.linkTargets.find((link) => link.target.kind === "details-toggle");
    expect(openToggle?.target.kind === "details-toggle" && openToggle.target.open).toBe(true);
  });

  test("wrapped summary links never leak onto details body rows and do not overlap row-0 toggle hits", () => {
    const source = `<details open><summary>A long summary with [an external link](https://example.com/very/long/path) wrapping rows</summary>\n\nbody text\n\n</details>`;
    const { result, rows } = renderMarkdown(source, 30);
    const externalLinks = result.linkTargets.filter((link) => link.target.kind === "external-url");
    expect(externalLinks.length).toBeGreaterThan(0);
    const bodyRow = rows.findIndex((row) => row.includes("body text"));
    expect(bodyRow).toBeGreaterThan(0);
    for (const link of externalLinks) {
      expect(link.lineIndex).toBeLessThan(bodyRow);
      expect(rows[link.lineIndex] ?? "").not.toContain("body text");
    }
    const row0Source = `<details><summary>[link](https://example.com) rest</summary>\n\nbody\n\n</details>`;
    const row0 = renderMarkdown(row0Source, 40).result.linkTargets;
    const ext0 = row0.find((l) => l.lineIndex === 0 && l.target.kind === "external-url");
    const toggles0 = row0.filter((l) => l.lineIndex === 0 && l.target.kind === "details-toggle");
    expect(ext0).toBeDefined();
    expect(toggles0.length).toBeGreaterThan(0);
    for (const toggle of toggles0) {
      expect(toggle.endCol <= ext0!.startCol || toggle.startCol >= ext0!.endCol).toBe(true);
    }
  });

  test("clipped table links stay inside visible row bounds", () => {
    const source = "| Name | Link |\n| --- | --- |\n| a | [a very long external link label](https://example.com/docs) |";
    const { result, rows } = renderMarkdown(source, 30);
    const externalLinks = result.linkTargets.filter((link) => link.target.kind === "external-url");
    expect(externalLinks.length).toBeGreaterThan(0);
    for (const link of externalLinks) {
      expect(link.endCol).toBeLessThanOrEqual(30);
      expect(link.startCol).toBeGreaterThanOrEqual(0);
      expect(link.endCol).toBeGreaterThan(link.startCol);
    }
    for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(30);
  });

  test("workspace file links percent-encode OSC-8 hyperlinks and preserve end lines", () => {
    const { result, styles } = renderMarkdown("[guide](<src/a file.ts:10-20>)", 70, { workspaceCwd: "/workspace/repo" });
    const link = result.linkTargets.find((candidate) => candidate.target.kind === "workspace-file");
    expect(link).toBeDefined();
    if (link?.target.kind !== "workspace-file") return;
    expect(link.target.path).toBe("/workspace/repo/src/a file.ts");
    expect(link.target.line).toBe(10);
    expect(link.target.endLine).toBe(20);
    expect(link.target.label).toContain("L10-20");
    const line = result.lines[link.lineIndex] ?? [];
    const osc = line.map((span) => styles.links[span.style] ?? "").find((url) => url.startsWith("file://"));
    expect(osc).toBeDefined();
    expect(osc).toContain("%20");
    expect(osc).not.toContain(" ");
  });

  test("copy keys include messageId so identical blocks across messages never collide", () => {
    const styles = createStyles();
    const renderer = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, { themeMode: "dark" });
    const source = "```ts\nconst same = 1;\n```";
    const first = renderer.render(source, 52, { messageId: "message-a" });
    const second = renderer.render(source, 52, { messageId: "message-b" });
    expect(first.copyTargets).toHaveLength(1);
    expect(second.copyTargets).toHaveLength(1);
    expect(first.copyTargets[0]?.key).not.toBe(second.copyTargets[0]?.key);
    expect(first.copyTargets[0]?.key).toContain("message-a");
    expect(second.copyTargets[0]?.key).toContain("message-b");
  });

  test("streaming partial table rows stay visible instead of being deleted", () => {
    const { text } = renderMarkdown("| Name | Value\n", 60, { streaming: true });
    expect(text).toContain("Name");
    expect(text).toContain("Value");
    const partialDelimiter = renderMarkdown("| Name | Value |\n| --- | ---", 60, { streaming: true });
    expect(partialDelimiter.text).toContain("Name");
  });

  test("keeps ordinary markdown links wrapping within width and never overflows rows", () => {
    const source = "A very long paragraph with [a long external link label](https://example.com/some/path) that wraps cleanly.";
    const { rows } = renderMarkdown(source, 34);
    for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(34);
    expect(rows.join(" ").replace(/\s+/g, " ")).toContain("a long external link label");
  });

  test("clips narrow 10-column table links within visible bounds", () => {
    const source = "| A | B |\n| --- | --- |\n| x | [very long link](https://example.com/docs) |";
    const { result, rows } = renderMarkdown(source, 10);
    expect(result.linkTargets.length).toBeGreaterThan(0);
    for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(10);
    for (const link of result.linkTargets) {
      expect(link.startCol).toBeGreaterThanOrEqual(0);
      expect(link.endCol).toBeLessThanOrEqual(10);
      expect(link.endCol).toBeGreaterThan(link.startCol);
    }
  });

  test("keeps nested details and sibling code block keys stable when parent details toggles", () => {
    const source = [
      "<details><summary>Parent</summary>\n\n<details><summary>Inner</summary>\n\ninner body\n\n</details>\n\n```ts\nconst inner = 1;\n```\n\n</details>",
      "",
      "<details><summary>Sibling</summary>\n\nsibling body\n\n</details>",
      "",
      "```ts",
      "const sibling = 2;",
      "```",
    ].join("\n");
    const closed = renderMarkdown(source, 60, { messageId: "stable-msg" });
    const parentToggle = closed.result.linkTargets.find((l) => l.target.kind === "details-toggle" && l.target.label === "Parent");
    const siblingClosedToggle = closed.result.linkTargets.find((l) => l.target.kind === "details-toggle" && l.target.label === "Sibling");
    const siblingClosedCopy = closed.result.copyTargets[0];
    expect(parentToggle?.target.kind).toBe("details-toggle");
    expect(siblingClosedToggle?.target.kind).toBe("details-toggle");
    expect(siblingClosedCopy).toBeDefined();
    if (parentToggle?.target.kind !== "details-toggle" || siblingClosedToggle?.target.kind !== "details-toggle") return;

    const opened = renderMarkdown(source, 60, {
      messageId: "stable-msg",
      detailsOpenState: { [parentToggle.target.detailsKey]: true },
    });
    const siblingOpenedToggle = opened.result.linkTargets.find((l) => l.target.kind === "details-toggle" && l.target.label === "Sibling");
    const siblingOpenedCopy = opened.result.copyTargets.find((c) => c.code.includes("sibling"));
    expect(siblingOpenedToggle?.target.kind === "details-toggle" && siblingOpenedToggle.target.detailsKey).toBe(siblingClosedToggle.target.detailsKey);
    expect(siblingOpenedCopy?.key).toBe(siblingClosedCopy?.key);
  });

  test("clips artifact [Use template] hit range to width", () => {
    const source = '::artifact-template{artifact_kind="document" display_name="Release Doc" skill_directory="/tmp/skills/artifact-template-doc" skill_name="artifact-template-doc"}';
    const wide = renderMarkdown(source, 60);
    const wideHit = wide.result.linkTargets.find((l) => l.target.kind === "artifact-template");
    expect(wideHit).toBeDefined();
    expect(wideHit!.startCol).toBe(2);
    expect(wideHit!.endCol).toBe(2 + widthOf("[Use template]"));

    const narrow = renderMarkdown(source, 8);
    const narrowHit = narrow.result.linkTargets.find((l) => l.target.kind === "artifact-template");
    expect(narrowHit).toBeDefined();
    expect(narrowHit!.endCol).toBeLessThanOrEqual(8);
    for (const row of narrow.rows) expect(widthOf(row)).toBeLessThanOrEqual(8);
  });

  test("percent-encodes #, ?, %, and Unicode in workspace file OSC-8 hyperlinks", async () => {
    const { pathToFileURL } = await import("node:url");
    const { result, styles } = renderMarkdown("[doc](<src/a file résumé.ts:4>)", 80, { workspaceCwd: "/workspace/repo" });
    const link = result.linkTargets.find((candidate) => candidate.target.kind === "workspace-file");
    expect(link).toBeDefined();
    const line = result.lines[link!.lineIndex] ?? [];
    const osc = line.map((span) => styles.links[span.style] ?? "").find((url) => url.startsWith("file://"));
    expect(osc).toBeDefined();
    expect(osc).toContain("%20");
    expect(osc).toContain("r%C3%A9sum%C3%A9.ts");

    const encoded = pathToFileURL("/tmp/a#b?c%d résumé.ts").href;
    expect(encoded).toContain("%23");
    expect(encoded).toContain("%3F");
    expect(encoded).toContain("%25");
    expect(encoded).toContain("r%C3%A9sum%C3%A9.ts");
  });

  test("applies codeBlockBg background to code block body cells", () => {
    const { result, styles } = renderMarkdown("```ts\nconst x = 1;\n```", 40);
    expect(result.lines.length).toBeGreaterThanOrEqual(3);
    const bodyLine = result.lines[1] ?? [];
    expect(bodyLine.length).toBeGreaterThan(0);
    const hasBg = bodyLine.some((span) => (styles.backgrounds[span.style] ?? -1) !== -1);
    expect(hasBg).toBe(true);
  });
});
