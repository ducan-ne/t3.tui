/**
 * The clone dialog (web's palette clone flow, `CommandPalette.tsx` `buildAddProjectSourceGroups` and
 * `submitAddProjectCloneFlow`): pick a source, name the repository, choose the destination folder, start the clone.
 */
import { describe, expect, test } from "bun:test";

import type { CloneRepositoryLookup, CloneSourceOption, TuiAppActions } from "../../src/ui/types.ts";
import { clickText, createParityHarness, mountParityApp, screenText } from "../parity/harness.ts";

const SOURCES: readonly CloneSourceOption[] = [
  { source: "url", label: "Git URL", hint: "Clone from a remote URL", ready: true, setupHint: null },
  { source: "github", label: "GitHub repository", hint: "Clone GitHub owner/repo", ready: true, setupHint: null },
  { source: "gitlab", label: "GitLab repository", hint: "Clone GitLab owner/repo", ready: false, setupHint: "GitLab is not authenticated." },
];

function dialog(options: {
  readonly lookup?: (input: { environmentId: string; source: string; repository: string }) => CloneRepositoryLookup;
  readonly start?: TuiAppActions["startProjectClone"];
  readonly environments?: number;
} = {}) {
  const harness = createParityHarness();
  const lookups: Array<Record<string, unknown>> = [];
  const starts: Array<Record<string, unknown>> = [];
  const overrides: Partial<TuiAppActions> = {
    async loadCloneSources(environmentId) {
      harness.calls.push(["loadCloneSources", environmentId]);
      return SOURCES;
    },
    async lookupCloneRepository(input) {
      lookups.push({ ...input });
      return (
        options.lookup?.(input) ?? {
          ok: true,
          remoteUrl: input.source === "url" ? input.repository : "git@github.com:acme/repo.git",
          destinationPath: "/work/acme/repo",
          repository: input.source === "url" ? null : "acme/repo",
        }
      );
    },
    startProjectClone:
      options.start ??
      (async (input) => {
        starts.push({ ...input });
        return { ok: true, projectId: "p-cloned" };
      }),
    async browseFilesystem(input) {
      return { parentPath: input.partialPath, entries: input.partialPath === "/work/acme/" ? [{ name: "repo", fullPath: "/work/acme/repo" }, { name: "other", fullPath: "/work/acme/other" }] : [] };
    },
  };
  Object.assign(harness.actions, overrides);
  const environment = (id: string) => ({
    environmentId: id, label: id, phase: "connected",
    serverConfig: { environment: { label: id, platform: { os: "darwin", arch: "arm64", machine: "laptop" } }, settings: {} },
  });
  harness.setState((state) => ({
    ...state,
    modal: { kind: "clone-project", environmentId: "env-local" },
    environments: [environment("env-local"), ...(options.environments === 2 ? [environment("env-remote")] : [])] as never,
  }));
  const app = mountParityApp(harness, { columns: 120, rows: 30 });
  return { harness, app, lookups, starts };
}

async function settle(app: ReturnType<typeof mountParityApp>, rounds = 3) {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
    await Bun.sleep(0);
    app.frame.redraw();
    app.settle();
  }
}

describe("clone dialog: sources", () => {
  test("lists the Git URL and each provider with its hint, and marks one that is not set up", async () => {
    const { harness, app } = dialog();
    await settle(app);
    const text = screenText(app);
    expect(text).toContain("Clone repository");
    for (const label of ["Git URL", "GitHub repository", "GitLab repository", "Clone from a remote URL"]) expect(text).toContain(label);
    expect(text).toContain("Setup required");
    expect(harness.calls).toContainEqual(["loadCloneSources", "env-local"]);
    app.dispose();
  });

  test("a provider that is not set up cannot be picked; its setup hint is shown instead", async () => {
    const { app } = dialog();
    await settle(app);
    app.press("down");
    app.press("down");
    app.press("enter");
    await settle(app);
    const text = screenText(app);
    expect(text).toContain("GitLab is not authenticated.");
    expect(text).toContain("Enter pick"); // still on the source list: no repository field
    app.dispose();
  });

  test("Escape closes the dialog from the first step", async () => {
    const { harness, app } = dialog();
    await settle(app);
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
    app.dispose();
  });
});

