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

import { T3State } from "../t3-bridge/index.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState, TuiEnvironmentSummary } from "./types.ts";

type BrowseEntry = { readonly name: string; readonly fullPath: string };
type BrowseResult =
  | { readonly parentPath: string; readonly entries: readonly BrowseEntry[] }
  | { readonly error: string };
type AddProjectResult = { readonly ok: boolean; readonly projectId?: string; readonly error?: string };
type AddProjectMode = "local" | "new";

const { getFilesystemBrowsePath, filterFilesystemBrowseEntries, getFilesystemBrowseTabCompletion } =
  T3State.FilesystemState;
const { appendBrowsePathSegment, getBrowseParentPath, hasTrailingPathSeparator } = T3State.ProjectsState;
const { getAddProjectInitialQuery, getNewProjectPathPreview } = T3State.ProjectsOperations;

/** Mutable per-frame view state; the modal object identity marks one open session of the dialog. */
interface AddProjectView {
  modal: unknown;
  environmentId: string;
  mode: AddProjectMode;
  query: string;
  name: string;
  /** Raw folder listing of `fetchedDirectory`. */
  entries: readonly BrowseEntry[];
  fetchedDirectory: string | null;
  inflightDirectory: string | null;
  /** -1 means no suggestion is highlighted, so Enter submits the typed path. */
  highlighted: number;
  error: string | null;
  pending: boolean;
  focusPending: boolean;
  tabHeld: boolean;
  tabGeneration: number;
  /** The hosts a new project can be published to, loaded per environment (web's `getNewProjectPublishTargets`). */
  publishTargets: readonly { readonly kind: string; readonly label: string }[];
  publishTargetsFor: string | null;
  /** "Create private repository on <host>" is ticked, and the host picked. */
  publish: boolean;
  publishKind: string | null;
}

const views = new WeakMap<Frame, AddProjectView>();

export interface AddProjectSuggestions {
  readonly isBrowsing: boolean;
  readonly directoryPath: string;
  readonly filterQuery: string;
  readonly visibleEntries: readonly BrowseEntry[];
  readonly canBrowseUp: boolean;
}

/** Folder suggestions for a path the way upstream's add-project picker derives them. */
export function addProjectSuggestions(
  query: string,
  entries: readonly BrowseEntry[],
  platform = "",
): AddProjectSuggestions {
  const browse = getFilesystemBrowsePath(query, platform);
  const visibleEntries = browse.isBrowsing ? filterFilesystemBrowseEntries(entries, browse.filterQuery).visibleEntries : [];
  return {
    isBrowsing: browse.isBrowsing,
    directoryPath: browse.directoryPath,
    filterQuery: browse.filterQuery,
    visibleEntries,
    canBrowseUp: browse.canBrowseUp,
  };
}

/** Tab: completes the highlighted folder (or the shared prefix of the matches) and enters it when unambiguous. */
export function completeAddProjectPath(
  query: string,
  suggestions: AddProjectSuggestions,
  highlighted: number,
): string | null {
  const picked = highlighted >= 0 ? suggestions.visibleEntries[highlighted] : undefined;
  if (picked !== undefined) return appendBrowsePathSegment(suggestions.directoryPath, picked.name);
  const completion = getFilesystemBrowseTabCompletion(suggestions.visibleEntries, suggestions.filterQuery);
  if (completion === null) return null;
  const completed = appendBrowsePathSegment(suggestions.directoryPath, completion.name);
  return completion.isComplete ? completed : completed.slice(0, completed.length - 1);
}

/** Backspace on a trailing separator walks up one folder instead of deleting the separator. */
export function addProjectParentPath(query: string): string | null {
  if (!hasTrailingPathSeparator(query)) return null;
  const parent = getBrowseParentPath(query);
  return parent === null || parent === query ? null : parent;
}

export function environmentOptions(state: TuiAppState): readonly TuiEnvironmentSummary[] {
  return (state.environments ?? []).filter((environment) => environment.phase === "connected");
}

