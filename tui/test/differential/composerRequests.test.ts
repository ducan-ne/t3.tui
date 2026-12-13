/**
 * The message a send over pending approvals shows when it did not go out, against web's own
 * `composerSend.logic.ts` (`approvalRedirectNotice`, used by `useComposerSend.ts`).
 */
import { describe, expect, test } from "bun:test";

import { approvalRedirectNotice } from "../../src/state/composerRequests.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<{
  approvalRedirectNotice(input: {
    draftChanged: boolean;
    declined: boolean;
    approvalResponding: boolean;
    approvalArrived: boolean;
  }): string | null;
}>("components/chat/composerSend.logic.ts");

const flags = [true, false] as const;

describe("approvalRedirectNotice matches web's", () => {
  for (const draftChanged of flags) {
    for (const declined of flags) {
      for (const approvalResponding of flags) {
        for (const approvalArrived of flags) {
          const input = { draftChanged, declined, approvalResponding, approvalArrived };
          test(JSON.stringify(input), () => {
            expect(approvalRedirectNotice(input)).toBe(web.approvalRedirectNotice(input));
          });
        }
      }
    }
  }
});
