/**
 * Web's TextGeneratorModelsDialog (a saved generator's models, searchable, with Refresh) and the task
 * model picker of its wizard (every text generation target's models, one pick saved as the task's model)
 * as one modal list. ↑/↓ move, Enter picks (a task picker), typing searches once the list holds more than
 * 8 models, Esc clears a search and otherwise closes, Ctrl+R refreshes a generator's list. The lists come
 * from `state.textGeneratorModels`; the rules live in state/textGenerators.ts.
 */
import {
  center,
  definePrimitive,
  drawBox,
  type Frame,
  Input,
  paint,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";

import {
  filterTextGeneratorModels,
  taskSelection,
  taskModelPatch,
  TEXT_GENERATOR_MODEL_SEARCH_THRESHOLD,
  TEXT_GENERATOR_TASKS,
  textGenerationTargets,
  textGeneratorDisplayName,
  textGeneratorModelsKey,
} from "../state/textGenerators.ts";
import type { ProviderInstanceId, ServerSettings } from "../t3-bridge/index.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

type ModalOf = Extract<TuiAppState["modal"], { readonly kind: "text-generator-models" }>;

interface ModelItem {
  readonly kind: "model";
  readonly instanceId: string;
  readonly slug: string;
  readonly name: string;
  readonly selected: boolean;
}
type Item = { readonly kind: "heading"; readonly text: string; readonly muted?: boolean } | ModelItem;

interface DialogView {
  modal: unknown;
  query: string;
  highlighted: number;
  tabHeld: boolean;
  tabGeneration: number;
}

const views = new WeakMap<Frame, DialogView>();

function viewFor(frame: Frame, state: TuiAppState): DialogView {
  let view = views.get(frame);
  if (view === undefined || view.modal !== state.modal) {
    view = { modal: state.modal, query: "", highlighted: 0, tabHeld: false, tabGeneration: -1 };
    views.set(frame, view);
  }
  return view;
}

interface HitProps extends RootProps {
  readonly onPress: () => void;
}

const Hit = definePrimitive({
  name: "t3-text-generator-models-hit",
  state: (_context: PrimitiveContext<HitProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", { focusable: false, press: (part) => part.props.onPress() });
    return { Root, Area };
  },
});

interface KeysProps extends RootProps {
  readonly onKey: (key: Key) => boolean;
}

const Keys = definePrimitive({
  name: "t3-text-generator-models-keys",
  state: (_context: PrimitiveContext<KeysProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      focusable: true,
      trap: true,
      // Ctrl+C is never captured by a modal: it falls through so the app can quit.
      keys: (key, part) => (key.ctrl && key.name === "char" && key.text.toLowerCase() === "c" ? false : part.props.onKey(key)),
    });
    return { Root, Trap };
  },
});

export function textGeneratorModelsDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(30, Math.min(72, boundary.columns - 4)), Math.max(12, Math.min(28, boundary.rows - 2)));
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

interface Content {
  readonly title: string;
  readonly description: string;
  readonly error: string | null;
  /** The models before the search. */
  readonly items: readonly Item[];
  readonly modelCount: number;
  readonly refreshing: boolean;
  /** Picking a model saves it as the task's. */
  readonly pick: ((item: ModelItem) => void) | null;
  readonly refresh: (() => void) | null;
}

function environmentSettings(state: TuiAppState, environmentId: string): { readonly settings: ServerSettings; readonly providers: NonNullable<TuiAppState["serverConfig"]>["providers"] } | null {
  const config = (state.environments ?? []).find((environment) => environment.environmentId === environmentId)?.serverConfig;
  return config?.settings === undefined ? null : { settings: config.settings as ServerSettings, providers: config.providers };
}

