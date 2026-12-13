/** The custom model save queue, replayed through the TUI port and web's customModelSaves.logic.ts. */
import { describe, expect, test } from "bun:test";

import * as tui from "../../src/state/customModelSaves.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<typeof tui>("components/settings/customModelSaves.logic.ts");

type Step = { readonly send: string } | { readonly reply: string; readonly saved?: boolean } | { readonly echo: string };

/** Sends, replies and stored-list echoes; returns the pending saves' keys and flags after each step. */
function replay(impl: typeof tui, steps: readonly Step[]) {
  let stored = "0";
  let saves: readonly tui.CustomModelSave[] = [];
  const sent: tui.CustomModelSave[] = [];
  const trace: string[][] = [];
  for (const step of steps) {
    if ("send" in step) {
      const save: tui.CustomModelSave = { models: [], key: step.send };
      sent.push(save);
      saves = [...saves, save];
    } else if ("reply" in step) {
      const save = sent.find((entry) => entry.key === step.reply)!;
      sent.splice(sent.indexOf(save), 1);
      saves = impl.settleCustomModelSave(saves, save, step.saved ?? true);
    } else if (step.echo !== stored) {
      stored = step.echo;
      saves = impl.pendingCustomModelSaves(saves, stored);
    }
    trace.push(saves.map((entry) => `${entry.key}${entry.replied ? "+replied" : ""}${entry.raced ? "+raced" : ""}`));
  }
  return trace;
}

describe("the custom model save queue", () => {
  const scenarios: [string, Step[]][] = [
    ["an echo settles its save, not a later one", [{ send: "a" }, { send: "ab" }, { echo: "a" }]],
    ["a reply before the echo keeps the save", [{ send: "a" }, { reply: "a" }, { send: "ab" }, { echo: "a" }]],
    ["a failed save is dropped", [{ send: "a" }, { reply: "a", saved: false }]],
    ["a save racing an external change is dropped on reply", [{ send: "a" }, { echo: "x" }, { reply: "a" }]],
    ["a replied save is dropped by an external change", [{ send: "a" }, { reply: "a" }, { echo: "x" }]],
    ["a later echo settles every earlier save", [{ send: "a" }, { send: "ab" }, { send: "abc" }, { echo: "ab" }, { reply: "a" }, { reply: "ab" }]],
    ["a coalesced repeat settles the latest match", [{ send: "a" }, { send: "b" }, { send: "a" }, { echo: "a" }]],
    ["an echo after a reply empties the queue", [{ send: "a" }, { reply: "a" }, { echo: "a" }]],
  ];
  for (const [name, steps] of scenarios) {
    test(name, () => {
      expect(replay(tui, steps)).toEqual(replay(web, steps));
    });
  }

  test("a list's key is how the config stream reads it back", () => {
    const capabilities = { optionDescriptors: [{ id: "fastMode", label: "Fast", type: "boolean" }] } as never;
    const lists: tui.CustomModelDefinition[][] = [
      [],
      [{ slug: "a", name: "a", capabilities: null }],
      [{ slug: "a", name: "Alpha", capabilities: null }, { slug: "b", name: "b", capabilities }],
      [{ slug: "a", name: "a", capabilities: null }, { slug: "a", name: "dup", capabilities: null }],
    ];
    for (const list of lists) expect(tui.customModelsKey(list)).toBe(web.customModelsKey(list));
  });
});
