/**
 * The provider config form logic (tui/src/state/providerSettingsFields.ts), against what web's
 * ProviderSettingsForm.test.ts specifies and the field lists web's form derives for the shipped drivers.
 * The web module is a .tsx component and cannot be imported, so its rules are asserted by behaviour here.
 */
import { describe, expect, test } from "bun:test";
import * as Schema from "effect/Schema";

import {
  makeProviderSettingsSchema,
  ProviderDriverKind,
  SettingsSecretValue,
  T3Features,
  TrimmedString,
  type ManagedPolicySummary,
} from "../../src/t3-bridge/index.ts";
import {
  addCommandArgument,
  clearSecretField,
  commitTextField,
  configuredCommandArgs,
  deriveProviderSettingsFields,
  editCommandArgument,
  isLocalAcpConfig,
  managedInstanceLocks,
  newEnvironmentDraftRow,
  nextConfigForSelect,
  nextProviderConfigWithFieldValue,
  publishEnvironmentRows,
  readProviderConfigBoolean,
  readProviderConfigString,
  readSecretState,
  readSelectValue,
  removeCommandArgument,
  withCommandArguments,
} from "../../src/state/providerSettingsFields.ts";

const { providerClients } = T3Features.ProviderClients;
const definition = (driver: string) => providerClients.get(ProviderDriverKind.make(driver))!;
const field = (driver: string, key: string, config?: unknown) =>
  deriveProviderSettingsFields(definition(driver), config).find((candidate) => candidate.key === key)!;

describe("deriveProviderSettingsFields (web ProviderSettingsForm.test.ts)", () => {
  test("keeps every masked field as a stored secret and offers a reference only where typed so", () => {
    const settingsSchema = makeProviderSettingsSchema({
      token: TrimmedString.pipe(Schema.annotateKey({ providerSettingsForm: { control: "password" } })),
      apiKey: SettingsSecretValue,
    });
    expect(
      deriveProviderSettingsFields({ settingsSchema }).map(({ key, secret, acceptsSecretReference }) => ({
        key,
        secret,
        acceptsSecretReference,
      })),
    ).toEqual([
      { key: "token", secret: true, acceptsSecretReference: undefined },
      { key: "apiKey", secret: true, acceptsSecretReference: true },
    ]);
  });

  test("preserves unknown config keys while omitting empty configurable fields", () => {
    const serverUrl = field("opencode", "serverUrl");
    expect(nextProviderConfigWithFieldValue({ forkOwned: 1, serverUrl: "http://127.0.0.1:4096" }, serverUrl, "")).toEqual({
      forkOwned: 1,
    });
  });

  test("does not store a text value its field's schema rejects", () => {
    const autoCompactWindow = field("claudeAgent", "autoCompactWindow");
    for (const invalid of ["300k", "50000"]) {
      expect(nextProviderConfigWithFieldValue({ launchArgs: "--x" }, autoCompactWindow, invalid)).toEqual({ launchArgs: "--x" });
    }
    expect(nextProviderConfigWithFieldValue({ launchArgs: "--x" }, autoCompactWindow, "300000")).toEqual({
      launchArgs: "--x",
      autoCompactWindow: "300000",
    });
  });
});

