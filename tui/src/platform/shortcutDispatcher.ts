/**
 * The shortcut dispatcher: web's `shortcuts/dispatcher.ts` for one terminal.
 *
 * Commands live in scopes. A scope has handlers for some commands, and options that decide whether it
 * hears a key (`when`), what its when-clauses may read (`context`), which keymap it resolves against
 * (`keybindings`), and keys that are not commands (`onKeyDown`). Scopes sit in three lists, and in each
 * the newest scope wins:
 *
 * - capture: runs before the focused widget sees the key, for chords a widget would swallow (a
 *   terminal encodes Ctrl+Shift+T itself);
 * - global: runs for the keys no focused widget and no dialog took;
 * - observers: hear every key that reached the dispatcher, with whether a scope consumed it.
 *
 * A handler that returns `false` lets the next scope try. A scope whose guard fails, or that has no
 * handler for the key's command, is skipped. A binding no scope handles never reads the context.
 *
 * Scope lifetime. Web registers a scope while a component is mounted. The terminal has no mount,
 * only draws, so a surface registers its scopes *as its frame draws* (`registerDrawn`, like a
 * focusable) and the dispatcher uses the scopes of the last drawn frame: a surface that stops drawing
 * loses its scopes at the next frame. Within a frame, draw order decides which scope is newer, later
 * being newer, so a dialog drawn over the page beats it. App-wide scopes (`registerCommands`) are
 * registered once at bootstrap and are older than every drawn scope.
 *
 * Three web behaviors have a terminal form. `confirmation` is `blockConfirmationShortcut`: in a
 * confirmation a command chord is consumed without running, while plain Enter and Space are left for
 * the focused button. A keybinding recorder (`recording`) takes every key, so no scope runs. IME
 * composition has no counterpart: a terminal sends committed text, never composition keydowns.
 */
import type { Key } from "tui";
import {
  defaultShortcutPlatform,
  resolveShortcutCommand,
  type ShortcutKeyboardLayoutMap,
  type ShortcutMatchContext,
} from "../composer/keybindings.ts";
import type { ResolvedKeybindingsConfig } from "../t3-bridge/index.ts";

/** Return `false` to let the next scope handle the key. */
export type CommandHandler = (key: Key) => boolean | void;

export type CommandHandlers = Readonly<Record<string, CommandHandler | undefined>>;

/** The handler for a command, for scopes whose commands are not a fixed list (project scripts, jumps). */
export type CommandLookup = (command: string) => CommandHandler | undefined;

export interface CommandScopeOptions {
  /** Read at key time; a scope whose guard fails is skipped. */
  readonly when?: (key: Key) => boolean;
  /** When-clause context the dispatcher cannot know, read at key time. */
  readonly context?: () => Partial<ShortcutMatchContext>;
  readonly keybindings?: () => ResolvedKeybindingsConfig;
  /** For keys that are not keybinding commands (Escape); runs before command lookup. */
  readonly onKeyDown?: CommandHandler;
  /** Run before the focused widget sees the key. */
  readonly capture?: boolean;
  /**
   * Hear every key after the scopes ran, with whether one of them consumed it. Observers never
   * consume.
   */
  readonly observe?: (key: Key, consumed: boolean) => void;
}

export interface ShortcutEnvironment {
  /** The keymap scopes resolve against unless they bring their own. */
  readonly keybindings: () => ResolvedKeybindingsConfig;
  /** What the app is showing and which surface has focus: the when-clause context every scope shares. */
  readonly context: () => Partial<ShortcutMatchContext>;
  readonly platform?: string;
  readonly keyboardLayoutMap?: ShortcutKeyboardLayoutMap;
  readonly treatCtrlAsModOnMac?: boolean;
  /** Whether a shortcut recorder holds the keyboard: no scope may take a key then. */
  readonly recording?: () => boolean;
}

export interface DispatchOptions {
  /** The key was pressed inside a confirmation (web's `alertdialog`). */
  readonly confirmation?: boolean;
}

/** What identifies a drawn frame: the scopes of one draw die when the next draw starts. */
export interface DrawnFrame {
  readonly generation: number;
}

type Phase = "capture" | "global" | "observers";

interface CommandScope {
  readonly commands: CommandLookup;
  readonly options: CommandScopeOptions;
}

interface DrawnScopes extends Record<Phase, CommandScope[]> {
  readonly frame: DrawnFrame;
  readonly generation: number;
}

const NOT_RUN = 0;
const RAN = 1;
/** A confirmation kept a command from running, and the key is the focused button's. */
const LEFT_TO_BUTTON = 2;
type ScopeResult = typeof NOT_RUN | typeof RAN | typeof LEFT_TO_BUTTON;

const NO_KEYBINDINGS: ResolvedKeybindingsConfig = [];
const NO_ENVIRONMENT: ShortcutEnvironment = { keybindings: () => NO_KEYBINDINGS, context: () => ({}) };

function asLookup(commands: CommandHandlers | CommandLookup): CommandLookup {
  return typeof commands === "function" ? commands : (command) => commands[command];
}

function phaseOf(options: CommandScopeOptions): Phase {
  return options.observe ? "observers" : options.capture ? "capture" : "global";
}

function hearsKey(key: Key): boolean {
  return key.event !== "release" && key.mouse === undefined;
}

