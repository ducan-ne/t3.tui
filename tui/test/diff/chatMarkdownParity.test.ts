import { beforeEach, describe, expect, test } from "bun:test";
import { createStyles, defaultTheme, widthOf, type Line } from "tui";
import {
  activateMarkdownCodeCopyTarget,
  clearMarkdownCodeCopyFeedback,
  createNativeHighlightedMarkdown,
  markdownCodeCopyLineTargets,
  markdownCodeCopyTargetAt,
  markdownCodeCopyTargetsForLine,
  type MarkdownCodeCopyTarget,
} from "../../src/diff/nativeMarkdown.ts";
import type { HighlightBackend } from "../../src/diff/highlighter.ts";

function rgbValue(hex: string): number {
  return 0x1000000 + Number.parseInt(hex.slice(1), 16);
}

function textOf(line: Line): string {
  return line.map((span) => span.text).join("");
}

function renderedText(lines: readonly Line[]): string {
  return lines.map(textOf).join("\n");
}

function bodyRows(lines: readonly Line[]): string[] {
  return lines.map(textOf).filter((row) => row.startsWith("│")).map((row) => row.slice(2, -2).trimEnd());
}

function requireTarget(targets: readonly MarkdownCodeCopyTarget[]): MarkdownCodeCopyTarget {
  const target = targets[0];
  if (!target) throw new Error("expected a markdown code copy target");
  return target;
}

beforeEach(() => {
  clearMarkdownCodeCopyFeedback();
});

