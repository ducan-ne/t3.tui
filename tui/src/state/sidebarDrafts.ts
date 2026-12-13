/**
 * The unsent drafts the sidebar lists, as web's `SidebarDraftBlock` does (`useSidebarDrafts`, the row's
 * preview, the draft menu). A draft is listed once it holds something the user wrote (text or attachments),
 * newest first; the open draft keeps the row it had when it was opened, so typing in it never moves its
 * row or its jump number.
 *
 * Differences a terminal forces: the TUI keeps a draft's text in the composer draft store and its
 * attachments in the composer's attachment store, and has no per-draft terminals, so a draft listed only
 * for its terminal does not exist here.
 */
import type { AttachmentsSnapshot } from "./composerAttachments.ts";
import type { DraftThreadSession } from "./draftThreads.ts";
import type { ActiveDraftViewState, ProjectSummary, TuiAppState } from "../ui/types.ts";

export interface SidebarDraft {
  readonly draftId: string;
  readonly projectId: string;
  readonly environmentId: string;
  readonly projectTitle: string;
  readonly createdAt: string;
  /** The first line of the prompt, or how many attachments the draft holds. */
  readonly preview: string;
  readonly workspacePath: string | null;
  readonly branch: string | null;
  /** The draft as the view shows it, so opening the row is `setActiveDraft(view)`. */
  readonly view: ActiveDraftViewState;
}

/** What the host knows of the drafts: the sessions, and what each draft's composer holds. */
export interface SidebarDraftSource {
  readonly sessions: readonly DraftThreadSession[];
  readonly textOf: (draftId: string) => string;
  readonly attachmentCountOf: (draftId: string) => number;
  readonly viewOf: (session: DraftThreadSession) => ActiveDraftViewState;
  readonly projects: readonly Pick<ProjectSummary, "id" | "environmentId" | "title" | "workspaceRoot">[];
}

/** The host's side of the sidebar's draft rows (`T3AppRenderOptions.sidebarDrafts`). */
export interface SidebarDraftsHost {
  /** The drafts and what their composers hold, as of `state`. */
  source(state: TuiAppState): SidebarDraftSource;
  discard(draftId: string): void;
}

/** What `composerDraftHasUserContent` counts: a prompt that is not blank, or any attachment. */
export function draftHasUserContent(composer: { readonly text: string; readonly attachmentCount: number }): boolean {
  return composer.text.trim().length > 0 || composer.attachmentCount > 0;
}

/** The row's title: the first line of the prompt, else `N attachment(s)` (web's `gt` plural). */
export function draftPreview(composer: { readonly text: string; readonly attachmentCount: number }): string {
  const firstLine = composer.text.trim().split("\n", 1)[0] ?? "";
  if (firstLine.length > 0) return firstLine;
  return composer.attachmentCount === 1 ? "1 attachment" : `${composer.attachmentCount} attachments`;
}

/** The attachments each draft holds, by draft id, from the composer's attachment snapshot. */
export function draftAttachmentCounts(snapshot: AttachmentsSnapshot): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  const add = (key: string, count: number) => {
    if (!key.startsWith("draft:") || count === 0) return;
    const draftId = key.slice("draft:".length);
    counts[draftId] = (counts[draftId] ?? 0) + count;
  };
  for (const [key, entry] of Object.entries(snapshot.drafts)) add(key, entry.attachments.length);
  for (const [key, preparing] of Object.entries(snapshot.preparing)) add(key, preparing.length);
  return counts;
}

interface FrozenRouteDraft {
  readonly draftId: string | null;
  readonly composer: { readonly text: string; readonly attachmentCount: number } | null;
}

/** Web's `useSidebarDrafts` over the TUI's stores; one per sidebar, because it remembers the open draft's content. */
export function createSidebarDraftList() {
  let frozen: FrozenRouteDraft = { draftId: null, composer: null };
  return {
    list(input: {
      readonly source: SidebarDraftSource;
      /** `project key` (`environmentId:projectId`) of every project the sidebar is scoped to; null for all. */
      readonly scopedProjectKeys: ReadonlySet<string> | null;
      readonly routeDraftId: string | null;
    }): readonly SidebarDraft[] {
      const { source, routeDraftId } = input;
      const composerOf = (draftId: string) => ({
        text: source.textOf(draftId),
        attachmentCount: source.attachmentCountOf(draftId),
      });
      if (frozen.draftId !== routeDraftId) {
        const arrival = routeDraftId === null ? null : composerOf(routeDraftId);
        frozen = { draftId: routeDraftId, composer: arrival !== null && draftHasUserContent(arrival) ? arrival : null };
      }
      const listed: SidebarDraft[] = [];
      for (const session of source.sessions) {
        const draftId = String(session.draftId);
        if (
          input.scopedProjectKeys !== null &&
          !input.scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)
        ) {
          continue;
        }
        const composer = draftId === routeDraftId ? frozen.composer : composerOf(draftId);
        if (composer === null || !draftHasUserContent(composer)) continue;
        const project = source.projects.find(
          (candidate) => candidate.id === String(session.projectId) && candidate.environmentId === String(session.environmentId),
        );
        listed.push({
          draftId,
          projectId: String(session.projectId),
          environmentId: String(session.environmentId),
          projectTitle: project?.title ?? String(session.projectId),
          createdAt: session.createdAt,
          preview: draftPreview(composer),
          workspacePath: session.worktreePath ?? project?.workspaceRoot ?? null,
          branch: session.branch,
          view: source.viewOf(session),
        });
      }
      return listed.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    },
  };
}
