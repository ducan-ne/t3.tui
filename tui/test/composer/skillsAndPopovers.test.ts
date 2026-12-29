import { describe, expect, test } from "bun:test";
import { createTestApp, text } from "tui";
import { T3Composer, buildProviderAutocompleteSuggestions } from "../../src/composer/T3Composer.ts";
import {
  collectProviderSkillsAndCommands,
  searchProviderSkills,
  type TuiProviderSkill,
} from "../../src/state/providerSkills.ts";
import { clickComposer, createParityHarness, mountParityApp } from "../parity/harness.ts";
import { DEFAULT_SERVER_SETTINGS, type ServerConfig, type ServerProvider } from "../../src/t3-bridge/index.ts";

const reviewSkill: TuiProviderSkill = {
  name: "review",
  displayName: "Review Changes",
  description: "Review the current diff",
  provider: "claude",
  path: "/skills/review/SKILL.md",
  source: "server",
};

const testsSkill: TuiProviderSkill = {
  name: "write-tests",
  displayName: "Write Tests",
  description: "Add regression tests",
  provider: "codex",
  path: "/skills/write-tests/SKILL.md",
  source: "server",
};

function serverProjection() {
  const provider = {
    instanceId: "claude",
    enabled: true,
    installed: true,
    status: "ready",
    skills: [
      { name: "review", displayName: "Review Changes", description: "Review the current diff", path: "/skills/review/SKILL.md", enabled: true },
    ],
    slashCommands: [
      { name: "compact", description: "Compact this thread" },
    ],
    workspaceSnapshots: [],
  } as unknown as ServerProvider;
  return collectProviderSkillsAndCommands({
    serverConfig: { cwd: "/workspace/app", providers: [provider] } as unknown as ServerConfig,
    workspaceCwd: "/workspace/app",
    includeLocalFallback: false,
  });
}

function skillSuggestions(query = "") {
  return buildProviderAutocompleteSuggestions({
    trigger: { kind: "skill", query, rangeStart: 0, rangeEnd: query.length + 1 },
    skills: [reviewSkill, testsSkill],
    providerSlashCommands: [],
  });
}

function composerHost(suggestions: ReturnType<typeof skillSuggestions>, initial = "") {
  let value = initial;
  const accepted: string[] = [];
  const app = createTestApp({
    columns: 72,
    rows: 14,
    view(frame) {
      for (let y = 0; y < frame.rect.rows; y += 1) {
        text(frame, 0, y, "TRANSCRIPT BLEED THROUGH ".repeat(4), { dim: true });
      }
      T3Composer.Root(
        frame,
        {
          id: "composer",
          value,
          suggestions,
          onValueChange(next) { value = next; },
          onAutocompleteAccept(suggestion) { accepted.push(suggestion.value); },
        },
        (composer) => T3Composer.Field(composer, { x: 0, y: 12, columns: 70, rows: 2 }),
      );
    },
  });
  return { app, accepted, get value() { return value; } };
}

describe("provider skills projection and composer popovers", () => {
  test("collects user-invocable provider skills and provider slash commands from server config", () => {
    const projection = serverProjection();
    expect(projection.workspaceCwd).toBe("/workspace/app");
    expect(projection.skills.map((skill) => skill.name)).toEqual(["review"]);
    expect(projection.providerSlashCommands.map((command) => command.name)).toEqual(["compact"]);
  });

  test("provider skill search favors label/name matches over description matches", () => {
    const fuzzy = searchProviderSkills([
      { ...reviewSkill, name: "zz-review-helper", displayName: "Helper" },
      { ...reviewSkill, name: "alpha", displayName: "Review", description: "zz" },
    ], "rev");
    expect(fuzzy[0]?.displayName).toBe("Review");
  });

  test(":name inserts the local skill file's instructions, and offers only skills that have a file (web's colon expansion)", async () => {
    const skill = (name: string, path: string) => ({ name, path, enabled: true });
    const provider = {
      instanceId: "codex",
      enabled: true,
      installed: true,
      status: "ready",
      skills: [skill("review", "/skills/review/SKILL.md"), skill("remembered", "skill://remembered")],
      slashCommands: [],
      workspaceSnapshots: [],
    };
    const harness = createParityHarness({ composerDraft: "", serverConfig: { cwd: "/workspace/app", providers: [provider], settings: DEFAULT_SERVER_SETTINGS } as never });
    harness.setState((state) => ({ ...state, composerControls: { ...state.composerControls!, provider: "codex" } }));
    const reads: unknown[] = [];
    let instructions: string | null = "Check the diff carefully.";
    harness.actions.readSkillInstructions = async (input) => {
      reads.push(input);
      return instructions;
    };
    const app = mountParityApp(harness, { columns: 130, rows: 34 });
    clickComposer(app);
    app.type("Then :");
    expect(app.screen().join("\n")).toContain("review");
    expect(app.screen().join("\n")).not.toContain("remembered");
    app.press("enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads).toEqual([{ cwd: expect.any(String), path: "/skills/review/SKILL.md" }]);
    expect(harness.state.composerDraft).toBe("Then Check the diff carefully.\n");

    instructions = null;
    app.frame.redraw();
    app.settle();
    app.type(":rev");
    app.frame.redraw();
    app.settle();
    app.press("enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(harness.state.composerDraft).toBe("Then Check the diff carefully.\n:rev");
    app.dispose();
  });

  test("typing $ opens an opaque skills popover and ArrowDown+Enter inserts the selected skill", () => {
    const host = composerHost(skillSuggestions());
    host.app.type("$");
    const screen = host.app.screen().join("\n");
    // `$` lists bare skill names with their source badge (no `$` or `/skill:` prefix).
    expect(screen).toContain("Review Changes");
    expect(screen).toContain("Write Tests");
    expect(screen).toContain("Provider Skill");
    expect(screen).not.toContain("$Review Changes");
    expect(host.app.screen()[9]?.slice(1, 44)).not.toContain("TRANSCRIPT");
    expect(host.app.screen()[10]?.slice(1, 44)).not.toContain("TRANSCRIPT");
    host.app.press("down");
    host.app.press("enter");
    expect(host.value).toBe("$write-tests ");
    expect(host.accepted).toEqual(["write-tests"]);
  });

  test("skill suggestions filter live as the query narrows", () => {
    const all = buildProviderAutocompleteSuggestions({
      trigger: { kind: "skill", query: "tes", rangeStart: 0, rangeEnd: 4 },
      skills: [reviewSkill, testsSkill],
      providerSlashCommands: [],
    });
    expect(all.map((suggestion) => suggestion.value)).toEqual(["write-tests"]);
  });

  test("slash suggestions contain built-ins, provider commands, and skills when enabled", () => {
    const all = buildProviderAutocompleteSuggestions({
      trigger: { kind: "slash-command", query: "", rangeStart: 0, rangeEnd: 1 },
      skills: [reviewSkill],
      providerSlashCommands: [{ name: "compact", description: "Compact thread", provider: "claude" }],
      localSlashCommands: [{ value: "model", label: "/model", replacement: "/model ", description: "Choose model" }],
      showSkillsInSlashMenu: true,
    });
    expect(all.map((suggestion) => suggestion.label)).toEqual(["/model", "/side", "/btw", "/clear", "/compact", "/skill:review"]);
  });

  test("Escape dismisses the popover and leaves composer editing active", () => {
    const host = composerHost(skillSuggestions());
    host.app.type("$");
    host.app.press("escape");
    expect(host.app.screen().join("\n")).not.toContain("$Review Changes");
    host.app.type("abc");
    expect(host.value).toBe("$abc");
  });
});
