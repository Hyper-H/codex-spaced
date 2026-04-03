import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { executeCli } from "../cli.js";

const date = process.argv.filter((value) => value !== "--").at(-1);
if (!date) {
  throw new Error("Usage: automation:review YYYY-MM-DD");
}

const result = await executeCli(["run", "review", "--date", date], process.env);
const outputPath = resolve("data", "automation", `morning-review-${date}.json`);
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, JSON.stringify(result, null, 2));
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
