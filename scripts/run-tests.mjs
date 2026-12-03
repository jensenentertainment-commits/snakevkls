import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";

const tests = ["app", "lib", "scripts", "tests"].flatMap(directory =>
  globSync(directory + "/**/*.test.{js,mjs,ts}"),
).sort();
if (!tests.length) throw new Error("No source tests found");
const result = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), ...tests], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
