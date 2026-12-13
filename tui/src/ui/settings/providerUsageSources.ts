/**
 * The page's usage sources: CLIProxyAPI hubs and HTTP quota endpoints (web UsageProviderSettings.tsx and
 * AddUsageLimitSourceDialog.tsx). Web's add dialog is a short form, so it opens inline here: its fields,
 * Cancel and Add are rows under the Add buttons, and Remove asks for a second Enter. The form lives in the
 * page state under "usage-sources" (in memory only; the key is never written anywhere but the patch).
 */
import {
  addUsageSourcePatch,
  canSaveUsageSource,
  describeUsageSource,
  removeUsageSourcePatch,
  type UsageSourceKind,
} from "../../state/usageSources.ts";
import type { SettingRow } from "./catalog.ts";
import { info, row, section, type PageContext } from "./providerPage.ts";

const SECTION_KEY = "usage-sources";

interface UsageSourcesPageState {
  /** The environment the form belongs to: web's section remounts per environment. */
  readonly environmentId: string;
  readonly adding: UsageSourceKind | null;
  readonly url: string;
  readonly key: string;
  readonly label: string;
  /** A source id whose Remove waits for confirmation. */
  readonly removing: string | null;
}

const IDLE = (environmentId: string): UsageSourcesPageState => ({ environmentId, adding: null, url: "", key: "", label: "", removing: null });

function readState(context: PageContext): UsageSourcesPageState {
  const saved = context.view.state.sections[SECTION_KEY] as UsageSourcesPageState | undefined;
  return saved?.environmentId === context.environmentId ? saved : IDLE(context.environmentId);
}

function writeState(context: PageContext, next: UsageSourcesPageState): void {
  context.view.update({ sections: { ...context.view.state.sections, [SECTION_KEY]: next } });
}

const FORM_ID = (field: string) => `providers:usage-source-form:${field}`;

export function usageSourceRows(context: PageContext): SettingRow[] {
  const { actions, environmentId, view } = context;
  const sources = context.settings.usageLimitSources;
  const state = readState(context);
  const rows: SettingRow[] = [section("usage-providers", "Usage providers")];

  if (!context.readOnly) {
    const open = (kind: UsageSourceKind) => {
      writeState(context, { ...IDLE(environmentId), adding: kind });
      view.focusRow(FORM_ID("url"));
    };
    rows.push(
      row({
        id: "providers:action:usage-source-add-hub",
        label: "Add hub",
        valueText: "Add",
        description: "Show the quota of the accounts a CLIProxyAPI hub pools.",
        searchTerms: ["usage sources CLIProxyAPI CLI proxy hub quota subscription limits management key add"],
        run: () => open("cliproxy"),
      }),
      row({
        id: "providers:action:usage-source-add-http",
        label: "Add HTTP source",
        valueText: "Add",
        description: "Read quotas from an HTTP endpoint.",
        searchTerms: ["usage sources http quota endpoint bearer token add"],
        run: () => open("http"),
      }),
    );
  }

  if (!context.readOnly && state.adding !== null) rows.push(...addForm(context, state, state.adding));

  const entries = Object.entries(sources);
  if (entries.length === 0) rows.push(info("usage-sources-empty", "No usage sources configured."));
  for (const [id, source] of entries) {
    const { title, description } = describeUsageSource(source);
    if (context.readOnly) {
      rows.push(row({ id: `providers:usage-source:${id}`, kind: "info", label: title, description, searchTerms: [title, description, "usage source"] }));
      continue;
    }
    if (state.removing !== id) {
      rows.push(
        row({
          id: `providers:usage-source:${id}`,
          label: title,
          valueText: "Remove",
          description,
          searchTerms: [title, description, "usage source remove"],
          run: () => {
            writeState(context, { ...state, removing: id });
            view.focusRow(`providers:usage-source-confirm:${id}`);
          },
        }),
      );
      continue;
    }
    rows.push(
      info(`usage-source-question:${id}`, `Remove ${title}?`, {
        description: "The saved connection and its credentials are removed from this environment.",
      }),
      row({
        id: `providers:usage-source-confirm:${id}`,
        label: "Yes, remove it",
        valueText: "Remove",
        description: "Confirm",
        run: () => {
          writeState(context, { ...state, removing: null });
          void actions.updateEnvironmentSettings?.(removeUsageSourcePatch(id), environmentId);
        },
      }),
      row({
        id: `providers:usage-source-cancel:${id}`,
        label: "No, keep it",
        valueText: "Cancel",
        description: "Keep the source as it is.",
        run: () => {
          writeState(context, { ...state, removing: null });
          view.focusRow(`providers:usage-source:${id}`);
        },
      }),
    );
  }
  return rows;
}

/** Web's dialog: Hub or Endpoint URL, Management key or Bearer token, optional Label, Cancel and Add. */
function addForm(context: PageContext, state: UsageSourcesPageState, kind: UsageSourceKind): SettingRow[] {
  const { environmentId, environmentLabel, view } = context;
  const http = kind === "http";
  const draft = { kind, url: state.url, key: state.key, label: state.label };
  const set = (patch: Partial<UsageSourcesPageState>) => writeState(context, { ...state, ...patch });
  const close = () => writeState(context, IDLE(environmentId));
  const canSave = canSaveUsageSource(draft);
  return [
    section(
      "usage-source-form",
      http ? "Add an HTTP quota source" : "Add a CLIProxyAPI hub",
      http
        ? `Read quotas from an endpoint on ${environmentLabel}.`
        : `Show the quota of every Codex, Claude, and Grok account the hub pools, next to the providers on ${environmentLabel}. The key stays on that server.`,
    ),
    row({
      id: FORM_ID("url"),
      kind: "text",
      label: http ? "Endpoint URL" : "Hub URL",
      valueText: state.url,
      textValue: state.url,
      description: "e.g. https://hub.example.ts.net:8318",
      searchTerms: ["usage source url"],
      saveText: (value: string) => set({ url: value }),
    }),
    row({
      id: FORM_ID("key"),
      kind: "text",
      label: http ? "Bearer token (optional)" : "Management key",
      valueText: state.key.length > 0 ? "Set" : "",
      textValue: state.key,
      secretInput: true,
      searchTerms: ["usage source key token"],
      saveText: (value: string) => set({ key: value }),
      ...(state.key.length > 0 ? { reset: () => set({ key: "" }) } : {}),
    }),
    row({
      id: FORM_ID("label"),
      kind: "text",
      label: "Label (optional)",
      valueText: state.label,
      textValue: state.label,
      description: "Defaults to the hub's host name",
      searchTerms: ["usage source label"],
      saveText: (value: string) => set({ label: value }),
    }),
    row({
      id: FORM_ID("save"),
      label: http ? "Add source" : "Add hub",
      valueText: "Save",
      description: canSave ? undefined : http ? "Enter an http(s) URL without credentials." : "Enter the hub URL and its management key.",
      ...(canSave
        ? {
            run: () => {
              void context.actions.updateEnvironmentSettings?.(addUsageSourcePatch(draft, context.settings.usageLimitSources), environmentId);
              close();
              view.focusRow(http ? "providers:action:usage-source-add-http" : "providers:action:usage-source-add-hub");
            },
          }
        : { readOnly: true }),
    }),
    row({
      id: FORM_ID("cancel"),
      label: "Cancel",
      valueText: "Cancel",
      run: () => {
        close();
        view.focusRow(http ? "providers:action:usage-source-add-http" : "providers:action:usage-source-add-hub");
      },
    }),
  ];
}
