import type { Frame } from "tui";

/** The frames whose last draw ended with a dialog trap open. */
const coveredFrames = new WeakSet<Frame>();

/**
 * Whether a dialog trap covers what draws now. Under a trap the frame gives the pointer only to the
 * trap's own regions, so nothing beneath may show hover, as web's backdrop takes `:hover` from what
 * it covers. A dialog draws after what it covers, so this also reads the trap the last draw ended with.
 */
export function trapCovers(frame: Frame): boolean {
  return frame.layers.some((layer) => layer.modal) || coveredFrames.has(frame);
}

/**
 * Keeps whether this draw ends with a trap open, for the next draw's `trapCovers`, and draws once more
 * when that changed, so what drew beneath a dialog that just opened or closed shows it at once.
 * The app's view calls it last.
 */
export function settleTrapCover(frame: Frame): void {
  const open = frame.layers.some((layer) => layer.modal);
  if (open === coveredFrames.has(frame)) return;
  if (open) coveredFrames.add(frame);
  else coveredFrames.delete(frame);
  frame.redraw();
}
