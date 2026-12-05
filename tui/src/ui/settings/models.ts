import { Listbox, text, type Frame, type Rect } from "tui";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";

export function renderSettingsModels(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const providerOptions = state.settings.providerModels ?? [];
  const defaultProviderLabel = providerOptions.find(
    (option) => option.provider === state.settings.defaultProvider && option.model === state.settings.defaultModel,
  )?.providerLabel ?? state.settings.defaultProvider;
  const defaultLabel = defaultProviderLabel
    ? `${defaultProviderLabel} · ${state.settings.defaultModel ?? "not selected"}`
    : (state.settings.defaultModel ?? "not selected");
  text(frame, rect.x, rect.y, `Default model: ${defaultLabel}`, styles.text, rect);
  if (providerOptions.length === 0 && state.settings.availableModels.length === 0) {
    text(frame, rect.x, rect.y + 2, "No models reported by the server yet.", styles.muted, rect);
    return;
  }

  if (providerOptions.length > 0) {
    const valueOf = (option: (typeof providerOptions)[number]) => `${option.provider}\u0000${option.model}`;
    const selected =
      providerOptions.find(
        (option) =>
          option.model === state.settings.defaultModel &&
          (state.settings.defaultProvider === undefined || option.provider === state.settings.defaultProvider),
      ) ?? providerOptions.find((option) => option.model === state.settings.defaultModel);
    Listbox.Root(
      frame,
      {
        id: "t3-settings-model-list",
        label: "Models grouped by provider",
        items: providerOptions.map((option) => ({
          value: valueOf(option),
          label: `${option.providerLabel} · ${option.model}`,
        })),
        ...(selected ? { value: valueOf(selected) } : {}),
        onValueChange: (value) => {
          const option = providerOptions.find((candidate) => valueOf(candidate) === value);
          if (!option) return;
          if (actions.selectProviderModel) actions.selectProviderModel(option.provider, option.model);
          else actions.selectModel(option.model);
        },
      },
      (list) =>
        Listbox.Content(list, {
          x: rect.x,
          y: rect.y + 2,
          columns: rect.columns,
          rows: Math.max(0, rect.rows - 2),
        }),
    );
    return;
  }

  Listbox.Root(
    frame,
    {
      id: "t3-settings-model-list",
      label: "Models",
      items: state.settings.availableModels.map((model) => ({ value: model, label: model })),
      value: state.settings.defaultModel,
      onValueChange: (value) => actions.selectModel(value),
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: rect.y + 2,
        columns: rect.columns,
        rows: Math.max(0, rect.rows - 2),
      }),
  );
}
