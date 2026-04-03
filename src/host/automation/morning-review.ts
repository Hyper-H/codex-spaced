import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { executeCli } from "../cli.js";

const args = process.argv.slice(2).filter((value) => value !== "--");
const date = args[0];
if (!date) {
  throw new Error("Usage: automation:review YYYY-MM-DD");
}

const forwardedFlags = args.slice(1);
const outputPath = resolve("data", "automation", `morning-review-${date}.json`);
await mkdir(dirname(outputPath), { recursive: true });

try {
  const result = await executeCli(["run", "review", "--date", date, ...forwardedFlags], process.env);
  await writeFile(outputPath, JSON.stringify(result, null, 2));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  const payload = {
    error: error instanceof Error ? error.message : String(error),
    debug: {
      command: "run review",
      date,
      forwarded_flags: forwardedFlags
    }
  };
  await writeFile(outputPath, JSON.stringify(payload, null, 2));
  throw error;
}
