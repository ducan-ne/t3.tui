/**
 * Which tracked repositories a new worktree thread takes: web's `WorktreeRepositoriesControl.tsx` and
 * `worktreeRepositoryChoiceStore.ts`, on `@t3tools/client-runtime/state/thread-repositories`
 * (`worktreeRepositoryChoices`, `resolveWorktreeRepositorySelection`), which is reused as it is. The choice
 * lives with the draft and is remembered per project; until the user makes one, the server's default applies.
 */
import { T3Shared, T3State } from "../t3-bridge/index.ts";
import type { WorktreeRepositoryChoiceDocument } from "../platform/worktreeRepositoryChoices.ts";

type Choice = T3State.ThreadRepositoriesState.WorktreeRepositoryChoice;

/** A checklist this long gets a filter (web `FILTER_ABOVE_CHOICES`). */
export const FILTER_ABOVE_CHOICES = 8;

export interface WorktreeRepositoryChoices extends WorktreeRepositoryChoiceDocument {
  /** The repositories chosen on each draft thread, by draft id; undefined until the draft's first choice. */
  readonly draftChosen: Readonly<Record<string, readonly string[]>>;
}

export const projectChoiceKey = (project: { readonly environmentId: string; readonly id: string }): string =>
  `${project.environmentId}\u0000${project.id}`;

export function initialWorktreeRepositoryChoices(document: WorktreeRepositoryChoiceDocument): WorktreeRepositoryChoices {
  return { ...document, draftChosen: {} };
}

/** Web's `choose`: stored in the draft and remembered for the project. */
export function chooseWorktreeRepositories(
  store: WorktreeRepositoryChoices,
  project: { readonly environmentId: string; readonly id: string },
  draftId: string,
  paths: readonly string[],
): WorktreeRepositoryChoices {
  return {
    ...store,
    draftChosen: { ...store.draftChosen, [draftId]: paths },
    chosenByProject: { ...store.chosenByProject, [projectChoiceKey(project)]: paths },
  };
}

/** Web's `setWorktreeBaseBranch`. */
export function setWorktreeBaseBranch(
  store: WorktreeRepositoryChoices,
  project: { readonly environmentId: string; readonly id: string },
  baseBranch: string,
): WorktreeRepositoryChoices {
  return { ...store, baseBranchByProject: { ...store.baseBranchByProject, [projectChoiceKey(project)]: baseBranch } };
}

/** Web's `readWorktreeBaseBranch`: empty until the user names one. */
export function worktreeBaseBranch(store: WorktreeRepositoryChoices, project: { readonly environmentId: string; readonly id: string }): string {
  return store.baseBranchByProject[projectChoiceKey(project)] ?? "";
}

export interface WorktreeRepositoriesView {
  readonly choices: readonly Choice[];
  readonly selected: readonly string[];
  /** The chip's text: `All repositories`, `2 repositories`, `Choose repositories`. */
  readonly label: string;
  /** Nothing is chosen only because the project tracks too many to take them all by default. */
  readonly needsChoice: boolean;
  /** `bootstrap.prepareWorktree.repositories`: undefined until the user chooses, so the server applies its default. */
  readonly strategyRepositories: ReadonlyArray<{ readonly path: string }> | undefined;
  /** A plain project folder has no branch picker of its own, so the base branch is named here. */
  readonly offersBaseBranch: boolean;
  readonly baseBranch: string;
  /** Whether the user has chosen on this draft or for this project (web's `chosen !== undefined`). */
  readonly chosen: boolean;
}

/**
 * The control's view for a new worktree draft; null when it is hidden: folders still loading or unreadable,
 * or no repository to choose.
 */
export function deriveWorktreeRepositoriesView(input: {
  readonly folders: ReadonlyArray<{ readonly path: string; readonly name: string; readonly state: string; readonly hasCommits?: boolean }> | null;
  readonly projectRoot: string;
  readonly project: { readonly environmentId: string; readonly id: string };
  readonly draftId: string;
  readonly store: WorktreeRepositoryChoices;
  readonly offersBaseBranch: boolean;
}): WorktreeRepositoriesView | null {
  if (input.folders === null) return null;
  const choices = T3State.ThreadRepositoriesState.worktreeRepositoryChoices({ folders: input.folders as never, projectRoot: input.projectRoot });
  if (choices.length === 0) return null;
  const chosen = input.store.draftChosen[input.draftId] ?? input.store.chosenByProject[projectChoiceKey(input.project)];
  const selection = T3State.ThreadRepositoriesState.resolveWorktreeRepositorySelection({ choices, chosen });
  return {
    choices,
    selected: selection.selected,
    label: selection.label,
    needsChoice: selection.needsChoice,
    strategyRepositories: selection.strategyRepositories,
    offersBaseBranch: input.offersBaseBranch,
    baseBranch: worktreeBaseBranch(input.store, input.project),
    chosen: chosen !== undefined,
  };
}

/** Web's `matchesFilter`. */
export function repositoryMatchesFilter(choice: Choice, filter: string): boolean {
  const fold = T3Shared.PathShared.foldSearchText;
  return fold(choice.name).includes(filter) || fold(choice.relativePath ?? choice.repositoryPath).includes(filter);
}

/** Web's visible list: the choices matching the folded, trimmed filter. */
export function filterRepositories(choices: readonly Choice[], rawFilter: string): readonly Choice[] {
  const filter = T3Shared.PathShared.foldSearchText(rawFilter.trim());
  return filter === "" ? choices : choices.filter((choice) => repositoryMatchesFilter(choice, filter));
}

/** Web's `onCheckedChange`: `choice` toggled, every other repository as it was, in the choices' order. */
export function toggleRepository(view: Pick<WorktreeRepositoriesView, "choices" | "selected">, repositoryPath: string, next: boolean): readonly string[] {
  const selected = new Set(view.selected);
  return view.choices.flatMap((candidate) =>
    (candidate.repositoryPath === repositoryPath ? next : selected.has(candidate.repositoryPath)) ? [candidate.repositoryPath] : [],
  );
}

export const selectAllRepositories = (view: Pick<WorktreeRepositoriesView, "choices">): readonly string[] =>
  view.choices.map((choice) => choice.repositoryPath);
