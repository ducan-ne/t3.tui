import {
  center,
  definePrimitive,
  drawBox,
  type Frame,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  DEFAULT_RUNTIME_MODE,
  EnvironmentId,
  ProjectId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "../t3-bridge/index.ts";
import type { DraftThreadSession, DraftThreadStore } from "../state/draftThreads.ts";
import { drawProjectIcon } from "./graphics/projectIcons.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { ProjectSummary } from "./types.ts";

export interface NewThreadProjectOption {
  readonly projectId: ProjectId | string;
  readonly environmentId: EnvironmentId | string;
  readonly environmentLabel?: string;
  readonly title: string;
  readonly workspaceRoot?: string;
  readonly pinned?: boolean;
  readonly sortOrder?: number;
  readonly faviconPath?: string | null;
  readonly projectIcon?: ProjectSummary["projectIcon"];
  readonly iconUrl?: string | null;
}

export function sortNewThreadProjects(
  projects: readonly NewThreadProjectOption[],
  sortOrder: "alphabetical" | "manual" | "recent" = "alphabetical",
): readonly NewThreadProjectOption[] {
  return [...projects].sort((a, b) => {
    const pinnedDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinnedDiff !== 0) return pinnedDiff;
    if (sortOrder === "manual" && a.sortOrder !== undefined && b.sortOrder !== undefined) {
      const orderDiff = a.sortOrder - b.sortOrder;
      if (orderDiff !== 0) return orderDiff;
    }
    const titleDiff = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
    if (titleDiff !== 0) return titleDiff;
    return String(a.environmentId).localeCompare(String(b.environmentId));
  });
}

export interface NewThreadModelOption {
  readonly label: string;
  readonly modelSelection: ModelSelection;
  readonly driver?: string;
  readonly accentColor?: string;
}

/** Upstream per-project draft defaults (`useHandleNewThread`): resolved by the host for each project. */
export interface NewThreadProjectDefaults {
  readonly modelIndex?: number;
  readonly envMode?: "local" | "worktree";
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  /** `newWorktreesStartFromOrigin`: a worktree draft starts from origin only when this is on. */
  readonly newWorktreesStartFromOrigin?: boolean;
}

export type NewThreadDialogField = "project" | "workspace" | "branch" | "model" | "runtime" | "interaction";

export interface NewThreadDialogState {
  readonly open: boolean;
  readonly draftId: string | null;
  readonly retargetDraftId?: string | null;
  readonly projectIndex: number;
  readonly envMode: "local" | "worktree";
  readonly branch: string;
  readonly modelIndex: number;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly highlightedField: NewThreadDialogField;
  readonly query: string;
  readonly editingBranch: boolean;
  readonly error: string | null;
}

export interface NewThreadDialogOpenOptions {
  readonly retargetDraftId?: string | null;
  readonly initialProjectId?: ProjectId | string;
  readonly onSelectProject?: (projectId: string) => void;
}

export interface NewThreadDialogController {
  readonly stateAtom: Atom.Atom<NewThreadDialogState>;
  open(frame?: Frame, options?: NewThreadDialogOpenOptions): DraftThreadSession | null;
  close(frame?: Frame): void;
  draft(): DraftThreadSession | null;
  moveField(delta: number): boolean;
  highlightField(field: NewThreadDialogField): void;
  adjust(delta: number): boolean;
  /** Types into the project picker filter. */
  setQuery(value: string): void;
  /** Moves the project selection through the projects matching the current filter. */
  moveProject(delta: number): boolean;
  /** Selects a project by its index in the full project list. */
  selectProject(index: number): void;
  editBranch(frame?: Frame): void;
  setBranch(value: string): void;
  finishBranch(frame?: Frame, options?: { readonly revert?: boolean }): void;
  updateOptions(next: {
    readonly projects: readonly NewThreadProjectOption[];
    readonly models: readonly NewThreadModelOption[];
    readonly initialProjectId?: ProjectId | string;
  }): void;
  addProject(frame?: Frame): void;
  confirm(frame?: Frame): DraftThreadSession | null;
}

