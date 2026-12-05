import {
  center,
  definePrimitive,
  drawBox,
  type Frame,
  Input,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
} from "tui";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  EnvironmentId,
  ProjectId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "../t3-bridge/index.ts";
import type { DraftThreadSession, DraftThreadStore } from "../state/draftThreads.ts";
import type { T3Styles } from "./theme.ts";

export interface NewThreadProjectOption {
  readonly projectId: ProjectId | string;
  readonly environmentId: EnvironmentId | string;
  readonly title: string;
}

export interface NewThreadModelOption {
  readonly label: string;
  readonly modelSelection: ModelSelection;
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
  readonly editingBranch: boolean;
  readonly error: string | null;
}

export interface NewThreadDialogController {
  readonly stateAtom: Atom.Atom<NewThreadDialogState>;
  open(frame?: Frame): DraftThreadSession | null;
  close(frame?: Frame): void;
  draft(): DraftThreadSession | null;
  moveField(delta: number): boolean;
  adjust(delta: number): boolean;
  editBranch(frame?: Frame): void;
  setBranch(value: string): void;
  finishBranch(frame?: Frame): void;
  confirm(frame?: Frame): DraftThreadSession | null;
}

const FIELDS: readonly NewThreadDialogField[] = ["project", "workspace", "branch", "model", "runtime", "interaction"];
const RUNTIME_MODES: readonly RuntimeMode[] = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const INTERACTION_MODES: readonly ProviderInteractionMode[] = ["default", "plan"];

function initialState(): NewThreadDialogState {
  return {
    open: false,
    draftId: null,
    projectIndex: 0,
    envMode: "local",
    branch: "",
    modelIndex: 0,
    runtimeMode: "approval-required",
    interactionMode: "default",
    highlightedField: "project",
    editingBranch: false,
    error: null,
  };
}

function worktreePathFor(branch: string): string | null {
  const clean = branch.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean.length === 0 ? null : `.worktrees/${clean}`;
}

export interface CreateNewThreadDialogControllerOptions {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly store: DraftThreadStore;
  readonly projects: readonly NewThreadProjectOption[];
  readonly models: readonly NewThreadModelOption[];
  readonly runtimeModes?: readonly RuntimeMode[];
  readonly interactionModes?: readonly ProviderInteractionMode[];
  readonly initialProjectId?: ProjectId | string;
  readonly onOpenDraft?: (draft: DraftThreadSession) => void;
  readonly onConfirmDraft?: (draft: DraftThreadSession) => void;
  readonly onError?: (message: string) => void;
}

