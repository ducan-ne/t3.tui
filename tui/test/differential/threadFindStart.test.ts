/**
 * `findForMessageMatch` against web's own (`components/chat/threadFindStore.ts`), over snippets that exercise each
 * branch: the phrase as typed, the longest word, accents, word starts and a snippet that holds nothing.
 */
import { describe, expect, test } from "bun:test";

import { findForMessageMatch } from "../../src/state/threadFindStart.ts";
import { importWebLogic } from "./webLogic.ts";
import { registerWebUiStubs } from "./webUiStubs.ts";

type Web = { findForMessageMatch: (match: { snippet: string; messageId?: string; quality?: number }, query: string) => unknown };
registerWebUiStubs();
const web = await importWebLogic<Web>("components/chat/threadFindStore.ts");

const cases: Array<{ snippet: string; query: string; messageId?: string; quality?: number }> = [
  { snippet: "run vp run dev to start the server", query: "vp run dev", messageId: "m1", quality: 1 },
  { snippet: "we should fix the sidebar soon", query: "fix sidebar", messageId: "m2", quality: 0.3 },
  { snippet: "a Café near the décafé, then café", query: "cafe", messageId: "m3", quality: 0.8 },
  { snippet: "Cafeteria and decafe", query: "cafe", messageId: "m4", quality: 0.3 },
  { snippet: "nothing relevant at all", query: "deploy", messageId: "m5", quality: 0.1 },
  { snippet: "deploy twice", query: "deploy" },
  { snippet: "the build failed, retry the build", query: "build", messageId: "m6" },
  { snippet: "Exact \"quoted phrase\" here", query: "\"quoted phrase\"", messageId: "m7", quality: 1 },
];

describe("findForMessageMatch matches web's", () => {
  for (const input of cases) {
    test(`${JSON.stringify(input.query)} in ${JSON.stringify(input.snippet)}`, () => {
      const { query, ...match } = input;
      expect(findForMessageMatch(match, query)).toEqual(web.findForMessageMatch(match, query) as never);
    });
  }
});