const FIELDS: readonly NewThreadDialogField[] = ["project", "workspace", "branch", "model", "runtime", "interaction"];
const RUNTIME_MODES: readonly RuntimeMode[] = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const INTERACTION_MODES: readonly ProviderInteractionMode[] = ["default", "plan"];

function initialState(): NewThreadDialogState {
  return {
    open: false,
    draftId: null,
    retargetDraftId: null,
    projectIndex: 0,
    envMode: "local",
    branch: "",
    modelIndex: 0,
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: "default",
    highlightedField: "project",
    query: "",
    editingBranch: false,
    error: null,
  };
}

function worktreePathFor(branch: string): string | null {
  const clean = branch.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean.length === 0 ? null : `.worktrees/${clean}`;
}

/** Indexes (into `projects`) of the projects whose title or workspace path match `query`. */
export function filterNewThreadProjects(projects: readonly NewThreadProjectOption[], query: string): number[] {
  const needle = query.trim().toLowerCase();
  const matches: number[] = [];
  projects.forEach((project, index) => {
    if (
      needle.length === 0 ||
      project.title.toLowerCase().includes(needle) ||
      (project.workspaceRoot ?? "").toLowerCase().includes(needle)
    ) {
      matches.push(index);
    }
  });
  return matches;
}

export interface CreateNewThreadDialogControllerOptions {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly store: DraftThreadStore;
  readonly projects: readonly NewThreadProjectOption[];
  readonly models: readonly NewThreadModelOption[];
  readonly runtimeModes?: readonly RuntimeMode[];
  readonly interactionModes?: readonly ProviderInteractionMode[];
  readonly initialProjectId?: ProjectId | string;
  readonly retargetDraftId?: string;
  /** Per-project defaults for model, workspace, runtime and interaction mode; applied when a project is picked. */
  readonly resolveDefaults?: (project: NewThreadProjectOption) => NewThreadProjectDefaults;
  /** Drafts the host keeps (the active draft view) are never discarded when the dialog is dismissed. */
  readonly keepDraft?: (draftId: string) => boolean;
  /** The `[+ Add project]` button. */
  readonly onAddProject?: () => void;
  readonly onOpenDraft?: (draft: DraftThreadSession) => void;
  readonly onConfirmDraft?: (draft: DraftThreadSession) => void;
  /** Called when `retargetDraftId` is set and a project is picked. */
  readonly onSelectProject?: (projectId: string, retargetDraftId?: string | null) => void;
  /** Called whenever the dialog is dismissed (`[×]`, backdrop click, Escape). */
  readonly onClose?: () => void;
  readonly onError?: (message: string) => void;
}

let pickerDraftSeq = 0;

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

