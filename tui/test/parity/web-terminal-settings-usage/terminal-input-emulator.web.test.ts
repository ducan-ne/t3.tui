/**
 * @ported-from t3/apps/web/src/components/terminal/terminalInputWriter.test.ts — partial (gaps: Ctrl+C/Ctrl+D overtaking and cancellation, lost-acknowledgement paste recovery, interrupted callbacks, and abort framing are not implemented by the TUI controller)
 * @ported-from t3/apps/web/src/components/terminal/closingTerminals.test.ts — partial (gaps: close-in-flight terminal id reservation is absent; close behavior is covered in terminal-controller-state.web.test.ts)
 * @ported-from t3/apps/web/src/components/ThreadTerminalDrawer.browser.test.tsx — partial (gaps: split panes, process replacement, paste recovery after remount, and environment-confirmed link activation)
 * @ported-from t3/apps/web/src/terminal/ghostty/keyCodes.test.ts — partial (gaps: browser KeyboardEvent codes, pinned native enum values, Kitty unshifted codepoints, and layout maps do not exist in terminal input)
 * @ported-from t3/apps/web/src/terminal/ghostty/core.test.ts — partial (gaps: WASM renderer shared memory, selection geometry, OSC 11 query answering, link activation, and renderer recovery)
 * @ported-from t3/apps/web/src/terminal/ghostty/surface.test.ts — partial (gaps: DOM clipboard, IME composition, selection copying, pointer/link hit-testing, mouse reporting, and Kitty release synthesis)
 */
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { Key } from "tui";
import { createLiveTerminalController, type LiveTerminalAtoms } from "../../../src/state/terminalProjection.ts";
import {
  EnvironmentId,
  T3State,
  ThreadId,
  type TerminalAttachStreamEvent,
  type TerminalSessionSnapshot,
  type TerminalSummary,
  type TerminalWriteInput,
} from "../../../src/t3-bridge/index.ts";
import { createAnsiFallbackTerminalEmulator } from "../../../src/terminal/ansiFallback.ts";
import { encodeKeyToVt, encodePasteToVt } from "../../../src/terminal/keyEncoder.ts";
import type { TerminalEmulator } from "../../../src/terminal/types.ts";

const environmentId = EnvironmentId.make("env-web-parity");
const threadId = ThreadId.make("thread-web-parity");
const terminalId = "term-input";

function key(partial: Partial<Key> & Pick<Key, "name">): Key {
  return {
    text: "",
    base: partial.name,
    event: "press",
    ctrl: false,
    alt: false,
    shift: false,
    alone: true,
    ...partial,
  };
}

function plain(emulator: TerminalEmulator): string {
  return emulator.snapshot().lines.map((line) => line.map((span) => span.text).join("")).join("\n");
}

function snapshot(history: string, overrides: Partial<TerminalSessionSnapshot> = {}): TerminalSessionSnapshot {
  return {
    threadId,
    terminalId,
    cwd: "/repo",
    worktreePath: null,
    status: "running",
    pid: 4321,
    history,
    exitCode: null,
    exitSignal: null,
    label: "Terminal 1",
    updatedAt: "2026-01-01T00:00:00.000Z",
    cols: 80,
    rows: 24,
    ...overrides,
  };
}

type CommandCall = { readonly name: string; readonly input: unknown };

