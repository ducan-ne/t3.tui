/** The Keybindings page's drafts, payloads and write fan-out, against the web behavior in KeybindingsSettings.tsx and its browser test. */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";

import { AuthOrchestrationOperateScope, AuthSettingsWriteScope, T3Shared, type EnvironmentId, type KeybindingWhenNode } from "../../src/t3-bridge/index.ts";
import * as kb from "../../src/state/keybindingsSettings.ts";
import { whenAstToExpression } from "../../src/platform/keybindings.ts";

const { compileResolvedKeybindingsConfig, mergeWithDefaultKeybindings } = T3Shared.Keybindings;
const PLATFORM = "Linux x86_64";

const rowsFor = (rules: Array<{ command: string; key: string; when?: string }> = []) =>
  kb.buildKeybindingRows(mergeWithDefaultKeybindings(compileResolvedKeybindingsConfig(rules as never)), PLATFORM);
const rowOf = (rows: readonly kb.KeybindingRow[], command: string, when?: string) => {
  const row = rows.find((candidate) => candidate.command === command && (when === undefined || candidate.when === when));
  if (row === undefined) throw new Error(`no row for ${command}`);
  return row;
};
const parse = (expression: string): KeybindingWhenNode => {
  const result = kb.parseWhenExpressionDraft(expression);
  if (!result.ok || result.value === undefined) throw new Error(`bad expression ${expression}`);
  return result.value;
};

describe("row payloads (web KeybindingRowMenu, resetKeybinding, unassignKeybinding)", () => {
  test("Unassign upserts when false over the default (web browser test: sidebar.toggle)", () => {
    const row = rowOf(rowsFor(), "sidebar.toggle");
    expect(kb.keybindingRowMenu(row)).toEqual({ reset: false, unassign: true, remove: false });
    expect(kb.normalizeUpsertInput(kb.unassignInput(row)!)).toEqual({
      command: "sidebar.toggle",
      key: "mod+b",
      when: "false",
      replace: { command: "sidebar.toggle", key: "mod+b" },
    });
  });

  test("Reset re-upserts the default key and when over the custom rule, never a removal", () => {
    const rows = rowsFor([{ command: "commandPalette.toggle", key: "ctrl+alt+j", when: "terminalFocus" }]);
    const row = rowOf(rows, "commandPalette.toggle");
    expect(row.source).toBe("Custom");
    expect(kb.keybindingRowMenu(row)).toEqual({ reset: true, unassign: false, remove: true });
    expect(kb.resetInput(row)).toEqual({
      command: "commandPalette.toggle",
      key: "mod+k",
      when: "!terminalFocus",
      replace: { command: "commandPalette.toggle", key: "ctrl+alt+j", when: "terminalFocus" },
    });
  });

  test("a custom rule with no default offers Remove and the target removeKeybinding sends", () => {
    const rows = rowsFor([{ command: "script.build.run", key: "mod+shift+u" }, { command: "thread.popout", key: "mod+." }]);
    const row = rowOf(rows, "thread.popout");
    expect(row.defaultKey).toBeNull();
    expect(kb.keybindingRowMenu(row)).toEqual({ reset: false, unassign: false, remove: true });
    expect(kb.rowKeybindingTarget(row)).toEqual({ command: "thread.popout", key: "mod+." });
    expect(kb.resetInput(row)).toBeNull();
    expect(kb.keybindingRowMenu(rowOf(rows, "script.build.run")).unassign).toBe(false);
    expect(kb.rowKeybindingTarget(rowOf(rowsFor([{ command: "chat.new", key: "mod+9", when: "!terminalFocus" }]), "chat.new", "!terminalFocus"))).toEqual({
      command: "chat.new",
      key: "mod+9",
      when: "!terminalFocus",
    });
  });

  test("an unassigned row offers neither Remove nor Unassign", () => {
    const row = rowOf(rowsFor([{ command: "composer.sendBackground", key: "mod+alt+enter", when: "false" }]), "composer.sendBackground", "false");
    expect(row.isUnassigned).toBe(true);
    expect(kb.keybindingRowMenu(row)).toEqual({ reset: row.source === "Custom" && row.defaultKey !== null, unassign: false, remove: false });
  });
});