export function createNewThreadDialogController(
  options: CreateNewThreadDialogControllerOptions,
): NewThreadDialogController {
  const registry = options.registry;
  let projects = sortNewThreadProjects(options.projects);
  let models = options.models;
  let initialProjectId = options.initialProjectId;
  let openSelectProjectOverride: ((projectId: string) => void) | undefined;
  let newWorktreesStartFromOrigin = true;
  /** The runtime mode is only sent to the draft once a default resolved or the user picked one; the store's default seeds it before. */
  let runtimeModeExplicit = false;
  const stateAtom = Atom.make<NewThreadDialogState>({
    ...initialState(),
    projectIndex: Math.max(
      0,
      projects.findIndex((project) => String(project.projectId) === String(initialProjectId ?? "")),
    ),
  }).pipe(Atom.keepAlive, Atom.withLabel("tui:new-thread-dialog:state"));
  const runtimeModes = options.runtimeModes ?? RUNTIME_MODES;
  const interactionModes = options.interactionModes ?? INTERACTION_MODES;

  const state = () => registry.get(stateAtom);
  const patch = (part: Partial<NewThreadDialogState>) => registry.update(stateAtom, (current) => ({ ...current, ...part }));
  const project = () => projects[Math.min(state().projectIndex, Math.max(0, projects.length - 1))];
  const model = () => models[Math.min(state().modelIndex, Math.max(0, models.length - 1))];
  const fail = (message: string) => {
    patch({ error: message });
    options.onError?.(message);
  };
  const draftInput = () => {
    const target = project();
    const selectedModel = model();
    const branch = state().branch.trim();
    return {
      projectId: target?.projectId ?? "",
      environmentId: target?.environmentId ?? "",
      branch: branch.length === 0 ? null : branch,
      worktreePath: state().envMode === "worktree" ? worktreePathFor(branch) : null,
      envMode: state().envMode,
      startFromOrigin: state().envMode === "worktree" && newWorktreesStartFromOrigin,
      ...(selectedModel === undefined ? {} : { modelSelection: selectedModel.modelSelection }),
      ...(runtimeModeExplicit ? { runtimeMode: state().runtimeMode } : {}),
      interactionMode: state().interactionMode,
    } as const;
  };
  /** Project-dependent defaults (model, workspace, runtime mode); the carried-over interaction mode is kept. */
  const applyProjectDefaults = (target: NewThreadProjectOption | undefined, keepInteractionMode: boolean) => {
    if (target === undefined || options.resolveDefaults === undefined) return;
    const defaults = options.resolveDefaults(target);
    newWorktreesStartFromOrigin = defaults.newWorktreesStartFromOrigin ?? true;
    if (defaults.runtimeMode !== undefined) runtimeModeExplicit = true;
    patch({
      ...(defaults.modelIndex === undefined ? {} : { modelIndex: defaults.modelIndex }),
      ...(defaults.envMode === undefined ? {} : { envMode: defaults.envMode }),
      ...(defaults.runtimeMode === undefined ? {} : { runtimeMode: defaults.runtimeMode }),
      ...(defaults.interactionMode === undefined || keepInteractionMode ? {} : { interactionMode: defaults.interactionMode }),
    });
  };
  const syncDraft = (): DraftThreadSession | null => {
    const current = state();
    // Without a project there is nothing to draft; the dialog offers `[+ Add project]` instead.
    if (project() === undefined) return null;
    try {
      if (current.draftId === null) {
        const draft = Effect.runSync(
          options.store.openDraft({
            ...draftInput(),
            draftId: `draft-picker-${++pickerDraftSeq}`,
          }),
        );
        patch({ draftId: draft.draftId, runtimeMode: draft.runtimeMode, error: null });
        options.onOpenDraft?.(draft);
        return draft;
      }
      const draft = Effect.runSync(options.store.configureDraft(current.draftId, draftInput()));
      patch({ error: null });
      return draft;
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
      return null;
    }
  };
  const cycle = <T>(values: readonly T[], current: T, delta: number): T =>
    values[(Math.max(0, values.indexOf(current)) + delta + values.length) % values.length] ?? current;
  const matching = () => filterNewThreadProjects(projects, state().query);
  const moveProject = (delta: number): boolean => {
    const matches = matching();
    if (matches.length === 0) return false;
    const at = Math.max(0, matches.indexOf(state().projectIndex));
    patch({ projectIndex: matches[(at + delta + matches.length) % matches.length] ?? state().projectIndex });
    applyProjectDefaults(project(), true);
    return true;
  };

  return {
    stateAtom,
    open(frame, openOptions) {
      openSelectProjectOverride = openOptions?.onSelectProject;
      const targetInitialProjectId = openOptions?.initialProjectId ?? initialProjectId;
      // Always start on the active/last-used project, never on whichever row the last session ended on.
      const projectIndex = Math.max(
        0,
        projects.findIndex((candidate) => String(candidate.projectId) === String(targetInitialProjectId ?? "")),
      );
      runtimeModeExplicit = false;
      newWorktreesStartFromOrigin = true;
      patch({
        ...initialState(),
        open: true,
        retargetDraftId: openOptions?.retargetDraftId ?? options.retargetDraftId ?? null,
        projectIndex,
      });
      applyProjectDefaults(projects[projectIndex], false);
      // Do not mutate the draft store during a render pass (when `frame` is passed from `renderOverlays`).
      const draft = frame === undefined ? syncDraft() : null;
      if (frame) frame.focused = "t3-new-thread-dialog/content";
      return draft;
    },
    close(frame) {
      openSelectProjectOverride = undefined;
      const draftId = state().draftId;
      patch({ open: false, editingBranch: false, retargetDraftId: null });
      // A dismissed dialog leaves no orphan draft behind, unless it is the draft the host is showing.
      if (draftId !== null && options.keepDraft?.(draftId) !== true) {
        const draft = registry.get(options.store.draftAtom(draftId));
        if (draft === null || draft.initialPrompt.trim().length === 0) {
          Effect.runSync(options.store.discardDraft(draftId));
          patch({ draftId: null });
        }
      }
      if (frame) frame.focused = "t3-composer/field";
      options.onClose?.();
    },
    draft() {
      const draftId = state().draftId;
      return draftId === null ? null : registry.get(options.store.draftAtom(draftId));
    },
    moveField(delta) {
      const at = FIELDS.indexOf(state().highlightedField);
      patch({ highlightedField: FIELDS[(at + delta + FIELDS.length) % FIELDS.length] ?? "project" });
      return true;
    },
    highlightField(field) {
      patch({ highlightedField: field });
    },
    adjust(delta) {
      const current = state();
      if (current.highlightedField === "project") {
        return moveProject(delta);
      } else if (current.highlightedField === "workspace") {
        patch({ envMode: current.envMode === "local" ? "worktree" : "local" });
      } else if (current.highlightedField === "model" && models.length > 0) {
        patch({ modelIndex: (current.modelIndex + delta + models.length) % models.length });
      } else if (current.highlightedField === "runtime") {
        runtimeModeExplicit = true;
        patch({ runtimeMode: cycle(runtimeModes, current.runtimeMode, delta) });
      } else if (current.highlightedField === "interaction") {
        patch({ interactionMode: cycle(interactionModes, current.interactionMode, delta) });
      } else {
        return false;
      }
      syncDraft();
      return true;
    },
    setQuery(value) {
      patch({ query: value, highlightedField: "project" });
      const matches = filterNewThreadProjects(projects, value);
      const first = matches[0];
      if (first !== undefined && !matches.includes(state().projectIndex)) {
        patch({ projectIndex: first });
        applyProjectDefaults(projects[first], true);
      }
    },
    moveProject,
    selectProject(index) {
      if (index < 0 || index >= projects.length) return;
      patch({ projectIndex: index, highlightedField: "project" });
      applyProjectDefaults(projects[index], true);
    },
    addProject(frame) {
      this.close(frame);
      options.onAddProject?.();
    },
    editBranch(frame) {
      patch({ highlightedField: "branch", editingBranch: true });
      if (frame) frame.focused = "t3-new-thread-dialog/content";
    },
    setBranch(value) {
      patch({ branch: value });
      syncDraft();
    },
    finishBranch(frame) {
      patch({ editingBranch: false });
      syncDraft();
      if (frame) frame.focused = "t3-new-thread-dialog/content";
    },
    updateOptions(next) {
      const current = state();
      const currentProject = projects[current.projectIndex];
      const currentModel = models[current.modelIndex];
      projects = sortNewThreadProjects(next.projects);
      models = next.models;
      initialProjectId = next.initialProjectId;
      const targetProjectId = current.open
        ? currentProject?.projectId
        : (initialProjectId ?? currentProject?.projectId);
      const matchedProjectIndex = targetProjectId === undefined
        ? -1
        : projects.findIndex((candidate) => String(candidate.projectId) === String(targetProjectId));
      const nextProjectIndex = matchedProjectIndex >= 0
        ? matchedProjectIndex
        : Math.max(0, Math.min(current.projectIndex, Math.max(0, projects.length - 1)));
      const matchedModelIndex = currentModel === undefined
        ? -1
        : models.findIndex((candidate) => candidate.label === currentModel.label);
      const nextModelIndex = matchedModelIndex >= 0
        ? matchedModelIndex
        : Math.max(0, Math.min(current.modelIndex, Math.max(0, models.length - 1)));
      if (nextProjectIndex !== current.projectIndex || nextModelIndex !== current.modelIndex) {
        patch({ projectIndex: nextProjectIndex, modelIndex: nextModelIndex });
      }
    },
    confirm(frame) {
      const current = state();
      const target = project();
      const retargetId = current.retargetDraftId ?? options.retargetDraftId ?? null;
      if ((retargetId !== null || openSelectProjectOverride !== undefined || options.onSelectProject !== undefined) && target !== undefined) {
        if (openSelectProjectOverride) {
          openSelectProjectOverride(String(target.projectId));
        } else if (options.onSelectProject) {
          options.onSelectProject(String(target.projectId), retargetId);
        }
        if (retargetId !== null || openSelectProjectOverride !== undefined) {
          openSelectProjectOverride = undefined;
          patch({ open: false, editingBranch: false, retargetDraftId: null });
          if (frame) frame.focused = "t3-composer/field";
          options.onClose?.();
          return null;
        }
      }
      const draft = syncDraft();
      if (draft !== null) {
        options.onConfirmDraft?.(draft);
        patch({ open: false, editingBranch: false, retargetDraftId: null });
        if (frame) frame.focused = "t3-composer/field";
      }
      return draft;
    },
  };
}

