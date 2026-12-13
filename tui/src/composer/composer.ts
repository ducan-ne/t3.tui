import {
  drawBox,
  paint,
  text,
  type Color,
  type Frame,
  type Rect,
  type StyleInput,
} from "tui";
import {
  T3Composer,
  type T3ComposerProps,
} from "./T3Composer.ts";
import { DEFAULT_MAX_AUTOCOMPLETE_ROWS } from "./widget.ts";
import { NO_USER_INPUT_ANSWERS, userInputProgress } from "../state/composerRequests.ts";
import { DEFAULT_COMPOSER_PLACEHOLDER, projectPromptSuggestion } from "../state/composerProjection.ts";
import {
  renderComposerControlsBar,
  type RenderComposerControlsBarOptions,
} from "./controlsBar.ts";
import { createSurfacePalette, createT3ElevatedSurfaceInputs } from "../ui/theme.ts";
import { resolveTerminalPolarity } from "../platform/terminalTheme.ts";
import { effectiveKeymap } from "../platform/tuiKeymap.ts";
import type { TuiAppActions, TuiAppState } from "../ui/types.ts";

/** The composer placeholder for the current state, mirroring web's `ChatComposer` precedence. */
export function composerPlaceholder(state: TuiAppState): string {
  const approval = state.pendingApproval;
  if (approval) {
    return approval.supportsFeedback === true
      ? "Send feedback to decline this request"
      : "Send a message to decline and redirect the agent";
  }
  const input = state.pendingUserInput;
  if (input) {
    const question = userInputProgress(input, state.userInputAnswers ?? NO_USER_INPUT_ANSWERS).progress.activeQuestion;
    if (question?.allowCustomAnswer === false) return "Choose an option above";
    if ((question?.options.length ?? 0) === 0) return "Type your answer";
    return "Type your own answer, or leave this blank to use the selected option";
  }
  if (state.activeThreadId === null && state.activeDraft == null && state.activeProjectId === null) {
    return "Choose a project above to start a thread";
  }
  const providers = state.serverConfig?.providers;
  if (providers !== undefined && !providers.some((provider) => provider.enabled)) {
    return "Enable a provider in Settings to send a message";
  }
  return DEFAULT_COMPOSER_PLACEHOLDER;
}

/** Suggestions the user dismissed with Esc, keyed by run id (or text); they stay hidden until a new one arrives. */
const dismissedPromptSuggestions = new Set<string>();

export interface T3ComposerCardLayout {
  readonly cardRect: Rect;
  readonly inputRect: Rect;
  readonly dividerRect: Rect;
  readonly footerRect: Rect;
}

export function layoutT3ComposerCard(rect: Rect): T3ComposerCardLayout | null {
  if (rect.columns < 10 || rect.rows < 5) return null;
  const padding = rect.columns >= 24 ? 2 : 1;
  const contentColumns = Math.max(1, rect.columns - padding * 2);
  return {
    cardRect: rect,
    inputRect: {
      x: rect.x + padding,
      y: rect.y + 1,
      columns: contentColumns,
      rows: Math.max(1, rect.rows - 4),
    },
    dividerRect: {
      x: rect.x,
      y: rect.y + rect.rows - 3,
      columns: rect.columns,
      rows: 1,
    },
    footerRect: {
      x: rect.x + padding,
      y: rect.y + rect.rows - 2,
      columns: contentColumns,
      rows: 1,
    },
  };
}

export const layoutComposerCard = layoutT3ComposerCard;

function dividerLine(columns: number): string {
  if (columns <= 1) return "─".repeat(Math.max(0, columns));
  if (columns === 2) return "├┤";
  return `├${"─".repeat(columns - 2)}┤`;
}

export interface T3ComposerCardOptions {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly composerId?: string;
  readonly controlsId?: string;
  readonly value?: string;
  /** Overrides the state-derived {@link composerPlaceholder}. */
  readonly placeholder?: string;
  /** Overrides {@link DEFAULT_MAX_AUTOCOMPLETE_ROWS}. */
  readonly maxAutocompleteRows?: number;
  readonly composerProps?: Partial<T3ComposerProps>;
  readonly controls?: RenderComposerControlsBarOptions;
  readonly renderFooter?: (frame: Frame, rect: Rect) => void;
  readonly surfaceStyle?: StyleInput;
  readonly borderStyle?: StyleInput;
  readonly dividerStyle?: StyleInput;
}

