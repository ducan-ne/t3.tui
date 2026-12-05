import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();
const webRoot = path.join(repoRoot, "t3/apps/web");
const matrixPath = path.join(repoRoot, "T3_TEST_PORT_MATRIX.json");

const classifications = new Set([
  "ported",
  "partial",
  "unported",
  "client-runtime-covered",
  "non-applicable-web",
]);
const priorities = new Set(["P0", "P1", "P2", "N/A"]);

function walk(directory: string): Array<string> {
  const output: Array<string> = [];
  for (const name of readdirSync(directory).sort()) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const absolute = path.join(directory, name);
    if (statSync(absolute).isDirectory()) {
      output.push(...walk(absolute));
    } else if (/\.(test|spec)\.[^.]+$/.test(name)) {
      output.push(path.relative(webRoot, absolute).split(path.sep).join("/"));
    }
  }
  return output.sort();
}

type MatrixEntry = {
  webTest?: unknown;
  area?: unknown;
  classification?: unknown;
  priority?: unknown;
  tuiTests?: unknown;
  reason?: unknown;
};

const errors: Array<string> = [];
const diskTests = walk(webRoot);

if (!existsSync(matrixPath)) {
  errors.push(`missing matrix: ${matrixPath}`);
} else {
  let parsed: { entries?: unknown };
  try {
    parsed = JSON.parse(readFileSync(matrixPath, "utf8")) as { entries?: unknown };
  } catch (error) {
    errors.push(`matrix is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    parsed = {};
  }

  if (errors.length === 0) {
    if (!Array.isArray(parsed.entries)) {
      errors.push("matrix entries field is not an array");
    } else {
      const entries = parsed.entries as Array<MatrixEntry>;
      const byPath = new Map<string, MatrixEntry>();
      const duplicates: Array<string> = [];

      for (const [index, entry] of entries.entries()) {
        if (typeof entry.webTest !== "string" || entry.webTest.length === 0) {
          errors.push(`entry ${index}: webTest is missing or not a string`);
          continue;
        }
        if (byPath.has(entry.webTest)) duplicates.push(entry.webTest);
        byPath.set(entry.webTest, entry);
        if (typeof entry.area !== "string" || entry.area.length === 0) {
          errors.push(`${entry.webTest}: area is missing or not a string`);
        }
        if (typeof entry.classification !== "string" || !classifications.has(entry.classification)) {
          errors.push(`${entry.webTest}: invalid classification ${JSON.stringify(entry.classification)}`);
        }
        if (typeof entry.priority !== "string" || !priorities.has(entry.priority)) {
          errors.push(`${entry.webTest}: invalid priority ${JSON.stringify(entry.priority)}`);
        }
        if (!Array.isArray(entry.tuiTests) || entry.tuiTests.some((test) => typeof test !== "string")) {
          errors.push(`${entry.webTest}: tuiTests is not an array of strings`);
        } else {
          for (const testPath of entry.tuiTests as Array<string>) {
            if (!existsSync(path.join(repoRoot, testPath))) {
              errors.push(`${entry.webTest}: tuiTests path does not exist: ${testPath}`);
            }
          }
        }
        if (typeof entry.reason !== "string" || entry.reason.length === 0) {
          errors.push(`${entry.webTest}: reason is missing or not a string`);
        }
      }

      for (const duplicate of [...new Set(duplicates)].sort()) {
        errors.push(`duplicate matrix entry: ${duplicate}`);
      }

      const diskSet = new Set(diskTests);
      const matrixSet = new Set(byPath.keys());
      const missing = diskTests.filter((test) => !matrixSet.has(test));
      const stale = [...matrixSet].filter((test) => !diskSet.has(test)).sort();
      for (const test of missing) errors.push(`missing matrix entry: ${test}`);
      for (const test of stale) errors.push(`stale matrix entry: ${test}`);

      const validEntries = entries.filter(
        (entry): entry is MatrixEntry & {
          webTest: string;
          classification: string;
          priority: string;
          tuiTests: Array<string>;
        } =>
          typeof entry.webTest === "string" &&
          typeof entry.classification === "string" &&
          classifications.has(entry.classification) &&
          typeof entry.priority === "string" &&
          priorities.has(entry.priority) &&
          Array.isArray(entry.tuiTests),
      );

      const count = (classification: string) =>
        validEntries.filter((entry) => entry.classification === classification).length;
      const total = validEntries.length;
      const nonApplicable = count("non-applicable-web");
      const applicablePortable = total - nonApplicable;
      const ported = count("ported");
      const partial = count("partial");
      const unported = count("unported");
      const clientRuntimeCovered = count("client-runtime-covered");
      const p0Remaining = validEntries.filter(
        (entry) =>
          entry.priority === "P0" &&
          (entry.classification === "partial" || entry.classification === "unported"),
      ).length;
      const parity = applicablePortable === 0 ? 100 : ((ported + clientRuntimeCovered) / applicablePortable) * 100;

      console.log(`total: ${total}`);
      console.log(`applicable portable: ${applicablePortable}`);
      console.log(`ported: ${ported}`);
      console.log(`partial: ${partial}`);
      console.log(`unported: ${unported}`);
      console.log(`client-runtime-covered: ${clientRuntimeCovered}`);
      console.log(`non-applicable-web: ${nonApplicable}`);
      console.log(`P0 remaining: ${p0Remaining}`);
      console.log(`portable parity: ${parity.toFixed(1)}% (${ported + clientRuntimeCovered}/${applicablePortable})`);
    }
  }
}

if (errors.length > 0) {
  console.error("test parity check failed:");
  for (const error of errors.sort()) console.error(`- ${error}`);
  process.exit(1);
}

console.log("test parity check passed");
