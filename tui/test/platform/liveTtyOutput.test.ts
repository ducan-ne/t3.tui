import { describe, expect, test } from "bun:test";
import type { TerminalOutput } from "tui";
import {
  createLiveTtyOutput,
  createNativeWinsizeReader,
  type TtyWinsize,
} from "../../src/platform/liveTtyOutput.ts";

class MockTerminalOutput implements TerminalOutput {
  readonly isTTY = true;
  columns: number;
  rows: number;
  readonly writes: (string | Uint8Array)[] = [];
  private readonly resizeListeners = new Set<() => void>();

  constructor(columns = 80, rows = 24) {
    this.columns = columns;
    this.rows = rows;
  }

  write(bytes: string | Uint8Array): void {
    this.writes.push(bytes);
  }

  on(event: "resize", listener: () => void): void {
    if (event === "resize") this.resizeListeners.add(listener);
  }

  off(event: "resize", listener: () => void): void {
    if (event === "resize") this.resizeListeners.delete(listener);
  }

  removeListener(event: "resize", listener: () => void): void {
    this.off(event, listener);
  }

  emitResize(): void {
    for (const listener of Array.from(this.resizeListeners)) listener();
  }

  listenerCount(): number {
    return this.resizeListeners.size;
  }
}

function waitForResize(output: ReturnType<typeof createLiveTtyOutput>, timeoutMs = 500): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      output.off("resize", onResize);
      reject(new Error("timed out waiting for live TTY resize"));
    }, timeoutMs);
    const onResize = () => {
      clearTimeout(timeout);
      output.off("resize", onResize);
      resolve();
    };
    output.on("resize", onResize);
  });
}

describe("createLiveTtyOutput", () => {
  test("anyEventMouse forwards ?1003h untouched so passive hover reaches the pane splitters", () => {
    const base = new MockTerminalOutput();
    const output = createLiveTtyOutput({
      baseOutput: base,
      readWinsize: () => ({ columns: 80, rows: 24 }),
      pollIntervalMs: 1000,
      anyEventMouse: true,
    });
    try {
      output.write("\x1b[?1003h\x1b[?1006h");
      output.write(Uint8Array.from("\x1b[?1003l", (char) => char.charCodeAt(0)));
      const written = base.writes.map((chunk) => (typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))).join("");
      expect(written).toBe("\x1b[?1003h\x1b[?1006h\x1b[?1003l");
      expect(written).not.toContain("\x1b[?1002h");
    } finally {
      output.dispose();
    }
  });

  test("reads the real initial winsize before frame zero and forwards writes", () => {
    let size: TtyWinsize = { columns: 120, rows: 35 };
    const base = new MockTerminalOutput(80, 24);
    const output = createLiveTtyOutput({
      baseOutput: base,
      readWinsize: () => size,
      pollIntervalMs: 1000,
    });

    try {
      expect(output.columns).toBe(120);
      expect(output.rows).toBe(35);
      expect(output.isTTY).toBe(true);
      output.write("hello");
      expect(base.writes).toEqual(["hello"]);
    } finally {
      output.dispose();
    }
  });

  test("fires resize listeners on shrink and growth but never for duplicate sizes", () => {
    let size: TtyWinsize = { columns: 120, rows: 35 };
    const events: TtyWinsize[] = [];
    const output = createLiveTtyOutput({
      baseOutput: new MockTerminalOutput(),
      readWinsize: () => size,
      pollIntervalMs: 1000,
    });
    output.on("resize", () => events.push({ columns: output.columns, rows: output.rows }));

    try {
      expect(output.checkResizeNow()).toBe(false);
      size = { columns: 72, rows: 28 };
      expect(output.checkResizeNow()).toBe(true);
      expect(events).toEqual([{ columns: 72, rows: 28 }]);

      expect(output.checkResizeNow()).toBe(false);
      expect(events).toHaveLength(1);

      size = { columns: 140, rows: 40 };
      expect(output.checkResizeNow()).toBe(true);
      expect(events).toEqual([
        { columns: 72, rows: 28 },
        { columns: 140, rows: 40 },
      ]);
    } finally {
      output.dispose();
    }
  });

  test("responds synchronously to base output resize notifications", () => {
    const base = new MockTerminalOutput(120, 35);
    const events: TtyWinsize[] = [];
    const output = createLiveTtyOutput({
      baseOutput: base,
      readWinsize: () => ({ columns: base.columns, rows: base.rows }),
      pollIntervalMs: 1000,
    });
    output.on("resize", () => events.push({ columns: output.columns, rows: output.rows }));

    try {
      base.columns = 72;
      base.rows = 28;
      base.emitResize();
      expect(events).toEqual([{ columns: 72, rows: 28 }]);

      base.emitResize();
      expect(events).toHaveLength(1);
    } finally {
      output.dispose();
    }
  });

  test("polls live winsize changes without requiring a base resize event", async () => {
    let size: TtyWinsize = { columns: 120, rows: 35 };
    const output = createLiveTtyOutput({
      baseOutput: new MockTerminalOutput(),
      readWinsize: () => size,
      pollIntervalMs: 5,
    });

    try {
      const resized = waitForResize(output);
      size = { columns: 72, rows: 28 };
      await resized;
      expect(output.columns).toBe(72);
      expect(output.rows).toBe(28);
    } finally {
      output.dispose();
    }
  });

  test("dispose removes base, process, listener, and timer subscriptions cleanly", async () => {
    let size: TtyWinsize = { columns: 120, rows: 35 };
    const base = new MockTerminalOutput();
    const processListenersBefore = process.listenerCount("SIGWINCH");
    const output = createLiveTtyOutput({
      baseOutput: base,
      readWinsize: () => size,
      pollIntervalMs: 5,
    });
    let events = 0;
    output.on("resize", () => {
      events += 1;
    });

    expect(base.listenerCount()).toBe(1);
    expect(process.listenerCount("SIGWINCH")).toBe(processListenersBefore + 1);
    output.dispose();

    expect(base.listenerCount()).toBe(0);
    expect(process.listenerCount("SIGWINCH")).toBe(processListenersBefore);
    size = { columns: 72, rows: 28 };
    expect(output.checkResizeNow()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toBe(0);
    expect(output.columns).toBe(120);
    expect(output.rows).toBe(35);
  });

  test("falls back to base dimensions when a winsize reader returns null or invalid sizes", () => {
    const base = new MockTerminalOutput(97, 31);
    let invalid: TtyWinsize | null = null;
    const output = createLiveTtyOutput({
      baseOutput: base,
      readWinsize: () => invalid,
      pollIntervalMs: 1000,
    });

    try {
      expect(output.columns).toBe(97);
      expect(output.rows).toBe(31);
      invalid = { columns: 0, rows: -1 };
      expect(output.checkResizeNow()).toBe(false);
      expect(output.columns).toBe(97);
      expect(output.rows).toBe(31);
    } finally {
      output.dispose();
    }
  });
});

