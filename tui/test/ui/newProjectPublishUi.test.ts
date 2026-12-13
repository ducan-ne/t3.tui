/** New project > "Create private repository on <host>" (web `CommandPaletteAddProject.tsx` `NewProjectPublishHostPicker`, `useNewProject`). */
import { describe, expect, test } from "bun:test";

import type { TuiAppActions } from "../../src/ui/types.ts";
import { clickText, createParityHarness, mountParityApp, screenText } from "../parity/harness.ts";

function newProjectDialog(targets: readonly { kind: string; label: string }[]) {
  const harness = createParityHarness();
  const created: Array<Record<string, unknown>> = [];
  Object.assign(harness.actions, {
    async loadPublishTargets() {
      return targets;
    },
    async browseFilesystem() {
      return { parentPath: "/", entries: [] };
    },
    async createNewProject(input) {
      created.push({ ...input });
      return { ok: true, projectId: "p-new" };
    },
  } satisfies Partial<TuiAppActions>);
  harness.setState((state) => ({
    ...state,
    modal: { kind: "add-project" },
    environments: [{
      environmentId: "env-local", label: "Local", phase: "connected",
      serverConfig: { environment: { label: "Local", platform: { os: "darwin", arch: "arm64", machine: "laptop" } }, settings: {}, newProjectsRoot: "/new" },
    }] as never,
  }));
  const app = mountParityApp(harness, { columns: 120, rows: 30 });
  return { harness, app, created };
}

async function settle(app: ReturnType<typeof mountParityApp>) {
  for (let index = 0; index < 3; index += 1) {
    await Promise.resolve();
    await Bun.sleep(0);
    app.frame.redraw();
    app.settle();
  }
}

describe("New project: publish", () => {
  test("offers the option on the New project tab when a host is set up, and a submit without it publishes nothing", async () => {
    const { app, created } = newProjectDialog([{ kind: "github", label: "GitHub" }]);
    await settle(app);
    expect(screenText(app)).not.toContain("Create private repository");
    clickText(app, "[New project]");
    await settle(app);
    expect(screenText(app)).toContain("Create private repository on GitHub");
    app.type("my-app");
    app.press("enter");
    await settle(app);
    expect(created).toEqual([{ environmentId: "env-local", name: "my-app" }]);
    app.dispose();
  });

  test("ticking it, by click or Ctrl+G, sends publishTo with the host", async () => {
    const { app, created } = newProjectDialog([{ kind: "github", label: "GitHub" }]);
    await settle(app);
    clickText(app, "[New project]");
    await settle(app);
    clickText(app, "Create private repository on GitHub");
    expect(screenText(app)).toContain("[x] Create private repository on GitHub");
    app.type("my-app");
    app.press("enter");
    await settle(app);
    expect(created).toEqual([{ environmentId: "env-local", name: "my-app", publishTo: "github" }]);

    app.press("ctrl+g");
    expect(screenText(app)).toContain("[ ] Create private repository");
    app.press("ctrl+g");
    expect(screenText(app)).toContain("[x] Create private repository");
    app.dispose();
  });

  test("with several hosts the picker cycles them, and the choice is what is sent", async () => {
    const { app, created } = newProjectDialog([{ kind: "github", label: "GitHub" }, { kind: "gitlab", label: "GitLab" }]);
    await settle(app);
    clickText(app, "[New project]");
    await settle(app);
    app.press("ctrl+g");
    expect(screenText(app)).toContain("[GitHub ▾]");
    clickText(app, "[GitHub ▾]");
    expect(screenText(app)).toContain("Create private repository on GitLab");
    app.type("my-app");
    app.press("enter");
    await settle(app);
    expect(created).toEqual([{ environmentId: "env-local", name: "my-app", publishTo: "gitlab" }]);
    app.dispose();
  });

  test("no host set up: no option", async () => {
    const { app } = newProjectDialog([]);
    await settle(app);
    clickText(app, "[New project]");
    await settle(app);
    expect(screenText(app)).not.toContain("Create private repository");
    app.dispose();
  });
});
