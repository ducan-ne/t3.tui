/**
 * The Add provider wizard's pure rules (tui/src/state/addProviderLogic.ts) against the web client's own
 * (apps/web/src/components/settings/AddProviderInstanceDialog.logic.ts) and the client-runtime instance-id
 * helpers the dialog calls, fed the same inputs. The dialog's own validation and payload code lives in a
 * .tsx component web cannot load here, so those are asserted by behaviour.
 */
import { describe, expect, test } from "bun:test";

import { T3Features } from "../../src/t3-bridge/index.ts";
import * as Tui from "../../src/state/addProviderLogic.ts";
import { importWebLogic } from "./webLogic.ts";

type WebLogic = Pick<
  typeof Tui,
  | "ADD_PROVIDER_WIZARD_STEPS"
  | "ACP_REGISTRY_WIZARD_STEPS"
  | "LOCAL_ACP_WIZARD_STEPS"
  | "updateProviderIdentityDraft"
  | "isConfiguredAcpRegistryAgent"
  | "resolveWizardNavigation"
  | "resolveAcpRegistryWizardNavigation"
>;
const web = await importWebLogic<WebLogic>("components/settings/AddProviderInstanceDialog.logic.ts");

describe("wizard steps and navigation match web", () => {
  test("the step lists", () => {
    expect([...Tui.ADD_PROVIDER_WIZARD_STEPS]).toEqual([...web.ADD_PROVIDER_WIZARD_STEPS]);
    expect([...Tui.ACP_REGISTRY_WIZARD_STEPS]).toEqual([...web.ACP_REGISTRY_WIZARD_STEPS]);
    expect([...Tui.LOCAL_ACP_WIZARD_STEPS]).toEqual([...web.LOCAL_ACP_WIZARD_STEPS]);
  });

  test("resolveWizardNavigation over every step, target and validation", () => {
    const errors = [null, "Instance ID is required."];
    let compared = 0;
    for (const stepCount of [2, 3]) {
      for (let current = 0; current < stepCount; current += 1) {
        for (let requested = -1; requested <= stepCount; requested += 1) {
          for (const instanceIdError of errors) {
            for (const identityStep of [undefined, 0, 1]) {
              for (const prerequisite of [undefined, { step: 0, error: null }, { step: 0, error: "Select an ACP." }]) {
                const validation = {
                  instanceIdError,
                  ...(identityStep === undefined ? {} : { identityStep }),
                  ...(prerequisite === undefined ? {} : { prerequisite }),
                };
                expect(Tui.resolveWizardNavigation(current, requested, stepCount, validation)).toEqual(
                  web.resolveWizardNavigation(current, requested, stepCount, validation),
                );
                compared += 1;
              }
            }
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(100);
  });

  test("web's regression: Identity does not advance to Config while the instance id is invalid", () => {
    const invalidId = { instanceIdError: "Instance ID is required." };
    expect(Tui.resolveWizardNavigation(1, 2, 3, invalidId)).toEqual({ kind: "blocked", step: 1, error: "Instance ID is required." });
  });

  test("resolveAcpRegistryWizardNavigation over every step and validation", () => {
    for (let current = 0; current < 3; current += 1) {
      for (let requested = -1; requested <= 3; requested += 1) {
        for (const instanceIdError of [null, "bad id"]) {
          for (const selectionError of [null, "Select an ACP or configure one manually."]) {
            const validation = { instanceIdError, selectionError };
            expect(Tui.resolveAcpRegistryWizardNavigation(current, requested, validation)).toEqual(
              web.resolveAcpRegistryWizardNavigation(current, requested, validation),
            );
          }
        }
      }
    }
  });

  test("updateProviderIdentityDraft", () => {
    const drafts = { codex: { label: "Work", accentColor: "#112233", instanceIdOverride: "codex_work" } };
    for (const [driver, update] of [
      ["codex", { label: "Home" }],
      ["codex", { instanceIdOverride: null }],
      ["acpRegistry", { label: "Pi", instanceIdOverride: "acpRegistry_pi" }],
      ["acpRegistry", {}],
    ] as const) {
      expect(Tui.updateProviderIdentityDraft(drafts, driver, update)).toEqual(web.updateProviderIdentityDraft(drafts, driver, update));
    }
  });

  test("isConfiguredAcpRegistryAgent", () => {
    const instances = {
      pi: { driver: "acpRegistry", config: { source: "registry", agentId: "pi-acp" } },
      defaulted: { driver: "acpRegistry", config: { agentId: "devin" } },
      local: { driver: "acpRegistry", config: { source: "local", agentId: "dsh", commandPath: "dsh" } },
      noConfig: { driver: "acpRegistry" },
      other: { driver: "codex", config: { agentId: "codex-acp" } },
    };
    for (const agentId of ["pi-acp", "devin", "dsh", "codex-acp", "nope"]) {
      expect(Tui.isConfiguredAcpRegistryAgent(instances, agentId)).toBe(web.isConfiguredAcpRegistryAgent(instances, agentId));
    }
    expect(Tui.isConfiguredAcpRegistryAgent(instances, "dsh")).toBe(false);
    expect(Tui.isConfiguredAcpRegistryAgent(instances, "devin")).toBe(true);
  });
});

describe("the instance id a label derives", () => {
  const { deriveAvailableInstanceId, deriveInstanceId } = T3Features.ProviderInstanceIds;
  // AddProviderInstanceDialog.tsx's expression, written out against the client-runtime helpers.
  const webInstanceId = (driver: string, driverLabel: string, label: string, existing: ReadonlySet<string>) =>
    deriveAvailableInstanceId(
      (candidate) => {
        const fallback = driver === "acpRegistry" ? `${driver}_custom` : driver;
        if (candidate === driverLabel) return fallback;
        return deriveInstanceId(driver, candidate) || fallback;
      },
      label,
      existing,
    );

  test("matches the client-runtime derivation for labels, collisions and the ACP fallback", () => {
    const existing = Tui.reservedInstanceIds({ codex_work: {}, codex_work_2: {}, acpRegistry_custom: {} });
    for (const [driver, driverLabel] of [
      ["codex", "Codex"],
      ["claudeAgent", "Claude"],
      ["opencode", "OpenCode"],
      ["acpRegistry", "ACP Registry"],
    ] as const) {
      for (const label of ["", "   ", "Codex", "Claude", "OpenCode", "ACP Registry", "Work", "Work!", "!!!", "My Work Account", "x".repeat(80)]) {
        expect(Tui.deriveWizardInstanceId({ driver, driverLabel, label, existingIds: existing })).toBe(
          webInstanceId(driver, driverLabel, label, existing),
        );
      }
    }
  });

  test("a label that is the driver's own reserves the next free id", () => {
    const existing = Tui.reservedInstanceIds({});
    expect(Tui.deriveWizardInstanceId({ driver: "codex", driverLabel: "Codex", label: "Codex", existingIds: existing })).toBe("codex_2");
    expect(Tui.deriveWizardInstanceId({ driver: "codex", driverLabel: "Codex", label: "Work", existingIds: existing })).toBe("codex_work");
    expect(
      Tui.deriveWizardInstanceId({ driver: "codex", driverLabel: "Codex", label: "Work", existingIds: Tui.reservedInstanceIds({ codex_work: {} }) }),
    ).toBe("codex_work_2");
    expect(Tui.deriveWizardInstanceId({ driver: "opencode", driverLabel: "OpenCode", label: "OpenCode", existingIds: existing })).toBe("opencode");
    expect(Tui.deriveWizardInstanceId({ driver: "acpRegistry", driverLabel: "ACP Registry", label: "ACP Registry", existingIds: existing })).toBe(
      "acpRegistry_custom",
    );
  });
});

describe("validateInstanceId (web's messages)", () => {
  const existing = new Set(["codex", "codex_work"]);
  test("each rule in web's order", () => {
    expect(Tui.validateInstanceId("", existing)).toBe("Instance ID is required.");
    expect(Tui.validateInstanceId("a".repeat(65), existing)).toBe("Instance ID must be 64 characters or fewer.");
    for (const bad of ["1abc", "-abc", "_abc", "has space", "dot.id", "slash/id", "émile"]) {
      expect(Tui.validateInstanceId(bad, existing)).toBe("Instance ID must start with a letter and use only letters, digits, '-', or '_'.");
    }
    expect(Tui.validateInstanceId("codex_work", existing)).toBe("An instance named 'codex_work' already exists.");
    expect(Tui.validateInstanceId("codex", existing)).toBe("An instance named 'codex' already exists.");
    for (const good of ["a", "codex_home", "Work-2", "a".repeat(64)]) expect(Tui.validateInstanceId(good, existing)).toBeNull();
  });
});
