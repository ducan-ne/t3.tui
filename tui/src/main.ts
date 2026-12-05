import { runApp } from "tui";
import { createLocalTuiStore } from "./state/index.ts";
import { renderT3App } from "./ui/index.ts";

export function startT3Tui(): void {
  const store = createLocalTuiStore(() => {
    store.dispose();
    process.exit(0);
  });

  let scheduleRedraw: (() => void) | null = null;
  const unsubscribe = store.subscribe(() => {
    scheduleRedraw?.();
  });

  const handle = runApp({
    mouse: true,
    view: (frame) => {
      scheduleRedraw = frame.redraw;
      renderT3App(frame, store.getState(), store.actions);
    },
    keys: (key) => {
      if (key.ctrl && key.name === "char" && key.text === "b") {
        store.actions.toggleSidebar();
        return true;
      }
      if (key.ctrl && key.name === "char" && key.text === "d") {
        store.actions.toggleDiffDrawer();
        return true;
      }
      if (key.ctrl && key.name === "char" && key.text === "k") {
        const current = store.getState().modal;
        store.actions.setModal(
          current.kind === "command-palette" ? { kind: "none" } : { kind: "command-palette" },
        );
        return true;
      }
      return false;
    },
  });

  void handle;
  process.once("exit", () => {
    unsubscribe();
    store.dispose();
  });
}

const isEntrypoint =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  (import.meta.url.endsWith(process.argv[1]) || process.argv[1].endsWith("main.ts") || process.argv[1].endsWith("main.mjs"));

if (isEntrypoint) {
  startT3Tui();
}
