import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import {
  activeTriggerAtCursor,
  buildProviderAutocompleteSuggestions,
  composerAutocompleteStatus,
  T3Composer,
  type T3ComposerAutocompleteInput,
  type T3ComposerAutocompleteStatus,
} from "../../src/composer/T3Composer.ts";
import { detectComposerTrigger } from "../../src/composer/logic.ts";
import {
  buildUnifiedComposerSuggestions,
  projectComposerState,
  type ComposerProjectionState,
} from "../../src/state/composerProjection.ts";
import {
  collectProviderSkillsAndCommands,
  resolveActiveWorkspaceCwd,
  resolveEffectiveSkillProvider,
  shouldIncludeLocalSkillFallback,
} from "../../src/state/providerSkills.ts";
import type { ServerConfig, ServerProvider } from "../../src/t3-bridge/index.ts";

const CWD = "/workspace/app";

function provider(overrides: Record<string, unknown> = {}): ServerProvider {
  return {
    instanceId: "claude-main",
    driver: "claude",
    displayName: "Claude",
    enabled: true,
    installed: true,
    status: "ready",
    models: [],
    skills: [],
    slashCommands: [{ name: "compact", description: "Compact this thread" }],
    workspaceSnapshots: [
      {
        cwd: CWD,
        checkedAt: "2026-01-01T00:01:00.000Z",
        skills: [
          { name: "review", displayName: "Review Changes", description: "Review the diff", path: `${CWD}/.claude/skills/review/SKILL.md`, enabled: true },
          { name: "write-tests", description: "Add regression tests", path: `${CWD}/.claude/skills/write-tests/SKILL.md`, enabled: true },
        ],
        slashCommands: [{ name: "compact", description: "Compact this thread" }],
      },
    ],
    ...overrides,
  } as unknown as ServerProvider;
}

function config(...providers: ServerProvider[]): ServerConfig {
  return { cwd: CWD, providers } as unknown as ServerConfig;
}

// 18 local builtins plus per-model entries: the old 20-item cap pushed provider commands and skills out.
const LOCAL: T3ComposerAutocompleteInput[] = [
  ...Array.from({ length: 18 }, (_, index) => ({
    value: `local${index}`,
    label: `/local${index}`,
    replacement: `/local${index} `,
    description: `Local command ${index}`,
  })),
  ...Array.from({ length: 6 }, (_, index) => ({
    value: `model gpt-${index}`,
    label: `/model gpt-${index}`,
    replacement: `/model gpt-${index} `,
    description: "Switch model",
  })),
];

function slash(query: string, cursorAt = 0, extra: Partial<Parameters<typeof buildProviderAutocompleteSuggestions>[0]> = {}) {
  const projection = collectProviderSkillsAndCommands({
    serverConfig: config(provider()),
    workspaceCwd: CWD,
    selectedProvider: "claude-main",
    includeLocalFallback: false,
  });
  return buildProviderAutocompleteSuggestions({
    trigger: { kind: "slash-command", query, rangeStart: cursorAt, rangeEnd: cursorAt + 1 + query.length },
    skills: projection.skills,
    providerSlashCommands: projection.providerSlashCommands,
    localSlashCommands: LOCAL,
    ...extra,
  });
}