function liveHarness() {
  const scheduled: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      scheduled.push(task);
      return () => {};
    },
  });
  const flushCommands = async () => {
    for (let tick = 0; tick < 30; tick += 1) await Promise.resolve();
  };
  const calls: CommandCall[] = [];
  const failureCounts = new Map<string, number>();
  const command = <Input>(name: string) => ({
    label: `terminal.${name}`,
    run: (_registry: AtomRegistry.AtomRegistry, target: { readonly input: Input }) =>
      Effect.suspend(() => {
        calls.push({ name, input: target.input });
        const remaining = failureCounts.get(name) ?? 0;
        if (remaining > 0) {
          failureCounts.set(name, remaining - 1);
          return Effect.fail(new Error(`${name} failed`));
        }
        return Effect.void;
      }),
  });
  const attachSource = Atom.make<AsyncResult.AsyncResult<T3State.TerminalState.TerminalBufferState, unknown>>(
    AsyncResult.initial(true),
  );
  const observeSource = Atom.make<AsyncResult.AsyncResult<T3State.TerminalState.TerminalBufferState, unknown>>(
    AsyncResult.initial(true),
  );
  const metadataSource = Atom.make<AsyncResult.AsyncResult<ReadonlyArray<TerminalSummary>, unknown>>(
    AsyncResult.initial(true),
  );
  const atoms: LiveTerminalAtoms = {
    attach: () => attachSource,
    observe: () => observeSource,
    metadata: () => metadataSource,
    open: command("open"),
    write: command("write"),
    resize: command("resize"),
    clear: command("clear"),
    close: command("close"),
  };
  const controller = createLiveTerminalController({
    registry,
    terminalAtoms: atoms,
    target: { environmentId, threadId, cwd: "/repo" },
    preferNative: false,
  });
  let attachBuffer = T3State.TerminalState.nextTerminalAttachSeedState();
  const emitAttach = (event: TerminalAttachStreamEvent) => {
    attachBuffer = T3State.TerminalState.applyTerminalAttachStreamEvent(attachBuffer, event);
    registry.set(attachSource, AsyncResult.success(attachBuffer));
  };
  const emitSnapshot = (history: string, overrides: Partial<TerminalSessionSnapshot> = {}) =>
    emitAttach({ type: "snapshot", snapshot: snapshot(history, overrides) });
  const named = (name: string) => calls.filter((call) => call.name === name).map((call) => call.input);
  return { controller, calls, failureCounts, named, emitAttach, emitSnapshot, flushCommands };
}

async function openAttached(scope: ReturnType<typeof liveHarness>) {
  const tab = scope.controller.createTab(80, 24, { terminalId });
  await scope.flushCommands();
  scope.emitSnapshot("prompt$ ");
  return tab;
}

function writes(scope: ReturnType<typeof liveHarness>): readonly TerminalWriteInput[] {
  return scope.named("write") as readonly TerminalWriteInput[];
}

describe("web terminal input writer parity", () => {
  test("delivers a bracketed paste over the wire limit as ordered start/end writes the server accepts", async () => {
    const scope = liveHarness();
    const tab = await openAttached(scope);
    const data = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;

    scope.controller.inputTab(tab.id, data);
    await scope.flushCommands();

    const sent = writes(scope);
    expect(sent).toHaveLength(2);
    expect(sent.map((write) => write.data).join("")).toBe(data);
    expect(sent[0]?.data).toHaveLength(65_536);
    expect(sent[0]?.bracketedPaste).toBe("start");
    expect(sent[1]?.bracketedPaste).toBe("end");
    scope.controller.dispose();
  });

  test("holds a split write behind earlier small input and keeps later input behind the split write", async () => {
    const scope = liveHarness();
    const tab = await openAttached(scope);
    const large = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;

    scope.controller.inputTab(tab.id, "a");
    scope.controller.inputTab(tab.id, large);
    scope.controller.inputTab(tab.id, "b");
    scope.controller.inputTab(tab.id, "c");
    await scope.flushCommands();

    expect(writes(scope).map((write) => write.data)).toEqual([
      "a",
      large.slice(0, 65_536),
      large.slice(65_536),
      "b",
      "c",
    ]);
    scope.controller.dispose();
  });

  test("drops the rest of a split write after a failed chunk and keeps later input moving", async () => {
    const scope = liveHarness();
    const tab = await openAttached(scope);
    scope.failureCounts.set("write", 1);
    const large = "q".repeat(70_000);

    scope.controller.inputTab(tab.id, large);
    scope.controller.inputTab(tab.id, "next");
    await scope.flushCommands();

    const sent = writes(scope);
    expect(sent.map((write) => write.data)).toEqual([large.slice(0, 65_536), "next"]);
    expect(sent[0]?.plainWrite).toBe("start");
    expect(sent[1]?.plainWrite).toBeUndefined();
    const current = scope.controller.state.tabs.find((candidate) => candidate.id === tab.id);
    expect(current?.error).toContain("write failed");
    scope.controller.dispose();
  });

  test("key input uses exact VT bytes and never locally echoes before server output", async () => {
    const scope = liveHarness();
    const tab = await openAttached(scope);
    const before = plain(tab.emulator);

    expect(scope.controller.keyInputTab(tab.id, key({ name: "char", text: "x", ctrl: true }))).toBe(true);
    expect(scope.controller.keyInputTab(tab.id, key({ name: "up", shift: true, alt: true, ctrl: true }))).toBe(true);
    expect(scope.controller.keyInputTab(tab.id, key({ name: "char", text: "x", event: "release" }))).toBe(false);
    await scope.flushCommands();

    expect(writes(scope).map((write) => write.data)).toEqual(["\x18", "\x1b[1;8A"]);
    expect(plain(tab.emulator)).toBe(before);
    scope.controller.dispose();
  });
});

