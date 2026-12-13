/**
 * The Providers page's Text generators section (web TextGeneratorsSettings.tsx): the environment's API
 * text generators with their switch, Edit, Show models and Remove (confirmed first), and the Add / Edit
 * wizard (Connect → Use it) shown above the list while it is open. The section's own state (the wizard, the
 * pending Remove, each task's last Test) lives in the page state under `text-generators`; model lists come
 * from the app state and the writes are web's settings patches through `actions.updateEnvironmentSettings`.
 * Web hides the section under a managed provider allow-list, which the server would drop generators for.
 */
import {
  deriveTextGeneratorWizard,
  openTextGeneratorWizard,
  presetById,
  type TextGeneratorWizardState,
} from "../../state/textGeneratorWizard.ts";
import {
  enableTextGeneratorPatch,
  nextTextGeneratorId,
  removeTextGeneratorPatch,
  taskSelection,
  TEXT_GENERATOR_PRESETS,
  TEXT_GENERATOR_TASKS,
  textGeneratorDisplayName,
  isTextGeneratorSelection,
  type TextGeneratorTaskKey,
} from "../../state/textGenerators.ts";
import type { ProviderInstanceId, TextGeneratorConfig } from "../../t3-bridge/index.ts";
import type { SettingRow } from "./catalog.ts";
import { info, row, section, type PageContext } from "./providerPage.ts";

const SECTION_KEY = "text-generators";

/** A task's last Test: running, or finished with the error it reported. */
type TestState = { readonly key: string; readonly running: true } | { readonly key: string; readonly running: false; readonly error: string | null };

interface TextGeneratorsPageState {
  readonly environmentId: string;
  readonly wizard: TextGeneratorWizardState | null;
  /** The generator whose Remove waits for its confirmation. */
  readonly removing: string | null;
  readonly tests: Readonly<Record<string, TestState>>;
}

const rowId = (name: string) => `providers:text-generators:${name}`;
export const textGeneratorRowId = (instanceId: string) => `providers:text-generator:${instanceId}`;
const generatorActionId = (action: "edit" | "models" | "remove", instanceId: string) => `providers:text-generator-${action}:${instanceId}`;

function readState(context: PageContext): TextGeneratorsPageState {
  const stored = context.view.state.sections[SECTION_KEY] as TextGeneratorsPageState | undefined;
  return stored?.environmentId === context.environmentId ? stored : { environmentId: context.environmentId, wizard: null, removing: null, tests: {} };
}

/** Changes the section's state from what it is when the change runs, so a late request cannot undo a newer edit. */
function update(context: PageContext, change: (state: TextGeneratorsPageState) => TextGeneratorsPageState): void {
  const { view } = context;
  view.update({ sections: { ...view.state.sections, [SECTION_KEY]: change(readState(context)) } });
}

const changeWizard = (context: PageContext, change: (wizard: TextGeneratorWizardState) => TextGeneratorWizardState) =>
  update(context, (state) => (state.wizard === null ? state : { ...state, wizard: change(state.wizard) }));

const generatorEntries = (context: PageContext) =>
  Object.entries(context.settings.textGenerators ?? {}) as [ProviderInstanceId, TextGeneratorConfig][];

