/**
 * The web-only logic behind answers to blocked agent requests, against web's own pendingUserInput.ts: a question's
 * progress and the answer text set aside in the composer draft. (The oldest-first order of pending requests lives in
 * web's session-logic.ts, which cannot be loaded here: it imports zustand. The runtime test covers it.)
 */
import { describe, expect, test } from "bun:test";

import {
  carryDisplacedCustomAnswerIntoPrompt,
  derivePendingUserInputProgress,
  withdrawDisplacedCustomAnswerFromPrompt,
} from "../../src/state/threadRequests.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<{
  derivePendingUserInputProgress(questions: unknown, drafts: unknown, index: number): object;
  carryDisplacedCustomAnswerIntoPrompt(prompt: string, answer: string | undefined): string;
  withdrawDisplacedCustomAnswerFromPrompt(prompt: string, displaced: string, later?: ReadonlyArray<string>): string;
}>("pendingUserInput.ts");

const question = (overrides: Record<string, unknown> = {}) => ({
  id: "q",
  header: "Header",
  question: "Question?",
  options: [{ label: "One" }, { label: "Two", value: "two" }, { label: " Three " }],
  multiSelect: false,
  ...overrides,
});

const questionSets: ReadonlyArray<readonly [string, ReadonlyArray<ReturnType<typeof question>>]> = [
  ["a single choice", [question()]],
  ["a multi-select with a minimum", [question({ multiSelect: true, required: true, minSelections: 2 })]],
  ["an optional free-text question", [question({ options: [], required: false })]],
  ["no custom answer", [question({ allowCustomAnswer: false })]],
  ["a suggested answer", [question({ initialAnswer: "release/next" })]],
  ["three questions", [question({ id: "a" }), question({ id: "b", multiSelect: true }), question({ id: "c", options: [] })]],
];

const draftSets = [
  {},
  { q: { selectedOptionValues: ["One"] } },
  { q: { selectedOptionValues: ["two", "One"] } },
  { q: { selectedOptionValues: ["Three"] } },
  { q: { customAnswer: "  typed  " } },
  { q: { customAnswer: "typed", selectedOptionValues: ["One"] } },
  { q: { selectedOptionValues: ["One"], attachmentsBlocked: true } },
  { a: { selectedOptionValues: ["One"] }, b: { selectedOptionValues: ["One", "two"] }, c: { customAnswer: "x" } },
];

describe("derivePendingUserInputProgress matches web's", () => {
  for (const [name, questions] of questionSets) {
    for (const [draftIndex, drafts] of draftSets.entries()) {
      for (const index of [-1, 0, 1, 2, 9]) {
        test(`${name}, drafts #${draftIndex}, index ${index}`, () => {
          const expected: unknown = web.derivePendingUserInputProgress(questions as never, drafts as never, index);
          expect(derivePendingUserInputProgress(questions as never, drafts as never, index)).toEqual(expected as never);
        });
      }
    }
  }
});

describe("answer text set aside in the composer draft matches web's", () => {
  const prompts = ["", "   ", "draft", "draft\n\n", "a\n\nb", "a\n\nb\n\nc"];
  const answers = [undefined, "", "  ", "typed", "  typed  ", "b", "c"];

  test("carryDisplacedCustomAnswerIntoPrompt", () => {
    for (const prompt of prompts) {
      for (const answer of answers) {
        expect(carryDisplacedCustomAnswerIntoPrompt(prompt, answer)).toBe(web.carryDisplacedCustomAnswerIntoPrompt(prompt, answer));
      }
    }
  });

  test("withdrawDisplacedCustomAnswerFromPrompt", () => {
    for (const prompt of ["a\n\nb\n\nc", "draft\n\ntyped", "typed", "typed\n\nmore", "x typed", ""]) {
      for (const displaced of ["typed", "b", "  b ", "", "c"]) {
        for (const later of [[], ["c"], ["more"], ["", "c"], ["b", "c"]]) {
          expect(withdrawDisplacedCustomAnswerFromPrompt(prompt, displaced, later)).toBe(
            web.withdrawDisplacedCustomAnswerFromPrompt(prompt, displaced, later),
          );
        }
      }
    }
  });
});
