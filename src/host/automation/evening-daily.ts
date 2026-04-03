import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { executeCli } from "../cli.js";

const date = process.argv.filter((value) => value !== "--").at(-1);
if (!date) {
  throw new Error("Usage: automation:daily YYYY-MM-DD");
}

const result = await executeCli(["run", "daily", "--date", date], process.env);
const outputPath = resolve("data", "automation", `evening-daily-${date}.json`);
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, JSON.stringify(result, null, 2));
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
