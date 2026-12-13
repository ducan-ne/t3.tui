/** A glyph for each of web's project action icons (`ScriptIcon` in projectScriptEditor.tsx), for the details panel and the editor's picker. */
import type { ProjectScriptIcon } from "../t3-bridge/index.ts";

const GLYPHS: Readonly<Record<ProjectScriptIcon, string>> = {
  play: "▶",
  test: "⚗",
  lint: "☑",
  configure: "⚙",
  build: "⚒",
  debug: "✱",
};

export function scriptIconGlyph(icon: ProjectScriptIcon): string {
  return GLYPHS[icon];
}
