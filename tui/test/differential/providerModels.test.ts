/** The Models section's ordering, compared with web's modelOrdering.ts and modelSelection.ts. */
import { describe, expect, test } from "bun:test";

import * as tui from "../../src/state/providerModels.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<{ sortModelsForProviderInstance: typeof tui.sortModelsForProviderInstance }>("modelOrdering.ts");
const webSelection = await importWebLogic<{ MAX_CUSTOM_MODEL_LENGTH: number }>("modelSelection.ts");

const models = ["a", "b", "c", "d", "e"].map((slug) => ({ slug }));

describe("sorting an instance's models", () => {
  const cases: [string, Parameters<typeof tui.sortModelsForProviderInstance>[1]][] = [
    ["as reported", undefined],
    ["by the saved order", { modelOrder: ["c", "a"] }],
    ["a saved order naming models the provider no longer reports", { modelOrder: ["zz", "e", "yy", "b"] }],
    ["favourites ungrouped keep their place", { favoriteModels: new Set(["d"]), modelOrder: ["b"] }],
    ["favourites grouped first", { favoriteModels: new Set(["d", "b"]), groupFavorites: true }],
    ["favourites grouped, then the saved order within each group", { favoriteModels: ["e", "a"], groupFavorites: true, modelOrder: ["e", "c", "a", "d"] }],
    ["favourites as a list", { favoriteModels: ["c"], groupFavorites: true }],
  ];
  for (const [name, options] of cases) {
    test(name, () => {
      expect(tui.sortModelsForProviderInstance(models, options).map((model) => model.slug)).toEqual(
        web.sortModelsForProviderInstance(models, options).map((model) => model.slug),
      );
    });
  }

  test("custom model slugs share web's length limit", () => {
    expect(tui.MAX_CUSTOM_MODEL_LENGTH).toBe(webSelection.MAX_CUSTOM_MODEL_LENGTH);
  });
});
