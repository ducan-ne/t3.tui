#!/usr/bin/env python3
"""Drive the real t3.tui binary in an isolated pseudo-terminal."""

from __future__ import annotations

import argparse
import codecs
import errno
import fcntl
import json
import os
import pty
import re
import select
import shlex
import signal
import struct
import subprocess
import sys
import termios
import time
import unicodedata
from pathlib import Path
from typing import Any


CSI_FINALS = set("@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~")
NAMED_KEYS = {
    "ctrl+k": "\x0b",
    "ctrl+j": "\x1b[106;5u",
    "ctrl+i": "\x1b[105;5u",
    "ctrl+,": "\x1b[44;5u",
    "ctrl+.": "\x1b[46;5u",
    "ctrl+b": "\x02",
    "ctrl+d": "\x04",
    "ctrl+n": "\x0e",
    "ctrl+p": "\x10",
    "ctrl+f": "\x06",
    "ctrl+c": "\x03",
    "ctrl+q": "\x11",
    "ctrl+r": "\x12",
    "ctrl+u": "\x15",
    "ctrl+w": "\x17",
    "ctrl+shift+t": "\x1b[116;6u",
    "ctrl+alt+e": "\x1b[101;7u",
    "alt+1": "\x1b[49;3u",
    "alt+2": "\x1b[50;3u",
    "alt+3": "\x1b[51;3u",
    "alt+4": "\x1b[52;3u",
    "alt+5": "\x1b[53;3u",
    "alt+6": "\x1b[54;3u",
    "alt+7": "\x1b[55;3u",
    "alt+8": "\x1b[56;3u",
    "alt+9": "\x1b[57;3u",
    "alt+left": "\x1b[1;3D",
    "alt+right": "\x1b[1;3C",
    "down": "\x1b[B",
    "up": "\x1b[A",
    "right": "\x1b[C",
    "left": "\x1b[D",
    "enter": "\r",
    "escape": "\x1b",
    "esc": "\x1b",
    "tab": "\t",
    "shift+tab": "\x1b[Z",
    "backspace": "\x7f",
    "delete": "\x1b[3~",
    "home": "\x1b[H",
    "end": "\x1b[F",
    "pageup": "\x1b[5~",
    "pagedown": "\x1b[6~",
    "space": " ",
}


def display_width(char: str) -> int:
    if unicodedata.combining(char):
        return 0
    if unicodedata.east_asian_width(char) in {"W", "F"}:
        return 2
    code = ord(char)
    if 0x1F300 <= code <= 0x1FAFF:
        return 2
    return 1