describe("chat markdown code block parity", () => {
  test("renders fenced code as an exact-width bordered box with language header and copy affordance", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      highlightBackend: null,
      themeMode: "dark",
    });
    const result = markdown.render("Intro\n\n```typescript\nconst answer: number = 42;\n```\n\nOutro", 36);
    const rows = result.lines.map(textOf);

    expect(rows[0]).toBe("Intro");
    expect(rows.at(-1)).toBe("Outro");
    const headerRow = rows.findIndex((row) => row.includes("[copy]"));
    expect(headerRow).toBeGreaterThan(0);
    expect(rows[headerRow]).toContain("typescript");
    expect(rows[headerRow]?.startsWith("┌")).toBe(true);
    expect(rows[headerRow]?.endsWith("┐")).toBe(true);
    expect(rows[headerRow + 1]?.startsWith("│ ")).toBe(true);
    expect(rows[headerRow + 1]?.endsWith(" │")).toBe(true);
    expect(rows[headerRow + 2]?.startsWith("└")).toBe(true);
    expect(rows[headerRow + 2]?.endsWith("┘")).toBe(true);
    for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(36);
    for (const row of rows.slice(headerRow, headerRow + 3)) expect(widthOf(row)).toBe(36);

    const target = requireTarget(result.copyTargets);
    expect(target.row).toBe(headerRow);
    const copyHeader = rows[headerRow] ?? "";
    expect(target.column).toBe(copyHeader.indexOf("[copy]"));
    expect(target.width).toBe(widthOf("[copy]"));
    expect(target.label).toBe("[copy]");
    expect(markdownCodeCopyTargetsForLine(result.lines[headerRow] ?? [])).toContain(target);
    const indentedHeader: Line = [{ text: "  ", style: 0 }, ...(result.lines[headerRow] ?? [])];
    expect(markdownCodeCopyTargetsForLine(indentedHeader)).toContain(target);
    expect(markdownCodeCopyLineTargets(indentedHeader)).toEqual([
      { target, column: target.column + 2, width: target.width },
    ]);
    expect(markdownCodeCopyTargetAt(result.copyTargets, headerRow, target.column)).toBe(target);
    expect(markdownCodeCopyTargetAt(result.copyTargets, headerRow, target.column + target.width - 1)).toBe(target);
    expect(markdownCodeCopyTargetAt(result.copyTargets, headerRow, target.column - 1)).toBeNull();
    expect(markdownCodeCopyTargetAt(result.copyTargets, headerRow + 1, target.column)).toBeNull();
  });

  test("paints opaque elevated header and body surfaces without painting root markdown", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      highlightBackend: null,
      themeMode: "dark",
    });
    const result = markdown.render("before\n\n```ts\nconst x = 1;\n```", 30);
    const header = result.lines.find((line) => textOf(line).includes("[copy]"));
    const body = result.lines.find((line) => textOf(line).includes("const x"));
    expect(header).toBeDefined();
    expect(body).toBeDefined();
    for (const span of header ?? []) expect(styles.backgrounds[span.style]).toBe(rgbValue("#222732"));
    for (const span of body ?? []) expect(styles.backgrounds[span.style]).toBe(rgbValue("#161920"));

    const markdownLine = result.lines.find((line) => textOf(line) === "before");
    for (const span of markdownLine ?? []) expect(styles.backgrounds[span.style]).toBe(-1);
  });

  test("wraps long highlighted code inside the box without dropping or truncating source text", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      highlightBackend: null,
      themeMode: "dark",
    });
    const code = "const veryLongSymbolName = alpha + beta + gamma + delta + epsilon + zeta;";
    const result = markdown.render(`\`\`\`ts\n${code}\n\`\`\``, 28);
    const rows = result.lines.map(textOf);
    for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(28);
    const body = bodyRows(result.lines);
    expect(body.length).toBeGreaterThan(2);
    expect(body.join("").replace(/\s+/g, "")).toBe(code.replace(/\s+/g, ""));
    expect(renderedText(result.lines)).not.toContain("…");
  });

  test("routes syntax token hex colors through light-polarity contrast adaptation", () => {
    const styles = createStyles();
    const backend: HighlightBackend = {
      name: "fixed-test-highlighter",
      tokenizeToLines(code) {
        return code.split("\n").map((text) => (text ? [{ text, fg: "#79c0ff" as const }] : []));
      },
    };
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      highlightBackend: backend,
      themeMode: "light",
    });
    const result = markdown.render("```ts\nconst x = 1;\n```", 32);
    const codeSpan = result.lines.flatMap((line) => line).find((span) => span.text.includes("const x"));
    expect(codeSpan).toBeDefined();
    expect(styles.foregrounds[codeSpan!.style]).toBe(rgbValue("#0550ae"));
    expect(styles.backgrounds[codeSpan!.style]).toBe(rgbValue("#f6f8fa"));
  });


  test("adapts real rune-highlights GitHub dark tokens on a light terminal", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      themeMode: "light",
    });
    const result = markdown.render("```ts\nconst x: number = 1;\n```", 36);
    const spans = result.lines.flatMap((line) => line);
    const keyword = spans.find((span) => span.text.includes("const"));
    const numberType = spans.find((span) => span.text.includes("number"));
    const literal = spans.find((span) => span.text === "1");
    expect(keyword).toBeDefined();
    expect(numberType).toBeDefined();
    expect(literal).toBeDefined();
    expect(styles.foregrounds[keyword!.style]).toBe(rgbValue("#cf222e"));
    expect(styles.foregrounds[numberType!.style]).toBe(rgbValue("#953800"));
    expect(styles.foregrounds[literal!.style]).toBe(rgbValue("#0550ae"));
  });

  test("copy targets invoke the hook with exact raw code and expose copied feedback on rerender", () => {
    const styles = createStyles();
    const copied: string[] = [];
    const onCopyCode = (code: string) => {
      copied.push(code);
    };
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      highlightBackend: null,
      themeMode: "dark",
    });
    const source = "```ts\nconst answer = 1;\nconsole.log(answer);\n```";
    const first = markdown.render(source, 40, { onCopyCode });
    const target = requireTarget(first.copyTargets);
    expect(target.code).toBe("const answer = 1;\nconsole.log(answer);");

    target.copy();
    expect(copied).toEqual(["const answer = 1;\nconsole.log(answer);"]);

    const second = markdown.render(source, 40, { onCopyCode });
    const secondHeader = second.lines.map(textOf).find((row) => row.includes("[copied]"));
    expect(secondHeader).toBeDefined();
    expect(second.copyTargets[0]?.label).toBe("[copied]");
  });

  test("activation can use a caller-provided clipboard when no hook is attached", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      highlightBackend: null,
      themeMode: "dark",
    });
    const result = markdown.render("```\nplain code\n```", 30);
    const target = requireTarget(result.copyTargets);
    const copied: string[] = [];
    activateMarkdownCodeCopyTarget(target, (code) => copied.push(code));
    expect(copied).toEqual(["plain code"]);
    expect(target.language).toBe("code");
  });

  test("tracks multiple fenced blocks independently at their own header rows", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      highlightBackend: null,
      themeMode: "dark",
    });
    const result = markdown.render("```ts\nconst x = 1;\n```\n\nmiddle\n\n```rust\nfn main() {}\n```", 34);
    expect(result.copyTargets).toHaveLength(2);
    expect(result.copyTargets.map((target) => target.language)).toEqual(["ts", "rust"]);
    expect(result.copyTargets[0]?.row).not.toBe(result.copyTargets[1]?.row);
    expect(result.copyTargets[0]?.key).not.toBe(result.copyTargets[1]?.key);
    for (const target of result.copyTargets) {
      expect(textOf(result.lines[target.row] ?? [])).toContain(target.label);
    }
  });

  test("boxes unclosed streaming fences instead of dropping the in-progress code block", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, {
      backend: null,
      highlightBackend: null,
      themeMode: "dark",
    });
    const result = markdown.render("```ts\nconst partial =", 32, { streaming: true });
    const rows = result.lines.map(textOf);
    expect(rows.some((row) => row.includes("[copy]"))).toBe(true);
    expect(rows.some((row) => row.includes("const partial ="))).toBe(true);
    expect(result.copyTargets).toHaveLength(1);
  });
});
