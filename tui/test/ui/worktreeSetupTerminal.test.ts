/**
 * Open terminal on the worktree setup card (web `useWorktreeSetup.ts` `openSetupTerminal`: ensure the setup
 * script's terminal and focus it): the drawer opens on a tab for that terminal id, selecting it when it exists.
 */
import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";

import { createIntegratedRenderOptions } from "../../src/app.ts";
import { createOfflineTerminalController } from "../../src/state/terminalProjection.ts";
import { renderT3App } from "../../src/ui/index.ts";
import { createHarness } from "./testUtils.ts";

function mount(terminalDrawerVisible: boolean) {
  const controller = createOfflineTerminalController();
  const calls: unknown[][] = [];
  const tabs: { id: string }[] = [];
  Object.assign(controller, {
    state: { ...controller.state, get tabs() { return tabs; } },
    createTab: (...args: unknown[]) => {
      calls.push(["createTab", args[2]]);
      tabs.push({ id: (args[2] as { terminalId: string }).terminalId });
      return tabs.at(-1);
    },
    selectTab: (id: string) => void calls.push(["selectTab", id]),
  });
  const options = createIntegratedRenderOptions({ terminalController: controller });
  const harness = createHarness({ terminalDrawerVisible });
  harness.actions.toggleTerminalDrawer = () => void calls.push(["toggleTerminalDrawer"]);
  const app = createTestApp({ columns: 120, rows: 34, view: (frame) => renderT3App(frame, harness.state, harness.actions, options) });
  app.frame.redraw();
  // The drawer opens its own first tab while it draws; only what the card does counts.
  calls.length = 0;
  tabs.length = 0;
  return { options, calls, tabs };
}

describe("Open terminal on the worktree setup card", () => {
  test("opens a tab on the setup script's terminal id and shows the drawer", () => {
    const { options, calls } = mount(false);
    options.openTerminalTab!("setup-1");
    expect(calls).toEqual([["createTab", { terminalId: "setup-1" }], ["toggleTerminalDrawer"]]);
  });

  test("selects the tab that already holds that terminal, and leaves an open drawer open", () => {
    const { options, calls, tabs } = mount(true);
    tabs.push({ id: "setup-1" });
    options.openTerminalTab!("setup-1");
    expect(calls).toEqual([["selectTab", "setup-1"]]);
  });
});
