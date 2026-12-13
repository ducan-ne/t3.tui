/**
 * The editor's native session and agent provider management for ACP registry agents
 * (web AcpSessionManagementSection.tsx, shown by ProviderInstanceCard.tsx for a live provider whose
 * driver is `acpRegistry`). The data and commands live in state/acpSessions.ts; the page's own state
 * (the chosen project and a pending Delete or Disable confirm) lives under the "acp-sessions" key.
 */
import type { AcpRegistryConfigurableProvider, AcpRegistrySession } from "../../t3-bridge/index.ts";
import {
  acpScopeKey,
  acpSessionNeedsImport,
  emptyAcpSessionsView,
  type AcpProviderDraft,
  type AcpSessionsScope,
} from "../../state/acpSessions.ts";
import type { ProviderInstanceListRow } from "../../state/providerSettings.ts";
import type { SettingRow } from "./catalog.ts";
import { info, row, section, type InstancePresentation, type PageContext } from "./providerPage.ts";

const PAGE_KEY = "acp-sessions";

type Confirm =
  | { readonly kind: "delete-session"; readonly instanceId: string; readonly sessionId: string }
  | { readonly kind: "disable-provider"; readonly instanceId: string; readonly providerId: string };

interface AcpPageState {
  /** The project chosen in either picker; the first project when it is unset or gone. */
  readonly projectId: string | null;
  readonly confirm: Confirm | null;
}

function readPageState(context: PageContext): AcpPageState {
  const stored = context.view.state.sections[PAGE_KEY] as Partial<AcpPageState> | undefined;
  return { projectId: stored?.projectId ?? null, confirm: stored?.confirm ?? null };
}

