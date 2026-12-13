import { describe, expect, test } from "bun:test";
import { detectComposerTrigger } from "../../src/composer/index.ts";
import {
  buildComposerSubmissionPayload,
  buildUnifiedComposerSuggestions,
  createComposerSurface,
  deriveEffectiveComposerModelSelection,
  projectComposerState,
  projectPromptSuggestion,
} from "../../src/state/composerProjection.ts";
import { buildComposerContextChips, layoutComposerContextChips } from "../../src/ui/composerContext.ts";
import { createBaseState } from "../ui/testUtils.ts";

const env = "env" as never;
const serverConfig = {
  providers: [{
    instanceId: "claude", driver: "claude", displayName: "Claude", enabled: true, installed: true,
    models: [{ slug: "sonnet", name: "Sonnet", isLegacy: false, capabilities: null, aliases: [] }],
    skills: [{ name: "review", description: "Review code", enabled: true, userInvocable: true, scope: "user", path: "review" }],
    slashCommands: [{ name: "compact", description: "Compact context" }, { name: "usage", description: "Usage" }],
  }],
  settings: {},
} as never;

function shell(id: string, model = "sonnet", effort = "high"): any {
  return { id, threadId: id, environmentId: env, title: `Thread ${id}`, modelSelection: { instanceId: "claude", model, options: [{ id: "reasoningEffort", value: effort }] }, archivedAt: null, lineage: { parentThreadId: null }, latestRun: null, createdAt: 1, updatedAt: 2, lastActiveAt: 2, branch: null, worktreePath: null, status: "settled" };
}

