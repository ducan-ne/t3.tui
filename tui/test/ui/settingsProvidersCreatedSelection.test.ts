/**
 * An instance the Add provider wizard created is selected on Settings › Providers once, as web's
 * `onCreated={setSelectedInstanceId}` does; picking another instance afterwards is not undone.
 */
import { describe, expect, test } from "bun:test";

import { highlight, openProviders, pageRows, providersHarness, rowById } from "./providersPageHarness.ts";

const editorShows = (harness: ReturnType<typeof providersHarness>, instanceId: string) =>
  rowById(harness, `providers:display-name:${instanceId}`) !== undefined;

describe("Providers page after the Add provider wizard created an instance", () => {
  test("shows the created instance in the editor instead of the first one", () => {
    const harness = providersHarness();
    const environmentId = harness.state.environments![0]!.environmentId;
    harness.state = { ...harness.state, providerCreated: { environmentId, instanceId: "claudeAgent", token: 1 } };
    openProviders(harness);
    expect(editorShows(harness, "claudeAgent")).toBe(true);
    expect(editorShows(harness, "codex")).toBe(false);
  });

  test("an instance created in another environment is not selected", () => {
    const harness = providersHarness();
    harness.state = { ...harness.state, providerCreated: { environmentId: "somewhere-else", instanceId: "claudeAgent", token: 1 } };
    openProviders(harness);
    expect(editorShows(harness, "codex")).toBe(true);
  });

  test("selecting another instance afterwards sticks, and the next created one is selected again", () => {
    const harness = providersHarness();
    const environmentId = harness.state.environments![0]!.environmentId;
    harness.state = { ...harness.state, providerCreated: { environmentId, instanceId: "claudeAgent", token: 1 } };
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:codex");
    app.press("enter");
    expect(editorShows(harness, "codex")).toBe(true);
    expect(editorShows(harness, "claudeAgent")).toBe(false);
    expect(pageRows(harness).length).toBeGreaterThan(0);
    harness.state = { ...harness.state, providerCreated: { environmentId, instanceId: "claudeAgent", token: 2 } };
    app.frame.redraw();
    app.settle();
    expect(editorShows(harness, "claudeAgent")).toBe(true);
  });
});
