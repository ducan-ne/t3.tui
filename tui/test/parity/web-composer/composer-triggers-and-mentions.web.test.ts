import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ThreadId,
  type AssistantCitation,
  type ServerConfig,
  type ServerProvider,
} from "../../../src/t3-bridge/index.ts";
import { T3Shared } from "../../../src/t3-bridge/index.ts";
import {
  clampCollapsedComposerCursor,
  collapseExpandedComposerCursor,
  composerStateAtPromptEnd,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  extendReplacementRangeForTrailingSpace,
  replaceTextRange,
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
  type ComposerSlashSearchItem,
} from "../../../src/composer/logic.ts";
import {
  collectComposerModelMentions,
  collectComposerPromptInlineTokens,
  selectionTouchesMentionBoundary,
  splitPromptIntoComposerSegments,
} from "../../../src/composer/mentions.ts";
import { T3Composer } from "../../../src/composer/T3Composer.ts";
import {
  collectProviderSkillsAndCommands,
  searchProviderSkills,
  type TuiProviderSkill,
} from "../../../src/state/providerSkills.ts";
import { buildUnifiedComposerSuggestions } from "../../../src/state/composerProjection.ts";

/**
 * @ported-from t3/apps/web/src/composer-logic.test.ts
 * @ported-from t3/apps/web/src/composer-editor-mentions.test.ts
 * @ported-from t3/apps/web/src/components/composerInlineTokenPaste.test.ts
 * @ported-from t3/apps/web/src/providerSkillSearch.test.ts
 */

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

function providerWithSkills(skills: readonly {
  readonly name: string;
  readonly enabled?: boolean;
  readonly description?: string;
  readonly displayName?: string;
}[]): ServerProvider {
  return {
    instanceId: "claude",
    enabled: true,
    installed: true,
    status: "ready",
    models: [],
    skills: skills.map((skill) => ({
      name: skill.name,
      path: `/skills/${skill.name}/SKILL.md`,
      enabled: skill.enabled ?? true,
      ...(skill.description === undefined ? {} : { description: skill.description }),
      ...(skill.displayName === undefined ? {} : { displayName: skill.displayName }),
    })),
    slashCommands: [],
    workspaceSnapshots: [],
  } as unknown as ServerProvider;
}

describe("web composer trigger detection", () => {
  test("detects path, pull-request, skill, and slash triggers after Unicode whitespace", () => {
    for (const space of ["　", " "]) {
      for (const [token, kind, query] of [
        ["@src", "path", "src"],
        ["#123", "pull-request", "123"],
        ["$review", "skill", "review"],
        ["/model", "slash-command", "model"],
      ] as const) {
        const prefix = `日本語${space}`;
        const text = `${prefix}${token}`;
        expect(detectComposerTrigger(text, text.length)).toEqual({
          kind,
          query,
          rangeStart: prefix.length,
          rangeEnd: text.length,
        });
      }
    }
  });

  test("keeps filesystem paths out of the slash menu while allowing whitespace-delimited slash commands", () => {
    expect(detectComposerTrigger("Run /tmp/build.sh", "Run /tmp/build.sh".length)).toBeNull();
    expect(detectComposerTrigger("/etc/hosts", "/etc/hosts".length)).toBeNull();
    expect(detectComposerTrigger("Use /etc/hosts now", "Use /et".length)).toBeNull();

    for (const prefix of ["Use ", "Use\t", "Use\n  "]) {
      const text = `${prefix}/skill:review later`;
      const cursor = `${prefix}/skill:review`.length;
      expect(detectComposerTrigger(text, cursor)).toEqual({
        kind: "slash-command",
        query: "skill:review",
        rangeStart: prefix.length,
        rangeEnd: cursor,
      });
    }
    expect(detectComposerTrigger("Use/review", "Use/review".length)).toBeNull();
    expect(detectComposerTrigger("https://example.com/review", "https://example.com/review".length)).toBeNull();
    expect(detectComposerTrigger("Use /review ", "Use /review ".length)).toBeNull();
    expect(detectComposerTrigger("/model spark", "/model spark".length)).toBeNull();
  });

  test("rejects currency amounts in every supported currency while accepting skill names", () => {
    for (const text of [
      "It costs $5",
      "budget $9.99",
      "only $.99",
      "about €20",
      "raise $10k",
      "raise $10k.",
      "is it $5?",
    ]) {
      expect(detectComposerTrigger(text, text.length)).toBeNull();
    }
    expect(detectComposerTrigger("use $review", "use $review".length)).toEqual({
      kind: "skill",
      query: "review",
      rangeStart: 4,
      rangeEnd: "use $review".length,
    });
  });

  test("detects pull request fragments only at token boundaries", () => {
    const text = "Compare this with #8737";
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "pull-request",
      query: "8737",
      rangeStart: "Compare this with ".length,
      rangeEnd: text.length,
    });
    expect(detectComposerTrigger("# Heading", "# Heading".length)).toBeNull();
    expect(detectComposerTrigger("issue#123", "issue#123".length)).toBeNull();
  });

  test("detects an empty @path trigger in the middle of existing text", () => {
    const text = "Please inspect @in this sentence";
    const cursor = "Please inspect @".length;
    expect(detectComposerTrigger(text, cursor)).toEqual({
      kind: "path",
      query: "",
      rangeStart: "Please inspect ".length,
      rangeEnd: cursor,
    });
  });
});

