import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { executeCli } from "../cli.js";
import { serializeCliError } from "../errors.js";

const args = process.argv.slice(2).filter((value) => value !== "--");
const date = args[0];
if (!date) {
  throw new Error("Usage: automation:daily YYYY-MM-DD");
}

const forwardedFlags = args.slice(1);
const outputPath = resolve("data", "automation", `evening-daily-${date}.json`);
await mkdir(dirname(outputPath), { recursive: true });

try {
  const result = await executeCli(["run", "daily", "--date", date, ...forwardedFlags], process.env);
  await writeFile(outputPath, JSON.stringify(result, null, 2));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  const payload = serializeCliError(error, ["run", "daily", "--date", date, ...forwardedFlags]);
  await writeFile(outputPath, JSON.stringify(payload, null, 2));
  throw error;
}
