import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import { TodayDashboardData } from "../../core/domain.js";
import { renderTodayDashboardPage } from "../../ui/today/render.js";

export async function writeTodayDashboardSnapshot(outputDir: string, data: TodayDashboardData): Promise<string> {
  const filePath = join(outputDir, "dashboard", `today-${data.date}.html`);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, renderTodayDashboardPage(data), "utf8");
  return filePath;
}

export async function startTodayDashboardServer(data: TodayDashboardData, port = 4173): Promise<{ port: number; close(): Promise<void> }> {
  const html = renderTodayDashboardPage(data);
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;

  return {
    port: actualPort,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  };
}
