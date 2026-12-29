import { describe, expect, test } from "bun:test";
import { ProviderInstanceId, T3State } from "../../../src/t3-bridge/index.ts";
import {
  buildComposerSubmissionPayload,
  deriveEffectiveComposerModelSelection,
  createComposerSurface,
  resolveComposerSubmission,
} from "../../../src/state/composerProjection.ts";
import { composerRequiresModifier } from "../../../src/composer/logic.ts";
import { cycleComposerEffort } from "../../../src/composer/controlsBar.ts";
import { createBaseState } from "../../ui/testUtils.ts";

/**
 * @ported-from t3/apps/web/src/components/chat/composerSend.logic.test.ts
 * @ported-from t3/apps/web/src/components/chat/composerSubmission.test.ts
 * @ported-from t3/apps/web/src/components/chat/composerProviderState.test.tsx
 * @ported-from t3/apps/web/src/components/chat/ComposerModelEffort.browser.test.tsx
 * @ported-from t3/apps/web/src/modelSelection.test.ts
 */

const key = (modifier: Partial<{ ctrl: boolean; shift: boolean; alt: boolean }> = {}) => ({
  ctrl: modifier.ctrl ?? false,
  shift: modifier.shift ?? false,
  alt: modifier.alt ?? false,
});

const compaction = {
  compactCommandIsActive: true,
  compactionRunning: false,
  steersDuringCompaction: false,
};

describe("web composer send shortcut and dispatch resolution", () => {
  test("matches the upstream enter/mod-enter/mod-enter-multiline keystroke matrix", () => {
    const cases = [
      ["enter", "one", {}, "submit", "auto"],
      ["enter", "one", { shift: true }, "newline", null],
      ["enter", "one", { ctrl: true }, "submit", "auto"],
      ["enter", "one", { alt: true }, "newline", null],
      ["mod-enter", "one", {}, "newline", null],
      ["mod-enter", "one", { ctrl: true }, "submit", "auto"],
      ["mod-enter-multiline", "one", {}, "submit", "auto"],
      ["mod-enter-multiline", "one\ntwo", {}, "newline", null],
      ["mod-enter-multiline", "one\ntwo", { ctrl: true }, "submit", "auto"],
    ] as const;
    for (const [sendShortcut, prompt, modifiers, action, dispatchMode] of cases) {
      const resolved = resolveComposerSubmission({ fork: false, prompt, sendShortcut, key: key(modifiers) });
      expect(resolved.action).toBe(action);
      expect(resolved.dispatchMode).toBe(dispatchMode);
      expect(resolved.requiresModifier).toBe(composerRequiresModifier(sendShortcut, prompt));
    }
  });

  test("busy threads steer or queue according to followUpBehavior, while new work remains automatic", () => {
    for (const activeTurnDefault of ["steer", "queue"] as const) {
      const resolved = resolveComposerSubmission({ fork: false, prompt: "follow up", running: true, activeTurnDefault });
      expect(resolved.action).toBe("submit");
      expect(resolved.dispatchMode).toBe(activeTurnDefault);
      expect(resolved.submissionIntent).toBe("foreground");
      expect(resolved.dispatchMode).toBe(
        T3State.ComposerDispatchState.resolveComposerDispatchMode({ running: true, alternateModifier: false, activeTurnDefault }),
      );
    }
    expect(resolveComposerSubmission({ fork: false, prompt: "new", running: false, activeTurnDefault: "queue" }).dispatchMode).toBe("auto");
  });

  test("the alternate modifier inverts steer and queue but does not alter newline keys", () => {
    expect(
      resolveComposerSubmission({ fork: false, prompt: "x", running: true, alternateModifier: true, activeTurnDefault: "steer" }).dispatchMode,
    ).toBe("queue");
    expect(
      resolveComposerSubmission({ fork: false, prompt: "x", running: true, alternateModifier: true, activeTurnDefault: "queue" }).dispatchMode,
    ).toBe("steer");
    const newline = resolveComposerSubmission({
      fork: false,
      prompt: "x",
      running: true,
      alternateModifier: true,
      activeTurnDefault: "queue",
      key: key({ shift: true }),
    });
    expect(newline.action).toBe("newline");
    expect(newline.dispatchMode).toBeNull();
    expect(newline.submissionIntent).toBeNull();
  });

  test("providers that cannot steer still queue running-thread submissions", () => {
    const resolved = resolveComposerSubmission({
      fork: false,
      prompt: "x",
      running: true,
      activeTurnDefault: "steer",
      canSteer: false,
    });
    expect(resolved.dispatchMode).toBe("queue");
    expect(resolved.dispatchMode).toBe(
      T3State.ComposerDispatchState.resolveComposerDispatchMode({
        running: true,
        alternateModifier: false,
        activeTurnDefault: "steer",
        canSteer: false,
      }),
    );
  });

  test("compaction blocks steering and forces queue through the upstream predicate", () => {
    const resolved = resolveComposerSubmission({
      fork: false,
      prompt: "x",
      running: true,
      activeTurnDefault: "steer",
      compaction,
    });
    expect(resolved.blockedByCompaction).toBe(true);
    expect(resolved.dispatchMode).toBe("queue");
    expect(
      T3State.ComposerDispatchState.compactionBlocksSteering({
        ...compaction,
        run: undefined,
        messages: [],
      }),
    ).toBe(resolved.blockedByCompaction);
  });

});