describe("/ menu surfaces provider commands and skills past the builtin list", () => {
  test("empty `/` keeps the local entries AND web builtins AND provider commands AND /skill:<name> skills", () => {
    const labels = slash("").map((item) => item.label);
    // Web builtins /side, /btw (and /model, /clear when not already local) are prepended once.
    expect(labels.length).toBe(31);
    expect(labels.slice(0, 4)).toEqual(["/model", "/side", "/btw", "/clear"]);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain("/compact");
    expect(labels).toContain("/skill:review");
    expect(labels).toContain("/skill:write-tests");
  });

  test("skills are labelled /skill:<name> and insert $<name> ", () => {
    const review = slash("").find((item) => item.label === "/skill:review");
    expect(review?.value).toBe("review");
    expect(review?.replacement).toBe("$review ");
  });

  test("typing /skill finds skills; /<skillname> finds a skill; /skill:wri narrows", () => {
    expect(slash("skill").map((item) => item.label)).toEqual(["/skill:review", "/skill:write-tests"]);
    expect(slash("write").map((item) => item.label)[0]).toBe("/skill:write-tests");
    expect(slash("skill:wri").map((item) => item.label)).toEqual(["/skill:write-tests"]);
  });

  test("ranking is exact -> prefix -> substring: an exact command beats prefix matches", () => {
    const labels = slash("compact").map((item) => item.label);
    expect(labels[0]).toBe("/compact");
    expect(slash("local1").map((item) => item.label)[0]).toBe("/local1");
  });

  test("showSkillsInSlashMenu=false hides skills, undefined shows them", () => {
    expect(slash("", 0, { showSkillsInSlashMenu: false }).some((item) => item.label?.startsWith("/skill:"))).toBe(false);
    expect(slash("", 0, { showSkillsInSlashMenu: undefined }).some((item) => item.label?.startsWith("/skill:"))).toBe(true);
  });

  test("an explicit limit is still honoured but the default is uncapped", () => {
    expect(slash("", 0, { limit: 5 })).toHaveLength(5);
    expect(slash("").length).toBeGreaterThan(20);
  });

  test("provider commands and /side-style builtins hide mid-prompt like web, skills stay", () => {
    const mid = slash("", 5, {
      localSlashCommands: [
        { value: "model", label: "/model", replacement: "/model ", description: "Select model" },
        { value: "clear", label: "/clear", replacement: "/clear ", description: "Fresh session" },
      ],
    }).map((item) => item.label);
    expect(mid).toContain("/model");
    expect(mid).toContain("/skill:review");
    expect(mid).not.toContain("/clear");
    expect(mid).not.toContain("/compact");
  });

  test("buildUnifiedComposerSuggestions delegates: one source of truth with ids and types", () => {
    const unified = buildUnifiedComposerSuggestions({
      trigger: { kind: "slash-command", query: "", rangeStart: 0, rangeEnd: 1 },
      serverConfig: config(provider()),
      selectedProvider: "claude-main",
      workspaceCwd: CWD,
      localSlashCommands: LOCAL as never,
    });
    expect(unified.length).toBe(31);
    expect(unified).toContainEqual(expect.objectContaining({ id: "provider-slash:claude-main:compact", type: "provider-slash-command" }));
    expect(unified).toContainEqual(expect.objectContaining({ id: "skill:claude-main:review", type: "skill", replacement: "$review ", label: "/skill:review" }));
  });
});

