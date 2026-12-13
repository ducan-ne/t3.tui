/**
 * The project's `t3.json` actions as web's `useT3ProjectFileState` reads them: the file comes from `projects.readFile`
 * (`allowMissing`), and only an untruncated, valid file gives actions.
 */
import { T3Shared, type ProjectReadFileResult, type T3ProjectFileScript } from "../t3-bridge/index.ts";

export const NO_PROJECT_FILE_SCRIPTS: readonly T3ProjectFileScript[] = [];

export function projectFileScriptsOf(result: ProjectReadFileResult | null): readonly T3ProjectFileScript[] {
  if (result === null || result.truncated) return NO_PROJECT_FILE_SCRIPTS;
  return T3Shared.T3ProjectFile.parseT3ProjectFile(result.contents)?.scripts ?? NO_PROJECT_FILE_SCRIPTS;
}
