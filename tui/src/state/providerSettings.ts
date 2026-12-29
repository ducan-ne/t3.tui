/** What the Providers page reads from the runtime: the session's operate access and when providers were checked. */
import type { AsyncResult } from "effect/reactivity";

import { T3Providers, type AuthSessionState, type ServerProvider } from "../t3-bridge/index.ts";

export type ProviderOperateAccess = "granted" | "denied" | "pending";

/** Web's `resolveRemoteOperateAccess` over the environment's session state atom. */
export function resolveProviderOperateAccess(
  session: AsyncResult.AsyncResult<AuthSessionState, unknown>,
): ProviderOperateAccess {
  return T3Providers.ProviderInstanceSettings.resolveRemoteOperateAccess({
    session: session._tag === "Success" ? session.value : null,
    isPending: session.waiting,
    hasError: session._tag === "Failure",
  });
}

/** A manual refresh's time, kept while the server's newest check is the one it produced (web `providerManualRefreshStampAtom`). */
export interface ProviderRefreshStamp {
  readonly refreshedAt: string;
  readonly serverCheckedAt: string | null;
}

export function latestProviderCheckedAt(providers: readonly Pick<ServerProvider, "checkedAt">[]): string | null {
  if (providers.length === 0) return null;
  return providers.reduce(
    (latest, provider) => (provider.checkedAt > latest ? provider.checkedAt : latest),
    providers[0]!.checkedAt,
  );
}

/** Web's `providerLastCheckedAtAtom`: the newest server check, or the manual refresh that confirmed it. */
export function providerLastCheckedAt(
  providers: readonly Pick<ServerProvider, "checkedAt">[],
  stamp: ProviderRefreshStamp | null,
): string | null {
  const serverCheckedAt = latestProviderCheckedAt(providers);
  if (serverCheckedAt === null) return null;
  return stamp !== null && stamp.serverCheckedAt === serverCheckedAt && stamp.refreshedAt > serverCheckedAt
    ? stamp.refreshedAt
    : serverCheckedAt;
}