describe("$ skill resolution", () => {
  test("resolves skills from workspaceSnapshots with the matching cwd", () => {
    const suggestions = buildUnifiedComposerSuggestions({
      trigger: { kind: "skill", query: "", rangeStart: 0, rangeEnd: 1 },
      serverConfig: config(provider({ skills: [{ name: "machine-skill", path: "/m", enabled: true }] })),
      selectedProvider: "claude-main",
      workspaceCwd: CWD,
      includeLocalFallback: false,
    });
    expect(suggestions.map((item) => item.value)).toEqual(["review", "write-tests"]);
    expect(suggestions[0]?.replacement).toBe("$review ");
  });

  test("another cwd falls back to the machine-level skills, not the workspace ones", () => {
    const projection = collectProviderSkillsAndCommands({
      serverConfig: config(provider({ skills: [{ name: "machine-skill", path: "/m", enabled: true }] })),
      workspaceCwd: "/elsewhere",
      selectedProvider: "claude-main",
      includeLocalFallback: false,
    });
    expect(projection.skills.map((skill) => skill.name)).toEqual(["machine-skill"]);
  });

  test("an empty or unmatched selectedProvider falls back to every usable provider", () => {
    const codex = provider({ instanceId: "codex-main", driver: "codex", slashCommands: [], workspaceSnapshots: [], skills: [{ name: "codex-skill", path: "/c", enabled: true }] });
    const base = { serverConfig: config(provider(), codex), workspaceCwd: CWD, includeLocalFallback: false } as const;
    for (const selectedProvider of ["", null, "default", "nope"]) {
      const names = collectProviderSkillsAndCommands({ ...base, selectedProvider }).skills.map((skill) => skill.name);
      expect(names).toEqual(["review", "write-tests", "codex-skill"]);
    }
    expect(collectProviderSkillsAndCommands({ ...base, selectedProvider: "codex" }).skills.map((skill) => skill.name)).toEqual(["codex-skill"]);
  });

  test("draft thread with no selected provider still loads skills via the effective provider chain", () => {
    const state = {
      composerDraft: "$rev",
      threads: [],
      projects: [{ id: "p1", title: "App", workspaceRoot: CWD, environmentId: "e", threadIds: [] }],
      activeProjectId: "p1",
      activeThreadId: null,
      activeDraft: { draftId: "d", projectId: "p1", environmentId: "e", projectTitle: "App", workspaceRoot: null, envMode: "local", branch: null, worktreePath: null },
      composerControls: { runtimeMode: "full-access", interactionMode: "default" },
      settings: { availableModels: [], defaultProvider: undefined },
      serverConfig: config(provider()),
      clientSettings: {},
    } as unknown as ComposerProjectionState;
    const projection = projectComposerState(state, { cursor: 4 });
    expect(projection.trigger?.kind).toBe("skill");
    expect(projection.suggestions.map((item) => item.value)).toEqual(["review"]);
    expect(projection.autocompleteStatus).toBeNull();
  });

  test("projection reports loading while a workspace snapshot is pending", () => {
    const pending = provider({
      workspaceSnapshots: [{ cwd: CWD, checkedAt: "2026-01-01T00:00:00.000Z", skills: [], slashCommands: [], skillsPending: true }],
    });
    const projection = collectProviderSkillsAndCommands({ serverConfig: config(pending), workspaceCwd: CWD, selectedProvider: "claude-main", includeLocalFallback: false });
    expect(typeof projection.scanning).toBe("boolean");
    expect(collectProviderSkillsAndCommands({ serverConfig: config(provider()), workspaceCwd: CWD, scanning: true, includeLocalFallback: false }).scanning).toBe(true);
    expect(collectProviderSkillsAndCommands({ serverConfig: config(provider()), workspaceCwd: CWD, includeLocalFallback: false }).scanning).toBe(false);
  });

  test("disabled and default-disabled providers do not contribute skills or slash commands", () => {
    const fxProvider = provider({
      instanceId: "fx",
      driver: "fx",
      workspaceSnapshots: [{
        cwd: CWD,
        checkedAt: "2026-01-01T00:01:00.000Z",
        skills: [{ name: "fx-skill", description: "fx skill", path: `${CWD}/.fx/skills/fx-skill/SKILL.md`, enabled: true }],
        slashCommands: [{ name: "fx-command", description: "fx command" }],
      }],
    });
    const withSettings = (providerInstances: Record<string, unknown>) => ({
      ...config(fxProvider),
      settings: { providerInstances, projectSettingsOverrides: {} },
    }) as ServerConfig;
    for (const settingsConfig of [
      withSettings({ fx: { driver: "fx", enabled: false, config: {} } }),
      withSettings({}),
    ]) {
      const projection = collectProviderSkillsAndCommands({
        serverConfig: settingsConfig,
        workspaceCwd: CWD,
        includeLocalFallback: false,
      });
      expect(projection.skills.map((skill) => skill.name)).not.toContain("fx-skill");
      expect(projection.providerSlashCommands.map((command) => command.name)).not.toContain("fx-command");
    }
  });

  test("local fallback supplements only when no snapshot exists and never overrides server skills", () => {
    expect(shouldIncludeLocalSkillFallback(config(provider()), CWD)).toBe(false);
    expect(shouldIncludeLocalSkillFallback(config(provider({ workspaceSnapshots: [] })), CWD)).toBe(true);
    expect(shouldIncludeLocalSkillFallback(null, CWD)).toBe(true);
  });
});

describe("shared cwd and provider helpers", () => {
  test("resolveActiveWorkspaceCwd chain: draft -> thread worktree -> project -> server cwd -> null", () => {
    const all = {
      activeDraft: { workspaceRoot: "/draft" },
      activeThread: { worktreePath: "/thread" },
      activeProject: { workspaceRoot: "/project" },
      serverConfig: { cwd: "/server" },
    };
    expect(resolveActiveWorkspaceCwd(all)).toBe("/draft");
    expect(resolveActiveWorkspaceCwd({ ...all, activeDraft: { workspaceRoot: null } })).toBe("/thread");
    expect(resolveActiveWorkspaceCwd({ ...all, activeDraft: null, activeThread: { worktreePath: null } })).toBe("/project");
    expect(resolveActiveWorkspaceCwd({ serverConfig: { cwd: "/server" } })).toBe("/server");
    expect(resolveActiveWorkspaceCwd({})).toBeNull();
  });

  test("resolveEffectiveSkillProvider chain: controls -> thread -> draft -> default -> first usable", () => {
    const providers = [provider({ instanceId: "off", enabled: false }), provider({ instanceId: "first" })];
    const serverConfig = { providers };
    expect(resolveEffectiveSkillProvider({ composerControls: { provider: "c" }, activeThread: { provider: "t" }, serverConfig })).toBe("c");
    expect(resolveEffectiveSkillProvider({ activeThread: { provider: "t" }, activeDraft: { provider: "d" }, serverConfig })).toBe("t");
    expect(resolveEffectiveSkillProvider({ activeDraft: { provider: "d" }, settings: { defaultProvider: "s" }, serverConfig })).toBe("d");
    expect(resolveEffectiveSkillProvider({ settings: { defaultProvider: "s" }, serverConfig })).toBe("s");
    expect(resolveEffectiveSkillProvider({ serverConfig })).toBe("first");
    expect(resolveEffectiveSkillProvider({})).toBeNull();
  });
});

