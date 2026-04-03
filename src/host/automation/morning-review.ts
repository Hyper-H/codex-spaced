import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { executeCli } from "../cli.js";

const args = process.argv.slice(2).filter((value) => value !== "--");
const date = args[0];
if (!date) {
  throw new Error("Usage: automation:review YYYY-MM-DD");
}

const forwardedFlags = args.slice(1);
const result = await executeCli(["run", "review", "--date", date, ...forwardedFlags], process.env);
const outputPath = resolve("data", "automation", `morning-review-${date}.json`);
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, JSON.stringify(result, null, 2));
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
