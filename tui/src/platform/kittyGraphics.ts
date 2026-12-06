export type KittyProbeStatus = "unprobed" | "supported" | "unsupported" | "timeout" | "hint" | "disabled";

export interface KittyGraphicsCapability {
  readonly kittyGraphics: boolean;
  readonly truecolor: boolean;
  readonly unicodePlaceholders: boolean;
  readonly probeStatus: KittyProbeStatus;
  readonly reason: string;
}

export interface KittyProbeInputStream {
  readonly isTTY?: boolean;
  on(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
  removeListener(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
}

export interface KittyProbeOutputStream {
  readonly isTTY?: boolean;
  write(chunk: string): unknown;
}

export interface KittyGraphicsProbeOptions {
  readonly input?: KittyProbeInputStream;
  readonly output?: KittyProbeOutputStream;
  readonly env?: Record<string, string | undefined>;
  readonly timeoutMs?: number;
  readonly onCapability?: (capability: KittyGraphicsCapability) => void;
  readonly redraw?: () => void;
}

/** Terminals whose `TERM_PROGRAM` is known to speak the Kitty graphics protocol (REx matches as a whole word). */
const KITTY_TERM_PROGRAM_PATTERN = /ghostty|kitty|wezterm|konsole|\brex\b/;
const TRUECOLOR_TERM_PROGRAM_PATTERN = /ghostty|kitty|wezterm|konsole|\brex\b|iterm|vscode|alacritty/;

export const KITTY_GRAPHICS_PROBE_ID = 31;
export const KITTY_GRAPHICS_QUERY_SEQUENCE = `\x1b_Gi=${KITTY_GRAPHICS_PROBE_ID},s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\`;

let activeCapability: KittyGraphicsCapability | null = null;

function envBoolOverride(env: Record<string, string | undefined>): boolean | null {
  const override = env.T3_TUI_KITTY_GRAPHICS?.trim().toLowerCase();
  if (override === "1" || override === "true") return true;
  if (override === "0" || override === "false") return false;
  return null;
}

export function detectTruecolorSupport(env: Record<string, string | undefined>): boolean {
  if (env.NO_COLOR !== undefined) return false;
  const term = (env.TERM ?? "").toLowerCase();
  if (term === "dumb") return false;
  const colorterm = (env.COLORTERM ?? "").toLowerCase();
  if (colorterm.includes("truecolor") || colorterm.includes("24bit")) return true;
  if (term.includes("direct") || term === "xterm-kitty" || term === "xterm-ghostty") return true;
  if (env.GHOSTTY_RESOURCES_DIR !== undefined || env.KITTY_WINDOW_ID !== undefined) return true;
  const termProgram = (env.TERM_PROGRAM ?? "").toLowerCase();
  return TRUECOLOR_TERM_PROGRAM_PATTERN.test(termProgram);
}

/**
 * Fast synchronous terminal hint used for boot-frame graphics enablement.
 * Supports REx (Ghostty-based), Ghostty, Kitty, WezTerm, Konsole, and explicit env overrides.
 */
export function detectKittyGraphicsSupport(env: Record<string, string | undefined>): boolean {
  const override = envBoolOverride(env);
  if (override !== null) return override;

  if (env.NO_COLOR !== undefined) return false;
  const term = (env.TERM ?? "").toLowerCase();
  if (term === "dumb") return false;
  if (env.TMUX !== undefined || term.startsWith("screen")) return false;
  if (term === "xterm-kitty" || term === "xterm-ghostty") return true;
  if (env.GHOSTTY_RESOURCES_DIR !== undefined || env.KITTY_WINDOW_ID !== undefined) return true;
  if (env.WEZTERM_EXECUTABLE !== undefined || env.KONSOLE_VERSION !== undefined) return true;
  const termProgram = (env.TERM_PROGRAM ?? "").toLowerCase();
  return KITTY_TERM_PROGRAM_PATTERN.test(termProgram);
}

export function resolveKittyGraphicsCapabilitySync(
  env: Record<string, string | undefined> = process.env,
): KittyGraphicsCapability {
  const override = envBoolOverride(env);
  const truecolor = detectTruecolorSupport(env);
  if (override === false) {
    return {
      kittyGraphics: false,
      truecolor,
      unicodePlaceholders: false,
      probeStatus: "disabled",
      reason: "disabled via T3_TUI_KITTY_GRAPHICS",
    };
  }
  if (override === true) {
    return {
      kittyGraphics: true,
      truecolor: true,
      unicodePlaceholders: true,
      probeStatus: "hint",
      reason: "forced via T3_TUI_KITTY_GRAPHICS",
    };
  }
  const hint = detectKittyGraphicsSupport(env);
  const termProgram = env.TERM_PROGRAM?.trim() || env.TERM?.trim() || "unknown";
  if (hint) {
    return {
      kittyGraphics: true,
      truecolor: true,
      unicodePlaceholders: true,
      probeStatus: "hint",
      reason: `env hint (${termProgram})`,
    };
  }
  return {
    kittyGraphics: false,
    truecolor,
    unicodePlaceholders: false,
    probeStatus: "unprobed",
    reason: `no env hint (${termProgram})`,
  };
}

export function shouldForceTruecolorForGraphics(env: Record<string, string | undefined> = process.env): boolean {
  const cap = activeCapability ?? resolveKittyGraphicsCapabilitySync(env);
  return cap.kittyGraphics || cap.truecolor;
}

export function getActiveKittyGraphicsCapability(
  env: Record<string, string | undefined> = process.env,
): KittyGraphicsCapability {
  return activeCapability ?? resolveKittyGraphicsCapabilitySync(env);
}

export function setActiveKittyGraphicsCapability(capability: KittyGraphicsCapability | null): void {
  activeCapability = capability;
}

export function parseKittyGraphicsProbeReply(buffer: string): "supported" | "unsupported" | null {
  const regex = /\x1b_G([^;\x1b]*);([^\x1b]*)\x1b\\/g;
  let match: RegExpExecArray | null = null;
  while ((match = regex.exec(buffer)) !== null) {
    const params = match[1] ?? "";
    const payload = (match[2] ?? "").trim();
    // Only the reply to our own query counts: id-less or foreign-id replies belong to someone else.
    const idMatch = /(?:^|,)i=(\d+)(?:,|$)/.exec(params);
    if (!idMatch || Number.parseInt(idMatch[1] ?? "", 10) !== KITTY_GRAPHICS_PROBE_ID) {
      continue;
    }
    if (payload === "OK" || payload.startsWith("OK")) {
      return "supported";
    }
    if (payload.length > 0) {
      return "unsupported";
    }
  }
  return null;
}

function isTestEnvironment(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV === "test" || env.BUN_TEST === "1" || env.VITEST === "true" || env.T3_TUI_TEST === "1";
}

/**
 * Live non-blocking Kitty Graphics Protocol APC probe.
 * Works even when TERM=xterm-256color or TERM_PROGRAM is stripped (SSH, nested terminals, REx/Ghostty).
 */
export function probeKittyGraphicsApc(options: KittyGraphicsProbeOptions = {}): Promise<KittyGraphicsCapability> {
  const env = options.env ?? process.env;
  const override = envBoolOverride(env);
  const syncCap = resolveKittyGraphicsCapabilitySync(env);
  if (override !== null || syncCap.probeStatus === "disabled") {
    activeCapability = syncCap;
    return Promise.resolve(syncCap);
  }

  const input = options.input ?? (process.stdin as KittyProbeInputStream);
  const output = options.output ?? (process.stdout as KittyProbeOutputStream);
  const timeoutMs = Math.max(10, options.timeoutMs ?? 80);

  if (
    (!options.input && !options.output && isTestEnvironment(env)) ||
    input.isTTY !== true ||
    output.isTTY !== true ||
    env.NO_COLOR !== undefined ||
    (env.TERM ?? "") === "dumb" ||
    typeof output.write !== "function" ||
    typeof input.on !== "function" ||
    typeof input.removeListener !== "function"
  ) {
    activeCapability = syncCap;
    return Promise.resolve(syncCap);
  }

  return new Promise((resolve) => {
    let buffer = "";
    let settled = false;
    const decoder = new TextDecoder();
    const cleanup = () => {
      clearTimeout(timer);
      input.removeListener("data", onData);
    };
    const settle = (capability: KittyGraphicsCapability) => {
      if (settled) return;
      settled = true;
      cleanup();
      activeCapability = capability;
      options.onCapability?.(capability);
      // A confirmed or changed answer redraws so images replace (or stop replacing) glyph fallbacks.
      if (
        capability.kittyGraphics !== syncCap.kittyGraphics ||
        (capability.probeStatus !== syncCap.probeStatus && capability.probeStatus !== "timeout")
      ) {
        options.redraw?.();
      }
      resolve(capability);
    };
    const onData = (chunk: string | Uint8Array) => {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      if (buffer.length > 4096) buffer = buffer.slice(-1024);
      const parsed = parseKittyGraphicsProbeReply(buffer);
      if (parsed === "supported") {
        settle({
          kittyGraphics: true,
          truecolor: true,
          unicodePlaceholders: true,
          probeStatus: "supported",
          reason: "APC query OK",
        });
      } else if (parsed === "unsupported") {
        settle({
          kittyGraphics: false,
          truecolor: syncCap.truecolor,
          unicodePlaceholders: false,
          probeStatus: "unsupported",
          reason: "APC query rejected",
        });
      }
    };
    const timer = setTimeout(() => {
      settle(
        syncCap.kittyGraphics
          ? syncCap
          : {
              kittyGraphics: false,
              truecolor: syncCap.truecolor,
              unicodePlaceholders: false,
              probeStatus: "timeout",
              reason: `APC query timeout (${timeoutMs}ms)`,
            },
      );
    }, timeoutMs);
    (timer as { unref?: () => void }).unref?.();

    input.on("data", onData);
    try {
      output.write(KITTY_GRAPHICS_QUERY_SEQUENCE);
    } catch {
      settle(syncCap);
    }
  });
}