export function renderT3ComposerCard(
  frame: Frame,
  rect: Rect,
  options: T3ComposerCardOptions,
): void {
  const layout = layoutT3ComposerCard(rect);
  if (!layout) return;
  const polarity = resolveTerminalPolarity();
  const surfaces = createT3ElevatedSurfaceInputs(polarity);
  const surfaceStyle = options.surfaceStyle ?? surfaces.popoverSurface;
  // Every card cell (border, divider, field text) is drawn on this one opaque surface: no default-bg cutouts.
  const popoverBg: Color = surfaceStyle.bg ?? surfaces.popoverSurface.bg ?? (polarity === "light" ? "#f4f5f7" : "#1c1f26");
  const popover = createSurfacePalette(frame, popoverBg, polarity, surfaces.popoverSelected.bg);
  const onSurface = (style: StyleInput | undefined, fallback: number): number =>
    style === undefined ? fallback : frame.styles.style({ ...style, bg: popoverBg });
  paint(frame, layout.cardRect, surfaceStyle);
  drawBox(frame.cells, layout.cardRect, {
    border: "rounded",
    style: onSurface(options.borderStyle, popover.border),
  });
  text(
    frame,
    layout.dividerRect.x,
    layout.dividerRect.y,
    dividerLine(layout.dividerRect.columns),
    onSurface(options.dividerStyle, popover.rule),
    layout.dividerRect,
  );

  const composerProps = options.composerProps ?? {};
  const draft = options.value ?? options.state.composerDraft;
  const suggestion = projectPromptSuggestion({ suggestion: options.state.promptSuggestion, draft });
  const suggestionKey = suggestion === null ? null : (suggestion.runId ?? suggestion.text);
  const running = options.state.composerRunning ?? options.state.canStopRun === true;
  T3Composer.Root(
    frame,
    {
      ...composerProps,
      id: options.composerId ?? composerProps.id ?? "t3-composer-card",
      label: composerProps.label ?? "Composer",
      value: draft,
      // The card owns the placeholder and the popup row cap so hosts cannot pin stale copy.
      placeholder: options.placeholder ?? composerPlaceholder(options.state),
      surfaceBg: composerProps.surfaceBg ?? popoverBg,
      ...(options.controls?.deferPopover === undefined ? {} : { deferPopover: composerProps.deferPopover ?? options.controls.deferPopover }),
      autocompleteStyle: composerProps.autocompleteStyle ?? surfaces.popoverSurface,
      autocompleteHighlightStyle: composerProps.autocompleteHighlightStyle ?? surfaces.popoverSelected,
      maxAutocompleteRows: options.maxAutocompleteRows ?? DEFAULT_MAX_AUTOCOMPLETE_ROWS,
      // The popup's bottom border sits one row above the card's top border, never on it.
      autocompleteAnchorRect: composerProps.autocompleteAnchorRect ?? layout.cardRect,
      ...(composerProps.sendShortcut === undefined && options.state.clientSettings?.sendShortcut !== undefined
        ? { sendShortcut: options.state.clientSettings.sendShortcut }
        : {}),
      ...(composerProps.keybindings === undefined
        ? { keybindings: effectiveKeymap(options.state.resolvedKeybindings) }
        : {}),
      isRunning: composerProps.isRunning ?? running,
      isDraftThread: composerProps.isDraftThread ?? (options.state.activeThreadId === null && options.state.activeDraft != null),
      promptSuggestion:
        composerProps.promptSuggestion ??
        (suggestion?.visible === true && suggestionKey !== null && !dismissedPromptSuggestions.has(suggestionKey)
          ? suggestion.text
          : null),
      onPromptSuggestionDismiss: () => {
        if (suggestionKey !== null) dismissedPromptSuggestions.add(suggestionKey);
        composerProps.onPromptSuggestionDismiss?.();
      },
      onValueChange: (value, details) => {
        if (composerProps.onValueChange) composerProps.onValueChange(value, details);
        else options.actions.updateComposerDraft(value);
      },
      onSubmit: (value, key, intent) => {
        if (composerProps.onSubmit) composerProps.onSubmit(value, key, intent);
        else options.actions.submitComposer(value);
      },
    },
    (composer) => {
      T3Composer.Field(composer, layout.inputRect);
    },
  );

  if (options.renderFooter) {
    options.renderFooter(frame, layout.footerRect);
    return;
  }
  renderComposerControlsBar(frame, layout.footerRect, options.state, options.actions, {
    webComposer: true,
    ...(options.controls ?? {}),
    popoverAnchorRect: layout.cardRect,
    id: options.controlsId ?? options.controls?.id ?? "t3-composer-card-controls",
  });
}
