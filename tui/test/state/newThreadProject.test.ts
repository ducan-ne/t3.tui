/** Web `readNewThreadProject`: a new thread moves to a machine of the project's group that has a ready provider. */
import { describe, expect, test } from "bun:test";

import { readNewThreadProject, type NewThreadProjectSources } from "../../src/state/newThreadProject.ts";
import { DEFAULT_CLIENT_SETTINGS } from "../../src/t3-bridge/index.ts";

const repositoryIdentity = { canonicalKey: "github.com/acme/app", locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:acme/app.git" } };
const project = (environmentId: string, id: string) => ({
  environmentId, id, title: "app", workspaceRoot: "/work/app", repositoryIdentity, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", archivedAt: null,
});
const provider = (status: "authenticated" | "unauthenticated") => ({
  instanceId: "codex", driver: "codex", enabled: true, installed: true, version: "1", status: "ready", auth: { status }, availability: "available", models: [],
});

const sources = (laptop: "authenticated" | "unauthenticated", connected = true): NewThreadProjectSources => ({
  projects: [project("laptop", "p1"), project("desktop", "p2")] as never,
  settings: DEFAULT_CLIENT_SETTINGS,
  connected: () => connected,
  hasScope: () => true,
  config: (environmentId) => ({ providers: [provider(environmentId === "laptop" ? laptop : "authenticated")] }) as never,
});

describe("readNewThreadProject", () => {
  const named = { id: "p1", environmentId: "laptop" };

  test("keeps the named checkout while its machine can start a thread, or cannot tell yet", () => {
    expect(readNewThreadProject(named, sources("authenticated"))).toBe(named);
    expect(readNewThreadProject(named, sources("unauthenticated", false))).toBe(named);
  });

  test("moves to the group's checkout on a ready machine when the named one has no ready provider", () => {
    expect(readNewThreadProject(named, sources("unauthenticated"))).toMatchObject({ environmentId: "desktop", id: "p2" });
  });
});
