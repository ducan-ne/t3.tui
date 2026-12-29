/**
 * The terminal's form of web's pop-out windows (`thread.popout`): a second TUI on the thread, started by the user's
 * own launch command (`tui.threads.popoutCommand`, such as `tmux new-window`), which receives this TUI's program and
 * `--thread <id>` as its last arguments. The command is kept in the TUI's config directory, per device.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { parseCliConnectionArgs } from "./discovery.ts";
import { resolveTuiConfigDir } from "./index.ts";

const FILE = "thread-popout.json";

export function readThreadPopoutCommand(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const parsed = JSON.parse(readFileSync(join(resolveTuiConfigDir(env), FILE), "utf8")) as { readonly command?: unknown };
    return typeof parsed.command === "string" ? parsed.command : "";
  } catch {
    return "";
  }
}

export function saveThreadPopoutCommand(command: string, env: NodeJS.ProcessEnv = process.env): void {
  const path = join(resolveTuiConfigDir(env), FILE);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ command: command.trim() })}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, path);
}

/**
 * The program and arguments that open this TUI on `threadId`, against the server this one was pointed at. A token
 * given on the command line is not repeated: the new process would show it in the process list.
 */
export function threadPopoutArgv(threadId: string, argv: readonly string[] = process.argv): readonly string[] {
  const script = argv[1] !== undefined && /\.(?:[cm]?[jt]s)$/i.test(argv[1]) ? [argv[1]] : [];
  const { url, baseDir } = parseCliConnectionArgs(argv.slice(1 + script.length));
  return [
    process.execPath,
    ...script,
    "--thread",
    threadId,
    ...(url === undefined ? [] : ["--url", url]),
    ...(baseDir === undefined ? [] : ["--base-dir", baseDir]),
  ];
}

/** Runs the launch command detached; `onError` hears a command that cannot start or exits with a failure. */
export function launchThreadPopout(command: string, argv: readonly string[], onError: (message: string) => void): void {
  const [program = "", ...rest] = argv;
  // `"$0" "$@"` appends the arguments to the user's command with their quoting intact.
  const child = spawn("/bin/sh", ["-c", `${command} "$0" "$@"`, program, ...rest], { detached: true, stdio: "ignore" });
  child.once("error", (error) => onError(error.message));
  child.once("exit", (code) => {
    if (code !== 0) onError(`the command exited with ${code ?? "a signal"}`);
  });
  child.unref();
}