class TerminalScreen:
    def __init__(self, cols: int, rows: int) -> None:
        self.decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        self.reset(cols, rows)

    def reset(self, cols: int, rows: int) -> None:
        self.cols = max(1, cols)
        self.rows = max(1, rows)
        self.cells = [[" " for _ in range(self.cols)] for _ in range(self.rows)]
        self.x = 0
        self.y = 0
        self.saved = (0, 0)
        self.scroll_top = 0
        self.scroll_bottom = self.rows - 1
        self.state = "text"
        self.csi = ""
        self.osc = ""
        self.osc_escape = False

    def resize(self, cols: int, rows: int) -> None:
        old_cells = self.cells
        old_x = self.x
        old_y = self.y
        old_rows = self.rows
        old_cols = self.cols
        self.reset(cols, rows)
        for y in range(min(old_rows, self.rows)):
            for x in range(min(old_cols, self.cols)):
                self.cells[y][x] = old_cells[y][x]
        self.x = min(old_x, self.cols - 1)
        self.y = min(old_y, self.rows - 1)

    def feed(self, data: bytes) -> None:
        text = self.decoder.decode(data)
        for char in text:
            self._char(char)

    def flush(self) -> None:
        text = self.decoder.decode(b"", final=True)
        for char in text:
            self._char(char)

    def _blank_line(self) -> list[str]:
        return [" " for _ in range(self.cols)]

    def _scroll_up(self, count: int = 1) -> None:
        top = self.scroll_top
        bottom = self.scroll_bottom
        count = max(1, min(count, bottom - top + 1))
        for _ in range(count):
            del self.cells[top]
            self.cells.insert(bottom, self._blank_line())

    def _scroll_down(self, count: int = 1) -> None:
        top = self.scroll_top
        bottom = self.scroll_bottom
        count = max(1, min(count, bottom - top + 1))
        for _ in range(count):
            del self.cells[bottom]
            self.cells.insert(top, self._blank_line())

    def _linefeed(self) -> None:
        if self.y == self.scroll_bottom:
            self._scroll_up(1)
        else:
            self.y = min(self.rows - 1, self.y + 1)

    def _put(self, char: str) -> None:
        width = display_width(char)
        if width == 0:
            if self.x > 0:
                self.cells[self.y][self.x - 1] += char
            return
        if self.x + width > self.cols:
            self.x = 0
            self._linefeed()
        if self.x >= self.cols:
            self.x = self.cols - 1
        self.cells[self.y][self.x] = char
        if width == 2 and self.x + 1 < self.cols:
            self.cells[self.y][self.x + 1] = ""
        self.x = min(self.cols, self.x + width)

    def _char(self, char: str) -> None:
        if self.state in {"osc", "apc"}:
            if self.osc_escape:
                if char == "\\":
                    self.state = "text"
                    self.osc_escape = False
                    self.osc = ""
                else:
                    self.osc_escape = False
                    self.osc += char
            elif self.state == "osc" and char == "\x07":
                self.state = "text"
                self.osc = ""
            elif char == "\x1b":
                self.osc_escape = True
            else:
                self.osc += char
            return

        if self.state == "csi":
            if char in CSI_FINALS:
                sequence = self.csi
                self.csi = ""
                self.state = "text"
                self._csi(sequence, char)
            else:
                self.csi += char
            return

        if self.state == "esc":
            if char == "[":
                self.state = "csi"
                self.csi = ""
            elif char == "]":
                self.state = "osc"
                self.osc = ""
                self.osc_escape = False
            elif char in {"_", "P", "^", "X"}:
                self.state = "apc"
                self.osc = ""
                self.osc_escape = False
            elif char in "()":
                self.state = "esc-charset"
            elif char == "7":
                self.saved = (self.x, self.y)
                self.state = "text"
            elif char == "8":
                self.x, self.y = self.saved
                self.state = "text"
            elif char == "M":
                if self.y == self.scroll_top:
                    self._scroll_down(1)
                else:
                    self.y = max(0, self.y - 1)
                self.state = "text"
            elif char == "E":
                self.x = 0
                self._linefeed()
                self.state = "text"
            elif char == "c":
                self.reset(self.cols, self.rows)
            else:
                self.state = "text"
            return

        if self.state == "esc-charset":
            self.state = "text"
            return

        if char == "\x1b":
            self.state = "esc"
        elif char == "\n":
            self._linefeed()
        elif char == "\r":
            self.x = 0
        elif char == "\b":
            self.x = max(0, self.x - 1)
        elif char == "\t":
            self.x = min(self.cols - 1, ((self.x // 8) + 1) * 8)
        elif char >= " " or ord(char) >= 0x80:
            self._put(char)

    def _params(self, sequence: str) -> tuple[str, list[int | None]]:
        private = ""
        while sequence and sequence[0] in "?<>!":
            private += sequence[0]
            sequence = sequence[1:]
        values: list[int | None] = []
        for part in sequence.split(";") if sequence else []:
            part = part.split(":")[0]
            try:
                values.append(int(part) if part else None)
            except ValueError:
                values.append(None)
        return private, values

    def _number(self, values: list[int | None], index: int, default: int = 1) -> int:
        value = values[index] if index < len(values) else None
        return default if value in (None, 0) else max(0, int(value))

    def _erase_line(self, start: int, end: int) -> None:
        start = max(0, min(self.cols, start))
        end = max(0, min(self.cols, end))
        for x in range(start, end):
            self.cells[self.y][x] = " "

    def _csi(self, sequence: str, final: str) -> None:
        private, values = self._params(sequence)
        if final in {"H", "f"}:
            self.y = max(0, min(self.rows - 1, self._number(values, 0, 1) - 1))
            self.x = max(0, min(self.cols - 1, self._number(values, 1, 1) - 1))
        elif final == "A":
            self.y = max(0, self.y - self._number(values, 0, 1))
        elif final == "B":
            self.y = min(self.rows - 1, self.y + self._number(values, 0, 1))
        elif final == "C":
            self.x = min(self.cols - 1, self.x + self._number(values, 0, 1))
        elif final == "D":
            self.x = max(0, self.x - self._number(values, 0, 1))
        elif final == "E":
            self.x = 0
            self.y = min(self.rows - 1, self.y + self._number(values, 0, 1))
        elif final == "F":
            self.x = 0
            self.y = max(0, self.y - self._number(values, 0, 1))
        elif final in {"G", "`"}:
            self.x = max(0, min(self.cols - 1, self._number(values, 0, 1) - 1))
        elif final == "d":
            self.y = max(0, min(self.rows - 1, self._number(values, 0, 1) - 1))
        elif final == "J":
            mode = self._number(values, 0, 0)
            if mode in {2, 3}:
                self.cells = [self._blank_line() for _ in range(self.rows)]
            elif mode == 1:
                for y in range(0, self.y):
                    self.cells[y] = self._blank_line()
                self._erase_line(0, self.x + 1)
            else:
                self._erase_line(self.x, self.cols)
                for y in range(self.y + 1, self.rows):
                    self.cells[y] = self._blank_line()
        elif final == "K":
            mode = self._number(values, 0, 0)
            if mode == 2:
                self.cells[self.y] = self._blank_line()
            elif mode == 1:
                self._erase_line(0, self.x + 1)
            else:
                self._erase_line(self.x, self.cols)
        elif final == "X":
            count = self._number(values, 0, 1)
            self._erase_line(self.x, self.x + count)
        elif final == "P":
            count = min(self.cols - self.x, self._number(values, 0, 1))
            row = self.cells[self.y]
            del row[self.x:self.x + count]
            row.extend([" "] * count)
        elif final == "@":
            count = min(self.cols - self.x, self._number(values, 0, 1))
            row = self.cells[self.y]
            row[self.x:self.x] = [" "] * count
            del row[self.cols:]
        elif final == "L":
            count = self._number(values, 0, 1)
            for _ in range(min(count, self.scroll_bottom - self.y + 1)):
                del self.cells[self.scroll_bottom]
                self.cells.insert(self.y, self._blank_line())
        elif final == "M":
            count = self._number(values, 0, 1)
            for _ in range(min(count, self.scroll_bottom - self.y + 1)):
                del self.cells[self.y]
                self.cells.insert(self.scroll_bottom, self._blank_line())
        elif final == "S":
            self._scroll_up(self._number(values, 0, 1))
        elif final == "T":
            self._scroll_down(self._number(values, 0, 1))
        elif final == "r":
            top = self._number(values, 0, 1) - 1
            bottom = self._number(values, 1, self.rows) - 1
            if 0 <= top < bottom < self.rows:
                self.scroll_top = top
                self.scroll_bottom = bottom
            self.x = 0
            self.y = 0
        elif final == "s":
            self.saved = (self.x, self.y)
        elif final == "u" and private == "":
            self.x, self.y = self.saved
        elif final in {"h", "l"} and private == "?":
            enabled = final == "h"
            for number in values:
                if number == 1049:
                    self.reset(self.cols, self.rows)
                elif number == 1048:
                    if enabled:
                        self.saved = (self.x, self.y)
                    else:
                        self.x, self.y = self.saved

    def lines(self) -> list[str]:
        return ["".join(row).rstrip() for row in self.cells]

    def plain_text(self) -> str:
        return "\n".join(self.lines()).rstrip()


def positive_int(value: str) -> int:
    parsed = int(value)
    if parsed <= 0:
        raise argparse.ArgumentTypeError("must be positive")
    return parsed


def scenario_steps(value: str) -> list[dict[str, Any]]:
    try:
        is_path = len(value) < 256 and "\n" not in value and not value.lstrip().startswith(("[", "{"))
        candidate = Path(value) if is_path else None
        raw = candidate.read_text(encoding="utf-8") if (candidate is not None and candidate.exists()) else value
        decoded = json.loads(raw)
    except (OSError, json.JSONDecodeError) as error:
        raise SystemExit(f"invalid --scenario: {error}")
    if isinstance(decoded, dict) and isinstance(decoded.get("steps"), list):
        decoded = decoded["steps"]
    if not isinstance(decoded, list):
        raise SystemExit("invalid --scenario: expected a JSON array or an object with a steps array")
    steps: list[dict[str, Any]] = []
    for index, step in enumerate(decoded):
        if not isinstance(step, dict) or not isinstance(step.get("type"), str):
            raise SystemExit(f"invalid scenario step {index}: expected an object with a string type")
        steps.append(step)
    return steps


def key_bytes(step: dict[str, Any]) -> bytes:
    if isinstance(step.get("bytes_hex"), str):
        try:
            return bytes.fromhex(step["bytes_hex"])
        except ValueError as error:
            raise ValueError(f"invalid bytes_hex: {error}")
    if isinstance(step.get("bytes"), str):
        return step["bytes"].encode("utf-8")
    name = step.get("name", step.get("key"))
    if isinstance(name, str):
        encoded = NAMED_KEYS.get(name.lower())
        if encoded is not None:
            return encoded.encode("utf-8")
        if len(name) == 1:
            return name.encode("utf-8")
        raise ValueError(f"unknown key name {name!r}")
    raise ValueError("key step needs bytes, bytes_hex, name, or key")


def safe_name(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", value).strip("-.")
    return cleaned or "snapshot"


def strip_ansi(data: bytes) -> str:
    text = data.decode("utf-8", errors="replace")
    text = re.sub(r"\x1b[_P^X][\s\S]*?\x1b\\", "", text)
    text = re.sub(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)", "", text)
    text = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", text)
    text = re.sub(r"\x1b[@-_]", "", text)
    return text


def analyze_ansi_telemetry(data: bytes) -> dict[str, int]:
    text = data.decode("latin-1")
    return {
        "total_output_bytes": len(data),
        "kitty_apc_count": text.count("\x1b_G"),
        "mouse_1003h": text.count("\x1b[?1003h"),
        "mouse_1002h": text.count("\x1b[?1002h"),
        "truecolor_sgr_count": len(re.findall(r"\x1b\[[0-9;:]*?(?:38|48)[;:]2[;:]", text)),
        "inverse_7m_count": len(re.findall(r"\x1b\[(?:[0-9;]*;)?7(?:;[0-9;]*)?m", text)),
        "osc8_link_count": text.count("\x1b]8;;"),
    }


class PtyDrive:
    def __init__(self, args: argparse.Namespace, command: list[str]) -> None:
        self.args = args
        self.command = command
        self.evidence_dir = Path(args.evidence_dir).resolve()
        self.evidence_dir.mkdir(parents=True, exist_ok=True)
        self.raw = bytearray()
        self.stderr = bytearray()
        self.actions: list[dict[str, Any]] = []
        self.snapshots: list[dict[str, Any]] = []
        self.errors: list[str] = []
        self.teardown: list[str] = []
        self.master_fd: int | None = None
        self.stderr_fd: int | None = None
        self.master_open = False
        self.stderr_open = False
        self.proc: subprocess.Popen[bytes] | None = None
        self.screen = TerminalScreen(args.cols, args.rows)
        self.started_at = time.time()
        self.child_started = False
        self.exit_before_teardown = False

    def spawn(self) -> None:
        master, slave = pty.openpty()
        self.master_fd = master
        self.master_open = True
        size = struct.pack("HHHH", self.args.rows, self.args.cols, 0, 0)
        fcntl.ioctl(slave, termios.TIOCSWINSZ, size)
        env = os.environ.copy()
        if env.get("TERM", "") in {"", "dumb"}:
            env["TERM"] = "xterm-256color"
        real_t3_home = (Path.home() / ".t3").resolve()
        if self.args.config_dir:
            resolved_cfg = Path(self.args.config_dir).resolve()
        else:
            resolved_cfg = (self.evidence_dir / "isolated-tui-config").resolve()
            resolved_cfg.mkdir(parents=True, exist_ok=True)
        if resolved_cfg == real_t3_home or real_t3_home in resolved_cfg.parents:
            raise ValueError(f"Refusing to run verify-tui-pty with T3_TUI_CONFIG_DIR inside real ~/.t3: {resolved_cfg}")
        env["T3_TUI_CONFIG_DIR"] = str(resolved_cfg)
        explicit_server_or_token = any(
            arg == "--token" or arg.startswith("--token=") or arg == "--url" or arg.startswith("--url=")
            for arg in self.command
        ) or bool(env.get("T3_AUTH_TOKEN") or env.get("T3_SERVER_URL") or env.get("T3_ORIGIN"))
        if not explicit_server_or_token:
            env["T3_TUI_NO_AUTO_ISSUE_TOKEN"] = "1"
        if self.args.offline or "--offline" in self.command:
            isolated_home = (self.evidence_dir / "isolated-t3-home").resolve()
            isolated_home.mkdir(parents=True, exist_ok=True)
            env["T3_HOME"] = str(isolated_home)
        def make_controlling_terminal() -> None:
            os.setsid()
            if hasattr(termios, "TIOCSCTTY"):
                fcntl.ioctl(slave, termios.TIOCSCTTY, 0)

        self.proc = subprocess.Popen(
            self.command,
            stdin=slave,
            stdout=slave,
            stderr=subprocess.PIPE,
            cwd=self.args.cwd,
            env=env,
            close_fds=True,
            preexec_fn=make_controlling_terminal,
        )
        os.close(slave)
        self.child_started = True
        if self.proc.stderr is not None:
            self.stderr_fd = self.proc.stderr.fileno()
            os.set_blocking(self.stderr_fd, False)
            self.stderr_open = True
        os.set_blocking(master, False)

    def poll(self) -> int | None:
        return None if self.proc is None else self.proc.poll()

    def pump(self, seconds: float = 0.0) -> None:
        deadline = time.monotonic() + max(0.0, seconds)
        while True:
            fds: list[int] = []
            if self.master_open and self.master_fd is not None:
                fds.append(self.master_fd)
            if self.stderr_open and self.stderr_fd is not None:
                fds.append(self.stderr_fd)
            if not fds:
                return
            timeout = max(0.0, deadline - time.monotonic())
            try:
                readable, _, _ = select.select(fds, [], [], timeout)
            except (OSError, InterruptedError):
                return
            if not readable:
                return
            for fd in readable:
                if fd == self.master_fd:
                    try:
                        chunk = os.read(fd, 65_536)
                    except OSError as error:
                        if error.errno in {errno.EIO, errno.EBADF}:
                            chunk = b""
                        else:
                            raise
                    if chunk:
                        self.raw.extend(chunk)
                        self.screen.feed(chunk)
                    else:
                        try:
                            os.close(fd)
                        except OSError:
                            pass
                        self.master_open = False
                elif fd == self.stderr_fd:
                    try:
                        chunk = os.read(fd, 65_536)
                    except OSError:
                        chunk = b""
                    if chunk:
                        self.stderr.extend(chunk)
                    else:
                        self.stderr_open = False
            if time.monotonic() >= deadline:
                return

    def write_input(self, data: bytes) -> None:
        if self.master_fd is None or not self.master_open:
            raise RuntimeError("PTY input is closed")
        view = memoryview(data)
        while view:
            try:
                written = os.write(self.master_fd, view)
            except InterruptedError:
                continue
            if written == 0:
                raise RuntimeError("PTY input accepted zero bytes")
            view = view[written:]

    def wait_for_exit(self, seconds: float) -> int | None:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            self.pump(min(0.05, max(0.0, deadline - time.monotonic())))
            code = self.poll()
            if code is not None:
                self.pump(0.05)
                return code
        return self.poll()

    def wait_text(self, needle: str, timeout_ms: int) -> None:
        deadline = time.monotonic() + timeout_ms / 1000
        while time.monotonic() <= deadline:
            self.pump(0.05)
            if needle in self.screen.plain_text() or needle in strip_ansi(bytes(self.raw)):
                return
            code = self.poll()
            if code is not None:
                raise RuntimeError(f"child exited with code {code} before text appeared: {needle!r}")
        plain = self.screen.plain_text()
        raise TimeoutError(f"timed out waiting for text {needle!r}; screen was:\n{plain}")

    def snapshot(self, name: str) -> None:
        self.pump(0.12)
        clean = safe_name(name)
        plain_path = self.evidence_dir / f"{clean}.plain.txt"
        raw_path = self.evidence_dir / f"{clean}.raw.ansi"
        plain = self.screen.plain_text()
        plain_path.write_text(plain + "\n", encoding="utf-8")
        raw_path.write_bytes(bytes(self.raw))
        stderr_empty = len(self.stderr) == 0
        item = {
            "name": clean,
            "plain": str(plain_path),
            "raw_ansi": str(raw_path),
            "cols": self.screen.cols,
            "rows": self.screen.rows,
            "stderr_empty": stderr_empty,
        }
        self.snapshots.append(item)
        if not stderr_empty and not self.args.allow_stderr:
            raise RuntimeError(f"snapshot {clean!r} found non-empty stderr")

    def resize(self, cols: int, rows: int) -> None:
        if self.master_fd is None:
            raise RuntimeError("PTY is closed")
        size = struct.pack("HHHH", rows, cols, 0, 0)
        fcntl.ioctl(self.master_fd, termios.TIOCSWINSZ, size)
        self.screen.resize(cols, rows)
        pid = self.require_pid()
        os.kill(pid, signal.SIGWINCH)
        self.pump(0.12)

    def require_pid(self) -> int:
        if self.proc is None:
            raise RuntimeError("child process was not started")
        return self.proc.pid

    def perform(self, index: int, step: dict[str, Any]) -> None:
        kind = step["type"]
        started = time.monotonic()
        output_before = len(self.raw)
        detail: dict[str, Any] = {"index": index, "type": kind, "ok": True}
        try:
            if kind == "wait":
                self.pump(int(step.get("ms", 0)) / 1000)
            elif kind == "wait_text":
                self.wait_text(str(step["contains"]), int(step.get("timeout_ms", 3_000)))
                detail["contains"] = step["contains"]
            elif kind == "wait_exit":
                code = self.wait_for_exit(int(step.get("timeout_ms", 3_000)) / 1000)
                if code is None:
                    raise TimeoutError("timed out waiting for child exit")
                detail["exit_code"] = code
            elif kind == "key":
                data = key_bytes(step)
                self.write_input(data)
                detail["bytes_hex"] = data.hex()
            elif kind == "type":
                self.write_input(str(step.get("text", "")).encode("utf-8"))
            elif kind == "click":
                col = int(step["col"])
                row = int(step["row"])
                button = int(step.get("button", 0))
                if button not in {0, 1, 2}:
                    raise ValueError("click button must be 0, 1, or 2")
                self.write_input(f"\x1b[<{button};{col};{row}M".encode("ascii"))
                self.pump(0.03)
                self.write_input(f"\x1b[<{button};{col};{row}m".encode("ascii"))
                detail.update({"col": col, "row": row, "button": button})
            elif kind in {"hover", "move"}:
                col = int(step["col"])
                row = int(step["row"])
                self.write_input(f"\x1b[<35;{col};{row}M".encode("ascii"))
                self.pump(0.03)
                detail.update({"col": col, "row": row})
            elif kind == "drag":
                from_col = int(step["from_col"])
                from_row = int(step["from_row"])
                to_col = int(step["to_col"])
                to_row = int(step["to_row"])
                button = int(step.get("button", 0))
                segments = max(1, int(step.get("steps", 4)))
                if button not in {0, 1, 2}:
                    raise ValueError("drag button must be 0, 1, or 2")
                self.write_input(f"\x1b[<{button};{from_col};{from_row}M".encode("ascii"))
                self.pump(0.02)
                drag_code = 32 | button
                for segment in range(1, segments + 1):
                    col = round(from_col + (to_col - from_col) * segment / segments)
                    row = round(from_row + (to_row - from_row) * segment / segments)
                    self.write_input(f"\x1b[<{drag_code};{col};{row}M".encode("ascii"))
                    self.pump(0.015)
                self.write_input(f"\x1b[<{button};{to_col};{to_row}m".encode("ascii"))
                detail.update({
                    "from_col": from_col,
                    "from_row": from_row,
                    "to_col": to_col,
                    "to_row": to_row,
                    "button": button,
                    "steps": segments,
                })
            elif kind == "wheel":
                col = int(step["col"])
                row = int(step["row"])
                direction = str(step.get("direction", "down"))
                ticks = int(step.get("ticks", 1))
                if direction not in {"up", "down"}:
                    raise ValueError("wheel direction must be up or down")
                code = 64 if direction == "up" else 65
                for _ in range(max(1, ticks)):
                    self.write_input(f"\x1b[<{code};{col};{row}M".encode("ascii"))
                    self.pump(0.015)
                detail.update({"col": col, "row": row, "direction": direction, "ticks": ticks})
            elif kind == "resize":
                cols = int(step["cols"])
                rows = int(step["rows"])
                self.resize(cols, rows)
                detail.update({"cols": cols, "rows": rows, "tiocswinsz": True, "sigwinch_sent": True})
            elif kind == "snapshot":
                self.snapshot(str(step.get("name", f"step-{index}")))
                detail["name"] = safe_name(str(step.get("name", f"step-{index}")))
            else:
                raise ValueError(f"unknown scenario step type {kind!r}")
        except Exception as error:
            detail["ok"] = False
            detail["error"] = str(error)
            self.actions.append(detail)
            raise
        detail["elapsed_ms"] = round((time.monotonic() - started) * 1000, 3)
        detail["output_bytes_before"] = output_before
        detail["output_bytes_after"] = len(self.raw)
        detail["output_bytes_delta"] = len(self.raw) - output_before
        self.actions.append(detail)

    def terminate_child(self) -> None:
        if self.proc is None:
            return
        pid = self.proc.pid
        if self.proc.poll() is None:
            try:
                os.kill(pid, signal.SIGTERM)
                self.teardown.append(f"SIGTERM pid={pid}")
            except ProcessLookupError:
                pass
            if self.wait_for_exit(self.args.kill_timeout_ms / 1000) is None:
                try:
                    os.kill(pid, signal.SIGKILL)
                    self.teardown.append(f"SIGKILL pid={pid}")
                except ProcessLookupError:
                    pass
                self.wait_for_exit(1.0)
        else:
            self.teardown.append(f"child already exited code={self.proc.returncode}")
        self.pump(0.15)
        if self.master_open and self.master_fd is not None:
            try:
                os.close(self.master_fd)
            except OSError:
                pass
            self.master_open = False
        self.screen.flush()

    def finish(self) -> int:
        stderr_path = self.evidence_dir / "stderr.log"
        stderr_path.write_bytes(bytes(self.stderr))
        session_raw_path = self.evidence_dir / "session.raw.ansi"
        session_raw_path.write_bytes(bytes(self.raw))
        code = self.poll()
        if self.exit_before_teardown and code not in (0, 130):
            self.errors.append(f"child exited before teardown with code {code}")
        if len(self.stderr) > 0 and not self.args.allow_stderr:
            self.errors.append(f"stderr was not empty ({len(self.stderr)} bytes)")
        verdict = "PASS" if not self.errors else "FAIL"
        report = {
            "version": 1,
            "verdict": verdict,
            "command": self.command,
            "cwd": self.args.cwd,
            "pid": None if self.proc is None else self.proc.pid,
            "offline": self.args.offline,
            "config_dir": self.args.config_dir,
            "initial_size": {"cols": self.args.cols, "rows": self.args.rows},
            "started_at": self.started_at,
            "elapsed_ms": round((time.time() - self.started_at) * 1000, 3),
            "exit_code": code,
            "exit_before_teardown": self.exit_before_teardown,
            "teardown": self.teardown,
            "stderr_bytes": len(self.stderr),
            "stderr_log": str(stderr_path),
            "session_raw_ansi": str(session_raw_path),
            "ansi_telemetry": analyze_ansi_telemetry(bytes(self.raw)),
            "snapshots": self.snapshots,
            "actions": self.actions,
            "errors": self.errors,
        }
        report_path = self.evidence_dir / "report.json"
        report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(
            f"VERIFY_TUI_PTY {verdict} evidence={self.evidence_dir} "
            f"exit_code={code} stderr_bytes={len(self.stderr)} report={report_path}"
        )
        return 0 if verdict == "PASS" else 1


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Drive t3.tui in a real PTY and capture proof artifacts.")
    parser.add_argument("--cmd", default="./tui/dist/t3-tui", help="command to run, split like a shell command")
    parser.add_argument("--cwd", default=str(Path(__file__).resolve().parent.parent), help="working directory for the child")
    parser.add_argument("--cols", type=positive_int, default=100)
    parser.add_argument("--rows", type=positive_int, default=28)
    parser.add_argument("--offline", action="store_true", help="pass --offline to the TUI")
    parser.add_argument("--scenario", help="JSON file or inline JSON steps")
    parser.add_argument("--evidence-dir", required=True, help="directory where proof artifacts are written")
    parser.add_argument("--config-dir", help="set T3_TUI_CONFIG_DIR for this isolated run")
    parser.add_argument("--settle-ms", type=int, default=250, help="extra output drain time after the scenario")
    parser.add_argument("--kill-timeout-ms", type=int, default=1_500)
    parser.add_argument("--allow-stderr", action="store_true", help="record stderr without failing the run")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    command = shlex.split(args.cmd)
    if not command:
        raise SystemExit("--cmd must not be empty")
    if args.offline and "--offline" not in command:
        command.append("--offline")
    if args.scenario:
        steps = scenario_steps(args.scenario)
    else:
        steps = [
            {"type": "wait_text", "contains": "t3.tui", "timeout_ms": 5_000},
            {"type": "snapshot", "name": "boot"},
        ]

    drive = PtyDrive(args, command)
    try:
        drive.spawn()
        for index, step in enumerate(steps):
            drive.perform(index, step)
        drive.pump(max(0, args.settle_ms) / 1000)
    except Exception as error:
        drive.errors.append(str(error))
    finally:
        drive.exit_before_teardown = drive.poll() is not None
        drive.terminate_child()
    return drive.finish()


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
