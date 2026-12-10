import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type AssistantCitation,
} from "../../src/t3-bridge/index.ts";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import {
  clampCollapsedComposerCursor,
  collapseExpandedComposerCursor,
  composerRequiresModifier,
  composerStateAtPromptEnd,
  composerSubmissionIntentForKey,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  extendReplacementRangeForTrailingSpace,
  formatAssistantCitationForComposer,
  isPathSuggestionCurrent,
  pastedPathQueryLength,
  replaceTextRange,
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
  type ComposerSlashSearchItem,
} from "../../src/composer/index.ts";

const keybindings = T3Shared.Keybindings.DEFAULT_RESOLVED_KEYBINDINGS;

function promptKey(overrides: Partial<Parameters<typeof composerSubmissionIntentForKey>[0]> = {}) {
  return {
    event: { key: "Enter", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, type: "keydown" },
    keybindings,
    context: {},
    platform: "MacIntel",
    isSoftwareKeyboardOpen: false,
    isDraftThread: true,
    ...overrides,
  } satisfies Parameters<typeof composerSubmissionIntentForKey>[0];
}

describe("detectComposerTrigger", () => {
  test("detects slash, pull-request, skill and path triggers at the cursor", () => {
    expect(detectComposerTrigger("/mod", 4)).toEqual({ kind: "slash-command", query: "mod", rangeStart: 0, rangeEnd: 4 });
    expect(detectComposerTrigger("see #123", 8)).toEqual({ kind: "pull-request", query: "123", rangeStart: 4, rangeEnd: 8 });
    expect(detectComposerTrigger("use $rev", 8)).toEqual({ kind: "skill", query: "rev", rangeStart: 4, rangeEnd: 8 });
    expect(detectComposerTrigger("open @src/a", 11)).toEqual({ kind: "path", query: "src/a", rangeStart: 5, rangeEnd: 11 });
  });

  test("does not treat slash inside a path as a command trigger", () => {
    expect(detectComposerTrigger("cd src/foo", 10)).toBeNull();
  });

  test("treats a leading slash followed by a nested path as a path, not a slash command", () => {
    expect(detectComposerTrigger("/tmp/foo", 8)).toBeNull();
  });

  test("rejects currency amounts while accepting currency-prefixed skills", () => {
    expect(detectComposerTrigger("cost $5", 7)).toBeNull();
    expect(detectComposerTrigger("cost €9.99", 9)).toBeNull();
    expect(detectComposerTrigger("use $review", 10)?.kind).toBe("skill");
  });

  test("trigger ends at the cursor and ignores following text", () => {
    expect(detectComposerTrigger("open @abc trailing", 9)).toEqual({ kind: "path", query: "abc", rangeStart: 5, rangeEnd: 9 });
  });
});

describe("collapsed composer cursor", () => {
  const mention = "@[t3-context:terminal_ctx-1](terminal_ctx-1)";
  const prompt = `aa @file.txt bb ${mention} cc`;

  test("expand and collapse round-trip positions around mention-like atoms", () => {
    const mentionStart = prompt.indexOf(mention);
    const afterMention = mentionStart + mention.length;
    expect(expandCollapsedComposerCursor(prompt, 0)).toBe(0);
    expect(collapseExpandedComposerCursor(prompt, mentionStart)).toBe(8);
    expect(collapseExpandedComposerCursor(prompt, afterMention)).toBe(9);
    expect(expandCollapsedComposerCursor(prompt, 8)).toBe(mentionStart);
    expect(expandCollapsedComposerCursor(prompt, 9)).toBe(afterMention);
  });

  test("clamps collapsed positions to atomic segment length", () => {
    const collapsedLength = collapseExpandedComposerCursor(prompt, prompt.length);
    expect(clampCollapsedComposerCursor(prompt, Number.POSITIVE_INFINITY)).toBe(collapsedLength);
  });

  test("literal mode uses raw text offsets", () => {
    expect(collapseExpandedComposerCursor(prompt, 4, true)).toBe(4);
    expect(expandCollapsedComposerCursor(prompt, 4, true)).toBe(4);
  });

  test("composerStateAtPromptEnd returns collapsed end and active trigger", () => {
    expect(composerStateAtPromptEnd("hello")).toEqual({ cursor: 5, trigger: null });
    const state = composerStateAtPromptEnd("open @abc");
    expect(state.cursor).toBe(9);
    expect(state.trigger).toEqual({ kind: "path", query: "abc", rangeStart: 5, rangeEnd: 9 });
  });
});

