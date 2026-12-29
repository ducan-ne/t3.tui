import { describe, expect, test } from "bun:test";

import { AsyncResult } from "effect/reactivity";

import type { AuthSessionState, ServerProvider } from "../../src/t3-bridge/index.ts";
import { latestProviderCheckedAt, providerLastCheckedAt, resolveProviderOperateAccess } from "../../src/state/providerSettings.ts";

describe("operate access", () => {
  const session = (scopes: readonly string[]) => AsyncResult.success({ authenticated: true, scopes } as unknown as AuthSessionState);

  test("comes from the session's scopes, waits for a session still loading, and is denied on a failed read", () => {
    expect(resolveProviderOperateAccess(session(["providers:manage"]))).toBe("granted");
    expect(resolveProviderOperateAccess(session(["orchestration:read"]))).toBe("denied");
    expect(resolveProviderOperateAccess(AsyncResult.initial(true))).toBe("pending");
    expect(resolveProviderOperateAccess(AsyncResult.initial(false))).toBe("denied");
    expect(resolveProviderOperateAccess(AsyncResult.fail("offline"))).toBe("denied");
  });
});

describe("check times", () => {
  test("the newest check of any provider is the server's time, whatever their order", () => {
    expect(latestProviderCheckedAt([])).toBeNull();
    expect(latestProviderCheckedAt([{ checkedAt: "2026-12-01T10:00:00.000Z" }, { checkedAt: "2026-12-01T09:00:00.000Z" }] as never)).toBe("2026-12-01T10:00:00.000Z");
  });

  test("the Checked label shows the newest server check, or the manual refresh that produced it", () => {
    const providers = [{ checkedAt: "2026-12-01T09:00:00.000Z" }, { checkedAt: "2026-12-01T10:00:00.000Z" }] as Pick<ServerProvider, "checkedAt">[];
    expect(providerLastCheckedAt([], null)).toBeNull();
    expect(providerLastCheckedAt(providers, null)).toBe("2026-12-01T10:00:00.000Z");
    const stamp = { refreshedAt: "2026-12-01T10:05:00.000Z", serverCheckedAt: "2026-12-01T10:00:00.000Z" };
    expect(providerLastCheckedAt(providers, stamp)).toBe("2026-12-01T10:05:00.000Z");
    // A later server check supersedes the stamp.
    expect(providerLastCheckedAt([...providers, { checkedAt: "2026-12-01T11:00:00.000Z" }], stamp)).toBe("2026-12-01T11:00:00.000Z");
  });
});