describe("Wave 3B composer parity projection", () => {
  test("switching active thread syncs provider/model/effort from that thread shell", () => {
    const one = deriveEffectiveComposerModelSelection({ activeThreadId: "t1", rawThreadShells: [shell("t1", "sonnet", "high"), shell("t2", "opus", "low")], serverConfig, composerControls: { provider: "stale", model: "stale", effort: "low" } });
    expect([one.provider, one.model, one.effort, one.source]).toEqual(["claude", "sonnet", "high", "thread"]);
    const two = deriveEffectiveComposerModelSelection({ activeThreadId: "t2", rawThreadShells: [shell("t1", "sonnet", "high"), shell("t2", "opus", "low")], serverConfig, composerControls: { provider: "stale", model: "stale", effort: "high" } });
    expect([two.provider, two.model, two.effort]).toEqual(["claude", "opus", "low"]);
  });

  test("the no-selection fallback uses the filtered picker catalog, never a hidden raw provider", () => {
    const rawConfig = {
      providers: [
        { instanceId: "fx", driver: "fx", models: [{ slug: "fx-alpha", name: "fx Alpha" }] },
        { instanceId: "codex", driver: "codex", models: [{ slug: "gpt-5", name: "GPT-5" }] },
      ],
      settings: {},
    } as never;
    const visible = deriveEffectiveComposerModelSelection({
      serverConfig: rawConfig,
      fallbackProviderModels: [{ provider: "codex", model: "gpt-5", pickerReady: true }],
    });
    expect([visible.provider, visible.model]).toEqual(["codex", "gpt-5"]);
    const empty = deriveEffectiveComposerModelSelection({ serverConfig: rawConfig, fallbackProviderModels: [] });
    expect([empty.provider, empty.model]).toEqual(["", ""]);
  });

  test("unified @ combines workspace paths, threads, projects, environments, and models", () => {
    const suggestions = buildUnifiedComposerSuggestions({
      trigger: detectComposerTrigger("@so", 3), environmentId: env, activeThreadId: "t1",
      threadShells: [{ ...shell("t2"), title: "Socket repair", projectId: "p", sessionStatus: "settled", statusText: "", hasUnread: false, isPinned: false }] as never,
      projects: [{ id: "p", environmentId: env, title: "socket", workspaceRoot: "/work/socket", archivedAt: null, isScratch: false }] as never,
      environments: [{ environmentId: "remote" as never, label: "sonic", machine: "server" as const }],
      serverConfig,
      workspaceEntries: [{ path: "src/socket.ts", kind: "file" }],
      now: 1_700_000_000_000,
    });
    const types = new Set(suggestions.map((item) => item.type));
    expect(types.has("path")).toBe(true);
    expect(types.has("model")).toBe(true);
    expect(suggestions.some((item) => item.type === "thread" || item.type === "project" || item.type === "environment")).toBe(true);
  });

  test("@ model mentions come from the picker-visible catalog, so disabled providers do not leak in", () => {
    const rawConfig = {
      providers: [
        { instanceId: "fx", driver: "fx", displayName: "fx", models: [{ slug: "fx-alpha", name: "fx Alpha" }] },
        { instanceId: "codex", driver: "codex", displayName: "Codex", models: [{ slug: "gpt-5", name: "GPT-5" }] },
      ],
    } as never;
    const input = {
      serverConfig: rawConfig,
      providerModelOptions: [{ provider: "codex", model: "gpt-5", pickerReady: true }],
    } as const;
    const codexSuggestions = buildUnifiedComposerSuggestions({ trigger: detectComposerTrigger("@gpt", 4), ...input });
    expect(codexSuggestions.some((item) => item.type === "model" && item.value === "gpt-5")).toBe(true);
    const fxSuggestions = buildUnifiedComposerSuggestions({ trigger: detectComposerTrigger("@fx", 3), ...input });
    expect(fxSuggestions.some((item) => item.type === "model" && item.value === "fx-alpha")).toBe(false);
  });

  test("slash and skill triggers surface provider commands and honor showSkillsInSlashMenu", () => {
    const slash = buildUnifiedComposerSuggestions({ trigger: detectComposerTrigger("/", 1), selectedProvider: "claude", serverConfig, showSkillsInSlashMenu: true });
    expect(slash.some((item) => item.type === "provider-slash-command" && item.value === "compact")).toBe(true);
    expect(slash.some((item) => item.type === "skill" && item.value === "review")).toBe(true);
    const hidden = buildUnifiedComposerSuggestions({ trigger: detectComposerTrigger("/", 1), selectedProvider: "claude", serverConfig, showSkillsInSlashMenu: false });
    expect(hidden.some((item) => item.type === "skill")).toBe(false);
    const skill = buildUnifiedComposerSuggestions({ trigger: detectComposerTrigger("$rev", 4), selectedProvider: "claude", serverConfig });
    expect(skill.map((item) => item.replacement)).toContain("$review ");
  });

  test("numeric PR completion ranks a linked PR first", () => {
    const entries = [{ projectId: "p", repository: "o/r", number: 123, title: "Search hit", url: "u", host: "github.com", state: "open", isDraft: false, updatedAt: 1 }] as never[];
    const links = [{ repository: "o/r", number: 123, url: "u", host: "github.com", snapshot: { title: "Linked PR", headBranch: "b" } }] as never[];
    const ranked = buildUnifiedComposerSuggestions({ trigger: detectComposerTrigger("#123", 4), pullRequestEntries: entries, threadPullRequests: links, pullRequestProjectId: "p", pullRequestRepository: "o/r" });
    expect(ranked[0]?.value).toBe("123");
    expect(ranked[0]?.label).toContain("123");
  });

  test("prompt suggestion is visible only for an empty draft and Tab accepts it in the surface", () => {
    expect(projectPromptSuggestion({ suggestion: "try this", draft: "" })?.visible).toBe(true);
    expect(projectPromptSuggestion({ suggestion: "try this", draft: "typed" })).not.toBeNull();
    expect(projectPromptSuggestion({ suggestion: "try this", draft: "typed" })?.visible).toBe(false);
    let draft = "";
    const surface = createComposerSurface({ state: () => ({ ...createBaseState(), composerDraft: draft, promptSuggestion: "try this" }), actions: { updateComposerDraft: (next) => { draft = next; } } });
    expect(surface.acceptPromptSuggestion()).toBe(true);
    expect(draft).toBe("try this");
  });

  test("context chips render compactly, can be removed by identity, and survive submit payload", () => {
    const record = { version: 1, kind: "mention", contextId: "m1", label: "src/a.ts", path: "src/a.ts" } as never;
    const attachment = { type: "file", id: "f1", name: "notes.txt", mimeType: "text/plain", sizeBytes: 4 } as never;
    const chips = buildComposerContextChips({ pendingContextReferences: [record], attachments: [attachment] });
    expect(chips).toHaveLength(2);
    expect(layoutComposerContextChips(chips, 80).map((chip) => chip.text).join(" ")).toContain("×");
    const payload = buildComposerSubmissionPayload({ text: "look [src/a.ts](t3-context://v1/mention/m1)", pendingContextReferences: [record], attachments: [attachment] });
    expect(payload.attachments).toEqual([attachment]);
    expect(payload.context.records).toEqual([record]);
    expect(payload.providerText).toContain("<t3_context ");
  });

  test("projectComposerState exposes one coherent projection", () => {
    const state = { ...createBaseState(), composerDraft: "@src", activeThreadId: "t1", rawThreadShells: [shell("t1")], rawServerConfig: serverConfig, workspaceEntries: [{ path: "src/a.ts" }] } as never;
    const projection = projectComposerState(state);
    expect(projection.modelSelection.provider).toBe("claude");
    expect(projection.suggestions.length).toBeGreaterThan(0);
    expect(projection.contextChips).toEqual([]);
  });
});
