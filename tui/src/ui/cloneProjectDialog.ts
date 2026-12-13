/**
 * The clone dialog: web's palette clone flow (`CommandPalette.tsx` `buildAddProjectSourceGroups` and
 * `submitAddProjectCloneFlow`) as three steps in one dialog.
 *
 * 1. source: the Git URL, or a provider whose CLI is set up (`Setup required` rows cannot be picked);
 * 2. repository: `owner/repo` (looked up through the provider) or a URL;
 * 3. destination: the folder to clone into, prefilled with the default, with the folder suggestions of the add-project
 *    path field. Enter starts the clone (`projectClone.start`).
 *
 * Escape steps back, then closes. Ctrl+E cycles the environment, as in the add-project dialog.
 */
import {
  center,
  drawBox,
  type Frame,
  Input,
  paint,
  type Key,
  type Rect,
  text,
  truncate,
  widthOf,
} from "tui";

import { T3State } from "../t3-bridge/index.ts";
import {
  addProjectParentPath,
  addProjectSuggestions,
  AddProjectHit,
  AddProjectKeys,
  completeAddProjectPath,
  configFor,
  environmentOptions,
  pointInsideRect,
} from "./addProjectDialog.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { CloneSourceOption, TuiAppActions, TuiAppState } from "./types.ts";

const { appendBrowsePathSegment } = T3State.ProjectsState;
const { addProjectRemoteSourcePathHint } = T3State.ProjectsOperations;

type Step = "source" | "repository" | "destination";
type BrowseEntry = { readonly name: string; readonly fullPath: string };

interface CloneView {
  modal: unknown;
  environmentId: string;
  step: Step;
  /** null while the sources load. */
  sources: readonly CloneSourceOption[] | null;
  sourcesFor: string | null;
  highlighted: number;
  source: CloneSourceOption | null;
  repository: string;
  destination: string;
  remoteUrl: string;
  repositoryName: string | null;
  entries: readonly BrowseEntry[];
  fetchedDirectory: string | null;
  inflightDirectory: string | null;
  highlightedFolder: number;
  error: string | null;
  pending: boolean;
  tabHeld: boolean;
  tabGeneration: number;
}

const views = new WeakMap<Frame, CloneView>();

function viewFor(frame: Frame, state: TuiAppState): CloneView {
  let view = views.get(frame);
  if (view === undefined || view.modal !== state.modal) {
    const requested = state.modal.kind === "clone-project" ? state.modal.environmentId : undefined;
    const options = environmentOptions(state);
    view = {
      modal: state.modal,
      environmentId:
        options.find((environment) => environment.environmentId === requested)?.environmentId ??
        options.find((environment) => environment.environmentId === state.activeEnvironmentId)?.environmentId ??
        options[0]?.environmentId ??
        requested ??
        state.activeEnvironmentId ??
        "",
      step: "source",
      sources: null,
      sourcesFor: null,
      highlighted: 0,
      source: null,
      repository: "",
      destination: "",
      remoteUrl: "",
      repositoryName: null,
      entries: [],
      fetchedDirectory: null,
      inflightDirectory: null,
      highlightedFolder: -1,
      error: null,
      pending: false,
      tabHeld: false,
      tabGeneration: -1,
    };
    views.set(frame, view);
  }
  return view;
}

export function cloneProjectDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(30, Math.min(76, boundary.columns - 4)), Math.max(12, Math.min(20, boundary.rows - 4)));
}