function contentFor(state: TuiAppState, actions: TuiAppActions, modal: ModalOf, query: string): Content {
  const environment = environmentSettings(state, modal.environmentId);
  const empty: Content = { title: "Text generator models", description: "", error: null, items: [], modelCount: 0, refreshing: false, pick: null, refresh: null };
  if (environment === null) return empty;
  const { settings } = environment;
  const lists = state.textGeneratorModels ?? {};
  if (modal.target.kind === "generator") {
    const id = modal.target.id;
    const config = settings.textGenerators[id as ProviderInstanceId];
    if (config === undefined) return { ...empty, description: "This text generator no longer exists." };
    const entry = lists[textGeneratorModelsKey(modal.environmentId, id)];
    const models = entry?.models ?? null;
    const description =
      models === null
        ? entry?.error ? "The model list couldn't load." : "Loading the model list."
        : `${models.length} ${models.length === 1 ? "model" : "models"} available. Pick one in a text generation model picker.`;
    return {
      title: `${textGeneratorDisplayName(config)} models`,
      description,
      error: models === null ? (entry?.error ?? null) : null,
      items: (models ?? []).map((model) => ({ kind: "model", instanceId: id, slug: model.id, name: model.name, selected: false })),
      modelCount: models?.length ?? 0,
      refreshing: entry?.refreshing === true,
      pick: null,
      refresh: () => void actions.textGenerators?.refresh(modal.environmentId as never, id as ProviderInstanceId),
    };
  }
  const key = modal.target.settingKey;
  const task = TEXT_GENERATOR_TASKS.find((candidate) => candidate.key === key)!;
  const { selection } = taskSelection(settings, key);
  const targets = textGenerationTargets({
    environmentId: modal.environmentId,
    settings,
    providers: environment.providers,
    selections: [selection],
    lists,
  });
  const items: Item[] = [];
  let modelCount = 0;
  for (const target of targets) {
    const models = filterTextGeneratorModels(target.models.map((model) => ({ id: model.slug, name: model.name })), query);
    if (models.length === 0 && !target.loading && target.error === null && query.trim() !== "") continue;
    items.push({
      kind: "heading",
      text: target.loading ? `${target.displayName} · loading models` : target.error !== null ? `${target.displayName} · ${target.error}` : target.displayName,
      muted: target.loading || target.error !== null,
    });
    for (const model of models) {
      modelCount += 1;
      items.push({
        kind: "model",
        instanceId: target.instanceId,
        slug: model.id,
        name: model.name,
        selected: target.instanceId === selection.instanceId && model.id === selection.model,
      });
    }
  }
  return {
    title: task.label,
    description: "Pick the model that writes this text. Text generators from Providers are listed with the agents.",
    error: null,
    items,
    modelCount,
    refreshing: false,
    pick: (item) =>
      void actions.updateEnvironmentSettings?.(taskModelPatch(key, selection, item.instanceId, item.slug) as never, modal.environmentId),
    refresh: null,
  };
}

export function renderTextGeneratorModelsDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "text-generator-models") return;
  const modal = state.modal;
  const view = viewFor(frame, state);
  const palette = styles.surfaces.modal;
  const close = () => actions.setModal(modal.returnTo === undefined ? { kind: "none" } : { kind: modal.returnTo });

  const picker = modal.target.kind === "task";
  const content = contentFor(state, actions, modal, view.query);
  // A generator's list is filtered here; the task picker filtered per provider above.
  const searchable = picker ? content.modelCount > 0 || view.query !== "" : content.items.length > TEXT_GENERATOR_MODEL_SEARCH_THRESHOLD;
  const shown: readonly Item[] = picker
    ? content.items
    : filterTextGeneratorModels(
        content.items.filter((item): item is ModelItem => item.kind === "model").map((item) => ({ ...item, id: item.slug })),
        view.query,
      ).map(({ id: _id, ...item }) => item);
  const models = shown.filter((item): item is ModelItem => item.kind === "model");
  view.highlighted = Math.max(0, Math.min(view.highlighted, models.length - 1));

  const move = (delta: number): boolean => {
    if (models.length === 0) return false;
    view.highlighted = (view.highlighted + delta + models.length) % models.length;
    return true;
  };
  const choose = (item: ModelItem | undefined): boolean => {
    if (item === undefined || content.pick === null) return false;
    content.pick(item);
    close();
    return true;
  };
  let inputSetValue: ((value: string) => void) | null = null;
  let inputEdit: ((key: Key) => boolean) | null = null;
  const setQuery = (value: string) => {
    if (value === view.query) return;
    view.query = value;
    view.highlighted = 0;
  };
  const navigate = (key: Key): boolean => {
    if (key.name === "escape" && key.alone) {
      // Web's search clears on Escape; only an empty one lets Escape close the dialog.
      if (view.query !== "") {
        setQuery("");
        inputSetValue?.("");
      } else close();
      return true;
    }
    if (key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === "r") {
      if (content.refresh === null || content.refreshing) return false;
      content.refresh();
      return true;
    }
    if (!key.alone || key.ctrl || key.alt) return false;
    if (key.name === "up") return move(-1);
    if (key.name === "down") return move(1);
    if (key.name === "enter") return choose(models[view.highlighted]);
    return false;
  };
  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    return navigate(key) || (searchable && (inputEdit?.(key) ?? false));
  };

  const rect = textGeneratorModelsDialogRect(frame.rect);
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, { border: "rounded", style: palette.border, title: content.title, titleStyle: palette.bold });
  if (body.rows < 6 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    "t3-text-generator-models-backdrop",
    () => {
      if (!pointInsideRect(frame, rect)) close();
    },
    { label: "Dismiss text generator models" },
  );
  const hit = (id: string, area: Rect, label: string, onPress: () => void) => {
    if (area.columns <= 0 || area.rows <= 0) return;
    Hit.Root(frame, { id, onPress }, (node) => Hit.Area(node, area, null, { value: id, label }));
  };
  const right = body.x + body.columns - 1;

  Keys.Root(frame, { id: "t3-text-generator-models-keys", onKey: handleKey }, (keys) =>
    Keys.Trap(keys, rect, () => {
      let y = body.y;
      text(frame, body.x + 1, y, truncate(content.description, body.columns - 2), palette.muted, body);
      y += 1;
      if (content.error !== null) {
        text(frame, body.x + 1, y, truncate(content.error, body.columns - 2), palette.danger, body);
        y += 1;
      }
      if (searchable) {
        text(frame, body.x + 1, y, "❯", palette.accent, body);
        Input.Root(
          frame,
          {
            id: "t3-text-generator-models-search",
            label: "Search models",
            placeholder: "Search models",
            value: view.query,
            onValueChange: (value) => {
              setQuery(value);
              frame.redraw();
            },
            onSubmit: () => undefined,
          },
          (input) => {
            inputSetValue = (value) => input.api.setValue(value);
            inputEdit = (key) => input.api.edit(key);
            Input.Field(input, { x: body.x + 3, y, columns: Math.max(1, body.columns - 4), rows: 1 });
          },
        );
        y += 1;
      }
      frame.focused = "t3-text-generator-models-keys/trap";
      // tui handles Tab as focus traversal before focused.keys; nothing in this dialog uses it.
      text(frame, body.x, y, "─".repeat(body.columns), palette.rule, body);
      y += 1;

      const footerY = body.y + body.rows - 1;
      const listRows = Math.max(0, footerY - y);
      if (models.length === 0 && listRows > 0) {
        const empty = content.items.some((item) => item.kind === "model") || view.query !== "" ? "No models match." : content.error === null && content.description !== "" && content.description.startsWith("Loading") ? "" : "No models.";
        if (empty !== "") text(frame, body.x + 1, y, empty, palette.muted, body);
      }
      // The list scrolls to keep the highlighted model in view.
      const highlightedItem = models[view.highlighted];
      const highlightedAt = highlightedItem === undefined ? 0 : shown.indexOf(highlightedItem);
      const first = Math.max(0, Math.min(highlightedAt - listRows + 2, Math.max(0, shown.length - listRows)));
      shown.slice(first, first + listRows).forEach((item, offset) => {
        const rowY = y + offset;
        const rowRect: Rect = { x: body.x, y: rowY, columns: body.columns, rows: 1 };
        if (item.kind === "heading") {
          text(frame, body.x + 1, rowY, truncate(item.text, body.columns - 2), item.muted === true ? palette.muted : palette.bold, rowRect);
          return;
        }
        const highlighted = item === highlightedItem;
        if (highlighted) paint(frame, rowRect, styles.popoverSelected);
        hit(`t3-text-generator-models-item-${first + offset}`, rowRect, item.name, () => {
          view.highlighted = models.indexOf(item);
          if (!choose(item)) frame.redraw();
        });
        const check = item.selected ? " ✓" : "";
        const label = item.name === item.slug ? item.slug : `${item.name}  ${item.slug}`;
        text(frame, body.x + 1, rowY, truncate(`${label}${check}`, body.columns - 2), highlighted ? styles.popoverSelected : palette.text, rowRect);
      });

      // Footer: hint, Refresh and Done.
      const done = "[Done]";
      const doneX = right - widthOf(done) + 1;
      hit("t3-text-generator-models-done", { x: doneX, y: footerY, columns: widthOf(done), rows: 1 }, "Done", close);
      text(frame, doneX, footerY, done, palette.accent, body);
      let hintRight = doneX - 1;
      if (content.refresh !== null) {
        const label = content.refreshing ? "[Refreshing…]" : "[Refresh]";
        const refreshX = doneX - widthOf(label) - 1;
        if (!content.refreshing) hit("t3-text-generator-models-refresh", { x: refreshX, y: footerY, columns: widthOf(label), rows: 1 }, "Refresh", content.refresh);
        text(frame, refreshX, footerY, label, content.refreshing ? palette.muted : palette.accent, body);
        hintRight = refreshX - 1;
      }
      const hint = picker ? "Enter picks · Esc closes" : "Ctrl+R refreshes · Esc closes";
      text(frame, body.x + 1, footerY, truncate(hint, Math.max(0, hintRight - body.x - 1)), palette.muted, body);
    }),
  );
}
