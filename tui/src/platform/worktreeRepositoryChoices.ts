/**
 * The repositories chosen for new worktree threads and the base branch named for plain project folders, per
 * project. Web keeps both in localStorage (`worktreeRepositoryChoiceStore.ts`, `t3code:worktree-repository-choices:v1`);
 * the TUI keeps the same document in its own config directory.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { resolveTuiConfigDir } from "./index.ts";

const FILE = "worktree-repository-choices.json";

export interface WorktreeRepositoryChoiceDocument {
  /** Per project, the repositories last chosen for a new worktree thread. */
  readonly chosenByProject: Readonly<Record<string, readonly string[]>>;
  /** Per project, the branch its repositories start from where they have it. */
  readonly baseBranchByProject: Readonly<Record<string, string>>;
}

export const EMPTY_WORKTREE_REPOSITORY_CHOICES: WorktreeRepositoryChoiceDocument = { chosenByProject: {}, baseBranchByProject: {} };

function record<T>(value: unknown, accept: (entry: unknown) => T | undefined): Record<string, T> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) => {
      const accepted = accept(entry);
      return accepted === undefined ? [] : [[key, accepted] as const];
    }),
  );
}

export function readWorktreeRepositoryChoices(env: NodeJS.ProcessEnv = process.env): WorktreeRepositoryChoiceDocument {
  try {
    const path = join(resolveTuiConfigDir(env), FILE);
    if (!existsSync(path)) return EMPTY_WORKTREE_REPOSITORY_CHOICES;
    const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return {
      chosenByProject: record(value.chosenByProject, (entry) =>
        Array.isArray(entry) && entry.every((item) => typeof item === "string") ? (entry as string[]) : undefined,
      ),
      baseBranchByProject: record(value.baseBranchByProject, (entry) => (typeof entry === "string" ? entry : undefined)),
    };
  } catch {
    return EMPTY_WORKTREE_REPOSITORY_CHOICES;
  }
}

/** Best effort, as web's localStorage write: a failure only means the choice is not remembered next time. */
export function writeWorktreeRepositoryChoices(document: WorktreeRepositoryChoiceDocument, env: NodeJS.ProcessEnv = process.env): void {
  try {
    const path = join(resolveTuiConfigDir(env), FILE);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(document)}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
  } catch {
    // Not remembering is harmless.
  }
}