interface NewThreadDialogProps extends RootProps {
  readonly controller: NewThreadDialogController;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly projects: readonly NewThreadProjectOption[];
  readonly onSelectProject?: (projectId: string) => void;
}

const NewThreadKeys = definePrimitive({
  name: "t3-new-thread-dialog",
  state: (_context: PrimitiveContext<NewThreadDialogProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      trap: true,
      mouse: (key, part) => {
        const action = key.mouse?.action;
        if (action === "scroll-up" || action === "scroll-down") {
          part.props.controller.moveProject(action === "scroll-up" ? -1 : 1);
          return true;
        }
        return false;
      },
      keys: (key, part) => {
        if (key.event === "release") return false;
        const controller = part.props.controller;
        const current = () => part.props.registry.get(controller.stateAtom);
        if (key.name === "escape" && key.alone) {
          controller.close(part.frame);
          return true;
        }
        if (key.name === "up" && key.alone) {
          return controller.moveProject(-1);
        }
        if (key.name === "down" && key.alone) {
          return controller.moveProject(1);
        }
        if (key.name === "enter" && key.alone) {
          const matches = filterNewThreadProjects(part.props.projects, current().query);
          if (part.props.projects.length === 0 || matches.length === 0) {
            controller.addProject(part.frame);
            return true;
          }
          const selected = part.props.projects[current().projectIndex];
          if (selected && part.props.onSelectProject) {
            part.props.onSelectProject(String(selected.projectId));
            controller.close(part.frame);
            return true;
          }
          const confirmed = controller.confirm(part.frame);
          return confirmed !== null || !current().open;
        }
        if (key.name === "backspace" && !key.ctrl && !key.alt) {
          const query = current().query;
          if (query.length === 0) return false;
          controller.setQuery(query.slice(0, -1));
          return true;
        }
        if (key.name === "paste" && key.text.length > 0) {
          controller.setQuery(current().query + key.text.replace(/[\r\n]+/g, ""));
          return true;
        }
        if (key.name === "char" && key.text.length > 0 && !key.ctrl && !key.alt) {
          controller.setQuery(current().query + key.text);
          return true;
        }
        return false;
      },
    });
    return { Root, Content };
  },
});