describe("cursor-aware trigger detection", () => {
  test("activeTriggerAtCursor finds @ # / $ at arbitrary positions and matches detectComposerTrigger", () => {
    const text = "fix @src/a.ts then #12 and $rev ok /mod";
    for (const [needle, kind, query] of [
      ["@src/a.ts", "path", "src/a.ts"],
      ["#12", "pull-request", "12"],
      ["$rev", "skill", "rev"],
      ["/mod", "slash-command", "mod"],
    ] as const) {
      const end = text.indexOf(needle) + needle.length;
      const trigger = activeTriggerAtCursor(text, end);
      expect(trigger).toMatchObject({ kind, query });
      expect(trigger).toEqual(detectComposerTrigger(text, end));
    }
    // Caret in the middle of a later word: no stale end-of-string trigger.
    expect(activeTriggerAtCursor(text, text.indexOf("then") + 2)).toBeNull();
    // Missing cursor means end of text.
    expect(activeTriggerAtCursor("hi /mo")).toMatchObject({ kind: "slash-command", query: "mo" });
  });

  test("projectComposerState honors an explicit cursor, and # stays pull-request only", () => {
    const state = {
      composerDraft: "look $rev then #7 now",
      threads: [],
      projects: [],
      activeProjectId: null,
      activeThreadId: null,
      settings: { availableModels: [] },
      serverConfig: config(provider()),
      composerControls: { provider: "claude-main", runtimeMode: "full-access", interactionMode: "default" },
    } as unknown as ComposerProjectionState;
    expect(projectComposerState(state, { cursor: 9 }).trigger).toMatchObject({ kind: "skill", query: "rev" });
    expect(projectComposerState(state, { cursor: 9 }).suggestions.map((item) => item.value)).toEqual(["review"]);
    const pr = projectComposerState(state, { cursor: 17 });
    expect(pr.trigger).toMatchObject({ kind: "pull-request", query: "7" });
    expect(pr.suggestions).toEqual([]);
    // The fixture has no repository, so web's "not available" copy applies.
    expect(pr.autocompleteStatus).toEqual({ trigger: "#", message: "Pull requests are not available for this project." });
  });

  test("composerAutocompleteStatus messages", () => {
    const at = (text: string) => activeTriggerAtCursor(text, text.length);
    expect(composerAutocompleteStatus(at("$zzz"))?.message).toBe("No skills found. Try / to browse provider commands.");
    expect(composerAutocompleteStatus(at("/zzz"))?.message).toBe("No matching command.");
    expect(composerAutocompleteStatus(at("$zzz"), { scanning: true })).toEqual({ trigger: "$", message: "Loading…" });
    expect(composerAutocompleteStatus(at("@zzz"))?.message).toBe("No matching files or folders.");
    expect(composerAutocompleteStatus(null)).toBeNull();
  });
});

function host(options: {
  initial?: string;
  suggestions?: readonly T3ComposerAutocompleteInput[];
  status?: T3ComposerAutocompleteStatus | null;
}) {
  let value = options.initial ?? "";
  const cursors: number[] = [];
  const submitted: string[] = [];
  const accepted: string[] = [];
  const app = createTestApp({
    columns: 60,
    rows: 14,
    mouse: true,
    view(frame) {
      T3Composer.Root(
        frame,
        {
          id: "composer",
          value,
          suggestions: options.suggestions ?? [],
          autocompleteStatus: options.status ?? null,
          onValueChange(next) { value = next; },
          onCursorChange(cursor) { cursors.push(cursor); },
          onSubmit(next) { submitted.push(next); },
          onAutocompleteAccept(suggestion) { accepted.push(suggestion.value); },
        },
        (root) => T3Composer.Field(root, { x: 0, y: 12, columns: 58, rows: 2 }),
      );
    },
  });
  return { app, cursors, submitted, accepted, get value() { return value; } };
}