describe("field descriptors of the shipped drivers", () => {
  const summary = (driver: string) =>
    deriveProviderSettingsFields(definition(driver)).map((entry) => [entry.key, entry.control, entry.label, entry.clearWhenEmpty]);

  test("codex lists its four text fields in schema order", () => {
    expect(summary("codex")).toEqual([
      ["binaryPath", "text", "Binary path", "omit"],
      ["homePath", "text", "CODEX_HOME path", "omit"],
      ["shadowHomePath", "text", "Shadow home path", "omit"],
      ["launchArgs", "text", "Launch arguments", "omit"],
    ]);
    expect(field("codex", "binaryPath").description).toBe("Path to the Codex binary used by this instance.");
    expect(field("codex", "binaryPath").placeholder).toBe("codex");
  });

  test("a select carries its options, a secret is masked and may name a reference", () => {
    expect(field("claudeAgent", "idleCompaction").options?.map((option) => option.value)).toEqual([
      "default",
      "onReturn",
      "beforeCacheExpires",
      "off",
    ]);
    expect(field("opencode", "serverPassword")).toMatchObject({ control: "password", secret: true, acceptsSecretReference: true });
    expect(field("antigravity", "binaryPath").clearWhenEmpty).toBe("persist");
  });

  test("a driver with no schema fields has no config form", () => {
    expect(deriveProviderSettingsFields(definition("cursor"))).toEqual([]);
  });

  test("a local ACP instance shows only its source and executable, relabelled", () => {
    const local = deriveProviderSettingsFields(definition("acpRegistry"), { source: "local" });
    expect(local.map((entry) => entry.key)).toEqual(["source", "commandPath"]);
    expect(local[1]).toMatchObject({ label: "Executable", description: "Executable name or path on this environment.", placeholder: "e.g. dsh" });
    expect(deriveProviderSettingsFields(definition("acpRegistry"), {}).map((entry) => entry.key)).toEqual([
      "source",
      "agentId",
      "commandPath",
      "authMethodId",
    ]);
    expect(isLocalAcpConfig(definition("acpRegistry"), { source: "local" })).toBe(true);
    expect(isLocalAcpConfig(definition("acpRegistry"), { source: "registry" })).toBe(false);
    expect(isLocalAcpConfig(definition("codex"), { source: "local" })).toBe(false);
  });

  test("a visibleWhen field stays hidden while empty and its controller is off, but shows once configured", () => {
    const schema = makeProviderSettingsSchema({
      mode: TrimmedString.pipe(
        Schema.annotateKey({
          providerSettingsForm: { control: "select", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
        }),
      ),
      extra: TrimmedString.pipe(
        Schema.annotateKey({ providerSettingsForm: { control: "text", visibleWhen: { field: "mode", values: ["b"] } } }),
      ),
    });
    const keys = (value?: unknown) => deriveProviderSettingsFields({ settingsSchema: schema }, value).map((entry) => entry.key);
    expect(keys()).toEqual(["mode", "extra"]);
    expect(keys({})).toEqual(["mode"]);
    expect(keys({ mode: "b" })).toEqual(["mode", "extra"]);
    expect(keys({ extra: "left over" })).toEqual(["mode", "extra"]);
  });
});

describe("how each control reads and writes the config", () => {
  test("text: a value is stored untrimmed, a blank clears an omit field, a persist field keeps the blank", () => {
    const binaryPath = field("codex", "binaryPath");
    expect(nextProviderConfigWithFieldValue(undefined, binaryPath, " /bin/codex ")).toEqual({ binaryPath: " /bin/codex " });
    expect(nextProviderConfigWithFieldValue({ binaryPath: "x" }, binaryPath, "  ")).toBeUndefined();
    expect(nextProviderConfigWithFieldValue({ binaryPath: "x", other: 1 }, binaryPath, "")).toEqual({ other: 1 });
    expect(nextProviderConfigWithFieldValue({ binaryPath: "x" }, field("antigravity", "binaryPath"), "")).toEqual({ binaryPath: "" });
  });

  test("commitTextField reports a value the schema rejects and never a clear", () => {
    const autoCompactWindow = field("claudeAgent", "autoCompactWindow");
    expect(commitTextField({}, autoCompactWindow, "300k")).toEqual({ rejected: true });
    expect(commitTextField({ autoCompactWindow: "300000" }, autoCompactWindow, "")).toEqual({ rejected: false, config: undefined });
    expect(commitTextField({}, autoCompactWindow, "300000")).toEqual({ rejected: false, config: { autoCompactWindow: "300000" } });
  });

  test("select: an unset select reads as its first option, choosing that option clears the key", () => {
    const idleCompaction = field("claudeAgent", "idleCompaction");
    expect(readSelectValue({}, "idleCompaction", idleCompaction.options)).toBe("default");
    expect(readSelectValue({ idleCompaction: "off" }, "idleCompaction", idleCompaction.options)).toBe("off");
    expect(nextConfigForSelect({ launchArgs: "x" }, idleCompaction, "off")).toEqual({ launchArgs: "x", idleCompaction: "off" });
    expect(nextConfigForSelect({ idleCompaction: "off" }, idleCompaction, "default")).toBeUndefined();
    expect(nextConfigForSelect({ idleCompaction: "off", a: 1 }, idleCompaction, "default")).toEqual({ a: 1 });
  });

  test("switch: a value equal to the empty one is omitted, otherwise stored", () => {
    const toggle = { key: "flag", control: "switch", label: "Flag", clearWhenEmpty: "omit", defaultBooleanValue: undefined } as const;
    expect(nextProviderConfigWithFieldValue({}, toggle, true)).toEqual({ flag: true });
    expect(nextProviderConfigWithFieldValue({ flag: true }, toggle, false)).toBeUndefined();
    const onByDefault = { ...toggle, defaultBooleanValue: true };
    expect(nextProviderConfigWithFieldValue({}, onByDefault, false)).toEqual({ flag: false });
    expect(nextProviderConfigWithFieldValue({ flag: false }, onByDefault, true)).toBeUndefined();
    const persisted = { ...toggle, clearWhenEmpty: "persist" } as const;
    expect(nextProviderConfigWithFieldValue({ flag: true }, persisted, false)).toEqual({ flag: false });
    expect(readProviderConfigBoolean({ flag: true }, "flag")).toBe(true);
    expect(readProviderConfigBoolean({}, "flag", true)).toBe(true);
    expect(readProviderConfigBoolean({ flag: "yes" }, "flag")).toBe(false);
  });

  test("secret: a typed value or a reference is stored, Clear writes an empty string which drops the key", () => {
    const password = field("opencode", "serverPassword");
    expect(nextProviderConfigWithFieldValue({}, password, "hunter2")).toEqual({ serverPassword: "hunter2" });
    const reference = { provider: "env", reference: "OPENCODE_PASSWORD" } as never;
    expect(nextProviderConfigWithFieldValue({ binaryPath: "x" }, password, reference)).toEqual({
      binaryPath: "x",
      serverPassword: reference,
    });
    expect(readSecretState({ serverPassword: reference }, password)).toEqual({ reference, configured: true });
    expect(readSecretState({ serverPassword: "••••" }, password)).toEqual({ reference: undefined, configured: true });
    expect(readSecretState({}, password)).toEqual({ reference: undefined, configured: false });
    expect(clearSecretField({ serverPassword: "x", binaryPath: "b" }, password)).toEqual({ binaryPath: "b" });
    expect(clearSecretField({ serverPassword: "x" }, password)).toBeUndefined();
  });

  test("readProviderConfigString only reads strings", () => {
    expect(readProviderConfigString({ a: "x", b: 1 }, "a")).toBe("x");
    expect(readProviderConfigString({ b: 1 }, "b")).toBe("");
    expect(readProviderConfigString(null, "a")).toBe("");
  });
});

describe("command arguments", () => {
  test("every row change writes the whole list and keeps the other keys", () => {
    const base = { source: "local", commandPath: "dsh" };
    const added = addCommandArgument(base);
    expect(added).toEqual({ source: "local", commandPath: "dsh", commandArgs: [""] });
    const edited = editCommandArgument(addCommandArgument(editCommandArgument(added, 0, "--a")), 1, "--b");
    expect(edited.commandArgs).toEqual(["--a", "--b"]);
    expect(removeCommandArgument(edited, 0)).toEqual({ source: "local", commandPath: "dsh", commandArgs: ["--b"] });
    expect(removeCommandArgument(removeCommandArgument(edited, 0), 0)).toEqual({ source: "local", commandPath: "dsh", commandArgs: [] });
  });

  test("only strings count as configured arguments", () => {
    expect(configuredCommandArgs({ commandArgs: ["a", 1, "b"] })).toEqual(["a", "b"]);
    expect(configuredCommandArgs({ commandArgs: "a" })).toEqual([]);
    expect(configuredCommandArgs(undefined)).toEqual([]);
    expect(withCommandArguments(undefined, ["x"])).toEqual({ commandArgs: ["x"] });
  });
});

describe("managedInstanceLocks (web state/managedPolicy.ts)", () => {
  const policy = (paths: readonly string[]) =>
    ({ organization: "Acme", limits: { providers: { lockedInstanceFields: { codex: paths } } } }) as unknown as ManagedPolicySummary;
  const codex = ProviderDriverKind.make("codex");

  test("splits the locked paths into config keys and environment names", () => {
    const locks = managedInstanceLocks(policy(["config.setupMode", "config.binaryPath", "environment.API_KEY"]), codex)!;
    expect([...locks.configKeys]).toEqual(["setupMode", "binaryPath"]);
    expect([...locks.environmentNames]).toEqual(["API_KEY"]);
    expect(locks.wholeEnvironment).toBe(false);
    expect(locks.reason).toBe("Managed by Acme.");
    expect(managedInstanceLocks(policy(["environment"]), codex)!.wholeEnvironment).toBe(true);
  });

  test("nothing is locked without a policy, a driver entry or paths", () => {
    expect(managedInstanceLocks(undefined, codex)).toBeUndefined();
    expect(managedInstanceLocks(policy([]), codex)).toBeUndefined();
    expect(managedInstanceLocks(policy(["config.x"]), ProviderDriverKind.make("claudeAgent"))).toBeUndefined();
  });
});

describe("publishEnvironmentRows (web ProviderEnvironmentSection)", () => {
  test("a blank new row is skipped, a named row is published trimmed", () => {
    expect(publishEnvironmentRows([newEnvironmentDraftRow(), { name: " API_KEY ", value: "x", sensitive: true }])).toEqual([
      { name: "API_KEY", value: "x", sensitive: true },
    ]);
  });

  test("a bad name holds back every edit until it is fixed", () => {
    expect(publishEnvironmentRows([{ name: "1BAD", value: "x", sensitive: true }])).toBeNull();
    expect(publishEnvironmentRows([{ name: "OK", value: "x", sensitive: false }, { name: "", value: "v", sensitive: true }])).toBeNull();
    expect(publishEnvironmentRows([{ name: "", value: "", sensitive: false }])).toBeNull();
    expect(publishEnvironmentRows([])).toEqual([]);
  });
});