describe("clone dialog: repository, destination, start", () => {
  test("a provider repository is looked up, then the destination defaults to the folder the lookup names, and Enter starts the clone", async () => {
    const { harness, app, lookups, starts } = dialog();
    await settle(app);
    app.press("down"); // GitHub
    app.press("enter");
    await settle(app);
    expect(screenText(app)).toContain("GitHub repository");
    app.type("acme/repo");
    app.press("enter");
    await settle(app);
    expect(lookups).toEqual([{ environmentId: "env-local", source: "github", repository: "acme/repo" }]);
    let text = screenText(app);
    expect(text).toContain("acme/repo");
    expect(text).toContain("/work/acme/repo");

    app.press("enter");
    await settle(app);
    expect(starts).toEqual([{ environmentId: "env-local", remoteUrl: "git@github.com:acme/repo.git", destinationPath: "/work/acme/repo" }]);
    app.dispose();
    expect(harness.state.modal.kind).toBe("clone-project"); // closing is the action's job (it closes once the clone started)
  });

  test("a Git URL is taken as typed (no lookup call is needed for the URL itself) and the destination can be edited", async () => {
    const { app, lookups, starts } = dialog({
      lookup: (input) => ({ ok: true, remoteUrl: input.repository, destinationPath: "/work/repo", repository: null }),
    });
    await settle(app);
    app.press("enter"); // Git URL
    await settle(app);
    app.type("https://example.com/acme/repo.git");
    app.press("enter");
    await settle(app);
    expect(lookups[0]).toMatchObject({ source: "url", repository: "https://example.com/acme/repo.git" });
    app.type("-copy");
    app.press("enter");
    await settle(app);
    expect(starts).toEqual([{ environmentId: "env-local", remoteUrl: "https://example.com/acme/repo.git", destinationPath: "/work/repo-copy" }]);
    app.dispose();
  });

  test("a failed lookup stays on the repository step and shows the reason until the next edit", async () => {
    const { app } = dialog({ lookup: () => ({ ok: false, error: "Repository not found." }) });
    await settle(app);
    app.press("down");
    app.press("enter");
    await settle(app);
    app.type("acme/missing");
    app.press("enter");
    await settle(app);
    expect(screenText(app)).toContain("Repository not found.");
    app.type("x");
    expect(screenText(app)).not.toContain("Repository not found.");
    app.dispose();
  });

  test("a refused start shows the server's reason and keeps the dialog on the destination", async () => {
    const { app } = dialog({ start: async () => ({ ok: false, error: "destination is not empty" }) });
    await settle(app);
    app.press("enter");
    await settle(app);
    app.type("https://example.com/a.git");
    app.press("enter");
    await settle(app);
    app.press("enter");
    await settle(app);
    expect(screenText(app)).toContain("destination is not empty");
    app.dispose();
  });

  test("Escape steps back: destination, repository, sources, then closes", async () => {
    const { harness, app } = dialog();
    await settle(app);
    app.press("enter");
    await settle(app);
    app.type("https://example.com/a.git");
    app.press("enter");
    await settle(app);
    expect(screenText(app)).toContain("Destination");
    app.press("escape");
    await settle(app);
    expect(screenText(app)).toContain("https://example.com/a.git");
    expect(screenText(app)).not.toContain("Destination");
    app.press("escape");
    await settle(app);
    expect(screenText(app)).toContain("GitHub repository");
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
    app.dispose();
  });

  test("the destination lists folders to descend into, as the add-project path field does", async () => {
    const { app } = dialog();
    await settle(app);
    app.press("down");
    app.press("enter");
    await settle(app);
    app.type("acme/repo");
    app.press("enter");
    await settle(app);
    await settle(app);
    expect(screenText(app)).toContain("repo/");
    clickText(app, "repo/");
    await settle(app);
    expect(screenText(app)).toContain("/work/acme/repo/");
    app.dispose();
  });
});

describe("clone dialog: from the add-project dialog", () => {
  test("the add-project dialog has a [Clone] tab that opens this dialog for the same environment", async () => {
    const harness = createParityHarness();
    Object.assign(harness.actions, {
      openCloneProjectModal(options?: { environmentId?: string }) {
        harness.calls.push(["openCloneProjectModal", options?.environmentId ?? null]);
        harness.setState((state) => ({ ...state, modal: { kind: "clone-project", ...(options?.environmentId === undefined ? {} : { environmentId: options.environmentId }) } }));
      },
      async browseFilesystem() {
        return { parentPath: "/", entries: [] };
      },
    } satisfies Partial<TuiAppActions>);
    harness.setState((state) => ({
      ...state,
      modal: { kind: "add-project" },
      environments: [{ environmentId: "env-local", label: "Local", phase: "connected", serverConfig: { environment: { label: "Local", platform: { os: "darwin", arch: "arm64", machine: "laptop" } }, settings: {} } }] as never,
    }));
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    await settle(app);
    expect(screenText(app)).toContain("[Clone]");
    clickText(app, "[Clone]");
    expect(harness.calls).toContainEqual(["openCloneProjectModal", "env-local"]);
    expect(harness.state.modal.kind).toBe("clone-project");
    app.dispose();
  });
});