interface DialogHitProps extends RootProps {
  readonly onPress: () => void;
}
const NewThreadHit = definePrimitive({
  name: "t3-new-thread-hit",
  state: (_context: PrimitiveContext<DialogHitProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", {
      focusable: false,
      press: (part) => part.props.onPress(),
    });
    return { Root, Area };
  },
});

export interface RenderNewThreadDialogOptions {
  readonly retargetDraftId?: string;
  readonly onSelectProject?: (projectId: string) => void;
  readonly sortOrder?: "alphabetical" | "manual" | "recent";
}

export function newThreadDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(38, Math.min(64, boundary.columns - 4)), Math.max(8, Math.min(16, boundary.rows - 4)));
}

function duplicateProjectTitles(projects: readonly NewThreadProjectOption[]): ReadonlySet<string> {
  const envsByTitle = new Map<string, Set<string>>();
  for (const project of projects) {
    const key = project.title.trim().toLowerCase();
    const envs = envsByTitle.get(key) ?? new Set<string>();
    envs.add(String(project.environmentId));
    envsByTitle.set(key, envs);
  }
  const duplicates = new Set<string>();
  for (const [key, envs] of envsByTitle) {
    if (envs.size > 1) duplicates.add(key);
  }
  return duplicates;
}

export function renderNewThreadDialog(
  frame: Frame,
  boundary: Rect,
  controller: NewThreadDialogController,
  registry: AtomRegistry.AtomRegistry,
  rawProjects: readonly NewThreadProjectOption[],
  _models: readonly NewThreadModelOption[],
  styles: T3Styles,
  renderOptions: RenderNewThreadDialogOptions = {},
): void {
  const state = registry.get(controller.stateAtom);
  if (!state.open) return;
  const projects = sortNewThreadProjects(rawProjects, renderOptions.sortOrder);
  const duplicates = duplicateProjectTitles(projects);
  const retargetDraftId = renderOptions.retargetDraftId ?? state.retargetDraftId ?? null;
  const title = retargetDraftId ? "Switch project" : "New thread in…";
  const rect = newThreadDialogRect(boundary);
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: styles.surfaces.modal.border,
    title,
    titleStyle: styles.surfaces.modal.bold,
  });
  if (body.rows <= 0) return;
  renderOverlayBackdrop(
    frame,
    "t3-new-thread-backdrop",
    () => {
      if (!pointInsideRect(frame, rect)) controller.close(frame);
    },
    { label: "Dismiss new thread dialog" },
  );
  NewThreadKeys.Root(
    frame,
    {
      id: "t3-new-thread-dialog",
      controller,
      registry,
      projects,
      ...(renderOptions.onSelectProject ? { onSelectProject: renderOptions.onSelectProject } : {}),
    },
    (root) =>
      NewThreadKeys.Content(root, rect, () => {
        const right = body.x + body.columns - 1;
        const hit = (id: string, area: Rect, label: string, onPress: () => void) =>
          NewThreadHit.Root(frame, { id, onPress }, (node) => NewThreadHit.Area(node, area, null, { value: id, label }));

        // Row 0: project search (`❯ Search projects...`). Typing anywhere filters the list.
        text(frame, body.x + 1, body.y, "❯", styles.surfaces.modal.accent, body);
        const queryText = state.query.length > 0 ? `${state.query}▏` : "Search projects...";
        text(
          frame,
          body.x + 3,
          body.y,
          truncate(queryText, Math.max(0, right - body.x - 3)),
          state.query.length > 0 ? styles.surfaces.modal.text : styles.surfaces.modal.muted,
          body,
        );

        // Filtered project list + pinned `Add project` row at bottom.
        const footerRows = body.rows >= 3 ? 1 : 0;
        const listRows = Math.max(1, body.rows - 1 - footerRows);
        const matches = filterNewThreadProjects(projects, state.query);
        const selectedAt = Math.max(0, matches.indexOf(state.projectIndex));
        const first = Math.max(0, Math.min(selectedAt - Math.floor(listRows / 2), matches.length - listRows));
        if (projects.length === 0) {
          text(frame, body.x + 1, body.y + 1, truncate("No projects yet", body.columns - 2), styles.surfaces.modal.muted, body);
        } else if (matches.length === 0) {
          text(frame, body.x + 1, body.y + 1, truncate("No matching projects.", body.columns - 2), styles.surfaces.modal.muted, body);
        }
        matches.slice(first, first + listRows).forEach((projectIndex, offset) => {
          const option = projects[projectIndex];
          if (option === undefined) return;
          const y = body.y + 1 + offset;
          const rowRect = { x: body.x, y, columns: body.columns, rows: 1 };
          const selected = projectIndex === state.projectIndex;
          hit(`t3-new-thread-project-${projectIndex}`, rowRect, option.title, () => {
            controller.selectProject(projectIndex);
            if (renderOptions.onSelectProject) {
              renderOptions.onSelectProject(String(option.projectId));
              controller.close(frame);
            } else {
              void controller.confirm(frame);
            }
          });
          if (selected) paint(frame, rowRect, styles.popoverSelected);
          const palette = selected ? styles.surfaces.popoverSelected : styles.surfaces.modal;
          const iconWidth = drawProjectIcon(frame, { x: body.x + 1, y, columns: 2, rows: 1 }, option.title, {
            title: option.title,
            ...(option.workspaceRoot === undefined ? {} : { workspaceRoot: option.workspaceRoot }),
            ...(option.faviconPath === undefined ? {} : { faviconPath: option.faviconPath }),
            ...(option.projectIcon === undefined ? {} : { projectIcon: option.projectIcon }),
            ...(option.iconUrl === undefined ? {} : { iconUrl: option.iconUrl }),
            surfaceBg: palette.bg,
            polarity: styles.polarity,
          });
          const titleX = body.x + 2 + Math.max(2, iconWidth);
          const projectTitle = truncate(option.title, Math.max(1, Math.min(widthOf(option.title), Math.floor((right - titleX) / 2))));
          text(frame, titleX, y, projectTitle, selected ? styles.popoverSelected : styles.surfaces.modal.text, body);
          let nextX = titleX + widthOf(projectTitle) + 1;
          if (duplicates.has(option.title.trim().toLowerCase()) && nextX < right) {
            const envBadge = `[${truncate(option.environmentLabel ?? String(option.environmentId), 14)}]`;
            const badgeText = truncate(envBadge, right - nextX);
            text(frame, nextX, y, badgeText, palette.accent, body);
            nextX += widthOf(badgeText) + 1;
          } else {
            nextX += 1;
          }
          if (option.workspaceRoot !== undefined && nextX < right) {
            text(frame, nextX, y, truncate(option.workspaceRoot, right - nextX), palette.muted, body);
          }
        });

        // Pinned `Add project` row at the bottom (always visible even when projects.length > 0).
        if (footerRows > 0) {
          const addY = body.y + body.rows - 1;
          const addLabel = "Add project";
          const addRect = { x: body.x + 1, y: addY, columns: Math.min(widthOf(addLabel), body.columns - 2), rows: 1 };
          hit("t3-new-thread-add-project", addRect, "Add project", () => controller.addProject(frame));
          text(frame, addRect.x, addRect.y, truncate(addLabel, addRect.columns), styles.surfaces.modal.accent, body);
          if (state.error) {
            const errX = addRect.x + addRect.columns + 2;
            if (errX < right) {
              text(frame, errX, addY, truncate(state.error, right - errX), styles.surfaces.modal.danger, body);
            }
          }
        }

        const closeRect: Rect = {
          x: rect.x + Math.max(0, rect.columns - 4),
          y: rect.y,
          columns: Math.min(3, rect.columns),
          rows: 1,
        };
        if (closeRect.columns > 0 && closeRect.rows > 0) {
          hit("t3-new-thread-close", closeRect, "Close new thread dialog", () => controller.close(frame));
          text(frame, closeRect.x, closeRect.y, "[×]", styles.surfaces.modal.muted, closeRect);
        }
      }),
  );
}

export function confirmNewThreadDialog(frame: Frame, controller: NewThreadDialogController): boolean {
  return controller.confirm(frame) !== null;
}
