import { resolve } from "node:path";
import { runAutomationCommand } from "./shared.js";

const args = process.argv.slice(2).filter((value) => value !== "--");
const date = args[0];
if (!date) {
  throw new Error("Usage: automation:review YYYY-MM-DD");
}

const forwardedFlags = args.slice(1);
const outputPath = resolve("data", "automation", `morning-review-${date}.json`);
const result = await runAutomationCommand(["review", "remind", "--date", date, ...forwardedFlags], outputPath);
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