export function acpSessionRows(
  context: PageContext,
  listRow: ProviderInstanceListRow,
  presentation: InstancePresentation,
): SettingRow[] {
  const live = presentation.live;
  if (live === undefined || String(live.driver) !== "acpRegistry") return [];
  const { actions, environmentId, state, view } = context;
  const controller = actions.acpSessions;
  const instanceId = listRow.instanceId;

  const nativeSessions = live.nativeSessions;
  const canList = nativeSessions?.canList === true;
  const canImport = nativeSessions?.canLoad === true || nativeSessions?.canResume === true;
  const canDelete = nativeSessions?.canDelete === true;
  const canLogout = live.auth.canLogout === true && !live.setup?.canAuthenticate;
  const canConfigureProviders = live.configurableProviders === true;
  if (!canList && !canLogout && !canConfigureProviders) return [];

  const projects = state.projects.filter((project) => project.environmentId === String(environmentId));
  const page = readPageState(context);
  const projectId = (projects.find((project) => project.id === page.projectId)?.id ?? projects[0]?.id ?? null) as
    | AcpSessionsScope["projectId"]
    | null;
  const scope: AcpSessionsScope = { environmentId, instanceId: instanceId as AcpSessionsScope["instanceId"], projectId };
  const data = state.acpSessions?.key === acpScopeKey(scope) ? state.acpSessions : emptyAcpSessionsView(scope);

  const canRead = context.summary?.orchestrationReadAllowed === true;
  const canOperate = context.summary?.orchestrationOperateAllowed === true;
  const readOnly = context.readOnly;
  const busy =
    data.loading ||
    data.importingSessionId !== null ||
    data.deletingSessionId !== null ||
    data.loadingProviders ||
    data.savingProviderId !== null;
  const id = (...parts: string[]) => ["providers", "acp", instanceId, ...parts].join(":");
  const setPage = (next: Partial<AcpPageState>) =>
    view.update({ sections: { ...view.state.sections, [PAGE_KEY]: { ...page, ...next } } });
  const confirm = page.confirm !== null && page.confirm.instanceId === instanceId ? page.confirm : null;

  const projectPicker = (label: string, rowId: string): SettingRow => {
    const index = Math.max(0, projects.findIndex((project) => project.id === projectId));
    return row({
      id: id(rowId),
      kind: "choice",
      label,
      valueText: projects[index]?.title ?? "",
      choiceLabels: projects.map((project) => project.title),
      searchTerms: ["acp project workspace", label],
      ...(!canRead || busy
        ? { readOnly: true }
        : {
            run: (direction: 1 | -1) => {
              const next = projects[(index + direction + projects.length) % projects.length];
              if (next !== undefined) setPage({ projectId: next.id });
            },
          }),
    });
  };

  const rows: SettingRow[] = [];
  if (canList || canLogout) {
    rows.push(
      section(`acp-sessions:${instanceId}`, "Native sessions", "Resume agent-owned conversations as T3 threads."),
    );
    if (canList && projects.length === 0) rows.push(info(`acp-no-project:${instanceId}`, "Add a project before importing sessions."));
    if (canLogout) {
      rows.push(
        row({
          id: id("logout"),
          label: "Log out",
          valueText: data.loggingOut ? "Logging out" : "Log out",
          description: "Sign out of this agent.",
          searchTerms: ["acp agent logout sign out"],
          ...(readOnly || data.loggingOut || controller === undefined
            ? { readOnly: true }
            : { run: () => void controller.logout(scope) }),
        }),
      );
    }
    if (canList && projects.length > 0) {
      rows.push(
        projectPicker("Project for ACP sessions", "project-sessions"),
        row({
          id: id("list-sessions"),
          label: data.loading ? "Loading" : data.sessions.length === 0 ? "List sessions" : "Refresh",
          valueText: data.loading ? "Loading" : data.sessions.length === 0 ? "List sessions" : "Refresh",
          description: "Lists the agent's native sessions for the chosen project's workspace.",
          searchTerms: ["acp native sessions list refresh"],
          ...(!canRead || data.loading || projectId === null || controller === undefined
            ? { readOnly: true }
            : { run: () => void controller.listSessions(scope) }),
        }),
      );
    }
    if (canList && (data.sessions.length > 0 || data.nextCursor !== null)) {
      for (const session of data.sessions) {
        rows.push(...sessionRows(session));
      }
      const cursor = data.nextCursor;
      if (cursor !== null) {
        rows.push(
          row({
            id: id("load-more"),
            label: "Load more",
            valueText: data.loading ? "Loading" : "Load more",
            searchTerms: ["acp native sessions load more"],
            ...(!canRead || data.loading || controller === undefined
              ? { readOnly: true }
              : { run: () => void controller.listSessions(scope, cursor) }),
          }),
        );
      }
    }
  }

  function sessionRows(session: AcpRegistrySession): SettingRow[] {
    const needsImport = acpSessionNeedsImport(session);
    const importable = canOperate && canImport && needsImport && data.importingSessionId === null;
    const deletable =
      canDelete && canOperate && session.importedThreadId === null && data.deletingSessionId === null;
    const title = session.title ?? session.sessionId;
    const rowId = id("session", session.sessionId);
    const awaiting = confirm?.kind === "delete-session" && confirm.sessionId === session.sessionId;
    const sessionRow = row({
      id: rowId,
      label: title,
      valueText: !needsImport
        ? "Imported"
        : data.importingSessionId === session.sessionId
          ? "Importing"
          : data.deletingSessionId === session.sessionId
            ? "Deleting"
            : "Import",
      description: session.sessionId,
      searchTerms: ["acp native session import delete", title, session.sessionId],
      ...(controller === undefined || (!importable && !deletable)
        ? { readOnly: true }
        : {
            ...(importable ? { run: () => void controller.importSession(scope, session) } : {}),
            ...(deletable
              ? {
                  secondary: {
                    key: "d",
                    label: "Delete",
                    run: () => {
                      setPage({ confirm: { kind: "delete-session", instanceId, sessionId: session.sessionId } });
                      view.focusRow(id("confirm"));
                    },
                  },
                }
              : {}),
          }),
    });
    if (!awaiting || controller === undefined) return [sessionRow];
    return [
      sessionRow,
      info(`acp-confirm-question:${instanceId}`, `Permanently delete native ACP session "${title}"?`, {
        description: "The agent deletes the session; this cannot be undone.",
      }),
      row({
        id: id("confirm"),
        label: "Yes, delete it",
        valueText: "Delete",
        description: "Confirm",
        run: () => {
          setPage({ confirm: null });
          void controller.deleteSession(scope, session);
        },
      }),
      row({
        id: id("confirm-cancel"),
        label: "No, keep it",
        valueText: "Cancel",
        description: "Keep the session.",
        run: () => {
          setPage({ confirm: null });
          view.focusRow(rowId);
        },
      }),
    ];
  }

  if (canConfigureProviders) {
    rows.push(
      section(`acp-providers:${instanceId}`, "Agent providers", "Configure non-secret routing. Headers are write-only."),
      row({
        id: id("list-providers"),
        label: data.loadingProviders ? "Loading" : data.providers.length === 0 ? "List providers" : "Refresh",
        valueText: data.loadingProviders ? "Loading" : data.providers.length === 0 ? "List providers" : "Refresh",
        description: "Lists the agent's configurable model providers for the chosen project.",
        searchTerms: ["acp agent providers list refresh"],
        ...(!canRead || data.loadingProviders || data.savingProviderId !== null || projectId === null || controller === undefined
          ? { readOnly: true }
          : { run: () => void controller.listProviders(scope) }),
      }),
    );
    if (!canList && projects.length > 1) rows.push(projectPicker("Project for ACP providers", "project-providers"));
    for (const provider of data.providers) rows.push(...providerRows(provider));
  }

  function providerRows(provider: AcpRegistryConfigurableProvider): SettingRow[] {
    const draft: AcpProviderDraft = data.drafts[provider.providerId] ?? {
      apiType: provider.current?.apiType ?? provider.supported[0] ?? "",
      baseUrl: provider.current?.baseUrl ?? "",
      headers: "",
    };
    const name = provider.providerId;
    const frozen = readOnly || data.savingProviderId !== null || controller === undefined;
    const saving = data.savingProviderId === name;
    const awaiting = confirm?.kind === "disable-provider" && confirm.providerId === name;
    const saveRow = row({
      id: id("provider", name, "save"),
      label: `Save ${name}`,
      valueText: saving ? "Saving" : "Save",
      description: "Saves the protocol, base URL and headers for this provider.",
      searchTerms: ["acp provider save", name],
      ...(frozen || data.loadingProviders || draft.apiType.length === 0 || draft.baseUrl.length === 0
        ? { readOnly: true }
        : { run: () => void controller.saveProvider(scope, provider) }),
    });
    const supported = provider.supported;
    const protocolIndex = Math.max(0, supported.indexOf(draft.apiType));
    const rows: SettingRow[] = [
      info(`acp-provider:${instanceId}:${name}`, name, {
        valueText: `${provider.current === null ? "Disabled" : "Configured"}${provider.required ? " · Required" : ""}`,
      }),
      row({
        id: id("provider", name, "protocol"),
        kind: "choice",
        label: `${name} protocol`,
        valueText: draft.apiType,
        choiceLabels: supported,
        searchTerms: ["acp provider protocol api type", name],
        ...(frozen || supported.length === 0
          ? { readOnly: true }
          : {
              run: (direction: 1 | -1) => {
                const next = supported[(protocolIndex + direction + supported.length) % supported.length];
                if (next !== undefined) controller.updateDraft(scope, name, { apiType: next });
              },
            }),
      }),
      row({
        id: id("provider", name, "base-url"),
        kind: "text",
        label: `${name} base URL`,
        valueText: draft.baseUrl,
        textValue: draft.baseUrl,
        description: "https://api.example.com",
        searchTerms: ["acp provider base url", name],
        ...(frozen ? { readOnly: true } : { saveText: (value: string) => controller.updateDraft(scope, name, { baseUrl: value }) }),
      }),
      row({
        id: id("provider", name, "headers"),
        kind: "text",
        label: `${name} write-only headers JSON`,
        valueText: draft.headers.length > 0 ? "Entered" : "",
        textValue: draft.headers,
        description: 'Write-only headers JSON, e.g. {"Authorization":"Bearer …"}',
        searchTerms: ["acp provider headers json write-only", name],
        secretInput: true,
        ...(frozen ? { readOnly: true } : { saveText: (value: string) => controller.updateDraft(scope, name, { headers: value }) }),
      }),
      saveRow,
    ];
    if (provider.required || provider.current === null) return rows;
    const disableId = id("provider", name, "disable");
    if (!awaiting || controller === undefined) {
      rows.push(
        row({
          id: disableId,
          label: `Disable ${name}`,
          valueText: "Disable",
          description: "Removes this provider's routing from the agent.",
          searchTerms: ["acp provider disable", name],
          ...(frozen || data.loadingProviders
            ? { readOnly: true }
            : {
                run: () => {
                  setPage({ confirm: { kind: "disable-provider", instanceId, providerId: name } });
                  view.focusRow(id("confirm"));
                },
              }),
        }),
      );
      return rows;
    }
    rows.push(
      info(`acp-confirm-question:${instanceId}`, `Disable ACP provider "${name}"?`),
      row({
        id: id("confirm"),
        label: "Yes, disable it",
        valueText: "Disable",
        description: "Confirm",
        run: () => {
          setPage({ confirm: null });
          void controller.disableProvider(scope, provider);
        },
      }),
      row({
        id: id("confirm-cancel"),
        label: "No, keep it",
        valueText: "Cancel",
        description: "Keep the provider as it is.",
        run: () => {
          setPage({ confirm: null });
          view.focusRow(disableId);
        },
      }),
    );
    return rows;
  }

  return rows;
}
