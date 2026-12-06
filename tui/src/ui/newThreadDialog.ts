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
import { drawProviderIcon } from "./graphics/providerIcons.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { ProjectSummary } from "./types.ts";

export interface NewThreadProjectOption {
  readonly projectId: ProjectId | string;
  readonly environmentId: EnvironmentId | string;
  readonly title: string;
  readonly workspaceRoot?: string;
  readonly faviconPath?: string | null;
  readonly projectIcon?: ProjectSummary["projectIcon"];
  readonly iconUrl?: string | null;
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

export interface NewThreadDialogController {
  readonly stateAtom: Atom.Atom<NewThreadDialogState>;
  open(frame?: Frame): DraftThreadSession | null;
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
const RUNTIME_LABELS: Record<RuntimeMode, string> = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};
const INTERACTION_LABELS: Record<ProviderInteractionMode, string> = { default: "Chat", plan: "Plan" };

function initialState(): NewThreadDialogState {
  return {
    open: false,
    draftId: null,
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
  /** Per-project defaults for model, workspace, runtime and interaction mode; applied when a project is picked. */
  readonly resolveDefaults?: (project: NewThreadProjectOption) => NewThreadProjectDefaults;
  /** Drafts the host keeps (the active draft view) are never discarded when the dialog is dismissed. */
  readonly keepDraft?: (draftId: string) => boolean;
  /** The empty state's `[+ Add project]` button. */
  readonly onAddProject?: () => void;
  readonly onOpenDraft?: (draft: DraftThreadSession) => void;
  readonly onConfirmDraft?: (draft: DraftThreadSession) => void;
  /** Called whenever the dialog is dismissed (`[×]`, `[Cancel]`, backdrop click, Escape). */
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
  let projects = options.projects;
  let models = options.models;
  let initialProjectId = options.initialProjectId;
  let branchBeforeEdit: string | null = null;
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
    syncDraft();
    return true;
  };

  return {
    stateAtom,
    open(frame) {
      branchBeforeEdit = null;
      // Always start on the active/last-used project, never on whichever row the last session ended on.
      const projectIndex = Math.max(
        0,
        projects.findIndex((candidate) => String(candidate.projectId) === String(initialProjectId ?? "")),
      );
      runtimeModeExplicit = false;
      newWorktreesStartFromOrigin = true;
      patch({ ...initialState(), open: true, projectIndex });
      applyProjectDefaults(projects[projectIndex], false);
      const draft = syncDraft();
      if (frame) frame.focused = "t3-new-thread-dialog/content";
      return draft;
    },
    close(frame) {
      branchBeforeEdit = null;
      const draftId = state().draftId;
      patch({ open: false, editingBranch: false });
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
        syncDraft();
      }
    },
    moveProject,
    selectProject(index) {
      if (index < 0 || index >= projects.length) return;
      patch({ projectIndex: index, highlightedField: "project" });
      applyProjectDefaults(projects[index], true);
      syncDraft();
    },
    addProject(frame) {
      this.close(frame);
      options.onAddProject?.();
    },
    editBranch(frame) {
      branchBeforeEdit = state().branch;
      patch({ highlightedField: "branch", editingBranch: true });
      if (frame) frame.focused = "t3-new-thread-dialog/content";
    },
    setBranch(value) {
      patch({ branch: value });
      syncDraft();
    },
    finishBranch(frame, finishOptions) {
      const reverted = finishOptions?.revert === true && branchBeforeEdit !== null ? branchBeforeEdit : state().branch;
      branchBeforeEdit = null;
      patch({ branch: reverted, editingBranch: false });
      syncDraft();
      if (frame) frame.focused = "t3-new-thread-dialog/content";
    },
    updateOptions(next) {
      const current = state();
      const currentProject = projects[current.projectIndex];
      const currentModel = models[current.modelIndex];
      projects = next.projects;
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
      branchBeforeEdit = null;
      const draft = syncDraft();
      if (draft !== null) {
        options.onConfirmDraft?.(draft);
        patch({ open: false, editingBranch: false });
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
        if (current().editingBranch) {
          if (key.name === "escape") {
            controller.finishBranch(part.frame, { revert: true });
            return true;
          }
          if (key.name === "enter" && !key.ctrl && !key.alt) {
            controller.finishBranch(part.frame);
            return true;
          }
          if (key.name === "backspace" && !key.ctrl && !key.alt) {
            const branch = current().branch;
            if (branch.length > 0) controller.setBranch(branch.slice(0, -1));
            return true;
          }
          if (key.name === "paste" && key.text.length > 0) {
            controller.setBranch(current().branch + key.text.replace(/[\r\n]+/g, ""));
            return true;
          }
          if (key.name === "char" && key.text.length > 0 && !key.ctrl && !key.alt) {
            controller.setBranch(current().branch + key.text);
            return true;
          }
          return true;
        }
        if (key.name === "escape" && key.alone) {
          controller.close(part.frame);
          return true;
        }
        if (key.name === "tab" && !key.ctrl && !key.alt) return controller.moveField(key.shift ? -1 : 1);
        if (key.name === "up" && key.alone) {
          if (current().highlightedField === "project") return controller.moveProject(-1);
          return controller.moveField(-1);
        }
        if (key.name === "down" && key.alone) {
          if (current().highlightedField === "project") {
            const matches = filterNewThreadProjects(part.props.projects, current().query);
            if (matches.at(-1) === current().projectIndex || matches.length === 0) return controller.moveField(1);
            return controller.moveProject(1);
          }
          return controller.moveField(1);
        }
        if ((key.name === "left" || key.name === "right") && key.alone) {
          return controller.adjust(key.name === "right" ? 1 : -1);
        }
        if (key.name === "enter" && key.alone) {
          if (part.props.projects.length === 0) {
            controller.addProject(part.frame);
            return true;
          }
          if (current().highlightedField === "branch") {
            controller.editBranch(part.frame);
            return true;
          }
          return controller.confirm(part.frame) !== null;
        }
        if (key.name === "backspace" && !key.ctrl && !key.alt) {
          const query = current().query;
          if (query.length === 0) return false;
          controller.setQuery(query.slice(0, -1));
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

export function newThreadDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(38, Math.min(68, boundary.columns - 4)), Math.max(11, Math.min(18, boundary.rows - 4)));
}

export function renderNewThreadDialog(
  frame: Frame,
  boundary: Rect,
  controller: NewThreadDialogController,
  registry: AtomRegistry.AtomRegistry,
  projects: readonly NewThreadProjectOption[],
  models: readonly NewThreadModelOption[],
  styles: T3Styles,
): void {
  const state = registry.get(controller.stateAtom);
  if (!state.open) return;
  const rect = newThreadDialogRect(boundary);
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: styles.surfaces.modal.border,
    title: "New thread",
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
  NewThreadKeys.Root(frame, { id: "t3-new-thread-dialog", controller, registry, projects }, (root) =>
    NewThreadKeys.Content(root, rect, () => {
      const right = body.x + body.columns - 1;
      const model = models[state.modelIndex];
      const hit = (id: string, area: Rect, label: string, onPress: () => void) =>
        NewThreadHit.Root(frame, { id, onPress }, (node) => NewThreadHit.Area(node, area, null, { value: id, label }));

      // Row 0: project search. Typing anywhere filters the list.
      const searchHighlighted = state.highlightedField === "project";
      text(frame, body.x + 1, body.y, "⌕", styles.surfaces.modal.muted, body);
      const queryText = state.query.length > 0 ? `${state.query}${searchHighlighted ? "▏" : ""}` : "Search projects…";
      text(
        frame,
        body.x + 3,
        body.y,
        truncate(queryText, Math.max(0, right - body.x - 3)),
        state.query.length > 0 ? styles.surfaces.modal.text : styles.surfaces.modal.muted,
        body,
      );

      // Project list: real project icon + name + workspace folder. Click starts the draft there.
      const listRows = Math.max(1, body.rows - 5);
      const matches = filterNewThreadProjects(projects, state.query);
      const selectedAt = Math.max(0, matches.indexOf(state.projectIndex));
      const first = Math.max(0, Math.min(selectedAt - Math.floor(listRows / 2), matches.length - listRows));
      if (projects.length === 0) {
        text(frame, body.x + 1, body.y + 1, truncate("No projects yet", body.columns - 2), styles.surfaces.modal.muted, body);
        const addLabel = "[+ Add project]";
        const addRect = { x: body.x + 1, y: body.y + 2, columns: Math.min(widthOf(addLabel), body.columns - 2), rows: 1 };
        hit("t3-new-thread-add-project", addRect, "Add project", () => controller.addProject(frame));
        text(frame, addRect.x, addRect.y, truncate(addLabel, addRect.columns), styles.surfaces.modal.accent, body);
      } else if (matches.length === 0) {
        text(frame, body.x + 1, body.y + 1, truncate("No projects match", body.columns - 2), styles.surfaces.modal.muted, body);
      }
      matches.slice(first, first + listRows).forEach((projectIndex, offset) => {
        const option = projects[projectIndex];
        if (option === undefined) return;
        const y = body.y + 1 + offset;
        const rowRect = { x: body.x, y, columns: body.columns, rows: 1 };
        const selected = projectIndex === state.projectIndex;
        hit(`t3-new-thread-project-${projectIndex}`, rowRect, option.title, () => {
          controller.selectProject(projectIndex);
          void controller.confirm(frame);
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
        const title = truncate(option.title, Math.max(1, Math.min(widthOf(option.title), Math.floor((right - titleX) / 2))));
        text(frame, titleX, y, title, selected ? styles.popoverSelected : styles.surfaces.modal.text, body);
        const pathX = titleX + widthOf(title) + 2;
        if (option.workspaceRoot !== undefined && pathX < right) {
          text(frame, pathX, y, truncate(option.workspaceRoot, right - pathX), palette.muted, body);
        }
      });

      // Bottom toggles: [Local | Worktree] [Branch: …] / [Model] [Runtime] [Mode].
      const pillsA = body.y + body.rows - 4;
      const pillsB = body.y + body.rows - 3;
      const buttonRow = body.y + body.rows - 2;
      const helpRow = body.y + body.rows - 1;
      const pill = (
        id: string,
        x: number,
        y: number,
        label: string,
        field: NewThreadDialogField,
        onPress: () => void,
        iconWidth = 0,
      ): number => {
        const width = Math.min(widthOf(label) + iconWidth, right - x);
        if (width <= 3) return 0;
        const area = { x, y, columns: width, rows: 1 };
        hit(id, area, label, onPress);
        const selected = state.highlightedField === field;
        if (selected) paint(frame, area, styles.popoverSelected);
        text(
          frame,
          x + iconWidth,
          y,
          truncate(label, width - iconWidth),
          selected ? styles.popoverSelected : styles.surfaces.modal.text,
          body,
        );
        return width + 1;
      };
      const focusAndAdjust = (field: NewThreadDialogField) => () => {
        controller.highlightField(field);
        controller.adjust(1);
      };

      // Workspace segmented toggle.
      let x = body.x + 1;
      const workspaceSelected = state.highlightedField === "workspace";
      const segments = [
        { mode: "local" as const, label: "Local" },
        { mode: "worktree" as const, label: "Worktree" },
      ];
      const workspaceWidth = widthOf("[Local | Worktree]");
      const workspaceRect = { x, y: pillsA, columns: Math.min(workspaceWidth, right - x), rows: 1 };
      if (workspaceSelected) paint(frame, workspaceRect, styles.popoverSelected);
      const frameStyle = workspaceSelected ? styles.popoverSelected : styles.surfaces.modal.muted;
      text(frame, x, pillsA, "[", frameStyle, body);
      let segmentX = x + 1;
      segments.forEach((segment, index) => {
        const active = state.envMode === segment.mode;
        const style = active ? styles.surfaces.modal.accent : frameStyle;
        hit(`t3-new-thread-workspace-${segment.mode}`, { x: segmentX, y: pillsA, columns: widthOf(segment.label), rows: 1 }, `${segment.label} workspace`, () => {
          controller.highlightField("workspace");
          if (registry.get(controller.stateAtom).envMode !== segment.mode) controller.adjust(1);
        });
        text(frame, segmentX, pillsA, segment.label, active && workspaceSelected ? styles.popoverSelected : style, body);
        segmentX += widthOf(segment.label);
        if (index === 0) {
          text(frame, segmentX, pillsA, " | ", frameStyle, body);
          segmentX += 3;
        }
      });
      text(frame, segmentX, pillsA, "]", frameStyle, body);
      x += workspaceWidth + 1;

      // Branch pill (becomes an inline input while editing).
      if (state.editingBranch) {
        const editWidth = Math.max(1, right - x);
        const editRect: Rect = { x, y: pillsA, columns: editWidth, rows: 1 };
        paint(frame, editRect, styles.popoverSelected);
        const label = state.branch.length > 0 ? `[Branch: ${state.branch}▏]` : "[Branch: feature/branch▏]";
        text(frame, x, pillsA, truncate(label, editWidth), styles.popoverSelected, editRect);
      } else {
        x += pill(
          "t3-new-thread-branch-pill",
          x,
          pillsA,
          `[Branch: ${state.branch.trim() || "default"}]`,
          "branch",
          () => controller.editBranch(frame),
        );
      }

      // Model / runtime / interaction mode pills.
      let bx = body.x + 1;
      const modelLabel = model?.label ?? "Server default";
      let iconWidth = 0;
      if (model) {
        iconWidth = drawProviderIcon(
          frame,
          { x: bx, y: pillsB, columns: 2, rows: 1 },
          {
            driver: model.driver ?? model.modelSelection.instanceId,
            instanceId: model.modelSelection.instanceId,
            model: model.modelSelection.model,
            label: model.label,
            ...(model.accentColor === undefined ? {} : { accentColor: model.accentColor }),
          },
          {
            surfaceBg: state.highlightedField === "model" ? styles.surfaces.popoverSelected.bg : styles.surfaces.modal.bg,
            polarity: styles.polarity,
          },
        );
        if (iconWidth > 0) iconWidth += 1;
      }
      bx += pill(
        "t3-new-thread-model-pill",
        bx,
        pillsB,
        `${truncate(modelLabel, 30)} ▾`,
        "model",
        focusAndAdjust("model"),
        iconWidth,
      );
      bx += pill(
        "t3-new-thread-runtime-pill",
        bx,
        pillsB,
        `[${RUNTIME_LABELS[state.runtimeMode]}]`,
        "runtime",
        focusAndAdjust("runtime"),
      );
      pill(
        "t3-new-thread-interaction-pill",
        bx,
        pillsB,
        `[${INTERACTION_LABELS[state.interactionMode]}]`,
        "interaction",
        focusAndAdjust("interaction"),
      );

      // Buttons.
      const button = (id: string, bxPos: number, label: string, onPress: () => void, style: number): number => {
        const width = widthOf(label) + 1;
        hit(id, { x: bxPos, y: buttonRow, columns: width, rows: 1 }, label, onPress);
        text(frame, bxPos, buttonRow, label, style, body);
        return width;
      };
      let buttonX = body.x + 1;
      buttonX += button(
        "t3-new-thread-create",
        buttonX,
        "[Start draft]",
        () => void controller.confirm(frame),
        styles.surfaces.modal.accent,
      ) + 1;
      buttonX += button("t3-new-thread-cancel", buttonX, "[Cancel]", () => controller.close(frame), styles.surfaces.modal.muted) + 1;
      if (state.editingBranch) {
        button("t3-new-thread-branch-done", buttonX, "[Done]", () => controller.finishBranch(frame), styles.surfaces.modal.accent);
      }
      const help = state.error ?? (state.editingBranch ? "Type branch name · Enter save · Esc cancel" : "Type to filter · ↑↓ navigate · ←→ change · Enter start · Esc close");
      text(
        frame,
        body.x + 1,
        helpRow,
        truncate(help, body.columns - 2),
        state.error ? styles.surfaces.modal.danger : styles.surfaces.modal.muted,
        body,
      );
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
