import { resolve } from "node:path";
import { runAutomationCommand } from "./shared.js";
import { serializeCliError } from "../errors.js";

const args = process.argv.slice(2).filter((value) => value !== "--");
const date = args[0];
if (!date) {
  throw new Error("Usage: automation:daily YYYY-MM-DD");
}

const forwardedFlags = args.slice(1);
const outputPath = resolve("data", "automation", `evening-daily-${date}.json`);
const result = await runAutomationCommand(["run", "daily", "--date", date, ...forwardedFlags], outputPath);
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