/** Plain Enter or Space: the keys that press the focused button of a confirmation. */
function pressesButton(key: Key): boolean {
  return !key.ctrl && !key.alt && !key.shift && (key.name === "enter" || (key.name === "char" && key.text === " "));
}

export function createShortcutDispatcher() {
  let environment = NO_ENVIRONMENT;
  const appWide: Record<Phase, CommandScope[]> = { capture: [], global: [], observers: [] };
  let drawn: DrawnScopes | null = null;

  function scopesOf(phase: Phase, frame: DrawnFrame | undefined): readonly CommandScope[] {
    const live = drawn !== null && frame !== undefined && drawn.frame === frame && drawn.generation === frame.generation ? drawn : null;
    return live === null ? appWide[phase] : [...appWide[phase], ...live[phase]];
  }

  function handlerFor(scope: CommandScope, key: Key): CommandHandler | undefined {
    const { commands, options } = scope;
    const command = resolveShortcutCommand(key, options.keybindings?.() ?? environment.keybindings(), {
      platform: environment.platform ?? defaultShortcutPlatform(),
      ...(environment.keyboardLayoutMap === undefined ? {} : { keyboardLayoutMap: environment.keyboardLayoutMap }),
      ...(environment.treatCtrlAsModOnMac === undefined ? {} : { treatCtrlAsModOnMac: environment.treatCtrlAsModOnMac }),
      matchCommand: (candidate) => commands(candidate) !== undefined,
      readContext: () => ({ ...environment.context(), ...options.context?.() }),
    });
    return command === null ? undefined : commands(command);
  }

  function runScope(scope: CommandScope, key: Key, dispatch: DispatchOptions): ScopeResult {
    const { options } = scope;
    if (options.when && !options.when(key)) return NOT_RUN;
    if (options.onKeyDown && options.onKeyDown(key) !== false) return RAN;
    const handler = handlerFor(scope, key);
    if (handler === undefined) return NOT_RUN;
    if (dispatch.confirmation) return pressesButton(key) ? LEFT_TO_BUTTON : RAN;
    return handler(key) !== false ? RAN : NOT_RUN;
  }

  function runScopes(
    phase: Phase,
    key: Key,
    frame: DrawnFrame | undefined,
    dispatch: DispatchOptions,
  ): ScopeResult {
    const scopes = scopesOf(phase, frame);
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      const scope = scopes[index];
      const result = scope === undefined ? NOT_RUN : runScope(scope, key, dispatch);
      if (result !== NOT_RUN) return result;
    }
    return NOT_RUN;
  }

  const takes = (key: Key) => hearsKey(key) && environment.recording?.() !== true;

  return {
    /** Replaces the environment and drops the app-wide scopes of the bootstrap before; drawn scopes belong to their frame. */
    configure(next: ShortcutEnvironment): void {
      environment = next;
      appWide.capture.length = 0;
      appWide.global.length = 0;
      appWide.observers.length = 0;
    },

    /** App-wide commands, registered once at bootstrap. Returns what removes the scope. */
    registerCommands(commands: CommandHandlers | CommandLookup, options: CommandScopeOptions = {}): () => void {
      const scope: CommandScope = { commands: asLookup(commands), options };
      const list = appWide[phaseOf(options)];
      list.push(scope);
      return () => {
        const index = list.lastIndexOf(scope);
        if (index !== -1) list.splice(index, 1);
      };
    },

    /**
     * Commands of a surface, live for the frame being drawn and until the next draw starts. A surface
     * calls it every time it draws.
     */
    registerDrawn(frame: DrawnFrame, commands: CommandHandlers | CommandLookup, options: CommandScopeOptions = {}): void {
      if (drawn === null || drawn.frame !== frame || drawn.generation !== frame.generation) {
        drawn = { frame, generation: frame.generation, capture: [], global: [], observers: [] };
      }
      drawn[phaseOf(options)].push({ commands: asLookup(commands), options });
    },

    /**
     * The capture phase: before a focused widget (or dialog) handles `key`. True when a scope took it and
     * the key must go no further.
     */
    capture(key: Key, frame?: DrawnFrame, dispatch: DispatchOptions = {}): boolean {
      if (!takes(key)) return false;
      return runScopes("capture", key, frame, dispatch) === RAN;
    },

    /**
     * The global phase, then the observers. True when a scope took `key`; a key a confirmation left to its
     * focused button is consumed by the scopes but not by the dispatcher.
     */
    dispatch(key: Key, frame?: DrawnFrame, dispatch: DispatchOptions = {}): boolean {
      if (!takes(key)) return false;
      const result = runScopes("global", key, frame, dispatch);
      for (const scope of scopesOf("observers", frame).slice()) scope.options.observe?.(key, result !== NOT_RUN);
      return result === RAN;
    },

    /**
     * Whether a global command is bound to `key` right now, for a widget that would otherwise consume
     * the key: capture scopes have already run and declined by the time a widget sees it.
     */
    hasCommandForKey(key: Key, frame?: DrawnFrame): boolean {
      if (!takes(key)) return false;
      return scopesOf("global", frame).some(
        (scope) => (!scope.options.when || scope.options.when(key)) && handlerFor(scope, key) !== undefined,
      );
    },
  };
}

export type ShortcutDispatcher = ReturnType<typeof createShortcutDispatcher>;

/** The app's dispatcher. `createKeybindingAwareGlobalHandler` configures it; surfaces register on it as they draw. */
export const shortcuts: ShortcutDispatcher = createShortcutDispatcher();
