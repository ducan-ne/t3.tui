/**
 * Routes keys through the shortcut dispatcher around the tui library's own routing, which has no capture
 * phase: a key goes to the focused part, then to the innermost open dialog's trap, and nothing behind an
 * open dialog (the app's `keys` included) hears it.
 *
 * `routeShortcuts` runs once at the end of a frame's draw and wraps what the library will call:
 *
 * - every focusable's `keys` runs the capture scopes first, so a capture command (the editor shortcut,
 *   the composer's stash) reaches the app before the composer field, the terminal viewport or any other
 *   widget that would consume the key;
 * - the innermost open trap (a modal, or a popover such as the model picker) also runs the capture
 *   scopes first, and lets the keys it does not handle reach the global scopes, the way web's global
 *   shortcuts keep running under a dialog or a popover.
 *
 * A confirmation (web's `alertdialog`) consumes command chords without running them, and leaves plain
 * Enter and Space to its focused button. Every other modal lets the keys its own handler declines
 * through: the palette and the add-project, provider, model and keybinding dialogs are `dialog`s on web,
 * and Settings, the connection page and the diff panel are routes or panels, never a barrier. Ctrl+C
 * is never taken, so a modal cannot keep the app from quitting.
 */
import type { Frame, Key } from "tui";
import { shortcuts } from "../platform/shortcutDispatcher.ts";
import { isCtrlC } from "./dialogChrome.ts";
import type { TuiAppState } from "./types.ts";

/** The modals web renders as an `alertdialog`. */
const CONFIRMATION_MODALS: ReadonlySet<TuiAppState["modal"]["kind"]> = new Set([
  "confirm",
  "confirm-thread-operation",
  "revert-confirm",
  "worktree-layout-approval",
]);

export function routeShortcuts(frame: Frame, state: TuiAppState): void {
  const confirmation = CONFIRMATION_MODALS.has(state.modal.kind);
  const capture = (key: Key) => !isCtrlC(key) && shortcuts.capture(key, frame, { confirmation });
  for (const focusable of frame.focusables) {
    const original = focusable.keys;
    focusable.keys = (key: Key) => capture(key) || original(key);
  }
  const innermost = frame.layers.length - 1;
  if (innermost < 0) return;
  const layer = frame.layers[innermost]!;
  const trap = layer.keys ?? (() => false);
  layer.keys = (key: Key) =>
    capture(key) || trap(key) || (!isCtrlC(key) && shortcuts.dispatch(key, frame, { confirmation }));
}
