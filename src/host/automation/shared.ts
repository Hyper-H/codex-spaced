import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { executeCli } from "../cli.js";
import { serializeCliError } from "../errors.js";

export async function runAutomationCommand(
  argv: string[],
  outputPath: string
): Promise<unknown> {
  await mkdir(dirname(outputPath), { recursive: true });

  try {
    const result = await executeCli(argv, process.env);
    await writeFile(outputPath, JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    const payload = serializeCliError(error, argv);
    await writeFile(outputPath, JSON.stringify(payload, null, 2));
    throw error;
  }
}