const withoutScheme = (baseUrl: string) => baseUrl.replace(/^https?:\/\//, "");

export function textGeneratorRows(context: PageContext): SettingRow[] {
  if (context.managedPolicy?.limits?.providers?.allowedDrivers !== undefined) return [];
  const state = readState(context);
  const rows: SettingRow[] = [
    section(SECTION_KEY, "Text generators", "Write thread titles, commit messages, and other short text through a model API."),
  ];
  const generators = generatorEntries(context);
  if (!context.readOnly && state.wizard === null) {
    rows.push(
      row({
        id: rowId("add"),
        label: "Add generator",
        valueText: "Add",
        description: "Connect a model API such as OpenAI, OpenRouter, Anthropic or a custom endpoint.",
        searchTerms: ["add text generator model api key openai openrouter anthropic ollama custom endpoint base url"],
        run: () => {
          update(context, (current) => ({ ...current, wizard: openTextGeneratorWizard(null), removing: null }));
          context.view.focusRow(rowId("wizard:preset"));
        },
      }),
    );
  }
  if (state.wizard !== null) rows.push(...wizardRows(context, state, state.wizard));
  if (generators.length === 0) {
    rows.push(
      info("text-generators:none", "No text generators yet", {
        description: "Add a model API to write thread titles, commit messages, and other short text without starting a coding agent.",
      }),
    );
  }
  for (const [id, config] of generators) rows.push(...generatorRows(context, state, id, config));
  return rows;
}

function generatorRows(context: PageContext, state: TextGeneratorsPageState, id: ProviderInstanceId, config: TextGeneratorConfig): SettingRow[] {
  const { actions, environmentId } = context;
  const name = textGeneratorDisplayName(config);
  const rows: SettingRow[] = [
    row({
      id: textGeneratorRowId(id),
      kind: "boolean",
      label: name,
      valueText: config.enabled ? "On" : "Off",
      description: `${config.enabled ? "" : "Off · "}${withoutScheme(config.baseUrl)}`,
      searchTerms: ["text generator model api", name, id, config.baseUrl],
      ...(context.readOnly
        ? { readOnly: true }
        : { run: () => void actions.updateEnvironmentSettings?.(enableTextGeneratorPatch(id, config, !config.enabled) as never, environmentId) }),
    }),
  ];
  if (context.readOnly) return rows;
  rows.push(
    row({
      id: generatorActionId("edit", id),
      label: `Edit ${name}`,
      valueText: "Edit",
      searchTerms: ["edit text generator"],
      run: () => {
        update(context, (current) => ({ ...current, wizard: openTextGeneratorWizard({ id, config }), removing: null }));
        context.view.focusRow(rowId("wizard:api-key"));
      },
    }),
    row({
      id: generatorActionId("models", id),
      label: `Show models for ${name}`,
      valueText: "Show models",
      description: config.enabled ? undefined : "Turn the generator on to list its models.",
      searchTerms: ["show models text generator list search refresh"],
      ...(config.enabled
        ? { run: () => actions.openTextGeneratorModels?.(environmentId, { kind: "generator", id }, { returnTo: "settings" }) }
        : { readOnly: true }),
    }),
  );
  if (state.removing !== id) {
    rows.push(
      row({
        id: generatorActionId("remove", id),
        label: `Remove ${name}`,
        valueText: "Remove",
        searchTerms: ["remove delete text generator"],
        run: () => {
          update(context, (current) => ({ ...current, removing: id }));
          context.view.focusRow(rowId("remove-confirm"));
        },
      }),
    );
    return rows;
  }
  rows.push(
    info("text-generators:remove-question", `Remove ${name}?`, {
      description: `This deletes the API key stored on ${context.environmentLabel}. Anything set to use this generator falls back to the text generation model.`,
    }),
    row({
      id: rowId("remove-confirm"),
      label: "Remove",
      valueText: "Remove",
      description: "Confirm",
      run: () => {
        update(context, (current) => ({ ...current, removing: null }));
        void actions.updateEnvironmentSettings?.(removeTextGeneratorPatch(id) as never, environmentId);
      },
    }),
    row({
      id: rowId("remove-cancel"),
      label: "Cancel",
      valueText: "Cancel",
      run: () => update(context, (current) => ({ ...current, removing: null })),
    }),
  );
  return rows;
}

function wizardRows(context: PageContext, state: TextGeneratorsPageState, wizard: TextGeneratorWizardState): SettingRow[] {
  const view = deriveTextGeneratorWizard(wizard, context.settings);
  const existing = wizard.existing;
  const title = existing === null ? "Add a text generator" : `Edit ${textGeneratorDisplayName(existing.config)}`;
  const rows: SettingRow[] = [
    section("text-generators:wizard", `${title} · ${wizard.step === 0 ? "Connect" : "Use it"}`,
      "Writes thread titles, commit messages, and other short text without starting a coding agent. Your API key is stored on this environment."),
  ];
  const close = () => {
    update(context, (current) => ({ ...current, wizard: null }));
    context.view.focusRow(rowId("add"));
  };
  if (wizard.step === 1) {
    rows.push(...useItRows(context, state, wizard, view.name));
    rows.push(
      row({ id: rowId("wizard:back"), label: "Back", valueText: "Back", run: () => changeWizard(context, (current) => ({ ...current, step: 0 })) }),
      row({ id: rowId("wizard:done"), label: "Done", valueText: "Done", run: close }),
    );
    return rows;
  }
  const locked = wizard.checking;
  const edit = (change: (current: TextGeneratorWizardState) => TextGeneratorWizardState): void =>
    changeWizard(context, (current) => ({ ...change(current), checkError: null }));
  if (existing === null) {
    const index = TEXT_GENERATOR_PRESETS.findIndex((preset) => preset.id === wizard.presetId);
    rows.push(
      row({
        id: rowId("wizard:preset"),
        kind: "choice",
        label: "Service",
        valueText: view.preset.id === "custom" ? "Custom" : view.preset.label,
        choiceLabels: TEXT_GENERATOR_PRESETS.map((preset) => (preset.id === "custom" ? "Custom" : preset.label)),
        searchTerms: ["service preset openai openrouter anthropic custom"],
        ...(locked
          ? { readOnly: true }
          : {
              run: (direction: 1 | -1) => {
                const next = TEXT_GENERATOR_PRESETS[(index + direction + TEXT_GENERATOR_PRESETS.length) % TEXT_GENERATOR_PRESETS.length]!;
                edit((current) => ({ ...current, presetId: next.id, baseUrl: next.baseUrl }));
              },
            }),
      }),
    );
  }
  if (view.showBaseUrl) {
    rows.push(
      row({
        id: rowId("wizard:base-url"),
        kind: "text",
        label: "Base URL",
        valueText: wizard.baseUrl,
        textValue: wizard.baseUrl,
        description: "For example http://localhost:11434/v1",
        searchTerms: ["base url endpoint"],
        ...(locked ? { readOnly: true } : { saveText: (value: string) => edit((current) => ({ ...current, baseUrl: value })) }),
      }),
    );
  }
  const configured = existing !== null && existing.config.apiKey !== "";
  rows.push(
    row({
      id: rowId("wizard:api-key"),
      kind: "text",
      label: view.keyRequired ? "API key" : "API key (optional)",
      valueText: wizard.apiKey.trim() !== "" ? "•".repeat(Math.min(12, [...wizard.apiKey.trim()].length)) : configured ? "Saved · type to replace" : "Not set",
      textValue: "",
      secretInput: true,
      description: "Stored once on the environment; settings keep only a redacted marker.",
      searchTerms: ["api key secret"],
      ...(locked ? { readOnly: true } : { saveText: (value: string) => edit((current) => ({ ...current, apiKey: value })) }),
    }),
    row({
      id: rowId("wizard:name"),
      kind: "text",
      label: "Name (optional)",
      valueText: wizard.label,
      textValue: wizard.label,
      description: existing !== null ? textGeneratorDisplayName(existing.config) : view.preset.id === "custom" ? "e.g. My local model" : view.preset.label,
      searchTerms: ["name label"],
      ...(locked ? { readOnly: true } : { saveText: (value: string) => changeWizard(context, (current) => ({ ...current, label: value })) }),
    }),
  );
  if (view.removed) rows.push(info("text-generators:wizard-removed", "This text generator no longer exists."));
  if (wizard.checkError !== null) rows.push(info("text-generators:wizard-error", "Could not connect", { description: wizard.checkError }));
  const connectable = view.canConnect && !locked && !view.removed;
  rows.push(
    row({
      id: rowId("wizard:connect"),
      label: wizard.checking ? "Connecting" : existing === null ? "Connect" : "Save and continue",
      valueText: wizard.checking ? "Connecting" : existing === null ? "Connect" : "Save",
      description: "Lists the service's models to check these settings, then saves the generator.",
      searchTerms: ["connect save text generator"],
      ...(connectable ? { run: () => connect(context, wizard, view.config!, view.preset.id) } : { readOnly: true }),
    }),
    row({ id: rowId("wizard:cancel"), label: "Cancel", valueText: "Cancel", run: close }),
  );
  return rows;
}

/** Web's `connect`: check the config, then save it and continue to Use it. */
function connect(context: PageContext, wizard: TextGeneratorWizardState, config: TextGeneratorConfig, presetId: TextGeneratorWizardState["presetId"]): void {
  const { actions, environmentId } = context;
  if (actions.textGenerators === undefined) return;
  const id = (wizard.savedId ?? nextTextGeneratorId(presetById(presetId).id, context.settings, context.providers)) as ProviderInstanceId;
  changeWizard(context, (current) => ({ ...current, checking: true, checkError: null }));
  const acceptsUpdates = context.summary?.serverConfig?.environment.capabilities.textGeneratorUpdates === true;
  void actions.textGenerators
    .connect({ environmentId: environmentId as never, id, savedId: wizard.savedId as ProviderInstanceId | null, config, acceptsUpdates })
    .then((outcome) => {
      changeWizard(context, (current) => {
        if (!current.checking) return current;
        if (outcome.status === "failed") return { ...current, checking: false, checkError: outcome.error };
        if (outcome.status === "removed") return { ...current, checking: false };
        return { ...current, checking: false, savedId: id, modelCount: outcome.modelCount, step: 1 };
      });
      if (outcome.status === "saved") context.view.focusRow(rowId(`task:${TEXT_GENERATOR_TASKS[0].key}`));
      // A request that settles after the key press that started it has nothing else to build the page again.
      context.view.refreshIn(0);
    });
}

/** The wizard's second step: each text task's model, with a Test for a generator's model. */
function useItRows(context: PageContext, state: TextGeneratorsPageState, wizard: TextGeneratorWizardState, name: string): SettingRow[] {
  const { actions, environmentId } = context;
  const count = wizard.modelCount;
  const rows: SettingRow[] = [
    info(
      "text-generators:connected",
      `${name} is connected and lists ${count} ${count === 1 ? "model" : "models"}.`,
      { description: "Switch any of these to it, or keep what they use now." },
    ),
  ];
  for (const task of TEXT_GENERATOR_TASKS) {
    const { selection, own } = taskSelection(context.settings, task.key);
    const testKey = `${selection.instanceId}:${selection.model}`;
    const test = state.tests[task.key];
    const shown = test?.key === testKey ? test : undefined;
    const instanceName = instanceDisplayName(context, selection.instanceId);
    const status =
      shown !== undefined && !shown.running
        ? shown.error === null
          ? `${selection.model} answered. It works.`
          : shown.error
        : !own && task.key !== "textGenerationModelSelection"
          ? "Follows the text generation model"
          : undefined;
    rows.push(
      row({
        id: rowId(`task:${task.key}`),
        label: task.label,
        valueText: `${selection.model} · ${instanceName}`,
        ...(status === undefined ? {} : { description: status }),
        searchTerms: ["text generation model task picker", task.label],
        run: () => actions.openTextGeneratorModels?.(environmentId, { kind: "task", settingKey: task.key }, { returnTo: "settings" }),
      }),
    );
    // Only a text generator's model can be tried cheaply; agents start a whole session.
    if (isTextGeneratorSelection(context.settings, selection)) {
      const running = shown?.running === true;
      rows.push(
        row({
          id: rowId(`test:${task.key}`),
          label: `Test ${selection.model}`,
          valueText: running ? "Testing" : "Test",
          description: "Has the model answer a tiny prompt to prove the key, endpoint and model.",
          searchTerms: ["test text generator model"],
          ...(running ? { readOnly: true } : { run: () => runTest(context, task.key, testKey, selection.instanceId, selection.model) }),
        }),
      );
    }
  }
  return rows;
}

function runTest(context: PageContext, task: TextGeneratorTaskKey, testKey: string, instanceId: string, model: string): void {
  const test = context.actions.textGenerators?.test;
  if (test === undefined) return;
  update(context, (state) => ({ ...state, tests: { ...state.tests, [task]: { key: testKey, running: true } } }));
  void test(context.environmentId as never, instanceId as ProviderInstanceId, model).then((error) => {
    update(context, (state) => ({ ...state, tests: { ...state.tests, [task]: { key: testKey, running: false, error } } }));
    context.view.refreshIn(0);
  });
}

function instanceDisplayName(context: PageContext, instanceId: string): string {
  const generator = context.settings.textGenerators[instanceId as ProviderInstanceId];
  if (generator !== undefined) return textGeneratorDisplayName(generator);
  return context.providers.find((provider) => provider.instanceId === instanceId)?.displayName ?? instanceId;
}
