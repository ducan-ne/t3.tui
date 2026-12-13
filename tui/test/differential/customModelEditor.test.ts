/** The custom model editor's logic, run through the TUI port and web's customModelEditor.logic.ts on the same input. */
import { describe, expect, test } from "bun:test";

import * as tui from "../../src/state/customModelEditor.ts";
import type { CustomModelDefinition } from "../../src/state/customModelSaves.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<typeof tui>("components/settings/customModelEditor.logic.ts");

/** Editor keys are generated counters; only their presence and uniqueness matter. */
function normalize(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (name, entry) => (name === "key" ? "<key>" : entry)));
}
function keysOf(value: unknown): string[] {
  const keys: string[] = [];
  JSON.stringify(value, (name, entry) => {
    if (name === "key") keys.push(entry as string);
    return entry;
  });
  return keys;
}

const choice = (id: string, label = id, isDefault = false, key = `c-${id}`): tui.EditorChoice => ({ key, id, label, isDefault });
const select = (id: string, choices: tui.EditorChoice[], label = id, extra: Partial<tui.EditorDescriptor> = {}): tui.EditorDescriptor => ({
  key: `d-${id}`,
  type: "select",
  id,
  label,
  choices,
  ...extra,
});
const toggle = (id: string, label = id, extra: Partial<tui.EditorDescriptor> = {}): tui.EditorDescriptor => ({
  key: `d-${id}`,
  type: "boolean",
  id,
  label,
  choices: [],
  ...extra,
});
const draft = (descriptors: tui.EditorDescriptor[], name = "", slug = "my-model"): tui.CustomModelDraft => ({ slug, name, descriptors });

const DRIVERS = ["codex", "claudeAgent", "cursor", "pi", "opencode", "antigravity", "acpRegistry", "someFutureDriver"];

describe("the driver option presets", () => {
  test("every driver has the same presets", () => {
    expect(Object.keys(tui.DESCRIPTOR_PRESETS_BY_KIND).sort()).toEqual(Object.keys(web.DESCRIPTOR_PRESETS_BY_KIND).sort());
    for (const driver of DRIVERS) {
      const ported = (tui.DESCRIPTOR_PRESETS_BY_KIND[driver] ?? []).map(tui.resolveDescriptorPreset);
      const upstream = (web.DESCRIPTOR_PRESETS_BY_KIND[driver] ?? []).map((preset) => web.resolveDescriptorPreset(preset));
      expect(ported).toEqual(upstream);
    }
  });

  test("a preset becomes a descriptor with its choices and default", () => {
    for (const driver of DRIVERS) {
      for (const preset of web.DESCRIPTOR_PRESETS_BY_KIND[driver] ?? []) {
        const resolved = web.resolveDescriptorPreset(preset);
        expect(normalize(tui.descriptorFromPreset(resolved))).toEqual(normalize(web.descriptorFromPreset(resolved)));
        for (const entry of resolved.choices ?? []) {
          expect(normalize(tui.choiceFromPreset(entry))).toEqual(normalize(web.choiceFromPreset(entry)));
        }
      }
    }
  });

  test("a preset without choices has an empty list, a boolean preset has no default", () => {
    const boolean: tui.DescriptorPreset = { id: "fastMode", label: "Fast Mode", type: "boolean" };
    expect(normalize(tui.descriptorFromPreset(boolean))).toEqual(normalize(web.descriptorFromPreset(boolean)));
    expect(tui.choiceFromPreset({ id: "a", label: "A" }).isDefault).toBe(false);
  });
});

