import {
  createMarkdown,
  drawLines,
  type Frame,
  type Line,
  type Rect,
  ScrollArea,
  split,
  Textarea,
  text,
} from "tui";
import type { TuiAppActions, TuiAppState } from "./types.ts";

export * from "./types.ts";

const EMPTY_RECT: Rect = { x: 0, y: 0, columns: 0, rows: 0 };

function split2(rect: Rect, axis: "rows" | "columns", sizes: [number, number]): [Rect, Rect] {
  const parts = split(rect, axis, sizes);
  return [parts[0] ?? EMPTY_RECT, parts[1] ?? EMPTY_RECT];
}

function split3(
  rect: Rect,
  axis: "rows" | "columns",
  sizes: [number, number, number],
): [Rect, Rect, Rect] {
  const parts = split(rect, axis, sizes);
  return [parts[0] ?? EMPTY_RECT, parts[1] ?? EMPTY_RECT, parts[2] ?? EMPTY_RECT];
}

let cachedMarkdown: ReturnType<typeof createMarkdown> | null = null;

/**
 * Minimal working shell view for smoke testing and base verification.
 * Expanded in Track 4 into the full T3 Code TUI shell (sidebar, thread feed,
 * collapsible tool cards, approvals, diff drawer, command palette, settings).
 */
export function renderT3App(frame: Frame, state: TuiAppState, actions: TuiAppActions): void {
  cachedMarkdown ??= createMarkdown(frame.styles, frame.theme);
  const accent = frame.styles.style({ fg: "#7aa2ff", bold: true });
  const muted = frame.styles.style(frame.theme.muted);
  const bold = frame.styles.style({ bold: true });

  const [header, body, footer] = split3(frame.rect, "rows", [1, -1, 1]);

  // Header bar
  const envLabel = state.connection.environmentName ?? state.connection.serverOrigin ?? "local";
  text(frame, 1, header.y, "◆ t3.tui", accent);
  text(frame, 11, header.y, `${envLabel} · ${state.connection.phase}`, muted);

  const [sidebarRect, mainRect] =
    state.sidebarVisible && body.columns >= 60
      ? split2(body, "columns", [26, -1])
      : [{ x: body.x, y: body.y, columns: 0, rows: body.rows }, body];

  if (sidebarRect.columns > 0) {
    text(frame, sidebarRect.x + 1, sidebarRect.y, "Projects & Threads", bold);
    if (state.projects.length === 0) {
      text(frame, sidebarRect.x + 1, sidebarRect.y + 2, "(no projects loaded)", muted);
    } else {
      state.projects.slice(0, Math.max(0, sidebarRect.rows - 2)).forEach((project, idx) => {
        text(frame, sidebarRect.x + 1, sidebarRect.y + 2 + idx, `• ${project.title}`, muted);
      });
    }
  }

  Textarea.Root(
    frame,
    {
      id: "composer",
      label: "Composer",
      value: state.composerDraft,
      placeholder: "Ask T3 Code anything…",
      onValueChange: (val) => actions.updateComposerDraft(val),
      onSubmit: (val) => actions.submitComposer(val),
    },
    (composer) => {
      const inputColumns = Math.max(10, mainRect.columns - 4);
      const inputRows = Math.min(5, Math.max(1, composer.api.rows(inputColumns)));
      const [transcriptRect, ruleRect, composerRect] = split3(mainRect, "rows", [-1, 1, inputRows]);

      const lines: Line[] = [];
      if (state.messages.length === 0) {
        lines.push([{ text: "Connected to T3 Code TUI scaffold. Type a message below.", style: muted }]);
      } else {
        for (const msg of state.messages) {
          lines.push([
            { text: msg.role === "user" ? "❯ " : "◆ ", style: accent },
            { text: msg.role === "user" ? msg.text : "", style: bold },
          ]);
          if (msg.role !== "user") {
            lines.push(...cachedMarkdown!.lines(msg.text, Math.max(10, transcriptRect.columns - 2)));
          }
          lines.push([]);
        }
      }

      text(frame, ruleRect.x, ruleRect.y, "─".repeat(Math.max(0, ruleRect.columns)), muted);
      text(frame, composerRect.x + 1, composerRect.y, "❯", accent);
      Textarea.Field(composer, {
        x: composerRect.x + 3,
        y: composerRect.y,
        columns: Math.max(1, composerRect.columns - 4),
        rows: composerRect.rows,
      });

      ScrollArea.Root(
        frame,
        { id: "transcript", label: "Transcript", total: lines.length, stickToEnd: true },
        (area) =>
          ScrollArea.Viewport(area, transcriptRect, (vp) =>
            drawLines(frame, vp.rect, lines, vp.api.offset()),
          ),
      );
    },
  );

  text(frame, 1, footer.y, state.statusHint ?? "ctrl+c quits", muted);
}
