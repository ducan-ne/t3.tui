/**
 * Loads pure logic modules from the upstream web client (t3/apps/web) inside `bun test`, so a test
 * can feed the same input to the web function and to its TUI counterpart and compare the results.
 * tui/src never imports t3/apps; only differential tests do, through this helper.
 *
 * The web app is not a workspace member, so its bare imports (@t3tools/*, effect) resolve from the
 * tui workspace, and its i18n (gt-react, ~/i18n/messages) resolves to stubs that return source text.
 * The React TraitsPicker resolves to a stub whose one helper throws (see stubs/TraitsPicker.ts).
 */
import { plugin } from "bun";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "../../..");
const webAppsRoot = path.join(repoRoot, "t3/apps/");
const webSrc = path.join(repoRoot, "t3/apps/web/src");
const tuiDir = path.join(repoRoot, "tui");
const fromWebApp = (importer: string) => importer.startsWith(webAppsRoot);

let registered = false;
function register() {
  if (registered) return;
  registered = true;
  plugin({
    name: "t3-web-logic",
    setup(build) {
      build.onResolve({ filter: /^gt-react$/ }, (args) =>
        fromWebApp(args.importer) ? { path: path.join(import.meta.dir, "stubs/gt-react.ts") } : undefined,
      );
      build.onResolve({ filter: /i18n\/messages$/ }, (args) =>
        fromWebApp(args.importer) ? { path: path.join(import.meta.dir, "stubs/messages.ts") } : undefined,
      );
      build.onResolve({ filter: /\/lib\/utils$/ }, (args) =>
        fromWebApp(args.importer) ? { path: path.join(import.meta.dir, "stubs/webUtils.ts") } : undefined,
      );
      build.onResolve({ filter: /\/TraitsPicker$/ }, (args) =>
        fromWebApp(args.importer) ? { path: path.join(import.meta.dir, "stubs/TraitsPicker.ts") } : undefined,
      );
      build.onResolve({ filter: /^(@t3tools\/|effect(\/|$))/ }, (args) =>
        fromWebApp(args.importer) ? { path: Bun.resolveSync(args.path, tuiDir) } : undefined,
      );
    },
  });
}

/** `importWebLogic("components/settings/scopedSettings.ts")` imports t3/apps/web/src/<file>. */
export async function importWebLogic<T = Record<string, unknown>>(file: string): Promise<T> {
  register();
  return (await import(path.join(webSrc, file))) as T;
}
