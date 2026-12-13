/**
 * Web's custom model save queue (apps/web/src/components/settings/customModelSaves.logic.ts). Each
 * save writes an instance's whole custom model list, so the next edit starts from the last list
 * sent until the config stream echoes it back.
 */
import { T3Shared } from "../t3-bridge/index.ts";

export type CustomModelDefinition = ReturnType<typeof T3Shared.ModelShared.readCustomModelEntries>[number];

export interface CustomModelSave {
  readonly models: readonly CustomModelDefinition[];
  /** The models as the config stream will read them back once this save lands. */
  readonly key: string;
  /** The server accepted it; only its echo is outstanding. */
  readonly replied?: true;
  /** Another writer changed the list while this save was in flight, so its echo may never come. */
  readonly raced?: true;
}

export const customModelsKey = (models: readonly CustomModelDefinition[]): string =>
  JSON.stringify(T3Shared.ModelShared.readCustomModelEntries(models.map(T3Shared.ModelShared.toCustomModelSetting)));

/**
 * Saves land in order, so an echo settles its save and every one before. The latest match wins
 * because the stream can coalesce repeats; any other change drops replied saves and marks in-flight ones raced.
 */
export function pendingCustomModelSaves(saves: readonly CustomModelSave[], storedKey: string): readonly CustomModelSave[] {
  const echoed = saves.findLastIndex((entry) => entry.key === storedKey);
  if (echoed >= 0) return saves.slice(echoed + 1);
  return saves.flatMap((entry) => (entry.replied ? [] : [{ ...entry, raced: true as const }]));
}

/** A failed or raced save is dropped; a successful one waits for its echo. */
export function settleCustomModelSave(
  saves: readonly CustomModelSave[],
  sent: CustomModelSave,
  saved: boolean,
): readonly CustomModelSave[] {
  return saves.flatMap((entry) =>
    entry.models !== sent.models ? [entry] : saved && !entry.raced ? [{ ...entry, replied: true as const }] : [],
  );
}