describe("web composer pull request completion ordering", () => {
  const entries = [
    { host: "github.com", number: 7, projectId: "project-1", repository: "t3tools/t3code", updatedAt: "2026-09-01T12:00:00.000Z" },
    { host: "github.com", number: 8987, projectId: "project-1", repository: "T3Tools/T3Code", updatedAt: "2026-09-03T12:00:00.000Z" },
    { host: "github.com", number: 27, projectId: "project-1", repository: "t3tools/t3code", updatedAt: "2026-09-02T12:00:00.000Z" },
    { host: "github.com", number: 27, projectId: "project-1", repository: "t3tools/t3code", updatedAt: "2026-09-01T13:00:00.000Z" },
    { host: "github.com", number: 70, projectId: "project-2", repository: "t3tools/other", updatedAt: "2026-09-04T12:00:00.000Z" },
  ];

  test("matches and de-duplicates numeric fragments in one repository, exact match first", () => {
    const suggestions = buildUnifiedComposerSuggestions({
      trigger: { kind: "pull-request", query: "7", rangeStart: 0, rangeEnd: 2 },
      pullRequestEntries: entries,
      pullRequestProjectId: "project-1",
      pullRequestRepository: "t3tools/t3code",
    });
    expect(suggestions.map((suggestion) => (suggestion.payload as { number: number }).number)).toEqual([7, 8987, 27]);
    expect(suggestions.map((suggestion) => suggestion.replacement)).toEqual(["#7 ", "#8987 ", "#27 "]);
  });

  test("keeps an older exact match when newer substring matches would fill the limit", () => {
    const exact = { host: "github.com", number: 7, projectId: "project-1", repository: "t3tools/t3code", updatedAt: "2020-01-01T00:00:00.000Z" };
    const newer = Array.from({ length: 12 }, (_, index) => ({
      host: "github.com",
      number: 700 + index,
      projectId: "project-1",
      repository: "t3tools/t3code",
      updatedAt: `2026-09-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
    }));
    const suggestions = buildUnifiedComposerSuggestions({
      trigger: { kind: "pull-request", query: "7", rangeStart: 0, rangeEnd: 2 },
      pullRequestEntries: [...newer, exact],
      pullRequestProjectId: "project-1",
      pullRequestRepository: "t3tools/t3code",
    });
    expect((suggestions[0]?.payload as { number: number } | undefined)?.number).toBe(7);
    expect(suggestions).toHaveLength(12);
  });
});

describe("web composer inline token and mention parsing", () => {
  test("splits plain, quoted, escaped, and markdown-link file mentions", () => {
    expect(splitPromptIntoComposerSegments("Inspect @AGENTS.md please")).toEqual([
      { type: "text", text: "Inspect " },
      { type: "mention", path: "AGENTS.md", source: "@AGENTS.md" },
      { type: "text", text: " please" },
    ]);
    expect(splitPromptIntoComposerSegments('Inspect @"docs/My \\"File\\".md" please')).toEqual([
      { type: "text", text: "Inspect " },
      { type: "mention", path: 'docs/My "File".md', source: '@"docs/My \\"File\\".md"' },
      { type: "text", text: " please" },
    ]);
    expect(splitPromptIntoComposerSegments("Inspect [package.json](path/to/package.json) before continuing")).toEqual([
      { type: "text", text: "Inspect " },
      { type: "mention", path: "path/to/package.json", source: "[package.json](path/to/package.json)" },
      { type: "text", text: " before continuing" },
    ]);
    expect(splitPromptIntoComposerSegments("Read [the docs](https://example.com/docs) first")).toEqual([
      { type: "text", text: "Read [the docs](https://example.com/docs) first" },
    ]);
  });

  test("parses citations, skills, terminal references, and malformed citations exactly like the web editor", () => {
    const source = T3Shared.AssistantCitations.serializeAssistantCitation(citation);
    expect(splitPromptIntoComposerSegments(`@AGENTS.md ${source}\n$review ${terminalReference}${source}`)).toEqual([
      { type: "mention", path: "AGENTS.md", source: "@AGENTS.md" },
      { type: "text", text: " " },
      { type: "citation", citation, source },
      { type: "text", text: "\n" },
      { type: "skill", name: "review", source: "$review" },
      { type: "text", text: " " },
      {
        type: "context-reference",
        kind: "terminal",
        contextId: "terminal_ctx-1",
        label: "Terminal 1 lines 3-4",
        source: terminalReference,
      },
      { type: "citation", citation, source },
    ]);

    const malformed = "[Assistant quote](t3-citation://v1/env/thread/message?text=missing+metadata)";
    expect(splitPromptIntoComposerSegments(malformed)).toEqual([{ type: "text", text: malformed }]);
  });

  test("preserves exact alternate citation source encoding for adjacent chips", () => {
    const source = T3Shared.AssistantCitations.serializeAssistantCitation(citation).replaceAll("+", "%20");
    expect(splitPromptIntoComposerSegments(`${source}${source}`)).toEqual([
      { type: "citation", citation, source },
      { type: "citation", citation, source },
    ]);
  });

  test("selection boundary checks span quoted mentions but not citations", () => {
    const prompt = `before @${T3Shared.AssistantCitations.serializeAssistantCitation(citation)}`;
    expect(selectionTouchesMentionBoundary(prompt, "before".length, "before ".length)).toBe(false);
    expect(selectionTouchesMentionBoundary("hi @package.json there", "hi @package.json".length, "hi @package.json there".length)).toBe(true);
    expect(selectionTouchesMentionBoundary("hi @package.json there", "hi @package.json ".length, "hi @package.json there".length)).toBe(false);
    expect(selectionTouchesMentionBoundary('hi @"My File.md" there', 'hi @"My File.md"'.length, 'hi @"My File.md" there'.length)).toBe(true);
  });

  test("collects model mentions with nested slugs, trims prose punctuation, and chips only completed tokens", () => {
    expect(collectComposerModelMentions("use model:codex/openai/gpt-5.3, then compare")).toEqual([
      {
        instanceId: "codex",
        model: "openai/gpt-5.3",
        source: "model:codex/openai/gpt-5.3",
        start: 4,
        end: 4 + "model:codex/openai/gpt-5.3".length,
      },
    ]);
    expect(collectComposerModelMentions("try model:codex/GPT-6.1-Sol[1m].")).toEqual([
      {
        instanceId: "codex",
        model: "GPT-6.1-Sol[1m]",
        source: "model:codex/GPT-6.1-Sol[1m]",
        start: 4,
        end: 4 + "model:codex/GPT-6.1-Sol[1m]".length,
      },
    ]);
    expect(collectComposerPromptInlineTokens("use model:codex/gpt-5").some((token) => token.type === "model")).toBe(false);
    expect(collectComposerPromptInlineTokens("use model:codex/gpt-5 ").some((token) => token.type === "model")).toBe(true);
    expect(splitPromptIntoComposerSegments("use model:codex/gpt-5 now")).toEqual([
      { type: "text", text: "use " },
      { type: "model", instanceId: "codex", model: "gpt-5", source: "model:codex/gpt-5" },
      { type: "text", text: " now" },
    ]);
  });

  test("does not chip model-looking text inside inline math", () => {
    expect(splitPromptIntoComposerSegments("calculate $model:codex/gpt-5$ now")).toEqual([
      { type: "text", text: "calculate $model:codex/gpt-5$ now" },
    ]);
  });
});

describe("web composer collapsed cursor behavior", () => {
  test("maps collapsed cursors across plain, quoted, and markdown-link mentions", () => {
    for (const text of [
      "what's in my @AGENTS.md fsfdas",
      'what is in @"My File.md" please',
      "what's in [AGENTS.md](AGENTS.md) please",
    ]) {
      const mentionStart = text.indexOf("@") === -1 ? text.indexOf("[") : text.indexOf("@");
      const collapsedAfterMention = mentionStart + 1;
      const expandedAfterMention = mentionStart + (splitPromptIntoComposerSegments(text).find((segment) => segment.type === "mention")?.type === "mention"
        ? (splitPromptIntoComposerSegments(text).find((segment) => segment.type === "mention") as { source: string }).source.length
        : 0);
      expect(expandCollapsedComposerCursor(text, collapsedAfterMention)).toBe(expandedAfterMention);
    }
    expect(detectComposerTrigger("what's in my @AGENTS.md ", "what's in my @AGENTS.md ".length)).toBeNull();
  });

  test("roundtrips every collapsed offset across citations, mentions, skills, context references, and Unicode", () => {
    const source = T3Shared.AssistantCitations.serializeAssistantCitation(citation);
    const prefix = "👋(";
    const between = "),雪";
    const after = " @AGENTS.md $review ";
    const text = `${prefix}${source}${between}${source}${after}${terminalReference}!`;
    const collapsedLength = `${prefix}□${between}□ □ □ □!`.length;
    for (let cursor = 0; cursor <= collapsedLength; cursor += 1) {
      expect(collapseExpandedComposerCursor(text, expandCollapsedComposerCursor(text, cursor))).toBe(cursor);
    }
    expect(clampCollapsedComposerCursor(text, Number.POSITIVE_INFINITY)).toBe(collapsedLength);
  });

  test("snaps serialized offsets inside citations and deletes exactly one collapsed citation", () => {
    const source = T3Shared.AssistantCitations.serializeAssistantCitation(citation);
    const prefix = "前👋";
    for (const offset of [1, source.length - 1, source.length]) {
      expect(collapseExpandedComposerCursor(`${prefix}${source}.`, prefix.length + offset)).toBe(prefix.length + 1);
    }
    const text = `(${source}),${source}!`;
    const result = replaceTextRange(
      text,
      expandCollapsedComposerCursor(text, 1),
      expandCollapsedComposerCursor(text, 2),
      "",
    );
    expect(result).toEqual({ text: `(),${source}!`, cursor: 1 });
  });

  test("literal editor-answer mode preserves raw offsets and suppresses trigger menus", () => {
    const prefill = "- [X] done $my-skill ";
    for (const replacement of ["\n", "\t", "edited\n  "]) {
      const next = replaceTextRange(prefill, prefill.length, prefill.length, replacement);
      expect(collapseExpandedComposerCursor(next.text, next.cursor, true)).toBe(next.text.length);
      expect(expandCollapsedComposerCursor(next.text, next.text.length, true)).toBe(next.cursor);
    }
    for (const value of ["- [X] done $my-skill", "Use @README", ""]) {
      expect(composerStateAtPromptEnd(value, true)).toEqual({ cursor: value.length, trigger: null });
    }
    expect(composerStateAtPromptEnd("Use $my").trigger?.kind).toBe("skill");
  });

  test("trailing-space replacement consumes only one existing following space", () => {
    expect(extendReplacementRangeForTrailingSpace("@fi rest", 3, "@file ")).toBe(4);
    expect(extendReplacementRangeForTrailingSpace("@firest", 3, "@file ")).toBe(3);
    expect(extendReplacementRangeForTrailingSpace("@fi rest", 3, "@file")).toBe(3);
    expect(extendReplacementRangeForTrailingSpace("@fi", 3, "@file ")).toBe(3);
  });
});

describe("web composer slash and provider skill search", () => {
  const items: ComposerSlashSearchItem[] = [
    { id: "slash:model", type: "slash-command", command: "model", label: "/model", description: "Choose model" },
    { id: "slash:side", type: "slash-command", command: "side", label: "/side", description: "Open side chat" },
    { id: "slash:btw", type: "slash-command", command: "btw", label: "/btw", description: "Background aside" },
    { id: "slash:clear", type: "slash-command", command: "clear", label: "/clear", description: "Fresh session" },
  ];

  test("side-chat commands are offered only at the start of a message", () => {
    expect(slashCommandItemsForPromptPosition(items, false).map((item) => item.id)).toEqual(["slash:model"]);
    expect(slashCommandItemsForPromptPosition(items, true).map((item) => item.id)).toEqual(items.map((item) => item.id));
  });

  test("matches translated command descriptions when queries use decomposed accents", () => {
    const accented: ComposerSlashSearchItem[] = [
      { id: "slash:model", type: "slash-command", command: "model", label: "/model", description: "Changer le modèle de réponse de ce fil" },
      { id: "slash:clear", type: "slash-command", command: "clear", label: "/clear", description: "Démarrer une nouvelle session ; les messages précédents restent visibles" },
    ];
    expect(searchSlashCommandItems(accented, "/mode\u0300le").map((item) => item.id)).toEqual(["slash:model"]);
    expect(searchSlashCommandItems(accented, "/De\u0301marrer").map((item) => item.id)).toEqual(["slash:clear"]);
  });

  test("provider skill search strips currency sigils and fuzzy-ranks abbreviations", () => {
    const skills: TuiProviderSkill[] = [
      { name: "review", displayName: "Review Changes", description: "Review the diff", provider: "claude", path: "/skills/review/SKILL.md", source: "server" },
      { name: "write-tests", displayName: "Write Tests", description: "Add regression coverage", provider: "codex", path: "/skills/write-tests/SKILL.md", source: "server" },
    ];
    for (const sigil of ["$", "€", "£", "¥", "₹", "₩", "₿", "𑿝"]) {
      expect(searchProviderSkills(skills, sigil).map((skill) => skill.name)).toEqual(["review", "write-tests"]);
    }
    expect(searchProviderSkills(skills, "$wt")[0]?.name).toBe("write-tests");
  });

  test("the projection returns the first enabled definition for duplicate skill names", () => {
    const provider = providerWithSkills([
      { name: "review", enabled: false, displayName: "Disabled duplicate" },
      { name: "review", enabled: true, displayName: "Enabled winner" },
      { name: "unique", enabled: true },
    ]);
    const projection = collectProviderSkillsAndCommands({
      serverConfig: { cwd: "/workspace/app", providers: [provider] } as unknown as ServerConfig,
      workspaceCwd: "/workspace/app",
      includeLocalFallback: false,
    });
    expect(projection.skills.map((skill) => skill.name)).toEqual(["review", "unique"]);
    expect(projection.skills[0]?.displayName).toBe("Enabled winner");
  });
});

describe("web composer paste normalization", () => {
  test("bracketed paste normalizes CRLF and CR line endings to LF in the real composer widget", () => {
    let value = "";
    const app = createTestApp({
      columns: 60,
      rows: 12,
      view(frame) {
        T3Composer.Root(
          frame,
          {
            id: "composer",
            value,
            onValueChange(next) { value = next; },
          },
          (composer) => T3Composer.Field(composer, { x: 0, y: 10, columns: 58, rows: 2 }),
        );
      },
    });
    app.input("\x1b[200~first\r\nsecond\rthird\x1b[201~");
    expect(value).toBe("first\nsecond\nthird");
  });
});
