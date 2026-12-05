import { startT3Tui } from "./app.ts";

if (typeof process === "undefined" || process.env?.T3_TUI_NO_AUTOSTART !== "1") {
  startT3Tui();
}
