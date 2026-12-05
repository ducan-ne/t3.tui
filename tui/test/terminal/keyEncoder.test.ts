import { describe, expect, test } from "bun:test";
import type { Key } from "tui";
import { encodeKeyToVt, encodePasteToVt } from "../../src/terminal/keyEncoder.ts";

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

describe("encodeKeyToVt", () => {
  test("encodes printable characters, shifted text, unicode, and Alt prefix", () => {
    expect(encodeKeyToVt(key({ name: "char", text: "a" }))).toBe("a");
    expect(encodeKeyToVt(key({ name: "char", text: "A", shift: true }))).toBe("A");
    expect(encodeKeyToVt(key({ name: "char", text: "" }))).toBeNull();
    expect(encodeKeyToVt(key({ name: "char", text: "x", alt: true }))).toBe("\x1bx");
  });

  test("encodes Ctrl+A through Ctrl-Z as control bytes", () => {
    expect(encodeKeyToVt(key({ name: "char", text: "a", ctrl: true }))).toBe("\x01");
    expect(encodeKeyToVt(key({ name: "char", text: "c", ctrl: true }))).toBe("\x03");
    expect(encodeKeyToVt(key({ name: "char", text: "d", ctrl: true }))).toBe("\x04");
    expect(encodeKeyToVt(key({ name: "char", text: "l", ctrl: true }))).toBe("\x0c");
    expect(encodeKeyToVt(key({ name: "char", text: "z", ctrl: true }))).toBe("\x1a");
    expect(encodeKeyToVt(key({ name: "char", text: "c", ctrl: true, alt: true }))).toBe("\x1b\x03");
  });

  test("encodes enter, backspace, tab, and shift-tab", () => {
    expect(encodeKeyToVt(key({ name: "enter" }))).toBe("\r");
    expect(encodeKeyToVt(key({ name: "newline", ctrl: true }))).toBe("\n");
    expect(encodeKeyToVt(key({ name: "backspace" }))).toBe("\x7f");
    expect(encodeKeyToVt(key({ name: "backspace", ctrl: true }))).toBe("\x08");
    expect(encodeKeyToVt(key({ name: "tab" }))).toBe("\t");
    expect(encodeKeyToVt(key({ name: "tab", shift: true }))).toBe("\x1b[Z");
  });

  test("encodes arrows and modifier combinations in xterm form", () => {
    expect(encodeKeyToVt(key({ name: "up" }))).toBe("\x1b[A");
    expect(encodeKeyToVt(key({ name: "down" }))).toBe("\x1b[B");
    expect(encodeKeyToVt(key({ name: "right" }))).toBe("\x1b[C");
    expect(encodeKeyToVt(key({ name: "left" }))).toBe("\x1b[D");
    expect(encodeKeyToVt(key({ name: "up", shift: true }))).toBe("\x1b[1;2A");
    expect(encodeKeyToVt(key({ name: "up", alt: true }))).toBe("\x1b[1;3A");
    expect(encodeKeyToVt(key({ name: "up", ctrl: true }))).toBe("\x1b[1;5A");
    expect(encodeKeyToVt(key({ name: "up", shift: true, alt: true, ctrl: true }))).toBe("\x1b[1;8A");
  });

  test("encodes navigation and editing keys", () => {
    expect(encodeKeyToVt(key({ name: "home" }))).toBe("\x1b[H");
    expect(encodeKeyToVt(key({ name: "end" }))).toBe("\x1b[F");
    expect(encodeKeyToVt(key({ name: "pageup" }))).toBe("\x1b[5~");
    expect(encodeKeyToVt(key({ name: "pagedown", ctrl: true }))).toBe("\x1b[6;5~");
    expect(encodeKeyToVt(key({ name: "delete" }))).toBe("\x1b[3~");
    expect(encodeKeyToVt(key({ name: "delete", shift: true }))).toBe("\x1b[3;2~");
    expect(encodeKeyToVt(key({ name: "insert" }))).toBe("\x1b[2~");
  });

  test("encodes F1-F12 including modifiers", () => {
    expect(encodeKeyToVt(key({ name: "f1" }))).toBe("\x1bOP");
    expect(encodeKeyToVt(key({ name: "f2" }))).toBe("\x1bOQ");
    expect(encodeKeyToVt(key({ name: "f3", ctrl: true }))).toBe("\x1b[1;5R");
    expect(encodeKeyToVt(key({ name: "f4" }))).toBe("\x1bOS");
    expect(encodeKeyToVt(key({ name: "f5" }))).toBe("\x1b[15~");
    expect(encodeKeyToVt(key({ name: "f8" }))).toBe("\x1b[19~");
    expect(encodeKeyToVt(key({ name: "f12", shift: true }))).toBe("\x1b[24;2~");
  });

  test("encodes paste in bracketed paste form and ignores non-input keys", () => {
    expect(encodeKeyToVt(key({ name: "paste", text: "hello\nworld" }))).toBe("\x1b[200~hello\nworld\x1b[201~");
    expect(encodePasteToVt("raw", false)).toBe("raw");
    expect(encodeKeyToVt(key({ name: "mouse" }))).toBeNull();
    expect(encodeKeyToVt(key({ name: "focus" }))).toBeNull();
    expect(encodeKeyToVt(key({ name: "char", text: "x", event: "release" }))).toBeNull();
  });
});
