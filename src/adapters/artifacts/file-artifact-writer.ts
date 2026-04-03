import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { ArtifactWriter } from "../../core/contracts.js";

export class FileArtifactWriter implements ArtifactWriter {
  constructor(private readonly outputRoot: string) {}

  async write(kind: "raw" | "extracted" | "summaries" | "cards" | "sync" | "automation", name: string, payload: unknown): Promise<void> {
    const outputPath = resolve(this.outputRoot, kind, name);
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, JSON.stringify(payload, null, 2));
  }
}