export function createNewThreadDialogController(
  options: CreateNewThreadDialogControllerOptions,
): NewThreadDialogController {
  const registry = options.registry;
  const stateAtom = Atom.make<NewThreadDialogState>({
    ...initialState(),
    projectIndex: Math.max(
      0,
      options.projects.findIndex((project) => String(project.projectId) === String(options.initialProjectId ?? "")),
    ),
  }).pipe(Atom.keepAlive, Atom.withLabel("tui:new-thread-dialog:state"));
  const runtimeModes = options.runtimeModes ?? RUNTIME_MODES;
  const interactionModes = options.interactionModes ?? INTERACTION_MODES;

  const state = () => registry.get(stateAtom);
  const patch = (part: Partial<NewThreadDialogState>) => registry.update(stateAtom, (current) => ({ ...current, ...part }));
  const project = () => options.projects[Math.min(state().projectIndex, Math.max(0, options.projects.length - 1))];
  const model = () => options.models[Math.min(state().modelIndex, Math.max(0, options.models.length - 1))];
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
      startFromOrigin: state().envMode === "worktree",
      ...(selectedModel === undefined ? {} : { modelSelection: selectedModel.modelSelection }),
      runtimeMode: state().runtimeMode,
      interactionMode: state().interactionMode,
    } as const;
  };
  const syncDraft = (): DraftThreadSession | null => {
    const current = state();
    try {
      if (current.draftId === null) {
        const draft = Effect.runSync(options.store.openDraft(draftInput()));
        patch({ draftId: draft.draftId, error: null });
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

  return {
    stateAtom,
    open(frame) {
      patch({ ...initialState(), open: true, projectIndex: state().projectIndex });
      const draft = syncDraft();
      if (frame) frame.focused = "t3-new-thread-dialog/content";
      return draft;
    },
    close(frame) {
      patch({ open: false, editingBranch: false });
      if (frame) frame.focused = "t3-composer/field";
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
    adjust(delta) {
      const current = state();
      if (current.highlightedField === "project" && options.projects.length > 0) {
        patch({ projectIndex: (current.projectIndex + delta + options.projects.length) % options.projects.length });
      } else if (current.highlightedField === "workspace") {
        patch({ envMode: current.envMode === "local" ? "worktree" : "local" });
      } else if (current.highlightedField === "model" && options.models.length > 0) {
        patch({ modelIndex: (current.modelIndex + delta + options.models.length) % options.models.length });
      } else if (current.highlightedField === "runtime") {
        patch({ runtimeMode: cycle(runtimeModes, current.runtimeMode, delta) });
      } else if (current.highlightedField === "interaction") {
        patch({ interactionMode: cycle(interactionModes, current.interactionMode, delta) });
      } else {
        return false;
      }
      syncDraft();
      return true;
    },
    editBranch(frame) {
      patch({ highlightedField: "branch", editingBranch: true });
      if (frame) frame.focused = "t3-new-thread-branch/field";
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
    confirm(frame) {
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
  readonly projects: readonly NewThreadProjectOption[];
  readonly models: readonly NewThreadModelOption[];
  readonly styles: T3Styles;
  readonly highlightedField: NewThreadDialogField;
}

const NewThreadKeys = definePrimitive({
  name: "t3-new-thread-dialog",
  state: (_context: PrimitiveContext<NewThreadDialogProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      trap: true,
      keys: (key, part) => {
        const controller = part.props.controller;
        if (key.name === "escape" && key.alone) {
          controller.close(part.frame);
          return true;
        }
        if (key.name === "up" && key.alone) return controller.moveField(-1);
        if (key.name === "down" && key.alone) return controller.moveField(1);
        if ((key.name === "left" || key.name === "right") && key.alone) {
          return controller.adjust(key.name === "right" ? 1 : -1);
        }
        if (key.name === "enter" && key.alone) {
          if (part.props.highlightedField === "branch") {
            part.props.controller.editBranch(part.frame);
            return true;
          }
          return part.props.controller.confirm(part.frame) !== null;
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
      focusable: true,
      press: (part) => part.props.onPress(),
    });
    return { Root, Area };
  },
});

export function newThreadDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(38, Math.min(68, boundary.columns - 4)), Math.max(11, Math.min(17, boundary.rows - 4)));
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
    style: styles.paneBorderFocused,
    title: "New thread",
    titleStyle: styles.modalTitle,
  });
  if (body.rows <= 0) return;
  NewThreadKeys.Root(frame, { id: "t3-new-thread-dialog", controller, projects, models, styles, highlightedField: state.highlightedField }, (root) =>
    NewThreadKeys.Content(root, rect, () => {
      const project = projects[state.projectIndex];
      const model = models[state.modelIndex];
      const rows = [
        { field: "project" as const, label: "Project", value: project?.title ?? "No projects" },
        { field: "workspace" as const, label: "Workspace", value: state.envMode === "local" ? "Local checkout" : "Worktree from origin" },
        { field: "branch" as const, label: "Branch", value: state.branch.trim() || "Default branch" },
        { field: "model" as const, label: "Model", value: model?.label ?? "Server default" },
        { field: "runtime" as const, label: "Runtime", value: state.runtimeMode },
        { field: "interaction" as const, label: "Mode", value: state.interactionMode },
      ];
      rows.forEach((row, index) => {
        const y = body.y + index;
        if (y >= body.y + body.rows - 2) return;
        const selected = state.highlightedField === row.field;
        const rowRect = { x: body.x, y, columns: body.columns, rows: 1 };
        NewThreadHit.Root(
          frame,
          {
            id: `t3-new-thread-hit-${row.field}`,
            onPress: () => {
              if (row.field === "branch") controller.editBranch(frame);
              else {
                while (registry.get(controller.stateAtom).highlightedField !== row.field) controller.moveField(1);
                controller.adjust(1);
              }
            },
          },
          (hit) => NewThreadHit.Area(hit, rowRect, null, { value: row.field, label: row.label }),
        );
        if (selected) paint(frame, rowRect, styles.sidebarSelected);
        const style = selected ? styles.sidebarSelected : styles.text;
        text(frame, body.x + 1, y, truncate(row.label, 12), selected ? style : styles.muted, body);
        const valueX = body.x + 14;
        if (row.field === "branch" && state.editingBranch) {
          Input.Root(
            frame,
            {
              id: "t3-new-thread-branch",
              label: "Branch",
              value: state.branch,
              placeholder: "feature/branch",
              onValueChange: (value) => controller.setBranch(value),
              onSubmit: () => controller.finishBranch(frame),
            },
            (input) => Input.Field(input, { x: valueX, y, columns: Math.max(1, body.x + body.columns - valueX - 1), rows: 1 }),
          );
        } else {
          text(frame, valueX, y, truncate(row.value, Math.max(0, body.x + body.columns - valueX - 1)), style, body);
        }
      });
      const footerY = body.y + body.rows - 2;
      NewThreadHit.Root(
        frame,
        { id: "t3-new-thread-start", onPress: () => void controller.confirm(frame) },
        (hit) =>
          NewThreadHit.Area(
            hit,
            { x: body.x, y: footerY, columns: body.columns, rows: 1 },
            null,
            { value: "start", label: "Start draft" },
          ),
      );
      const help = state.error ?? "↑↓ field · ←→ change · Enter/click starts the draft · Esc close";
      text(frame, body.x + 1, footerY, truncate(help, body.columns - 2), state.error ? styles.status.error : styles.muted, body);
      text(frame, body.x + 1, footerY + 1, truncate("Enter starts the draft; the first submitted prompt creates the real thread.", body.columns - 2), styles.muted, body);
    }),
  );
}

export function confirmNewThreadDialog(frame: Frame, controller: NewThreadDialogController): boolean {
  return controller.confirm(frame) !== null;
}
