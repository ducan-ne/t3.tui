/**
 * Usage sources as web's Providers page manages them: `UsageProviderSettings.tsx` (list, remove) and
 * `AddUsageLimitSourceDialog.tsx` with its `.logic.ts` (the saved id, whether the form can be saved, the
 * patch). Both write through `useUpdateEnvironmentSettings`, one entry per patch: settings merge usage
 * limit sources by id, and `null` removes one.
 */
import { UsageLimitSourceId, T3Shared, type ServerSettings, type ServerSettingsPatch } from "../t3-bridge/index.ts";

export type UsageSourceKind = "cliproxy" | "http";
export type UsageSources = ServerSettings["usageLimitSources"];
export type UsageSource = UsageSources[UsageLimitSourceId];

export interface UsageSourceDraft {
  readonly kind: UsageSourceKind;
  readonly url: string;
  /** The management key (a hub) or bearer token (an HTTP source), typed in. */
  readonly key: string;
  readonly label: string;
}

/** Web's `sourceIdFromUrl`: the saved source with the same kind and URL, else a new id from the host. */
export function sourceIdFromUrl(url: string, sources: UsageSources, kind: UsageSourceKind = "cliproxy"): UsageLimitSourceId {
  const saved = Object.entries(sources).find(([, source]) => source.kind === kind && source.url === url);
  if (saved) return UsageLimitSourceId.make(saved[0]);
  let host = url;
  try {
    host = new URL(url).host;
  } catch {}
  const slug = host
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Settings merge by ID, so adding a different hub must not replace an existing entry.
  const base = `${kind}-${slug || "source"}`;
  let id = base;
  for (let suffix = 2; id in sources; suffix += 1) {
    id = `${base}-${suffix}`;
  }
  return UsageLimitSourceId.make(id);
}

/** Web's `canSave`: a hub needs a URL and a key; an HTTP source needs an http(s) URL without credentials. */
export function canSaveUsageSource(draft: UsageSourceDraft): boolean {
  const url = draft.url.trim();
  if (draft.kind === "http") {
    const endpoint = T3Shared.UrlShared.parseUrl(url);
    return endpoint !== null && /^https?:$/.test(endpoint.protocol) && !endpoint.username && !endpoint.password;
  }
  return url.length > 0 && draft.key.trim() !== "";
}

/** The patch web's dialog sends on save: the new source under its id, enabled. */
export function addUsageSourcePatch(draft: UsageSourceDraft, sources: UsageSources): ServerSettingsPatch {
  const url = draft.url.trim();
  const label = draft.label.trim();
  return {
    usageLimitSources: {
      [sourceIdFromUrl(url, sources, draft.kind)]: {
        kind: draft.kind,
        ...(label ? { label } : {}),
        url,
        managementKey: draft.key.trim(),
        enabled: true,
      },
    },
  };
}

/** The patch web's Remove sends. */
export function removeUsageSourcePatch(id: string): ServerSettingsPatch {
  return { usageLimitSources: { [id]: null } } as ServerSettingsPatch;
}

const KIND_LABELS: Readonly<Record<UsageSourceKind, string>> = { http: "HTTP quota source", cliproxy: "CLI Proxy" };

/** A listed source as web shows it: its label (or URL) and the kind, state and URL beneath. */
export function describeUsageSource(source: UsageSource): { readonly title: string; readonly description: string } {
  const kindLabel = KIND_LABELS[source.kind];
  const title = source.label?.trim() || source.url;
  return {
    title,
    description: `${source.enabled ? kindLabel : `${kindLabel} · Disabled`}${title !== source.url ? ` · ${source.url}` : ""}`,
  };
}
