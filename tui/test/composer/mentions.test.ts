import { describe, expect, test } from "bun:test";
import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ThreadId,
  type AssistantCitation,
} from "../../src/t3-bridge/index.ts";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import {
  selectionTouchesMentionBoundary,
  splitPromptIntoComposerSegments,
} from "../../src/composer/index.ts";

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("remote/環境"),
  threadId: ThreadId.make("thread-1"),
  messageId: MessageId.make("message-1"),
  text: 'Use @AGENTS.md, $review and "雪 ❄️" (carefully).',
  start: 4,
  end: 50,
  prefix: "前: ",
  suffix: " 後",
};

const terminalReference = T3Shared.ComposerContextReferences.formatComposerContextReference({
  kind: "terminal",
  contextId: ComposerContextId.make("terminal_ctx-1"),
  label: "Terminal 1 lines 3-4",
});
const terminalSegment = {
  type: "context-reference" as const,
  kind: "terminal",
  contextId: "terminal_ctx-1",
  label: "Terminal 1 lines 3-4",
  source: terminalReference,
};

describe("splitPromptIntoComposerSegments", () => {
  test("splits mention tokens followed by whitespace", () => {
    expect(splitPromptIntoComposerSegments("Inspect @AGENTS.md please")).toEqual([
      { type: "text", text: "Inspect " },
      { type: "mention", path: "AGENTS.md", source: "@AGENTS.md" },
      { type: "text", text: " please" },
    ]);
  });

  test("splits quoted mention tokens containing whitespace and escapes", () => {
    expect(splitPromptIntoComposerSegments('Inspect @"docs/My \\"File\\".md" please')).toEqual([
      { type: "text", text: "Inspect " },
      { type: "mention", path: 'docs/My "File".md', source: '@"docs/My \\"File\\".md"' },
      { type: "text", text: " please" },
    ]);
  });

  test("splits generated markdown file links into mention segments", () => {
    expect(
      splitPromptIntoComposerSegments("Inspect [package.json](path/to/package.json) before continuing"),
    ).toEqual([
      { type: "text", text: "Inspect " },
      { type: "mention", path: "path/to/package.json", source: "[package.json](path/to/package.json)" },
      { type: "text", text: " before continuing" },
    ]);
  });

  test("does not turn normal web links into file mention segments", () => {
    expect(splitPromptIntoComposerSegments("Read [the docs](https://example.com/docs) first")).toEqual([
      { type: "text", text: "Read [the docs](https://example.com/docs) first" },
    ]);
  });

  test("splits skill tokens followed by whitespace", () => {
    expect(splitPromptIntoComposerSegments("Use $review-follow-up please")).toEqual([
      { type: "text", text: "Use " },
      { type: "skill", name: "review-follow-up", source: "$review-follow-up" },
      { type: "text", text: " please" },
    ]);
  });

  test("keeps multiple assistant citations atomic next to punctuation and Unicode", () => {
    const source = T3Shared.AssistantCitations.serializeAssistantCitation(citation);
    const otherCitation = { ...citation, messageId: MessageId.make("message-2"), text: "A second quote" };
    const otherSource = T3Shared.AssistantCitations.serializeAssistantCitation(otherCitation);
    expect(splitPromptIntoComposerSegments(`前(${source}),${otherSource}後`)).toEqual([
      { type: "text", text: "前(" },
      { type: "citation", citation, source },
      { type: "text", text: ")," },
      { type: "citation", citation: otherCitation, source: otherSource },
      { type: "text", text: "後" },
    ]);
  });

  test.each(["@", "@AGENTS.md"])("keeps a citation after unfinished mention %s intact", (prefix) => {
    const source = T3Shared.AssistantCitations.serializeAssistantCitation(citation);
    expect(splitPromptIntoComposerSegments(`${prefix}${source}`)).toEqual([
      { type: "text", text: prefix },
      { type: "citation", citation, source },
    ]);
  });

  test("parses citations alongside file mentions, skills, and context references", () => {
    const source = T3Shared.AssistantCitations.serializeAssistantCitation(citation);
    expect(splitPromptIntoComposerSegments(`@AGENTS.md ${source}\n$review ${terminalReference}${source}`)).toEqual([
      { type: "mention", path: "AGENTS.md", source: "@AGENTS.md" },
      { type: "text", text: " " },
      { type: "citation", citation, source },
      { type: "text", text: "\n" },
      { type: "skill", name: "review", source: "$review" },
      { type: "text", text: " " },
      terminalSegment,
      { type: "citation", citation, source },
    ]);
  });

  test("keeps malformed citation links as editable text", () => {
    const prompt = "[Assistant quote](t3-citation://v1/env/thread/message?text=missing+metadata)";
    expect(splitPromptIntoComposerSegments(prompt)).toEqual([{ type: "text", text: prompt }]);
  });

  test("decodes reserved path characters from generated links", () => {
    expect(splitPromptIntoComposerSegments("Inspect [config#draft?.json](config%23draft%3F.json) before continuing")).toEqual([
      { type: "text", text: "Inspect " },
      { type: "mention", path: "config#draft?.json", source: "[config#draft?.json](config%23draft%3F.json)" },
      { type: "text", text: " before continuing" },
    ]);
  });

  test("keeps context references at their prompt positions", () => {
    expect(splitPromptIntoComposerSegments(`Inspect ${terminalReference} @AGENTS.md please`)).toEqual([
      { type: "text", text: "Inspect " },
      terminalSegment,
      { type: "text", text: " " },
      { type: "mention", path: "AGENTS.md", source: "@AGENTS.md" },
      { type: "text", text: " please" },
    ]);
  });
});

describe("selectionTouchesMentionBoundary", () => {
  test("does not treat text before a citation as an overlapping file mention", () => {
    const prompt = `before @${T3Shared.AssistantCitations.serializeAssistantCitation(citation)}`;
    expect(selectionTouchesMentionBoundary(prompt, "before".length, "before ".length)).toBe(false);
  });

  test("returns true only when selection includes mention boundary whitespace", () => {
    const prompt = "hi @package.json there";
    expect(selectionTouchesMentionBoundary(prompt, "hi @package.json".length, prompt.length)).toBe(true);
    expect(selectionTouchesMentionBoundary(prompt, "hi @package.json ".length, prompt.length)).toBe(false);
  });

  test("spans quoted mentions containing spaces", () => {
    const prompt = 'hi @"My File.md" there';
    expect(selectionTouchesMentionBoundary(prompt, 'hi @"My File.md"'.length, prompt.length)).toBe(true);
  });
});