export function configFor(state: TuiAppState, environmentId: string) {
  return (state.environments ?? []).find((environment) => environment.environmentId === environmentId)?.serverConfig ??
    state.serverConfig ??
    null;
}

function initialEnvironmentId(state: TuiAppState, requested: string | undefined): string {
  const options = environmentOptions(state);
  return (
    options.find((environment) => environment.environmentId === requested)?.environmentId ??
    options.find((environment) => environment.environmentId === state.activeEnvironmentId)?.environmentId ??
    options[0]?.environmentId ??
    requested ??
    state.activeEnvironmentId ??
    state.projects[0]?.environmentId ??
    ""
  );
}

function viewFor(frame: Frame, state: TuiAppState): AddProjectView {
  let view = views.get(frame);
  if (view === undefined || view.modal !== state.modal) {
    const requested = state.modal.kind === "add-project" ? state.modal.environmentId : undefined;
    const environmentId = initialEnvironmentId(state, requested);
    view = {
      modal: state.modal,
      environmentId,
      mode: "local",
      query: getAddProjectInitialQuery(configFor(state, environmentId)?.settings?.addProjectBaseDirectory),
      name: "",
      entries: [],
      fetchedDirectory: null,
      inflightDirectory: null,
      highlighted: -1,
      error: null,
      pending: false,
      focusPending: true,
      tabHeld: false,
      tabGeneration: -1,
      publishTargets: [],
      publishTargetsFor: null,
      publish: false,
      publishKind: null,
    };
    views.set(frame, view);
  }
  return view;
}

interface HitProps extends RootProps {
  readonly onPress: () => void;
}

