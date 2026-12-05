import { Listbox, text, type Frame, type Rect } from "tui";
import { resolveProviderInstanceEnabled } from "../../t3-bridge/index.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import { clientSettingsOf, onOff, serverSettingsOf, settingsEnvironmentId, updateClientSettings, updateServerSettings } from "./shared.ts";

function authLabel(provider: { readonly status: string; readonly auth: unknown }): string {
  const auth = provider.auth !== null && typeof provider.auth === "object" ? provider.auth as Record<string, unknown> : null;
  const detail = typeof auth?.status === "string" ? auth.status : typeof auth?.type === "string" ? auth.type : undefined;
  return detail ? `${provider.status} · ${detail}` : provider.status;
}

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
  const providers = state.serverConfig?.providers ?? [];
  const serverSettings = serverSettingsOf(state);
  const clientSettings = clientSettingsOf(state);
  text(frame, rect.x, rect.y, `Default model: ${defaultLabel} · reasoning effort default`, styles.text, rect);
  text(frame, rect.x, rect.y + 1, `Providers: ${providers.length || new Set(providerOptions.map((option) => option.provider)).size} · live auth, health, visibility, and custom models`, styles.muted, rect);
  if (providers.length === 0 && providerOptions.length === 0 && state.settings.availableModels.length === 0) {
    text(frame, rect.x, rect.y + 3, "No models reported by the server yet.", styles.muted, rect);
    return;
  }

  const rows: Array<{ readonly value: string; readonly label: string; run(): void }> = [];
  if (providers.length > 0) {
    for (const provider of providers) {
      const instance = serverSettings.providerInstances?.[provider.instanceId];
      const enabled = resolveProviderInstanceEnabled(instance ?? { driver: provider.driver });
      const cli = [
        provider.version ? `CLI ${provider.version}` : undefined,
      ].filter((part): part is string => typeof part === "string").join(" · ");
      rows.push({
        value: `provider:${provider.instanceId}`,
        label: `${enabled ? "●" : "○"} ${provider.displayName} — ${authLabel(provider)} · ${provider.models.length} models · ${provider.availability}${cli ? ` · ${cli}` : ""}`,
        run: () => updateServerSettings(actions, {
          providerInstances: {
            [provider.instanceId]: { ...(instance ?? { driver: provider.driver }), enabled: !enabled },
          },
        }, settingsEnvironmentId(state)),
      });
      for (const model of provider.models) {
        const hidden = (clientSettings.providerModelPreferences?.[provider.instanceId]?.hiddenModels ?? []).includes(model.slug);
        rows.push({
          value: `model:${provider.instanceId}\u0000${model.slug}`,
          label: `  ${hidden ? "−" : "✓"} ${model.name} (${model.slug}) · visible ${onOff(!hidden)}${model.isCustom ? " · custom" : ""}`,
          run: () => {
            if (actions.selectProviderModel) actions.selectProviderModel(provider.instanceId, model.slug);
            else actions.selectModel(model.slug);
          },
        });
      }
    }
  } else if (providerOptions.length > 0) {
    for (const option of providerOptions) {
      rows.push({
        value: `fallback:${option.provider}\u0000${option.model}`,
        label: `${option.providerLabel} · ${option.model}`,
        run: () => {
          if (actions.selectProviderModel) actions.selectProviderModel(option.provider, option.model);
          else actions.selectModel(option.model);
        },
      });
    }
  } else {
    for (const model of state.settings.availableModels) {
      rows.push({ value: `plain:${model}`, label: model, run: () => actions.selectModel(model) });
    }
  }

  const selectedValue = rows.find((row) => row.value.includes(`\u0000${state.settings.defaultModel}`))?.value ?? rows[0]?.value;
  Listbox.Root(
    frame,
    {
      id: "t3-settings-model-list",
      label: "Providers and models",
      items: rows.map(({ value, label }) => ({ value, label })),
      ...(selectedValue ? { value: selectedValue } : {}),
      onValueChange: (value) => rows.find((row) => row.value === value)?.run(),
    },
    (list) => Listbox.Content(list, {
      x: rect.x,
      y: rect.y + 3,
      columns: rect.columns,
      rows: Math.max(0, rect.rows - 3),
    }),
  );
  if (providers.length > 0 && rect.rows > 4) {
    text(frame, rect.x, rect.y + rect.rows - 1, "Enter selects a model; provider headers toggle enabled server settings.", styles.muted, rect);
  }
}
