import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import { TodayDashboardData } from "../../core/domain.js";
import { renderTodayDashboardPage } from "../../ui/today/render.js";
import { URL } from "node:url";

export interface TodayDashboardServerController {
  load(selectedDates?: string[]): Promise<TodayDashboardData>;
  startFromNow(): Promise<void>;
  importHistory(selectedDates: string[]): Promise<void>;
  refreshToday(): Promise<void>;
}

export async function writeTodayDashboardSnapshot(outputDir: string, data: TodayDashboardData): Promise<string> {
  const filePath = join(outputDir, "dashboard", `today-${data.date}.html`);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, renderTodayDashboardPage(data, { interactiveOnboarding: false }), "utf8");
  return filePath;
}

function parseSelectedDates(value: string | null): string[] {
  if (!value) {
    return [];
  }
  return [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))].sort();
}

function collectSelectedDates(params: URLSearchParams): string[] {
  return [...new Set([
    ...params.getAll("selected").flatMap((value) => parseSelectedDates(value)),
    ...parseSelectedDates(params.get("selected_dates"))
  ])].sort();
}

export async function startTodayDashboardServer(controller: TodayDashboardServerController, port = 4173): Promise<{ port: number; close(): Promise<void> }> {
  const server = createServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    try {
      if (request.method === "POST" && requestUrl.pathname === "/actions/start-from-now") {
        await controller.startFromNow();
        response.writeHead(302, { Location: "/" });
        response.end();
        return;
      }

      if (request.method === "POST" && requestUrl.pathname === "/actions/refresh-today") {
        await controller.refreshToday();
        response.writeHead(302, { Location: "/" });
        response.end();
        return;
      }

      if (request.method === "POST" && requestUrl.pathname === "/actions/import-history") {
        const chunks: Uint8Array[] = [];
        for await (const chunk of request) {
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks).toString("utf8");
        const params = new URLSearchParams(body);
        const selectedDates = collectSelectedDates(params);
        await controller.importHistory(selectedDates);
        response.writeHead(302, { Location: "/" });
        response.end();
        return;
      }

      const selectedDates = requestUrl.searchParams.getAll("selected").flatMap((value) => parseSelectedDates(value));
      const data = await controller.load(selectedDates);
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(renderTodayDashboardPage(data));
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(error instanceof Error ? error.message : String(error));
    }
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
