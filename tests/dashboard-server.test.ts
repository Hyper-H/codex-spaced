import test from "node:test";
import assert from "node:assert/strict";
import { startTodayDashboardServer } from "../src/host/dashboard/server.js";
import { TodayDashboardData } from "../src/core/domain.js";

function buildDashboard(selectedDates: string[] = []): TodayDashboardData {
  return {
    date: "2026-04-09",
    summary: null,
    newCards: [],
    reminder: {
      date: "2026-04-09",
      dueCount: 0,
      topics: [],
      dueCards: [],
      openInAnkiUrl: "anki://x-callback-url/browse?query=is%3Adue",
      generatedAt: "2026-04-09T00:00:00.000Z",
      error: "Anki not configured"
    },
    onboarding: {
      mode: "local_session_onboarding",
      baseline: null,
      sessionsDetected: true,
      archivedSessionsDetected: true,
      ankiAvailable: false,
      historyDays: [
        {
          date: "2026-04-08",
          threadCount: 2,
          estimatedLearningPoints: 3,
          estimatedCards: 1
        }
      ],
      selectedDates,
      preview: selectedDates.length > 0
        ? {
            totalDays: 1,
            totalThreads: 2,
            totalEstimatedLearningPoints: 3,
            totalEstimatedCards: 1
          }
        : null,
      startFromNowDate: "2026-04-09",
      historyImportCommand: "npm run cli -- import history --from YYYY-MM-DD --to YYYY-MM-DD --dry-run",
      refreshTodayCommand: "npm run cli -- refresh today",
      dashboardServeCommand: "npm run cli -- dashboard today --date 2026-04-09 --serve"
    },
    generatedAt: "2026-04-09T00:00:00.000Z"
  };
}

test("startTodayDashboardServer handles onboarding actions and selected-day rendering", async () => {
  let startedFromNow = false;
  let importedSelection: string[] = [];

  const server = await startTodayDashboardServer({
    load: async (selectedDates) => buildDashboard(selectedDates ?? []),
    startFromNow: async () => {
      startedFromNow = true;
    },
    importHistory: async (selectedDates) => {
      importedSelection = selectedDates;
    },
    refreshToday: async () => {
      return;
    }
  }, 0);

  try {
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const selectedHtml = await fetch(`${baseUrl}/?selected=2026-04-08`).then((response) => response.text());
    assert.match(selectedHtml, /Import selected history/);
    assert.match(selectedHtml, /checked/);
    assert.match(selectedHtml, /formaction="\/actions\/import-history"/);

    const startResponse = await fetch(`${baseUrl}/actions/start-from-now`, {
      method: "POST"
    });
    assert.equal(startResponse.status, 200);
    assert.equal(startedFromNow, true);

    const importResponse = await fetch(`${baseUrl}/actions/import-history`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "selected=2026-04-08"
    });
    assert.equal(importResponse.status, 200);
    assert.deepEqual(importedSelection, ["2026-04-08"]);
  } finally {
    await server.close();
  }
});