describe("new editor rows", () => {
  test("empty descriptors and choices", () => {
    expect(normalize(tui.emptyEditorDescriptor())).toEqual(normalize(web.emptyEditorDescriptor()));
    expect(normalize(tui.emptyEditorChoice())).toEqual(normalize(web.emptyEditorChoice()));
  });

  test("every row gets its own key", () => {
    for (const impl of [tui, web]) {
      const preset = impl.resolveDescriptorPreset(impl.DESCRIPTOR_PRESETS_BY_KIND.codex![0]!);
      const rows = [impl.emptyEditorDescriptor(), impl.emptyEditorDescriptor(), impl.descriptorFromPreset(preset), impl.emptyEditorChoice()];
      const keys = keysOf(rows);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("draftFromDefinition", () => {
  const definitions: [string, CustomModelDefinition][] = [
    ["no capabilities, name equal to the slug", { slug: "m", name: "m", capabilities: null }],
    ["a display name", { slug: "m", name: "Model M", capabilities: null }],
    ["empty descriptors", { slug: "m", name: "m", capabilities: { optionDescriptors: [] } }],
    [
      "a select whose currentValue picks the default",
      {
        slug: "m",
        name: "M",
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Effort",
              type: "select",
              description: "How hard",
              options: [
                { id: "low", label: "Low", isDefault: true },
                { id: "high", label: "High", description: "Slow" },
              ],
              currentValue: "high",
            },
          ],
        },
      },
    ],
    [
      "a select whose isDefault picks the default",
      {
        slug: "m",
        name: "m",
        capabilities: {
          optionDescriptors: [
            { id: "effort", label: "Effort", type: "select", options: [{ id: "a", label: "A" }, { id: "b", label: "B", isDefault: true }] },
          ],
        },
      },
    ],
    [
      "a select without a default",
      {
        slug: "m",
        name: "m",
        capabilities: { optionDescriptors: [{ id: "effort", label: "Effort", type: "select", options: [{ id: "a", label: "A" }] }] },
      },
    ],
    [
      "prompt-injected choices are dropped",
      {
        slug: "m",
        name: "m",
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Effort",
              type: "select",
              options: [{ id: "a", label: "A" }, { id: "ultra", label: "Ultra", isDefault: true }],
              promptInjectedValues: ["ultra"],
              currentValue: "ultra",
            },
          ],
        },
      },
    ],
    [
      "booleans with and without a value",
      {
        slug: "m",
        name: "m",
        capabilities: {
          optionDescriptors: [
            { id: "fastMode", label: "Fast Mode", type: "boolean", currentValue: true, description: "Quick" },
            { id: "thinking", label: "Thinking", type: "boolean", currentValue: false },
            { id: "other", label: "Other", type: "boolean" },
          ],
        },
      },
    ],
  ];
  for (const [name, definition] of definitions) {
    test(name, () => {
      expect(normalize(tui.draftFromDefinition(definition))).toEqual(normalize(web.draftFromDefinition(definition)));
    });
  }
});

describe("descriptorsFromCapabilities", () => {
  const capabilities = {
    optionDescriptors: [
      { id: "effort", label: "Effort", type: "select", options: [{ id: "low", label: "Low", isDefault: true }] },
      { id: "contextWindow", label: "Context", type: "select", options: [{ id: "200k", label: "200k", isDefault: true }] },
      { id: "fastMode", label: "Fast Mode", type: "boolean", currentValue: true },
    ],
  } as never;
  const driverKinds = [null, "claudeAgent", "codex", "cursor"] as never[];
  for (const kind of driverKinds) {
    test(`a ${kind ?? "missing"} driver`, () => {
      expect(normalize(tui.descriptorsFromCapabilities(capabilities, kind))).toEqual(
        normalize(web.descriptorsFromCapabilities(capabilities, kind)),
      );
    });
  }
  test("claudeAgent drops the context window", () => {
    expect(tui.descriptorsFromCapabilities(capabilities, "claudeAgent" as never).map((entry) => entry.id)).toEqual(["effort", "fastMode"]);
  });
  test("missing capabilities", () => {
    for (const empty of [null, undefined, { optionDescriptors: [] }] as never[]) {
      expect(tui.descriptorsFromCapabilities(empty, null)).toEqual(web.descriptorsFromCapabilities(empty, null));
    }
  });
});

