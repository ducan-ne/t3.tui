/** `thread.popout`: the launch command receives this TUI's program and `--thread <id>`. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { launchThreadPopout, readThreadPopoutCommand, saveThreadPopoutCommand, threadPopoutArgv } from "../../src/platform/threadPopout.ts";

const dir = mkdtempSync(join(tmpdir(), "t3-tui-popout-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("tui.threads.popoutCommand", () => {
  test("is empty until set, and kept trimmed in the config directory", () => {
    const env = { T3_TUI_CONFIG_DIR: dir };
    expect(readThreadPopoutCommand(env)).toBe("");
    saveThreadPopoutCommand("  tmux new-window  ", env);
    expect(readThreadPopoutCommand(env)).toBe("tmux new-window");
  });

  test("opens this program on the thread against the same server, without repeating the token", () => {
    expect(threadPopoutArgv("t1", ["/usr/bin/bun", "/app/main.ts", "--url", "http://h:1", "--token", "secret", "--base-dir=/b"])).toEqual([
      process.execPath, "/app/main.ts", "--thread", "t1", "--url", "http://h:1", "--base-dir", "/b",
    ]);
    expect(threadPopoutArgv("t1", ["/bin/t3-tui"])).toEqual([process.execPath, "--thread", "t1"]);
  });

  test("appends the arguments to the command with their quoting, and reports a failing command", async () => {
    const out = join(dir, "args.txt");
    const launcher = join(dir, "launch.sh");
    writeFileSync(launcher, `#!/bin/sh\nprintf '%s\\n' "$@" > '${out}.tmp' && mv '${out}.tmp' '${out}'\n`);
    chmodSync(launcher, 0o700);
    const errors: string[] = [];
    launchThreadPopout(`${launcher} window`, ["/a path/t3-tui", "--thread", "t 1"], (message) => errors.push(message));
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await Bun.sleep(20);
      try {
        readFileSync(out);
        break;
      } catch {
        // Not written yet.
      }
    }
    expect(readFileSync(out, "utf8")).toBe("window\n/a path/t3-tui\n--thread\nt 1\n");
    launchThreadPopout("exit 3 #", ["x"], (message) => errors.push(message));
    for (let attempt = 0; attempt < 100 && errors.length === 0; attempt += 1) await Bun.sleep(20);
    expect(errors).toEqual(["the command exited with 3"]);
  });
});
