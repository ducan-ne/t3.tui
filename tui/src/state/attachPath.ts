/**
 * Path completion for the attach dialog. A terminal has no native file picker, so the dialog is a path
 * prompt over this machine's filesystem: what is typed names a directory (up to the last `/`) and a prefix
 * of the entries in it.
 */
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";

export interface AttachPathEntry {
  readonly name: string;
  readonly isDirectory: boolean;
}

export interface AttachQuery {
  /** The typed directory, as typed (`~/src/`), or "" for none. */
  readonly directory: string;
  /** What follows the last `/`: the prefix entries must start with. */
  readonly filter: string;
}

export function splitAttachQuery(query: string): AttachQuery {
  const slash = query.lastIndexOf("/");
  return slash === -1 ? { directory: "", filter: query } : { directory: query.slice(0, slash + 1), filter: query.slice(slash + 1) };
}

/** The absolute path a typed one names: `~` is the home folder, a relative path starts at `cwd`. */
export function resolveAttachPath(query: string, cwd: string = process.cwd(), home: string = homedir()): string {
  const trimmed = query.trim();
  const expanded = trimmed === "~" || trimmed.startsWith("~/") ? `${home}${trimmed.slice(1)}` : trimmed;
  return resolvePath(cwd, expanded);
}

/** The entries of the typed directory that match the typed prefix, folders first. Dotfiles show once the prefix starts with a dot. */
export function listAttachEntries(
  query: string,
  options: {
    readonly directoriesOnly: boolean;
    readonly cwd?: string;
    readonly read?: (directory: string) => readonly AttachPathEntry[];
  },
): readonly AttachPathEntry[] {
  const { directory, filter } = splitAttachQuery(query);
  const absolute = resolveAttachPath(directory === "" ? "." : directory, options.cwd);
  let entries: readonly AttachPathEntry[];
  try {
    entries =
      options.read?.(absolute) ??
      readdirSync(absolute, { withFileTypes: true }).map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }));
  } catch {
    return [];
  }
  const prefix = filter.toLowerCase();
  return entries
    .filter((entry) => (options.directoriesOnly ? entry.isDirectory : true))
    .filter((entry) => (filter.startsWith(".") || !entry.name.startsWith(".")) && entry.name.toLowerCase().startsWith(prefix))
    .toSorted((left, right) => Number(right.isDirectory) - Number(left.isDirectory) || left.name.localeCompare(right.name));
}

/** The query that names `entry` in the typed directory: a folder ends in `/`, ready to be browsed. */
export function queryForEntry(query: string, entry: AttachPathEntry): string {
  return `${splitAttachQuery(query).directory}${entry.name}${entry.isDirectory ? "/" : ""}`;
}

/** Tab: completes the highlighted entry, else the longest shared prefix of the matches (and the entry itself when only one matches). */
export function completeAttachQuery(query: string, entries: readonly AttachPathEntry[], highlighted: number): string | null {
  const picked = highlighted >= 0 ? entries[highlighted] : undefined;
  if (picked !== undefined) return queryForEntry(query, picked);
  if (entries.length === 0) return null;
  if (entries.length === 1) return queryForEntry(query, entries[0]!);
  let common = entries[0]!.name;
  for (const entry of entries) {
    let length = 0;
    while (length < common.length && length < entry.name.length && common[length]!.toLowerCase() === entry.name[length]!.toLowerCase()) length += 1;
    common = common.slice(0, length);
  }
  const { directory, filter } = splitAttachQuery(query);
  return common.length > filter.length ? `${directory}${common}` : null;
}

/** Backspace on a trailing `/` walks up one folder instead of deleting the separator. */
export function parentAttachQuery(query: string): string | null {
  if (!query.endsWith("/") || query === "/" || query === "~/") return null;
  const trimmed = query.slice(0, -1);
  const slash = trimmed.lastIndexOf("/");
  return slash === -1 ? "" : trimmed.slice(0, slash + 1);
}
