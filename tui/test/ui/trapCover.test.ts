import { describe, expect, test } from "bun:test";
import { createTestApp, text } from "tui";

import { renderOverlayBackdrop } from "../../src/ui/overlayBackdrop.ts";
import { settleTrapCover, trapCovers } from "../../src/ui/trapCover.ts";

describe("trap cover", () => {
  test("what draws beneath a dialog sees it open and close in the draw after, even when no focus moves to draw again", () => {
    let open = false;
    // Nothing here takes the focus, so opening and closing the dialog moves none and the frame draws once.
    const app = createTestApp({
      columns: 20,
      rows: 2,
      view: (frame) => {
        // Drawn before the dialog, as the sidebar is.
        text(frame, 0, 0, trapCovers(frame) ? "covered" : "bare");
        if (open) renderOverlayBackdrop(frame, "test-trap", () => (open = false));
        settleTrapCover(frame);
      },
    });
    expect(app.screen()[0]).toBe("bare");

    open = true;
    app.frame.redraw();
    app.settle();
    expect(app.screen()[0]).toBe("covered");

    open = false;
    app.frame.redraw();
    app.settle();
    expect(app.screen()[0]).toBe("bare");
  });
});