describe("validateDraft", () => {
  const cases: [string, tui.CustomModelDraft][] = [
    ["no options", draft([])],
    ["a valid select and toggle", draft([select("effort", [choice("low"), choice("high")]), toggle("fastMode")])],
    ["an option without an id", draft([select("", [choice("a")], "Label")])],
    ["an option id of spaces", draft([select("   ", [choice("a")], "Label")])],
    ["the second option without an id", draft([toggle("fast"), toggle("", "Thinking")])],
    ["a repeated option id", draft([toggle("fast"), toggle("thinking"), toggle("fast", "Again")])],
    ["a repeated option id after trimming", draft([toggle("fast"), toggle(" fast ", "Again")])],
    ["an option without a label", draft([toggle("fast", "")])],
    ["an option with a blank label", draft([toggle("fast", "  ")])],
    ["a select without choices", draft([select("effort", [])])],
    ["a toggle ignores choices", draft([toggle("fast", "Fast", { choices: [choice("")] })])],
    ["a choice without a value", draft([select("effort", [choice("low"), choice("  ", "x")])])],
    ["a repeated choice", draft([select("effort", [choice("low", "a", false, "k1"), choice("low", "b", false, "k2")])])],
    ["a repeated choice after trimming", draft([select("effort", [choice("low", "a", false, "k1"), choice(" low", "b", false, "k2")])])],
    ["the id error comes before the label error", draft([toggle("", "")])],
    ["the label error comes before the choices error", draft([select("effort", [], "")])],
    ["the first failing option wins", draft([toggle("a"), select("b", []), toggle("", "x")])],
  ];
  for (const [name, input] of cases) {
    test(name, () => {
      const ported = tui.validateDraft(input);
      expect(ported).toBe(web.validateDraft(input));
    });
  }

  test("the messages read as plain English", () => {
    expect(tui.validateDraft(draft([toggle("", "x")]))).toBe("Option 1 needs an id.");
    expect(tui.validateDraft(draft([toggle("a"), toggle("a")]))).toBe('Option 2: id "a" is used twice.');
    expect(tui.validateDraft(draft([toggle("a", "")]))).toBe("Option 1 needs a label.");
    expect(tui.validateDraft(draft([select("a", [])]))).toBe("Option 1 needs at least one choice.");
    expect(tui.validateDraft(draft([select("a", [choice("")])]))).toBe("Option 1 has a choice without a value.");
    expect(tui.validateDraft(draft([select("a", [choice("x", "x", false, "1"), choice("x", "x", false, "2")])]))).toBe(
      'Option 1: choice "x" is used twice.',
    );
  });
});

describe("definitionFromDraft", () => {
  const cases: [string, tui.CustomModelDraft][] = [
    ["no name and no options", draft([])],
    ["a name with spaces", draft([], " My Model ")],
    ["a name of spaces falls back to the slug", draft([], "   ")],
    ["a select with a default choice", draft([select("effort", [choice("low"), choice("high", "High", true)], "Reasoning")])],
    ["a select without a default", draft([select("effort", [choice("low"), choice("high")])])],
    ["a blank choice label falls back to its value", draft([select("effort", [choice(" low ", "  ", true)], " Effort ")])],
    ["trimmed ids and labels", draft([select(" effort ", [choice(" low ", " Low ")], " Reasoning "), toggle(" fast ", " Fast ")])],
    ["the first of several defaults wins", draft([select("effort", [choice("a", "A", true), choice("b", "B", true)])])],
    ["a toggle", draft([toggle("fastMode", "Fast Mode")])],
    ["a toggle with a value and description", draft([toggle("fastMode", "Fast Mode", { currentBooleanValue: false, description: "Quick" })])],
    ["a toggle with an undefined value", draft([toggle("fastMode", "Fast Mode", { currentBooleanValue: undefined, description: undefined })])],
    [
      "descriptions on a select and its choices",
      draft([select("effort", [{ ...choice("low", "Low", true), description: "Cheap" }], "Effort", { description: "How hard" })]),
    ],
    ["mixed options keep their order", draft([toggle("b", "B"), select("a", [choice("x")], "A"), toggle("c", "C")], "Mixed")],
  ];
  for (const [name, input] of cases) {
    test(name, () => {
      expect(tui.definitionFromDraft(input)).toEqual(web.definitionFromDraft(input));
    });
  }

  test("an exact definition for a select with a default", () => {
    expect(tui.definitionFromDraft(draft([select("effort", [choice("low", ""), choice("high", "High", true)], "Reasoning")], " My Model "))).toEqual({
      slug: "my-model",
      name: "My Model",
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: [{ id: "low", label: "low" }, { id: "high", label: "High", isDefault: true }],
            currentValue: "high",
          },
        ],
      },
    });
  });

  test("a definition reopens as the draft it came from", () => {
    const original = draft([select("effort", [choice("low"), choice("high", "High", true)], "Reasoning"), toggle("fastMode", "Fast Mode")], "My Model");
    const definition = tui.definitionFromDraft(original);
    expect(normalize(tui.draftFromDefinition(definition))).toEqual(normalize(web.draftFromDefinition(web.definitionFromDraft(original))));
    const reopened = tui.draftFromDefinition(definition);
    expect(reopened.name).toBe("My Model");
    expect(reopened.descriptors.map((entry) => entry.id)).toEqual(["effort", "fastMode"]);
    expect(reopened.descriptors[0]!.choices.map((entry) => entry.isDefault)).toEqual([false, true]);
  });
});
