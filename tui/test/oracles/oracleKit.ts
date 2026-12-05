export type OracleRng = () => number;

export function createRng(seed: number): OracleRng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function arbInt(rng: OracleRng, min: number, max: number): number {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
    throw new Error(`invalid integer range: ${min}..${max}`);
  }
  return min + Math.floor(rng() * (max - min + 1));
}

export function arbBool(rng: OracleRng): boolean {
  return rng() < 0.5;
}

export function arbPick<T>(rng: OracleRng, items: readonly T[]): T {
  if (items.length === 0) throw new Error("cannot pick from an empty array");
  return items[arbInt(rng, 0, items.length - 1)] as T;
}

export function arbSubarray<T>(rng: OracleRng, items: readonly T[]): T[] {
  return items.filter(() => arbBool(rng));
}

export interface OracleTerminalSize {
  readonly columns: number;
  readonly rows: number;
  readonly band: "narrow" | "standard" | "wide";
}

export function arbTerminalSize(rng: OracleRng): OracleTerminalSize {
  const band = arbPick(rng, ["narrow", "standard", "wide"] as const);
  const columns =
    band === "narrow"
      ? arbInt(rng, 40, 79)
      : band === "standard"
        ? arbInt(rng, 80, 139)
        : arbInt(rng, 140, 220);
  return { columns, rows: arbInt(rng, 14, 55), band };
}

const vietnameseNfc = [
  "Đại chiến 3 phe trong hẻm núi",
  "Korsak phá tan đội dự bị",
] as const;

export function arbMultilingualText(rng: OracleRng): string {
  const longUrl = `https://example.com/${"very-long-path-segment/".repeat(7)}?query=${"x".repeat(80)}`;
  const segments = [
    "plain ASCII shell transcript",
    ...vietnameseNfc,
    ...vietnameseNfc.map((value) => value.normalize("NFD")),
    "日本語テスト: ターミナル描画",
    "emoji 🔥🚀👩‍💻 resize",
    "box ┌─┐│░▒▓│└─┘ rules",
    longUrl,
    "mixed Đại chiến 日本語 🔥 ┌─┐ ascii",
  ] as const;
  const count = arbInt(rng, 1, 5);
  const chosen: string[] = [];
  for (let index = 0; index < count; index += 1) {
    chosen.push(arbPick(rng, segments));
  }
  return chosen.join(rng() < 0.35 ? "\n" : " · ");
}

export interface OracleRunOptions {
  readonly seeds: number | readonly number[];
  readonly steps: number;
  readonly seedBase?: number;
}

export interface OracleStepContext {
  readonly rng: OracleRng;
  readonly seed: number;
  readonly trial: number;
  readonly steps: number;
  readonly actionHistory: readonly string[];
  readonly stepsTaken: number;
  readonly currentStepIndex: number;
  trace(action: string): void;
  step<T>(action: string, run: () => T | Promise<T>): Promise<T>;
}

export interface OracleRunSummary {
  readonly name: string;
  readonly trials: number;
  readonly seeds: readonly number[];
  readonly steps: number;
}

class OracleContext implements OracleStepContext {
  readonly rng: OracleRng;
  readonly seed: number;
  readonly trial: number;
  readonly steps: number;
  readonly actionHistory: string[] = [];
  stepsTaken = 0;
  currentStepIndex = -1;

  constructor(seed: number, trial: number, steps: number) {
    this.seed = seed >>> 0;
    this.trial = trial;
    this.steps = steps;
    this.rng = createRng(seed);
  }

  trace(action: string): void {
    this.actionHistory.push(`trace ${action}`);
  }

  async step<T>(action: string, run: () => T | Promise<T>): Promise<T> {
    if (this.stepsTaken >= this.steps) {
      throw new Error(`oracle exceeded its configured step budget of ${this.steps}`);
    }
    const index = this.stepsTaken;
    this.currentStepIndex = index;
    this.actionHistory.push(`${index}: ${action}`);
    const result = await run();
    this.stepsTaken += 1;
    return result;
  }
}

function seedsFor(options: OracleRunOptions): readonly number[] {
  if (typeof options.seeds !== "number") {
    if (options.seeds.length === 0) throw new Error("oracle requires at least one seed");
    return options.seeds.map((seed) => seed >>> 0);
  }
  if (!Number.isInteger(options.seeds) || options.seeds <= 0) {
    throw new Error(`invalid seed trial count: ${options.seeds}`);
  }
  const base = (options.seedBase ?? 0x5eed0000) >>> 0;
  return Array.from({ length: options.seeds }, (_, index) => (base + index) >>> 0);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

export async function runOracle(
  name: string,
  options: OracleRunOptions,
  law: (oracle: OracleStepContext) => void | Promise<void>,
): Promise<OracleRunSummary> {
  if (!Number.isInteger(options.steps) || options.steps <= 0) {
    throw new Error(`invalid oracle step budget: ${options.steps}`);
  }
  const seeds = seedsFor(options);
  let steps = 0;
  for (let trial = 0; trial < seeds.length; trial += 1) {
    const seed = seeds[trial] as number;
    const oracle: OracleStepContext = new OracleContext(seed, trial, options.steps);
    try {
      await law(oracle);
    } catch (error) {
      const history = oracle.actionHistory.length === 0
        ? "  <no actions recorded>"
        : oracle.actionHistory.map((action) => `  ${action}`).join("\n");
      const report = [
        `Oracle law failed: ${name}`,
        `seed=${seed} trial=${trial} stepIndex=${oracle.currentStepIndex} stepsTaken=${oracle.stepsTaken}`,
        "action history:",
        history,
        "failure:",
        errorText(error),
      ].join("\n");
      console.error(report);
      throw new Error(report, { cause: error });
    }
    steps += oracle.stepsTaken;
  }
  return { name, trials: seeds.length, seeds, steps };
}
