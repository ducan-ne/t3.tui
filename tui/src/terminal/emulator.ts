import { createAnsiFallbackTerminalEmulator } from "./ansiFallback.ts";
import { createGhosttyVtTerminalEmulator } from "./ghosttyBackend.ts";
import type { CreateTerminalEmulatorOptions, TerminalEmulator } from "./types.ts";

/** Creates a terminal emulator, preferring libghostty-vt and cleanly falling back to the TS implementation. */
export function createTerminalEmulator(options: CreateTerminalEmulatorOptions): TerminalEmulator {
  if (options.preferNative !== false) {
    const native = createGhosttyVtTerminalEmulator({
      ...options,
      ...(options.nativeLibraryPath !== undefined ? { libraryPath: options.nativeLibraryPath } : {}),
    });
    if (native) return native;
  }
  return createAnsiFallbackTerminalEmulator(options);
}
