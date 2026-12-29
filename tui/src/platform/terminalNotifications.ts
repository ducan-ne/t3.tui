/**
 * What the terminal offers for web's thread alerts (`threadNotifications.ts`): the bell for the sound, OSC 9 or
 * kitty's OSC 99 for the desktop notification, and focus reports (mode 1004, which the `tui` library turns on
 * with the mouse but does not pass to the app) to know whether anyone is looking.
 */

/** Terminated with ST, so a BEL byte in the output is always a sound. */
const ST = "\x1b\\";
export const TERMINAL_BELL = "\x07";

export type NotificationProtocol = "osc9" | "osc99";

/** Null when no desktop notification reaches the user: an unknown terminal, or tmux and screen, which eat both. */
export function resolveNotificationProtocol(env: NodeJS.ProcessEnv): NotificationProtocol | null {
  const term = (env.TERM ?? "").toLowerCase();
  if (env.TMUX !== undefined || env.STY !== undefined || term.startsWith("screen") || term.startsWith("tmux")) return null;
  // The program's own name first: the variables below are inherited by a terminal started from another one.
  const program = (env.TERM_PROGRAM ?? "").toLowerCase();
  if (program === "kitty") return "osc99";
  if (program === "iterm.app" || program === "ghostty" || program === "wezterm") return "osc9";
  if (program !== "") return null;
  if (env.KITTY_WINDOW_ID !== undefined || term.includes("kitty")) return "osc99";
  if (env.GHOSTTY_RESOURCES_DIR !== undefined || term.includes("ghostty") || env.WT_SESSION !== undefined) return "osc9";
  if (env.LC_TERMINAL === "iTerm2" || env.WEZTERM_PANE !== undefined) return "osc9";
  return null;
}

/** Titles come from users and agents: every control character goes (C0, DEL, C1), and the length is capped. */
export function sanitizeNotificationText(value: string, max = 200): string {
  let text = "";
  let length = 0;
  for (const char of value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")) {
    if (length === max) return `${text}…`;
    text += char;
    length += 1;
  }
  return text;
}

export function desktopNotificationSequence(protocol: NotificationProtocol, title: string, body: string, id: string): string {
  const heading = sanitizeNotificationText(title);
  const detail = sanitizeNotificationText(body);
  if (protocol === "osc9") return `\x1b]9;${heading}: ${detail}${ST}`;
  const key = id.replace(/[^a-zA-Z0-9_-]/g, "-");
  // `s=c2lsZW50` is "silent": the sound is the bell, under its own setting.
  return `\x1b]99;i=${key}:d=0:s=c2lsZW50;${heading}${ST}\x1b]99;i=${key}:d=1:p=body;${detail}${ST}`;
}

export interface TerminalAlerts {
  readonly protocol: NotificationProtocol | null;
  /** Null until the terminal reports a focus change: it may never do so (tmux without `focus-events`). */
  focused(): boolean | null;
  write(sequence: string): void;
  dispose(): void;
}

interface FocusInput {
  on(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
  removeListener(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
}

export function createTerminalAlerts(options: {
  readonly input: FocusInput;
  readonly output: { readonly isTTY?: boolean | undefined; write(data: string): unknown };
  readonly env: NodeJS.ProcessEnv;
}): TerminalAlerts {
  let focused: boolean | null = null;
  const decoder = new TextDecoder();
  const onData = (chunk: string | Uint8Array) => {
    const data = typeof chunk === "string" ? chunk : decoder.decode(chunk);
    const gained = data.lastIndexOf("\x1b[I");
    const lost = data.lastIndexOf("\x1b[O");
    if (gained !== lost) focused = gained > lost;
  };
  options.input.on("data", onData);
  const writable = options.output.isTTY === true && options.env.TERM !== "dumb";
  return {
    protocol: resolveNotificationProtocol(options.env),
    focused: () => focused,
    write(sequence) {
      if (writable) options.output.write(sequence);
    },
    dispose() {
      options.input.removeListener("data", onData);
    },
  };
}