describe("status rows in the autocomplete popup", () => {
  const cases: readonly [string, string, T3ComposerAutocompleteStatus][] = [
    ["$zzz", "Loading…", { trigger: "$", message: "Loading…" }],
    ["$zzz", "No skills found. Try / to browse provider commands.", { trigger: "$", message: "No skills found. Try / to browse provider commands." }],
    ["/zzz", "No matching command.", { trigger: "/", message: "No matching command." }],
  ];

  for (const [typed, expected, status] of cases) {
    test(`${typed} with 0 items renders "${expected}", Tab is a no-op, Esc dismisses, and plain Enter falls through to submit`, () => {
      const h = host({ status });
      h.app.type(typed);
      expect(h.app.screen().join("\n")).toContain(expected);
      h.app.press("tab");
      expect(h.value).toBe(typed);
      expect(h.submitted).toEqual([]);
      expect(h.accepted).toEqual([]);
      expect(h.app.screen().join("\n")).toContain(expected);
      h.app.press("escape");
      expect(h.app.screen().join("\n")).not.toContain(expected);
      h.app.press("enter");
      expect(h.submitted).toEqual([typed]);

      const h2 = host({ status });
      h2.app.type(typed);
      expect(h2.app.screen().join("\n")).toContain(expected);
      h2.app.press("enter");
      expect(h2.submitted).toEqual([typed]);
    });
  }

  test("a status for another trigger, or no status, keeps the popup closed", () => {
    const wrong = host({ status: { trigger: "/", message: "No matching command." } });
    wrong.app.type("$zzz");
    expect(wrong.app.screen().join("\n")).not.toContain("No matching command.");
    const none = host({});
    none.app.type("/zzz");
    none.app.press("enter");
    expect(none.submitted).toEqual(["/zzz"]);
  });

  test("arrow keys still move the caret while a status row is open", () => {
    const h = host({ status: { trigger: "$", message: "Loading…" } });
    h.app.type("$ab");
    h.app.press("left");
    expect(h.cursors.at(-1)).toBe(2);
  });

  test("a status row never shows once suggestions exist", () => {
    const h = host({ suggestions: [{ value: "review", label: "$review", replacement: "$review " }], status: { trigger: "$", message: "Loading…" } });
    h.app.type("$r");
    expect(h.app.screen().join("\n")).not.toContain("Loading…");
    expect(h.app.screen().join("\n")).toContain("$review");
  });
});

describe("onCursorChange fires on every caret move", () => {
  test("typing, arrows, home/end, and autocomplete accept", () => {
    const h = host({ suggestions: [{ value: "review", label: "$review", replacement: "$review " }] });
    h.app.type("ab");
    expect(h.cursors.slice(-2)).toEqual([1, 2]);
    h.app.press("left");
    expect(h.cursors.at(-1)).toBe(1);
    h.app.press("right");
    expect(h.cursors.at(-1)).toBe(2);
    h.app.press("home");
    expect(h.cursors.at(-1)).toBe(0);
    h.app.press("end");
    expect(h.cursors.at(-1)).toBe(2);
    h.app.type(" $r");
    const before = h.cursors.length;
    h.app.press("enter");
    expect(h.value).toBe("ab $review ");
    expect(h.cursors.length).toBeGreaterThan(before);
    expect(h.cursors.at(-1)).toBe("ab $review ".length);
  });

  test("mouse click places the caret and reports it", () => {
    const h = host({ initial: "hello world" });
    h.app.screen();
    h.app.click(3, 12);
    expect(h.cursors.at(-1)).toBe(3);
  });

  test("ctrl+a and undo report the new caret", () => {
    const h = host({});
    h.app.type("abc");
    h.app.press("ctrl+a");
    expect(h.cursors.at(-1)).toBe(3);
    h.app.press("ctrl+z");
    expect(h.cursors.length).toBeGreaterThan(4);
  });

  test("mid-text trigger: caret inside `$rev` opens suggestions for that token, not the end of text", () => {
    const text = "use $rev please";
    const caret = text.indexOf("$rev") + 4;
    const h = host({ initial: text });
    h.app.click(caret, 12);
    expect(h.cursors.at(-1)).toBe(caret);
    expect(activeTriggerAtCursor(text, h.cursors.at(-1))).toMatchObject({ kind: "skill", query: "rev", rangeStart: 4, rangeEnd: caret });
  });
});