describe("a command with no shortcut (web buildKeybindingRows)", () => {
  test("is listed unassigned, offers no row action, and saves without a replace target", () => {
    const row = rowOf(rowsFor(), "thread.popout");
    expect([row.key, row.when, row.isUnassigned, row.binding]).toEqual(["", "", true, null]);
    expect(kb.keybindingRowMenu(row)).toEqual({ reset: false, unassign: false, remove: false });
    expect(kb.unassignInput(row)).toBeNull();
    const draft = kb.setDraftKey(row, kb.createKeybindingRowDraft(row), "mod+alt+p");
    expect(kb.rowSaveInput(row, draft)).toEqual({ command: "thread.popout", key: "mod+alt+p" });
    expect(kb.filterKeybindingRows(rowsFor(), "unassigned", PLATFORM).map((candidate) => candidate.command)).toContain("thread.popout");
  });
});

describe("row draft (web useKeybindingRowEditor)", () => {
  test("a chord press or typed text dirties the row, and the save replaces the row with the trimmed key", () => {
    const row = rowOf(rowsFor(), "commandPalette.toggle");
    const draft = kb.createKeybindingRowDraft(row);
    expect(kb.isKeybindingDraftDirty(row, draft)).toBe(false);
    const typed = kb.setDraftKey(row, draft, " mod+shift+k ");
    expect(kb.isKeybindingDraftDirty(row, typed)).toBe(true);
    expect(kb.canSaveKeybindingDraft(typed)).toBe(true);
    expect(kb.normalizeUpsertInput(kb.rowSaveInput(row, typed))).toEqual({
      command: "commandPalette.toggle",
      key: "mod+shift+k",
      when: "!terminalFocus",
      replace: { command: "commandPalette.toggle", key: "mod+k", when: "!terminalFocus" },
    });
    expect(kb.canSaveKeybindingDraft(kb.setDraftKey(row, draft, "   "))).toBe(false);
  });

  test("an edited when clause is saved, and clearing it sends no when", () => {
    const row = rowOf(rowsFor(), "commandPalette.toggle");
    const edited = { ...kb.createKeybindingRowDraft(row), whenDraft: parse("terminalFocus && !isMac") };
    expect(kb.rowSaveInput(row, edited).when).toBe("terminalFocus && !isMac");
    const cleared = { ...edited, whenDraft: undefined };
    expect("when" in kb.rowSaveInput(row, cleared)).toBe(false);
  });

  test("giving an unassigned row a shortcut restores its default when; Escape restores the unassigned state (web browser test)", () => {
    const row = rowOf(rowsFor([{ command: "composer.sendBackground", key: "mod+alt+enter", when: "false" }]), "composer.sendBackground", "false");
    const draft = kb.createKeybindingRowDraft(row);
    const assigned = kb.setDraftKey(row, { ...draft, isRecording: true }, "ctrl+alt+j", { isRecording: false });
    expect(whenAstToExpression(assigned.whenDraft)).toBe("composerFocus && draftThreadRoute");
    expect(kb.normalizeUpsertInput(kb.rowSaveInput(row, assigned))).toEqual({
      command: "composer.sendBackground",
      key: "ctrl+alt+j",
      when: "composerFocus && draftThreadRoute",
      replace: { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
    });
    const cancelled = kb.cancelDraftRecording(row, assigned);
    expect(cancelled.keyDraft).toBe("mod+alt+enter");
    expect(whenAstToExpression(cancelled.whenDraft)).toBe("false");
    expect(kb.isKeybindingDraftDirty(row, cancelled)).toBe(false);
  });
});

describe("new binding (web useNewKeybindingDraft)", () => {
  test("saves with the command, the trimmed key, an optional when and no replace", () => {
    const draft = { ...kb.EMPTY_KEYBINDING_DRAFT, keyDraft: "  mod+shift+r  ", whenDraft: parse("terminalFocus") };
    expect(kb.canSaveKeybindingDraft(draft, null, true)).toBe(false);
    expect(kb.canSaveKeybindingDraft(draft, "thread.stop", true)).toBe(true);
    expect(kb.normalizeUpsertInput(kb.newBindingSaveInput("thread.stop", draft))).toEqual({ command: "thread.stop", key: "mod+shift+r", when: "terminalFocus" });
    expect(kb.normalizeUpsertInput(kb.newBindingSaveInput("thread.stop", { ...draft, whenDraft: undefined }))).toEqual({ command: "thread.stop", key: "mod+shift+r" });
    expect(kb.canSaveKeybindingDraft({ ...draft, keyDraft: " " }, "thread.stop", true)).toBe(false);
  });

  test("the command picker lists a command's current chords with their when (web NewKeybindingCommandSelect)", () => {
    const hints = kb.commandShortcutHints(rowsFor(), (row) => row.key);
    expect(hints.get("commandPalette.toggle")).toEqual([{ label: "mod+k", when: "!terminalFocus" }]);
    expect(hints.has("composer.cycleHost")).toBe(false);
  });
});

describe("when tree (web WhenExpressionNodeEditor / WhenExpressionBuilder)", () => {
  const expr = (node: KeybindingWhenNode | undefined) => whenAstToExpression(node);

  /** What a draft holding `node` would save: a condition with no variable picked is left out. */
  const saved = (node: KeybindingWhenNode | undefined) => kb.draftWhenExpression({ whenDraft: node });

  test("adds an unset condition and a default group at the root, anding with what is there", () => {
    const added = kb.addRootCondition(undefined);
    expect(kb.whenConditionParts(added)).toEqual({ identifier: "", negated: false });
    expect(saved(added)).toBe("");
    expect(kb.whenConditionParts(kb.flattenWhenChildren(kb.addRootCondition(parse("composerFocus")), "and")[1]!)?.identifier).toBe("");
    expect(saved(kb.addRootCondition(parse("composerFocus")))).toBe("composerFocus");
    expect(expr(kb.addRootGroup(undefined))).toBe(`${kb.DEFAULT_WHEN_VARIABLE} || !${kb.DEFAULT_WHEN_VARIABLE}`);
    expect(expr(kb.addRootGroup(parse("composerFocus")))).toBe(`composerFocus && (${kb.DEFAULT_WHEN_VARIABLE} || !${kb.DEFAULT_WHEN_VARIABLE})`);
  });

  test("adds a condition and a nested group of the other operator inside a group", () => {
    const group = parse("a && b");
    expect(kb.flattenWhenChildren(kb.addWhenCondition(group)!, "and").map((child) => kb.whenConditionParts(child)?.identifier)).toEqual(["a", "b", ""]);
    expect(saved(kb.addWhenCondition(group))).toBe("a && b");
    expect(expr(kb.addWhenGroup(group))).toBe(`(a && b) && (${kb.DEFAULT_WHEN_VARIABLE} || !${kb.DEFAULT_WHEN_VARIABLE})`);
    expect(expr(kb.addWhenGroup(parse("a || b")))).toBe(`(a || b) || (${kb.DEFAULT_WHEN_VARIABLE} && !${kb.DEFAULT_WHEN_VARIABLE})`);
  });

  test("switches a group's operator, rebuilding its children; the same operator changes nothing", () => {
    expect(expr(kb.setWhenGroupOperator(parse("a && b && c"), "or"))).toBe("(a || b) || c");
    expect(kb.setWhenGroupOperator(parse("a && b"), "and")).toBeUndefined();
  });

  test("negates a condition and a group, and renames a condition keeping its negation", () => {
    const condition = parse("terminalFocus");
    expect(expr(kb.setConditionNegated(condition, true))).toBe("!terminalFocus");
    expect(expr(kb.setConditionNegated(parse("!terminalFocus"), false))).toBe("terminalFocus");
    expect(expr(kb.setConditionIdentifier(parse("!terminalFocus"), "composerFocus"))).toBe("!composerFocus");
    expect(expr(kb.setConditionNegated(parse("a && b"), true))).toBe("!(a && b)");
  });

  test("removes a child; the last child's removal falls back to the default condition", () => {
    const group = parse("a && b && c");
    const children = kb.flattenWhenChildren(group, "and");
    expect(expr(kb.removeWhenChild(group, children[1]!))).toBe("a && c");
    const pair = parse("a && b");
    const [first, second] = kb.flattenWhenChildren(pair, "and");
    const rest = kb.removeWhenChild(pair, first!);
    expect(expr(rest)).toBe("b");
    expect(expr(kb.removeWhenChild(rest, second!))).toBe(kb.DEFAULT_WHEN_VARIABLE);
    expect(expr(kb.removeWhenChild(parse("a || b"), parse("zzz")))).toBe("a || b");
    expect(expr(kb.removeWhenChild({ type: "and", left: { type: "identifier", name: "x" }, right: { type: "identifier", name: "x" } }, { type: "identifier", name: "q" }))).toBe("x && x");
  });

  test("updates a child by identity", () => {
    const group = parse("a && b");
    const [, second] = kb.flattenWhenChildren(group, "and");
    expect(expr(kb.updateWhenChild(group, second!, kb.setConditionIdentifier(second!, "c")))).toBe("a && c");
  });
});

describe("writes (web KeybindingsSettings panel: saveKeybinding, removeKeybinding, openKeybindingsFile)", () => {
  function setup(options: { readonly writable?: Record<string, boolean>; readonly operate?: boolean; readonly failing?: string; readonly path?: string | null; readonly projectScoped?: boolean } = {}) {
    const calls: unknown[] = [];
    const notices: unknown[] = [];
    const saving: unknown[] = [];
    const environments = ["env-a", "env-b"] as EnvironmentId[];
    const result = (environmentId: string) =>
      environmentId === options.failing
        ? { _tag: "Failure" as const, cause: Cause.fail(new Error("rpc failed")) }
        : { _tag: "Success" as const, value: [] };
    const settings = kb.createKeybindingsSettings({
      scope: () => ({
        connectedEnvironmentIds: environments,
        primaryEnvironmentId: environments[0]!,
        keybindingsConfigPath: options.path === undefined ? "/srv/keybindings.json" : options.path,
        availableEditors: ["vscode", "zed"] as never,
        projectScoped: options.projectScoped ?? false,
      }),
      hasScope: (environmentId, scope) =>
        scope === AuthSettingsWriteScope ? options.writable?.[environmentId] ?? true : scope === AuthOrchestrationOperateScope ? options.operate ?? true : false,
      upsert: async (request) => {
        calls.push(["upsert", request]);
        return result(request.environmentId);
      },
      remove: async (request) => {
        calls.push(["remove", request]);
        return result(request.environmentId);
      },
      openInEditor: async (request) => {
        calls.push(["open", request]);
        return result(request.environmentId);
      },
      notify: (notice) => notices.push(notice),
      setSaving: (command) => saving.push(command),
    });
    return { settings, calls, notices, saving };
  }

  const upsertInput = { command: "chat.new" as const, key: "  mod+9 ", when: " !terminalFocus ", replace: { command: "chat.new" as const, key: "mod+n", when: "!terminalFocus" } };

  test("a save goes to every connected environment with the trimmed payload and reports success", async () => {
    const { settings, calls, saving } = setup();
    expect(await settings.save(upsertInput)).toBe(true);
    const input = { command: "chat.new", key: "mod+9", when: "!terminalFocus", replace: { command: "chat.new", key: "mod+n", when: "!terminalFocus" } };
    expect(calls).toEqual([
      ["upsert", { environmentId: "env-a", input }],
      ["upsert", { environmentId: "env-b", input }],
    ]);
    expect(saving).toEqual(["chat.new", null]);
  });

  test("a failure on one environment is the notice 'Unable to save keybinding'", async () => {
    const { settings, notices } = setup({ failing: "env-b" });
    expect(await settings.save(upsertInput)).toBe(false);
    expect(notices.at(-1)).toEqual({ level: "error", title: "Unable to save keybinding", description: "rpc failed" });
  });

  test("an interrupted write reports nothing", async () => {
    const { settings, notices } = kbWithResult(createInterrupted());
    expect(await settings.save(upsertInput)).toBe(false);
    expect(notices.filter((notice) => notice !== null)).toEqual([]);
  });

  test("a project or checkout scope cannot write, since keybindings belong to the environment", async () => {
    const { settings, calls } = setup({ projectScoped: true });
    expect(settings.canWrite()).toBe(false);
    expect(await settings.save(upsertInput)).toBe(false);
    expect(calls).toEqual([]);
  });

  test("without settings:write on every environment nothing is sent", async () => {
    const { settings, calls, notices } = setup({ writable: { "env-b": false } });
    expect(settings.canWrite()).toBe(false);
    expect(await settings.save(upsertInput)).toBe(false);
    await settings.remove(rowOf(rowsFor([{ command: "thread.stop", key: "mod+." }]), "thread.stop"));
    expect(calls).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("a remove sends the row's key, command and when to every environment, and a failure is 'Unable to remove keybinding'", async () => {
    const row = rowOf(rowsFor([{ command: "chat.new", key: "mod+9", when: "!terminalFocus" }]), "chat.new", "!terminalFocus");
    const ok = setup();
    await ok.settings.remove(row);
    const input = { command: "chat.new", key: "mod+9", when: "!terminalFocus" };
    expect(ok.calls).toEqual([
      ["remove", { environmentId: "env-a", input }],
      ["remove", { environmentId: "env-b", input }],
    ]);
    const failing = setup({ failing: "env-a" });
    await failing.settings.remove(row);
    expect(failing.notices.at(-1)).toEqual({ level: "error", title: "Unable to remove keybinding", description: "rpc failed" });
  });

  test("Open keybindings file runs the editor command on the primary environment with the config path", async () => {
    const { settings, calls } = setup();
    await settings.openFile();
    expect(calls).toEqual([["open", { environmentId: "env-a", input: { cwd: "/srv/keybindings.json", editor: kb.preferredEditor(["vscode", "zed"] as never) } }]]);
  });

  test("Open keybindings file needs orchestration:operate and a config path, and a failure is 'Unable to open keybindings file'", async () => {
    const denied = setup({ operate: false });
    await denied.settings.openFile();
    const noPath = setup({ path: null });
    await noPath.settings.openFile();
    expect([...denied.calls, ...noPath.calls]).toEqual([]);
    const failing = setup({ failing: "env-a" });
    await failing.settings.openFile();
    expect(failing.notices.at(-1)).toEqual({ level: "error", title: "Unable to open keybindings file", description: "rpc failed" });
  });
});

function createInterrupted() {
  return { _tag: "Failure" as const, cause: Cause.interrupt(), interrupted: true };
}

function kbWithResult(result: ReturnType<typeof createInterrupted>) {
  const notices: unknown[] = [];
  const settings = kb.createKeybindingsSettings({
    scope: () => ({ connectedEnvironmentIds: ["env-a"] as EnvironmentId[], primaryEnvironmentId: null, keybindingsConfigPath: null, availableEditors: [], projectScoped: false }),
    hasScope: () => true,
    upsert: async () => result,
    remove: async () => result,
    openInEditor: async () => result,
    notify: (notice) => notices.push(notice),
    setSaving: () => undefined,
  });
  return { settings, notices };
}
