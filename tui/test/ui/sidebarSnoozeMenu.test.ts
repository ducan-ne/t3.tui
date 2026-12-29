import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";

import { buildSnoozeMenuItems, renderSnoozeMenu, type SnoozeMenuApi } from "../../src/ui/snoozeMenu.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import { screenText } from "./testUtils.ts";

function mountSnooze(options: { onSnooze?: (threadId: string, until: string) => void; onEdit?: () => void; woke?: boolean } = {}) {
  const apiRef: { current: SnoozeMenuApi | null } = { current: null };
  const snoozed: [string, string][] = [];
  const dismissed: string[] = [];
  let opened = false;
  const app = createTestApp({
    columns: 90,
    rows: 28,
    mouse: true,
    view: (frame) => {
      renderSnoozeMenu(
        frame,
        frame.rect,
        {
          clientSettings: {},
          styles: createT3Styles(frame),
          onSnooze: (threadId, until) => {
            snoozed.push([threadId, until]);
            options.onSnooze?.(threadId, until);
          },
          onEditSnoozeOptions: options.onEdit,
          onDismissWoke: (threadId) => void dismissed.push(threadId),
        },
        (menu) => {
          apiRef.current = menu;
          if (!opened) {
            menu.open({ id: "t1", title: "Implement TUI shell", woke: options.woke === true }, null, frame);
            opened = true;
          }
        },
      );
    },
  });
  return { app, apiRef, snoozed, dismissed };
}

describe("snooze menu (web CustomSnoozeDialog parity)", () => {
  test("lists presets, a separator, and Custom… with no unsnooze row, hint, or [Apply]", () => {
    const items = buildSnoozeMenuItems({ clientSettings: {}, now: new Date("2026-12-06T09:00:00Z") });
    expect(items.at(-1)?.kind).toBe("custom");
    expect(items.slice(0, -1).every((item) => item.kind === "preset")).toBe(true);

    const { app } = mountSnooze();
    const screen = screenText(app);
    expect(screen).toContain("Custom…");
    expect(screen).not.toContain("Unsnooze");
    expect(screen).not.toContain("[Apply]");
  });

  test("a woken thread's menu leads with Dismiss Woke notification (SnoozeMenu onDismissWoke)", () => {
    expect(screenText(mountSnooze().app)).not.toContain("Dismiss Woke notification");
    const { app, apiRef, dismissed, snoozed } = mountSnooze({ woke: true });
    expect(apiRef.current?.items()[0]?.id).toBe("dismiss-woke");
    expect(screenText(app)).toContain("Custom…");
    const dismiss = app.find("Dismiss Woke notification")!;
    app.click(dismiss.x, dismiss.y);
    expect(dismissed).toEqual(["t1"]);
    expect(snoozed).toEqual([]);
    expect(apiRef.current?.isOpen()).toBe(false);
  });

  test("Custom… opens the custom dialog with date/duration toggle and Snooze, Cancel, Edit snooze options", () => {
    const edits: number[] = [];
    const { app, apiRef } = mountSnooze({ onEdit: () => edits.push(1) });
    const custom = app.find("Custom…");
    expect(custom).not.toBeNull();
    app.click(custom!.x, custom!.y);
    expect(apiRef.current?.isEditingCustom()).toBe(true);

    const screen = screenText(app);
    expect(screen).toContain("Custom snooze");
    expect(screen).toContain("Choose when snoozed threads return to your inbox.");
    expect(screen).toContain("Date and time");
    expect(screen).toContain("Duration");
    expect(screen).toContain("Snooze");
    expect(screen).toContain("Cancel");
    expect(screen).toContain("Edit snooze options");

    const edit = app.find("Edit snooze options");
    expect(edit).not.toBeNull();
    app.click(edit!.x, edit!.y);
    expect(edits).toHaveLength(1);
  });

  test("Duration mode submits a relative snooze from the Snooze button", () => {
    const { app, apiRef, snoozed } = mountSnooze();
    const custom = app.find("Custom…");
    app.click(custom!.x, custom!.y);
    const duration = app.find("Duration");
    expect(duration).not.toBeNull();
    app.click(duration!.x, duration!.y);
    expect(apiRef.current?.customMode()).toBe("duration");
    app.type("2");
    const buttons = app.screen().join("\n");
    expect(buttons).toContain("[Snooze]");
    const snooze = app.find("[Snooze]");
    app.click(snooze!.x, snooze!.y);
    expect(snoozed).toHaveLength(1);
    expect(snoozed[0]?.[0]).toBe("t1");
    expect(apiRef.current?.isOpen()).toBe(false);
  });

  test("Cancel closes the custom dialog without snoozing", () => {
    const { app, apiRef, snoozed } = mountSnooze();
    const custom = app.find("Custom…");
    app.click(custom!.x, custom!.y);
    const cancel = app.find("[Cancel]");
    expect(cancel).not.toBeNull();
    app.click(cancel!.x, cancel!.y);
    expect(snoozed).toHaveLength(0);
    expect(apiRef.current?.isOpen()).toBe(false);
  });

  test("Escape closes the custom dialog even while an Input field has focus", () => {
    const { app, apiRef, snoozed } = mountSnooze();
    const custom = app.find("Custom…");
    app.click(custom!.x, custom!.y);
    expect(apiRef.current?.isEditingCustom()).toBe(true);
    app.press("escape");
    expect(apiRef.current?.isOpen()).toBe(false);
    expect(snoozed).toHaveLength(0);
  });
});