describe("web composer submission payload", () => {
  test("carries the resolved dispatch mode and alternate submission intent only for submits", () => {
    const submit = resolveComposerSubmission({
      fork: false,
      prompt: "x",
      running: true,
      alternateModifier: true,
      activeTurnDefault: "queue",
    });
    const payload = buildComposerSubmissionPayload({ text: "x", resolution: submit });
    expect(payload.text).toBe("x");
    expect(payload.dispatchMode).toBe("steer");
    expect(submit.submissionIntent).toBe("alternate");

    const newline = resolveComposerSubmission({ fork: false, prompt: "x", key: key({ shift: true }) });
    const newlinePayload = buildComposerSubmissionPayload({ text: "x", resolution: newline });
    expect(newlinePayload.dispatchMode).toBeNull();
    expect(newline.submissionIntent).toBeNull();
  });

  test("uses the explicit resolution and leaves dispatch unset without one", () => {
    const queued = resolveComposerSubmission({ fork: false, prompt: "x", running: true, activeTurnDefault: "queue" });
    const payload = buildComposerSubmissionPayload({ text: "x", resolution: queued });
    expect(payload.dispatchMode).toBe("queue");
    expect(buildComposerSubmissionPayload({ text: "x" }).dispatchMode).toBeNull();
  });
});

describe("web composer provider/model/effort state", () => {
  test("thread model selection wins over manual draft controls and normalizes provider aliases", () => {
    const serverConfig = {
      settings: {},
      providers: [{
        instanceId: "codex",
        driver: "codex",
        enabled: true,
        installed: true,
        status: "ready",
        models: [{ slug: "claude-sonnet-4", name: "Sonnet", isLegacy: false, capabilities: null, aliases: ["sonnet"] }],
        skills: [],
        slashCommands: [],
        workspaceSnapshots: [],
      }],
    } as unknown as NonNullable<Parameters<typeof deriveEffectiveComposerModelSelection>[0]["serverConfig"]>;
    const selection = deriveEffectiveComposerModelSelection({
      activeThreadId: "thread-1",
      rawThreadShells: [{
        id: "thread-1",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "5.3",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      }],
      serverConfig,
      composerControls: { provider: "codex", model: "gpt-5", effort: "low" },
    });
    expect(selection.provider).toBe("codex");
    expect(selection.model).toBe("gpt-5.3-codex");
    expect(selection.effort).toBe("high");
    expect(selection.source).toBe("thread");
  });

  test("manual controls are the fallback when no thread or server default selection exists", () => {
    const selection = deriveEffectiveComposerModelSelection({
      composerControls: { provider: "codex", model: "gpt-5", effort: "low" },
    });
    expect(selection).toMatchObject({ provider: "codex", model: "gpt-5", effort: "low", source: "draft" });
  });

  test("effort cycles in desktop order and wraps", () => {
    expect(cycleComposerEffort("low")).toBe("medium");
    expect(cycleComposerEffort("medium")).toBe("high");
    expect(cycleComposerEffort("high")).toBe("max");
    expect(cycleComposerEffort("max")).toBe("low");
  });

  test("the composer surface resolves client followUpBehavior into the submission payload", () => {
    const state = {
      ...createBaseState(),
      composerDraft: "follow up",
      composerRunning: true,
      composerCanSteer: true,
      clientSettings: { ...createBaseState().clientSettings, followUpBehavior: "queue" as const },
    };
    const surface = createComposerSurface({ state, actions: {} });
    expect(surface.projection().submission.dispatchMode).toBe("queue");
    expect(surface.buildSubmissionPayload().dispatchMode).toBe("queue");
  });

});
