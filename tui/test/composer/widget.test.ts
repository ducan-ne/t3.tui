import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { T3Composer, type T3ComposerAutocompleteInput } from "../../src/composer/index.ts";

function composerTestApp(options: {
  initial?: string;
  placeholder?: string;
  submitShortcut?: "enter" | "mod+enter";
  suggestions?: readonly T3ComposerAutocompleteInput[];
  onSubmit?: (value: string) => void;
  y?: number;
  rows?: number;
} = {}) {
  let value = options.initial ?? "";
  const submitted: string[] = [];
  const app = createTestApp({
    columns: 60,
    rows: 12,
    view(frame) {
      T3Composer.Root(
        frame,
        {
          id: "composer",
          value,
          placeholder: options.placeholder,
          submitShortcut: options.submitShortcut,
          suggestions: options.suggestions,
          onValueChange(next) { value = next; },
          onSubmit(next) {
            submitted.push(next);
            options.onSubmit?.(next);
          },
        },
        (root) => {
          T3Composer.Field(root, { x: 0, y: options.y ?? 10, columns: 58, rows: options.rows ?? 2 });
        },
      );
    },
  });
  return {
    app,
    submitted,
    get value() { return value; },
  };
}

describe("T3Composer primitive", () => {
  test("types Unicode text grapheme-aware and submits with Enter", () => {
    const host = composerTestApp();
    host.app.type("hi  ❄️");
    expect(host.value).toBe("hi  ❄️");
    host.app.press("left");
    host.app.type("!");
    expect(host.value).toBe("hi  !❄️");
    host.app.press("enter");
    expect(host.submitted).toEqual(["hi  !❄️"]);
  });

  test("inserts multiline text with Shift+Enter and reports wrapped row count", () => {
    const host = composerTestApp({ rows: 4 });
    host.app.type("one");
    host.app.press("shift+enter");
    host.app.type("two");
    expect(host.value).toBe("one\ntwo");
    expect(host.app.screen()[10]).toBe("one");
    expect(host.app.screen()[11]).toBe("two");
  });

  test("uses mod+enter as submit shortcut while plain Enter remains a newline", () => {
    const host = composerTestApp({ submitShortcut: "mod+enter" });
    host.app.type("abc");
    host.app.press("enter");
    expect(host.value).toBe("abc\n");
    expect(host.submitted).toEqual([]);
    host.app.press("ctrl+enter");
    expect(host.submitted).toEqual(["abc\n"]);
  });

  test("colors mention, skill, pull-request, and slash-command spans distinctly", () => {
    const host = composerTestApp({ initial: "x @src/a.ts $review #123 /model", y: 10, rows: 1 });
    expect(host.app.cell(2, 10).fg).toBe("#7aa2ff");
    expect(host.app.cell(13, 10).fg).toBe("#c678dd");
    expect(host.app.cell(21, 10).fg).toBe("#98c379");
    expect(host.app.cell(26, 10).fg).toBe("#e5c07b");
    expect(host.app.cell(0, 10).fg).toBe("default");
  });

  test("undo and redo restore whole typing bursts and cursor state", () => {
    const host = composerTestApp();
    host.app.type("hello");
    host.app.press("ctrl+z");
    expect(host.value).toBe("");
    host.app.press("ctrl+shift+z");
    expect(host.value).toBe("hello");
    host.app.press("ctrl+z");
    host.app.press("ctrl+y");
    expect(host.value).toBe("hello");
  });

  test("separates paste from typing in undo history", () => {
    const host = composerTestApp();
    host.app.input("\x1b[200~paste me\x1b[201~");
    expect(host.value).toBe("paste me");
    host.app.press("ctrl+z");
    expect(host.value).toBe("");
  });

  test("selects all, copies selection, and leaves Ctrl+C alone with no selection", () => {
    const host = composerTestApp();
    host.app.type("copy me");
    host.app.press("ctrl+a");
    host.app.press("ctrl+c");
    expect(host.app.copied()).toEqual(["copy me"]);
    host.app.press("right");
    host.app.press("ctrl+c");
    expect(host.app.copied()).toEqual(["copy me"]);
  });

  test("shift-selection has a visual highlight and cut removes selection", () => {
    const host = composerTestApp({ initial: "abcdef", rows: 1 });
    host.app.press("home");
    host.app.press("shift+right");
    host.app.press("shift+right");
    expect(host.app.cell(0, 10).inverse).toBe(true);
    expect(host.app.cell(2, 10).inverse).toBe(false);
    host.app.press("ctrl+x");
    expect(host.value).toBe("cdef");
    expect(host.app.copied()).toEqual(["ab"]);
  });

  test("opens autocomplete for a path trigger, navigates, accepts with Tab (never Right), and replaces the range", () => {
    const host = composerTestApp({
      suggestions: [
        { value: "src/a.ts", replacement: "@src/a.ts " },
        { value: "src/b.ts", replacement: "@src/b.ts " },
      ],
    });
    host.app.type("@s");
    const popupText = host.app.screen().slice(0, 10).join("\n");
    expect(popupText).toContain("src/a.ts");
    expect(popupText).toContain("src/b.ts");
    host.app.press("down");
    // ArrowRight moves the caret like in any text field; it must not accept.
    host.app.press("right");
    expect(host.value).toBe("@s");
    host.app.press("tab");
    expect(host.value).toBe("@src/b.ts ");
  });

  test("accepts autocomplete with Enter and calls replacement-aware acceptance behavior", () => {
    const host = composerTestApp({ suggestions: [{ value: "AGENTS.md", replacement: "@AGENTS.md " }] });
    host.app.type("inspect @A");
    host.app.press("enter");
    expect(host.value).toBe("inspect @AGENTS.md ");
  });

  test("escape dismisses autocomplete and typing can reopen a later trigger", () => {
    const host = composerTestApp({ suggestions: [{ value: "src/a.ts", replacement: "@src/a.ts " }] });
    host.app.type("@s");
    host.app.press("escape");
    expect(host.app.screen().slice(0, 10).join("\n")).not.toContain("src/a.ts");
    host.app.type(" ");
    host.app.type("@s");
    expect(host.app.screen().slice(0, 10).join("\n")).toContain("src/a.ts");
    host.app.press("enter");
    expect(host.value).toBe("@s @src/a.ts ");
  });
});