describe("createNativeWinsizeReader", () => {
  test("reads the native u16 out-parameter winsize ABI and passes the requested fd", () => {
    const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
    const calls: unknown[] = [];
    const reader = createNativeWinsizeReader(() => ({
      t3_tty_winsize: (fd: unknown, outColumns: unknown, outRows: unknown) => {
        calls.push(fd);
        if (!(outColumns instanceof Uint8Array) || !(outRows instanceof Uint8Array)) return 0;
        new DataView(outColumns.buffer, outColumns.byteOffset, 2).setUint16(0, 120, littleEndian);
        new DataView(outRows.buffer, outRows.byteOffset, 2).setUint16(0, 35, littleEndian);
        return 1;
      },
    }));

    expect(reader(3)).toEqual({ columns: 120, rows: 35 });
    expect(calls).toEqual([3]);
  });

  test("keeps the packed u32 shim shape compatible for injected ffi tests", () => {
    const calls: unknown[] = [];
    const reader = createNativeWinsizeReader(() => ({
      t3_tty_winsize: (fd: unknown) => {
        calls.push(fd);
        return (120 << 16) + 35;
      },
    }));

    expect(reader(3)).toEqual({ columns: 120, rows: 35 });
    expect(calls).toEqual([3]);
  });

  test("accepts nested injected ffi symbol tables and rejects native failure values", () => {
    const reader = createNativeWinsizeReader(() => ({
      symbols: {
        t3_tty_winsize: () => (72 << 16) + 28,
      },
    }));
    expect(reader()).toEqual({ columns: 72, rows: 28 });

    const failing = createNativeWinsizeReader(() => ({
      functions: {
        t3_tty_winsize: () => 0,
      },
    }));
    expect(failing()).toBeNull();
  });
});