describe("web ghostty key and paste encoding parity", () => {
  test("encodes unicode text, control bytes, navigation modifiers, function keys, and bracketed paste", () => {
    expect(encodeKeyToVt(key({ name: "char", text: "é🙂" }))).toBe("é🙂");
    expect(encodeKeyToVt(key({ name: "char", text: "c", ctrl: true, alt: true }))).toBe("\x1b\x03");
    expect(encodeKeyToVt(key({ name: "newline", ctrl: true }))).toBe("\n");
    expect(encodeKeyToVt(key({ name: "tab", shift: true }))).toBe("\x1b[Z");
    expect(encodeKeyToVt(key({ name: "left", ctrl: true, alt: true }))).toBe("\x1b[1;7D");
    expect(encodeKeyToVt(key({ name: "delete", shift: true }))).toBe("\x1b[3;2~");
    expect(encodeKeyToVt(key({ name: "f3", ctrl: true }))).toBe("\x1b[1;5R");
    expect(encodeKeyToVt(key({ name: "paste", text: "one\ntwo" }))).toBe("\x1b[200~one\ntwo\x1b[201~");
    expect(encodePasteToVt("plain", false)).toBe("plain");
  });
});

describe("web ghostty terminal emulation parity", () => {
  test("preserves unicode, wide graphemes, and split surrogate pairs across batched writes", () => {
    const emulator = createAnsiFallbackTerminalEmulator({ cols: 30, rows: 4, scrollbackLines: 20 });
    emulator.write("start 🧑🏽‍💻 café 中文");
    emulator.write("\uD83D");
    emulator.write("\uDE00-end");
    const rendered = plain(emulator);
    expect(rendered).toContain("🧑🏽‍💻");
    expect(rendered).toContain("café 中文");
    expect(rendered).toContain("😀-end");
    emulator.dispose();
  });

  test("keeps independent SGR foreground/background styles and resets them at style boundaries", () => {
    const emulator = createAnsiFallbackTerminalEmulator({ cols: 40, rows: 4 });
    emulator.write("plain \x1b[1;31mred\x1b[0m plain \x1b[44mblue-bg\x1b[0m tail");
    const spans = emulator.snapshot().lines[0] ?? [];
    const red = spans.find((span) => span.text.includes("red"));
    const blue = spans.find((span) => span.text.includes("blue-bg"));
    const tail = spans.find((span) => span.text.includes("tail"));
    expect(red?.style?.fg).toBe(1);
    expect(red?.style?.bold).toBe(true);
    expect(red?.style?.bg).toBeUndefined();
    expect(blue?.style?.bg).toBe(4);
    expect(blue?.style?.fg).toBeUndefined();
    expect(tail?.style).toBeUndefined();
    emulator.dispose();
  });

  test("retains bounded scrollback, honors alternate-screen transitions, and parses OSC titles", () => {
    const emulator = createAnsiFallbackTerminalEmulator({ cols: 12, rows: 3, scrollbackLines: 5 });
    emulator.write("\x1b]0;web parity\x07");
    for (let index = 0; index < 10; index += 1) emulator.write(`line${index}\r\n`);
    expect(emulator.snapshot().scrollbackLines).toBe(5);
    expect(emulator.snapshot().title).toBe("web parity");
    emulator.write("\x1b[?1049h\x1b[2Jalt");
    expect(emulator.snapshot().alternateScreen).toBe(true);
    expect(plain(emulator)).toContain("alt");
    emulator.write("\x1b[?1049l");
    expect(emulator.snapshot().alternateScreen).toBe(false);
    emulator.dispose();
  });

  test("a reset drops stale output instead of appending a repeated snapshot", () => {
    const emulator = createAnsiFallbackTerminalEmulator({ cols: 30, rows: 4 });
    emulator.write("stale output");
    emulator.write("\x1bcfresh output");
    const rendered = plain(emulator);
    expect(rendered).toContain("fresh output");
    expect(rendered).not.toContain("stale output");
    emulator.dispose();
  });
});