export function renderCloneProjectDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "clone-project") return;
  const view = viewFor(frame, state);
  const modal = state.modal;
  const close = () => actions.setModal({ kind: "none" });
  const environments = environmentOptions(state);
  const platform = configFor(state, view.environmentId)?.environment?.platform?.os ?? "";
  const activeProject = state.projects.find((project) => project.id === state.activeProjectId);

  // The sources of this environment load once (and again after the environment changes).
  if (view.sourcesFor !== view.environmentId && actions.loadCloneSources !== undefined) {
    const environmentId = view.environmentId;
    view.sourcesFor = environmentId;
    view.sources = null;
    void Promise.resolve(actions.loadCloneSources(environmentId)).then((sources) => {
      if (view.environmentId !== environmentId) return;
      view.sources = sources;
      view.highlighted = Math.max(0, sources.findIndex((source) => source.ready));
      frame.redraw();
    });
  }

  const suggestions = view.step === "destination" ? addProjectSuggestions(view.destination, view.entries, platform) : null;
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
      ).then((result) => {
        if (view.inflightDirectory === directory) view.inflightDirectory = null;
        if (view.environmentId !== environmentId) return;
        view.fetchedDirectory = directory;
        view.entries = "error" in result ? [] : result.entries;
        frame.redraw();
      });
    }
  }

  let inputSetValue: ((value: string) => void) | null = null;
  let inputEdit: ((key: Key) => boolean) | null = null;
  const fieldValue = () => (view.step === "repository" ? view.repository : view.destination);
  const setField = (value: string) => {
    if (view.step === "repository") view.repository = value;
    else view.destination = value;
    view.error = null;
    view.highlightedFolder = -1;
  };
  const goTo = (step: Step) => {
    view.step = step;
    view.error = null;
    view.highlightedFolder = -1;
    inputSetValue?.(step === "repository" ? view.repository : step === "destination" ? view.destination : "");
    frame.redraw();
  };

  const pickSource = (index: number) => {
    const source = view.sources?.[index];
    if (source === undefined) return;
    if (!source.ready) {
      view.error = source.setupHint ?? "Set this provider up in Settings › Source control first.";
      frame.redraw();
      return;
    }
    view.source = source;
    view.repository = "";
    view.error = null;
    goTo("repository");
  };

  const lookup = async () => {
    if (view.pending || view.source === null) return;
    const repository = view.repository.trim();
    if (repository.length === 0) {
      view.error = view.source.source === "url" ? "Enter a repository URL." : "Enter a repository.";
      frame.redraw();
      return;
    }
    if (actions.lookupCloneRepository === undefined) {
      view.error = "Connect to a T3 server to clone a repository.";
      frame.redraw();
      return;
    }
    view.pending = true;
    view.error = null;
    frame.redraw();
    const result = await actions.lookupCloneRepository({ environmentId: view.environmentId, source: view.source.source, repository });
    view.pending = false;
    if (!result.ok) {
      view.error = result.error;
      frame.redraw();
      return;
    }
    view.remoteUrl = result.remoteUrl;
    view.repositoryName = result.repository;
    view.destination = result.destinationPath;
    view.fetchedDirectory = null;
    view.entries = [];
    goTo("destination");
  };

  const startClone = async () => {
    if (view.pending) return;
    if (actions.startProjectClone === undefined) {
      view.error = "Connect to a T3 server to clone a repository.";
      frame.redraw();
      return;
    }
    view.pending = true;
    view.error = null;
    frame.redraw();
    const result = await actions.startProjectClone({
      environmentId: view.environmentId,
      remoteUrl: view.remoteUrl,
      destinationPath: view.destination.trim(),
      ...(modal.draftId === undefined ? {} : { draftId: modal.draftId }),
    });
    view.pending = false;
    if (!result.ok) view.error = result.error ?? "Could not start the clone.";
    frame.redraw();
  };

  const moveSource = (delta: number): boolean => {
    const count = view.sources?.length ?? 0;
    if (count === 0) return false;
    view.highlighted = (view.highlighted + delta + count) % count;
    view.error = null;
    return true;
  };
  const moveFolder = (delta: number): boolean => {
    const count = suggestions?.visibleEntries.length ?? 0;
    if (count === 0) return false;
    const next = view.highlightedFolder + delta;
    view.highlightedFolder = next < -1 ? count - 1 : next >= count ? -1 : next;
    return true;
  };
  const cycleEnvironment = (delta: number): boolean => {
    if (environments.length <= 1) return false;
    const at = environments.findIndex((environment) => environment.environmentId === view.environmentId);
    const next = environments[(at + delta + environments.length) % environments.length];
    if (next === undefined) return false;
    view.environmentId = next.environmentId;
    view.step = "source";
    view.sources = null;
    view.sourcesFor = null;
    view.error = null;
    frame.redraw();
    return true;
  };
  const back = () => {
    if (view.step === "destination") goTo("repository");
    else if (view.step === "repository") goTo("source");
    else close();
  };

  const navigate = (key: Key): boolean => {
    if (key.name === "escape" && key.alone) {
      back();
      return true;
    }
    if (key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === "e") return cycleEnvironment(1);
    if (!key.alone || key.ctrl || key.alt) return false;
    if (view.step === "source") {
      if (key.name === "up") return moveSource(-1);
      if (key.name === "down") return moveSource(1);
      if (key.name === "tab") return cycleEnvironment(1);
      if (key.name === "enter") {
        pickSource(view.highlighted);
        return true;
      }
      return false;
    }
    if (view.step === "repository") {
      if (key.name === "enter") {
        void lookup();
        return true;
      }
      return false;
    }
    if (suggestions === null) return false;
    if (key.name === "up") return moveFolder(-1);
    if (key.name === "down") return moveFolder(1);
    if (key.name === "tab") {
      const completed = completeAddProjectPath(view.destination, suggestions, view.highlightedFolder);
      if (completed === null) return true;
      setField(completed);
      inputSetValue?.(completed);
      return true;
    }
    if (key.name === "backspace") {
      const parent = addProjectParentPath(view.destination);
      if (parent === null) return false;
      setField(parent);
      inputSetValue?.(parent);
      return true;
    }
    if (key.name === "enter") {
      const picked = view.highlightedFolder >= 0 ? suggestions.visibleEntries[view.highlightedFolder] : undefined;
      if (picked === undefined) {
        void startClone();
        return true;
      }
      const next = appendBrowsePathSegment(suggestions.directoryPath, picked.name);
      setField(next);
      inputSetValue?.(next);
      return true;
    }
    return false;
  };
  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    return navigate(key) || (view.step === "source" ? false : (inputEdit?.(key) ?? false));
  };

  const rect = cloneProjectDialogRect(frame.rect);
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: styles.surfaces.modal.border,
    title: "Clone repository",
    titleStyle: styles.surfaces.modal.bold,
  });
  if (body.rows < 6 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    "t3-clone-project-backdrop",
    () => {
      if (!pointInsideRect(frame, rect)) close();
    },
    {
      label: "Dismiss clone dialog",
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
  const footerY = body.y + body.rows - 1;
  const errorY = footerY - 1;

  AddProjectKeys.Root(frame, { id: "t3-clone-project-keys", onKey: handleKey }, (keys) =>
    AddProjectKeys.Trap(keys, rect, () => {
      const headerY = body.y;
      if (environments.length > 1) {
        const current = environments.find((environment) => environment.environmentId === view.environmentId) ?? environments[0];
        const label = `[${truncate(current?.label ?? current?.environmentId ?? "environment", 20)} ▾]`;
        hit("t3-clone-project-environment", { x: right - widthOf(label) + 1, y: headerY, columns: widthOf(label), rows: 1 }, "Change environment", () => {
          cycleEnvironment(1);
        });
        text(frame, right - widthOf(label) + 1, headerY, label, styles.surfaces.modal.accent, body);
      }
      const stepLabel =
        view.step === "source" ? "Source" : view.step === "repository" ? (view.source?.label ?? "Repository") : "Destination";
      text(frame, body.x + 1, headerY, truncate(stepLabel, Math.max(1, body.columns - 28)), styles.surfaces.modal.bold, body);

      const inputY = body.y + 1;
      const dividerY = body.y + 2;
      let listTop = dividerY + 1;
      if (view.step !== "source") {
        text(frame, body.x + 1, inputY, "❯", styles.surfaces.modal.accent, body);
        Input.Root(
          frame,
          {
            id: "t3-clone-project-input",
            label: view.step === "repository" ? "Repository" : "Clone destination",
            placeholder:
              view.step === "repository" && view.source !== null
                ? view.source.source === "url"
                  ? "URL"
                  : addProjectRemoteSourcePathHint(view.source.source as never)
                : "~/path/to/folder",
            value: fieldValue(),
            onValueChange: (value) => {
              setField(value);
              frame.redraw();
            },
            onSubmit: () => undefined,
          },
          (input) => {
            inputSetValue = (value) => input.api.setValue(value);
            inputEdit = (key) => input.api.edit(key);
            Input.Field(input, { x: body.x + 3, y: inputY, columns: Math.max(1, body.columns - 4), rows: 1 });
          },
        );
        if (view.step === "destination") {
          text(
            frame,
            body.x + 1,
            dividerY,
            truncate(`Clone ${view.repositoryName ?? view.remoteUrl} into`, Math.max(1, body.columns - 2)),
            styles.surfaces.modal.muted,
            body,
          );
          listTop = dividerY + 1;
        } else {
          text(frame, body.x, dividerY, "─".repeat(body.columns), styles.surfaces.modal.rule, body);
        }
      } else {
        text(frame, body.x, body.y + 1, "─".repeat(body.columns), styles.surfaces.modal.rule, body);
        listTop = body.y + 2;
      }
      frame.focused = "t3-clone-project-keys/trap";
      // Tab is focus traversal before the trap's keys, so a fresh Tab press is forwarded here (as in the add-project dialog).
      if (view.tabGeneration !== frame.generation) {
        view.tabGeneration = frame.generation;
        const wasHeld = view.tabHeld;
        view.tabHeld = frame.held("tab");
        if (!wasHeld && view.tabHeld) {
          handleKey({ name: "tab", base: "tab", text: "", shift: false, ctrl: false, alt: false, alone: true, event: "press" } as Key);
        }
      }

      const listRows = Math.max(0, errorY - listTop);
      if (view.step === "source") {
        if (view.sources === null) {
          text(frame, body.x + 1, listTop, "Loading sources…", styles.surfaces.modal.muted, body);
        }
        (view.sources ?? []).slice(0, listRows).forEach((source, index) => {
          const y = listTop + index;
          const rowRect: Rect = { x: body.x, y, columns: body.columns, rows: 1 };
          const selected = index === view.highlighted;
          if (selected) paint(frame, rowRect, styles.popoverSelected);
          hit(`t3-clone-project-source-${source.source}`, rowRect, source.label, () => {
            view.highlighted = index;
            pickSource(index);
          });
          const style = selected ? styles.popoverSelected : source.ready ? styles.surfaces.modal.text : styles.surfaces.modal.muted;
          text(frame, body.x + 1, y, truncate(source.label, Math.max(1, body.columns - 2)), style, rowRect);
          const trailing = source.ready ? source.hint : "Setup required";
          const trailingX = body.x + 1 + 22;
          if (trailingX < right) {
            text(frame, trailingX, y, truncate(trailing, Math.max(1, right - trailingX)), source.ready ? styles.surfaces.modal.muted : styles.surfaces.modal.accent, rowRect);
          }
        });
      } else if (view.step === "destination" && suggestions !== null && listRows > 0) {
        const entries = suggestions.visibleEntries;
        if (!suggestions.isBrowsing) {
          text(frame, body.x + 1, listTop + 1, "Type a folder path to browse", styles.surfaces.modal.muted, body);
        }
        const first = Math.max(0, Math.min(view.highlightedFolder - (listRows - 1) + 1, Math.max(0, entries.length - (listRows - 1))));
        entries.slice(first, first + Math.max(0, listRows - 1)).forEach((entry, offset) => {
          const index = first + offset;
          const y = listTop + 1 + offset;
          const rowRect: Rect = { x: body.x, y, columns: body.columns, rows: 1 };
          const selected = index === view.highlightedFolder;
          if (selected) paint(frame, rowRect, styles.popoverSelected);
          hit(`t3-clone-project-entry-${index}`, rowRect, entry.name, () => {
            const next = appendBrowsePathSegment(suggestions.directoryPath, entry.name);
            setField(next);
            inputSetValue?.(next);
            frame.redraw();
          });
          text(frame, body.x + 1, y, truncate(`${entry.name}/`, body.columns - 2), selected ? styles.popoverSelected : styles.surfaces.modal.text, rowRect);
        });
      }

      if (view.error !== null) {
        text(frame, body.x + 1, errorY, truncate(view.error, body.columns - 2), styles.surfaces.modal.danger, body);
      }
      const primary =
        view.step === "source" ? null : view.step === "repository" ? (view.pending ? "[Looking up…]" : "[Next]") : view.pending ? "[Cloning…]" : "[Clone]";
      const buttonX = primary === null ? right + 1 : right - widthOf(primary) + 1;
      if (primary !== null) {
        hit("t3-clone-project-primary", { x: buttonX, y: footerY, columns: widthOf(primary), rows: 1 }, primary, () => {
          if (view.step === "repository") void lookup();
          else void startClone();
        });
        text(frame, buttonX, footerY, primary, styles.surfaces.modal.accent, body);
      }
      const envHint = environments.length > 1 ? " · Ctrl+E env" : "";
      const hint =
        view.step === "source"
          ? `Enter pick · Esc close${envHint}`
          : view.step === "repository"
            ? `Enter continue · Esc back${envHint}`
            : `Tab complete · Enter clone · Esc back${envHint}`;
      text(frame, body.x + 1, footerY, truncate(hint, Math.max(0, buttonX - body.x - 2)), styles.surfaces.modal.muted, body);

      const closeRect: Rect = { x: rect.x + Math.max(0, rect.columns - 4), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 };
      hit("t3-clone-project-close", closeRect, "Close clone dialog", close);
      text(frame, closeRect.x, closeRect.y, "[×]", styles.surfaces.modal.muted, closeRect);
    }),
  );
}