describe("replacement helpers", () => {
  test("replaceTextRange computes insertion cursor", () => {
    expect(replaceTextRange("hello world", 6, 11, "there")).toEqual({ text: "hello there", cursor: 11 });
  });

  test("trailing-space replacement consumes one existing following space", () => {
    expect(extendReplacementRangeForTrailingSpace("open  text", 5, "@a ")).toBe(6);
    expect(extendReplacementRangeForTrailingSpace("open  text", 5, "@a")).toBe(5);
  });

  test("pastedPathQueryLength only extends active path queries", () => {
    expect(pastedPathQueryLength("open @ab", "cd ef")).toBe(2);
    expect(pastedPathQueryLength("open ab", "cd ef")).toBe(0);
    expect(pastedPathQueryLength("open @ab", "cd ef", false)).toBe(0);
  });

  test("isPathSuggestionCurrent checks target identity and query", () => {
    const target = { environmentId: EnvironmentId.make("env-1"), cwd: "/repo", query: "src" };
    const trigger = { kind: "path" as const, query: " src ", rangeStart: 1, rangeEnd: 5 };
    expect(isPathSuggestionCurrent(target, trigger, EnvironmentId.make("env-1"), "/repo")).toBe(true);
    expect(isPathSuggestionCurrent(target, trigger, EnvironmentId.make("env-2"), "/repo")).toBe(false);
    expect(isPathSuggestionCurrent(target, { ...trigger, kind: "skill" as const }, EnvironmentId.make("env-1"), "/repo")).toBe(false);
  });
});

describe("citation serialization", () => {
  test("serializes an assistant citation with a trailing space", () => {
    const citation: AssistantCitation = {
      version: 1,
      environmentId: EnvironmentId.make("env"),
      threadId: ThreadId.make("thread"),
      messageId: MessageId.make("message"),
      text: "hello",
      start: 0,
      end: 5,
      prefix: "",
      suffix: "",
    };
    const formatted = formatAssistantCitationForComposer(citation, "note");
    expect(formatted.endsWith(" ")).toBe(true);
    expect(formatted.startsWith("[Assistant quote](t3-citation://")).toBe(true);
    expect(decodeURIComponent(formatted)).toContain("note");
  });
});

describe("composer submission intent", () => {
  test("plain enter foreground by default", () => {
    expect(composerSubmissionIntentForKey(promptKey())).toBe("foreground");
  });

  test("ime, repeat and software keyboard enter are ignored", () => {
    expect(composerSubmissionIntentForKey(promptKey({ event: { key: "Enter", isComposing: true, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false } }))).toBeNull();
    expect(composerSubmissionIntentForKey(promptKey({ event: { key: "Enter", repeat: true, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false } }))).toBeNull();
    expect(composerSubmissionIntentForKey(promptKey({ isSoftwareKeyboardOpen: true }))).toBeNull();
  });

  test("mod-enter send modes require a modifier", () => {
    expect(composerRequiresModifier("mod-enter", "x")).toBe(true);
    expect(composerRequiresModifier("mod-enter-multiline", "x")).toBe(false);
    expect(composerRequiresModifier("mod-enter-multiline", "x\ny")).toBe(true);
    expect(composerSubmissionIntentForKey(promptKey({ sendShortcut: "mod-enter", prompt: "x" }))).toBeNull();
    expect(composerSubmissionIntentForKey(promptKey({
      sendShortcut: "mod-enter",
      prompt: "x",
      event: { key: "Enter", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
    }))).toBe("foreground");
  });

  test("custom configured send commands map by draft/running state", () => {
    const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { command: "composer.sendAlternate", key: "mod+shift+enter" },
      { command: "composer.sendBackground", key: "mod+enter" },
      { command: "composer.sendAndNewThread", key: "mod+alt+enter" },
    ]);
    const alternateEvent = { key: "Enter", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true };
    expect(composerSubmissionIntentForKey(promptKey({ keybindings: custom, event: alternateEvent, isRunning: true }))).toBe("alternate");
    const backgroundEvent = { key: "Enter", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
    expect(composerSubmissionIntentForKey(promptKey({ keybindings: custom, event: backgroundEvent, isDraftThread: true }))).toBe("background");
    const newThreadEvent = { key: "Enter", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false };
    expect(composerSubmissionIntentForKey(promptKey({ keybindings: custom, event: newThreadEvent, isDraftThread: false }))).toBe("background");
  });
});

describe("slash search", () => {
  const items: ComposerSlashSearchItem[] = [
    { id: "model", type: "slash-command", command: "model", label: "/model", description: "Choose model" },
    { id: "side", type: "slash-command", command: "side", label: "/side", description: "Open sidebar thread" },
    { id: "btw", type: "slash-command", command: "btw", label: "/btw", description: "By the way" },
    { id: "clear", type: "slash-command", command: "clear", label: "/clear", description: "Clear thread" },
    { id: "review", type: "provider-slash-command", provider: "codex", command: { name: "review" }, label: "/review", description: "Review code" },
    { id: "skill:review", type: "skill", provider: "codex", skill: { name: "review", shortDescription: "Review a change" }, label: "$review", description: "Review a change" },
  ];

  test("filters start-only commands away from prompt positions", () => {
    expect(slashCommandItemsForPromptPosition(items, false).map((item) => item.id)).toEqual(["model", "skill:review"]);
    expect(slashCommandItemsForPromptPosition(items, true)).toHaveLength(items.length);
  });

  test("ranks exact and prefix command matches before fuzzy description hits", () => {
    expect(searchSlashCommandItems(items, "mod")[0]?.id).toBe("model");
    expect(searchSlashCommandItems(items, "/rev")[0]?.id).toBe("review");
  });
});