/** Click target that never traps focus, so Escape and typing keep reaching the dialog. */
export const AddProjectHit = definePrimitive({
  name: "t3-add-project-hit",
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

export const AddProjectKeys = definePrimitive({
  name: "t3-add-project-keys",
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

export function addProjectDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(30, Math.min(72, boundary.columns - 4)), Math.max(12, Math.min(20, boundary.rows - 4)));
}

export function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

export function renderAddProjectDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (state.modal.kind !== "add-project") return;
  const view = viewFor(frame, state);
  const modal = state.modal;
  const close = () => actions.setModal({ kind: "none" });
  const config = configFor(state, view.environmentId);
  const newProjectsRoot = config?.newProjectsRoot ?? null;
  const platform = config?.environment?.platform?.os ?? "";
  if (newProjectsRoot === null && view.mode === "new") view.mode = "local";
  const environments = environmentOptions(state);
  const activeProject = state.projects.find((project) => project.id === state.activeProjectId);

  const suggestions = view.mode === "local" ? addProjectSuggestions(view.query, view.entries, platform) : null;

  // List the folder being browsed; a listing that is still loading keeps the previous rows on screen.
  if (suggestions !== null && suggestions.isBrowsing && actions.browseFilesystem !== undefined) {
    const directory = suggestions.directoryPath;
    if (view.fetchedDirectory !== directory && view.inflightDirectory !== directory) {
      view.inflightDirectory = directory;
      const environmentId = view.environmentId;
      void Promise.resolve(
        actions.browseFilesystem({
          environmentId,
          partialPath: directory,
          ...(activeProject?.workspaceRoot === undefined ? {} : { cwd: activeProject.workspaceRoot }),
        }),
      ).then((result: BrowseResult) => {
        if (view.inflightDirectory === directory) view.inflightDirectory = null;
        if (view.environmentId !== environmentId) return;
        view.fetchedDirectory = directory;
        view.entries = "error" in result ? [] : result.entries;
        frame.redraw();
      });
    }
  }

  if (view.mode === "new" && view.publishTargetsFor !== view.environmentId && actions.loadPublishTargets !== undefined) {
    const environmentId = view.environmentId;
    view.publishTargetsFor = environmentId;
    view.publishTargets = [];
    view.publish = false;
    void Promise.resolve(actions.loadPublishTargets(environmentId)).then((targets) => {
      if (view.environmentId !== environmentId) return;
      view.publishTargets = targets;
      view.publishKind = targets[0]?.kind ?? null;
      frame.redraw();
    });
  }
  const publishTarget = view.publishTargets.find((target) => target.kind === view.publishKind) ?? view.publishTargets[0] ?? null;
  const togglePublish = (): boolean => {
    if (view.mode !== "new" || publishTarget === null) return false;
    view.publish = !view.publish;
    frame.redraw();
    return true;
  };
  const cyclePublishHost = (delta: number): boolean => {
    if (view.mode !== "new" || publishTarget === null || view.publishTargets.length <= 1) return false;
    const at = view.publishTargets.indexOf(publishTarget);
    view.publishKind = view.publishTargets[(at + delta + view.publishTargets.length) % view.publishTargets.length]?.kind ?? null;
    frame.redraw();
    return true;
  };

  const setQuery = (value: string) => {
    if (value === view.query) return;
    view.query = value;
    view.error = null;
    view.highlighted = -1;
  };
  const moveHighlight = (delta: number): boolean => {
    const count = suggestions?.visibleEntries.length ?? 0;
    if (count === 0) return false;
    const next = view.highlighted + delta;
    view.highlighted = next < -1 ? count - 1 : next >= count ? -1 : next;
    return true;
  };
  const submit = async () => {
    if (view.pending) return;
    const raw = (view.mode === "local" ? view.query : view.name).trim();
    if (raw.length === 0) {
      view.error = view.mode === "local" ? "Enter a project path." : "Enter a project name.";
      frame.redraw();
      return;
    }
    const run = view.mode === "local" ? actions.addProject : actions.createNewProject;
    if (run === undefined) {
      view.error = "Connect to a T3 server to add a project.";
      frame.redraw();
      return;
    }
    view.pending = true;
    view.error = null;
    frame.redraw();
    const request = view.mode === "local"
      ? { environmentId: view.environmentId, rawPath: raw, ...(modal.draftId === undefined ? {} : { draftId: modal.draftId }) }
      : {
          environmentId: view.environmentId,
          name: raw,
          ...(modal.draftId === undefined ? {} : { draftId: modal.draftId }),
          ...(view.publish && publishTarget !== null ? { publishTo: publishTarget.kind } : {}),
        };
    const result = await (run as (input: typeof request) => Promise<AddProjectResult> | void)(request);
    view.pending = false;
    if (result !== undefined && !result.ok) view.error = result.error ?? "Could not add the project.";
    frame.redraw();
  };
  const cycleEnvironment = (delta: number): boolean => {
    if (environments.length <= 1) return false;
    const at = environments.findIndex((environment) => environment.environmentId === view.environmentId);
    const next = environments[(at + delta + environments.length) % environments.length];
    if (next === undefined) return false;
    view.environmentId = next.environmentId;
    view.fetchedDirectory = null;
    view.inflightDirectory = null;
    view.entries = [];
    view.query = getAddProjectInitialQuery(configFor(state, next.environmentId)?.settings?.addProjectBaseDirectory);
    if (view.mode === "local") inputSetValue?.(view.query);
    frame.redraw();
    return true;
  };
  const navigate = (key: Key): boolean => {
    if (key.name === "escape" && key.alone) {
      close();
      return true;
    }
    if (key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === "e") {
      return cycleEnvironment(1);
    }
    if (key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === "g") return togglePublish();
    if (!key.alone || key.ctrl || key.alt) return false;
    if (view.mode === "new" && view.publish) {
      if (key.name === "up") return cyclePublishHost(-1);
      if (key.name === "down") return cyclePublishHost(1);
    }
    if (key.name === "up") return moveHighlight(-1);
    if (key.name === "down") return moveHighlight(1);
    if (view.mode !== "local" || suggestions === null) {
      if (key.name === "tab") {
        return cycleEnvironment(1);
      }
      if (key.name === "enter") {
        void submit();
        return true;
      }
      return false;
    }
    if (key.name === "tab") {
      const completed = completeAddProjectPath(view.query, suggestions, view.highlighted);
      if (completed === null) return true;
      setQuery(completed);
      inputSetValue?.(completed);
      return true;
    }
    if (key.name === "backspace") {
      const parent = addProjectParentPath(view.query);
      if (parent === null) return false;
      setQuery(parent);
      inputSetValue?.(parent);
      return true;
    }
    if (key.name === "enter") {
      const picked = view.highlighted >= 0 ? suggestions.visibleEntries[view.highlighted] : undefined;
      if (picked === undefined) {
        void submit();
        return true;
      }
      const next = appendBrowsePathSegment(suggestions.directoryPath, picked.name);
      setQuery(next);
      inputSetValue?.(next);
      return true;
    }
    return false;
  };
  let inputSetValue: ((value: string) => void) | null = null;
  let inputEdit: ((key: Key) => boolean) | null = null;
  // Tab never reaches a dialog that owns a focusable part (it is focus navigation), so the path input is drawn
  // outside the key trap with focus pinned on it, and the trap hands every key it does not use to the input.
  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    return navigate(key) || (inputEdit?.(key) ?? false);
  };

  const rect = addProjectDialogRect(frame.rect);
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: styles.surfaces.modal.border,
    title: "Add project",
    titleStyle: styles.surfaces.modal.bold,
  });
  if (body.rows < 6 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    "t3-add-project-backdrop",
    () => {
      if (!pointInsideRect(frame, rect)) close();
    },
    {
      label: "Dismiss add project dialog",
      onKey: (key) => {
        if (key.name !== "escape" || !key.alone) return false;
        close();
        return true;
      },
    },
  );
  const hit = (id: string, area: Rect, label: string, onPress: () => void) => {
    if (area.columns <= 0 || area.rows <= 0) return;
    AddProjectHit.Root(frame, { id, onPress }, (node) => AddProjectHit.Area(node, area, null, { value: id, label }));
  };
  const right = body.x + body.columns - 1;

  // Everything interactive lives inside the trap, so only the dialog (never the app behind it) takes keys.
  AddProjectKeys.Root(frame, { id: "t3-add-project-keys", onKey: handleKey }, (keys) =>
    AddProjectKeys.Trap(keys, rect, () => {
    // Row 1: the path (or new project name) input.
    const inputY = body.y + 1;
    const dividerY = body.y + 2;
    text(frame, body.x + 1, inputY, "❯", styles.surfaces.modal.accent, body);
    const inputRect: Rect = { x: body.x + 3, y: inputY, columns: Math.max(1, body.columns - 4), rows: 1 };
    Input.Root(
      frame,
      {
        id: "t3-add-project-input",
        label: view.mode === "local" ? "Project path" : "New project name",
        placeholder: view.mode === "local" ? "~/path/to/project" : "Project name",
        value: view.mode === "local" ? view.query : view.name,
        onValueChange: (value) => {
          if (view.mode === "local") setQuery(value);
          else view.name = value;
          view.error = null;
          frame.redraw();
        },
        onSubmit: () => undefined,
      },
      (input) => {
        inputSetValue = (value) => input.api.setValue(value);
        inputEdit = (key) => input.api.edit(key);
        Input.Field(input, inputRect);
      },
    );
    frame.focused = "t3-add-project-keys/trap";
    view.focusPending = false;
    // tui@0.3.0 handles Tab as focus traversal before focused.keys when a focusable lives inside a trap;
    // detect a fresh Tab press on this frame and forward it to the dialog's path-completion / env-cycle handler.
    if (view.tabGeneration !== frame.generation) {
      view.tabGeneration = frame.generation;
      const wasHeld = view.tabHeld;
      view.tabHeld = frame.held("tab");
      if (!wasHeld && view.tabHeld) {
        handleKey({
          name: "tab",
          base: "tab",
          text: "",
          shift: false,
          ctrl: false,
          alt: false,
          alone: true,
          event: "press",
        } as Key);
      }
    }
    // Row 0: mode tabs (when new projects can be created) and the environment pill.
    let x = body.x + 1;
    if (newProjectsRoot !== null) {
      const tabs: ReadonlyArray<{ readonly mode: AddProjectMode; readonly label: string }> = [
        { mode: "local", label: "[Local folder]" },
        { mode: "new", label: "[New project]" },
      ];
      for (const tab of tabs) {
        const active = view.mode === tab.mode;
        hit(`t3-add-project-mode-${tab.mode}`, { x, y: body.y, columns: widthOf(tab.label), rows: 1 }, tab.label, () => {
          view.mode = tab.mode;
          view.error = null;
          view.highlighted = -1;
          frame.redraw();
        });
        text(frame, x, body.y, tab.label, active ? styles.surfaces.popoverSelected.bold : styles.surfaces.modal.muted, body);
        x += widthOf(tab.label) + 1;
      }
    }
    // Web's add-project sources also include the Git URL and the providers' repositories: their own dialog.
    if (actions.openCloneProjectModal !== undefined) {
      const label = "[Clone]";
      hit("t3-add-project-clone", { x, y: body.y, columns: widthOf(label), rows: 1 }, label, () => {
        actions.openCloneProjectModal?.({
          environmentId: view.environmentId,
          ...(modal.draftId === undefined ? {} : { draftId: modal.draftId }),
        });
      });
      text(frame, x, body.y, label, styles.surfaces.modal.muted, body);
      x += widthOf(label) + 1;
    }
    if (environments.length > 1) {
      const current = environments.find((environment) => environment.environmentId === view.environmentId) ?? environments[0];
      const label = `[${truncate(current?.label ?? current?.environmentId ?? "environment", 20)} ▾]`;
      const pillX = Math.max(x, right - widthOf(label) + 1);
      hit("t3-add-project-environment", { x: pillX, y: body.y, columns: widthOf(label), rows: 1 }, "Change environment", () => {
        cycleEnvironment(1);
      });
      text(frame, pillX, body.y, label, styles.surfaces.modal.accent, body);
    }

    text(frame, body.x, dividerY, "─".repeat(body.columns), styles.surfaces.modal.rule, body);

    // List area: folder suggestions, or the folder a new project will get.
    const footerY = body.y + body.rows - 1;
    const errorY = footerY - 1;
    const listTop = dividerY + 1;
    const listRows = Math.max(0, errorY - listTop);
    if (view.mode === "new") {
      const currentEnv = environments.find((environment) => environment.environmentId === view.environmentId) ?? environments[0];
      const envLabel = currentEnv?.label ?? currentEnv?.environmentId ?? state.connection.environmentName ?? "This device";
      const preview = newProjectsRoot !== null && view.name.trim().length > 0
        ? getNewProjectPathPreview(newProjectsRoot, view.name)
        : newProjectsRoot ?? "";
      if (listRows > 0) {
        text(frame, body.x + 1, listTop, truncate(`Creates ${preview} on ${envLabel}`, body.columns - 2), styles.surfaces.modal.muted, body);
      }
      // Web's `NewProjectPublishHostPicker`: tick to publish the new project to a private repository, and pick the host.
      if (publishTarget !== null && listRows > 1) {
        const publishY = listTop + 1;
        const checkbox = view.publish ? "[x]" : "[ ]";
        const label = `${checkbox} Create private repository on ${publishTarget.label}`;
        hit("t3-add-project-publish", { x: body.x, y: publishY, columns: widthOf(label) + 2, rows: 1 }, "Create private repository", () => {
          togglePublish();
        });
        text(frame, body.x + 1, publishY, truncate(label, body.columns - 2), view.publish ? styles.surfaces.modal.text : styles.surfaces.modal.muted, body);
        if (view.publishTargets.length > 1) {
          const picker = `[${publishTarget.label} ▾]`;
          const pickerX = body.x + 1 + widthOf(label) + 1;
          if (pickerX + widthOf(picker) <= right + 1) {
            hit("t3-add-project-publish-host", { x: pickerX, y: publishY, columns: widthOf(picker), rows: 1 }, "Host for the new repository", () => {
              cyclePublishHost(1);
            });
            text(frame, pickerX, publishY, picker, styles.surfaces.modal.accent, body);
          }
        }
      }
    } else if (suggestions !== null && listRows > 0) {
      const entries = suggestions.visibleEntries;
      if (!suggestions.isBrowsing) {
        text(frame, body.x + 1, listTop, truncate("Type a folder path to browse", body.columns - 2), styles.surfaces.modal.muted, body);
      } else if (entries.length === 0) {
        const label =
          actions.browseFilesystem === undefined
            ? "Folder browsing unavailable offline"
            : view.fetchedDirectory === suggestions.directoryPath
              ? "No matching folders"
              : "Loading folders…";
        text(frame, body.x + 1, listTop, truncate(label, body.columns - 2), styles.surfaces.modal.muted, body);
      }
      const first = Math.max(0, Math.min(view.highlighted - listRows + 1, Math.max(0, entries.length - listRows)));
      entries.slice(first, first + listRows).forEach((entry, offset) => {
        const index = first + offset;
        const y = listTop + offset;
        const rowRect: Rect = { x: body.x, y, columns: body.columns, rows: 1 };
        const selected = index === view.highlighted;
        if (selected) paint(frame, rowRect, styles.popoverSelected);
        hit(`t3-add-project-entry-${index}`, rowRect, entry.name, () => {
          const next = appendBrowsePathSegment(suggestions.directoryPath, entry.name);
          setQuery(next);
          inputSetValue?.(next);
          frame.redraw();
        });
        text(
          frame,
          body.x + 1,
          y,
          truncate(`${entry.name}/`, body.columns - 2),
          selected ? styles.popoverSelected : styles.surfaces.modal.text,
          rowRect,
        );
      });
    }

    // Footer: error banner, hint and the primary button.
    if (view.error !== null) {
      text(frame, body.x + 1, errorY, truncate(view.error, body.columns - 2), styles.surfaces.modal.danger, body);
    }
    const buttonLabel = view.pending ? "[Adding…]" : view.mode === "local" ? "[Add project]" : "[Create project]";
    const buttonX = right - widthOf(buttonLabel) + 1;
    hit("t3-add-project-submit", { x: buttonX, y: footerY, columns: widthOf(buttonLabel), rows: 1 }, "Add project", () => void submit());
    text(frame, buttonX, footerY, buttonLabel, styles.surfaces.modal.accent, body);
    const envHint = environments.length > 1 ? " · Ctrl+E env" : "";
    const hint = view.mode === "local"
      ? `Creates folder if missing · Tab complete${envHint} · Esc close`
      : `Creates a folder and project${publishTarget === null ? "" : " · Ctrl+G publish"}${envHint} · Esc close`;
    text(frame, body.x + 1, footerY, truncate(hint, Math.max(0, buttonX - body.x - 2)), styles.surfaces.modal.muted, body);

    // Close button: a plain hit area, so it never traps focus.
    const closeRect: Rect = {
      x: rect.x + Math.max(0, rect.columns - 4),
      y: rect.y,
      columns: Math.min(3, rect.columns),
      rows: 1,
    };
    hit("t3-add-project-close", closeRect, "Close add project dialog", close);
    text(frame, closeRect.x, closeRect.y, "[×]", styles.surfaces.modal.muted, closeRect);
    }),
  );
}
