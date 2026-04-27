import { TodayDashboardData } from "../../core/domain.js";

interface DashboardRenderOptions {
  interactiveOnboarding?: boolean;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderList(items: string[]): string {
  if (items.length === 0) {
    return `<p class="empty">No items yet.</p>`;
  }
  return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function renderOnboardingPanel(
  onboarding: NonNullable<TodayDashboardData["onboarding"]>,
  interactiveOnboarding: boolean
): string {
  const selectedDates = new Set(onboarding.selectedDates);
  const selectedValue = escapeHtml(onboarding.selectedDates.join(","));
  const previewMarkup = onboarding.preview
    ? `<p class="muted">Selected preview: ${onboarding.preview.totalThreads} thread(s), ${onboarding.preview.totalEstimatedCards} estimated card(s).</p>`
    : `<p class="muted">Select one or more recent days to preview a history import.</p>`;
  const historyControls = onboarding.historyDays.length === 0
    ? `<p class="empty">No stable history days are available yet.</p>`
    : `<form method="GET" action="/" class="selection-form">
        <div class="card-grid">${onboarding.historyDays.slice(0, 7).map((day) => `
          <label class="card selectable">
            <input type="checkbox" name="selected" value="${escapeHtml(day.date)}" ${selectedDates.has(day.date) ? "checked" : ""} />
            <p class="eyebrow">${escapeHtml(day.date)}</p>
            <h3>${day.threadCount} thread(s)</h3>
            <p>Estimated learnings: ${day.estimatedLearningPoints}</p>
            <p>Estimated cards: ${day.estimatedCards}</p>
          </label>
        `).join("")}</div>
        <button type="submit">Preview selected history</button>
      </form>`;

  return `<div class="panel">
    <h2>Local Session Setup</h2>
    <p>This workspace has existing learning data, but local-session setup has not been completed yet.</p>
    <p class="muted">Detected sessions: ${onboarding.sessionsDetected ? "yes" : "no"} · archived: ${onboarding.archivedSessionsDetected ? "yes" : "no"} · Anki: ${onboarding.ankiAvailable ? "available" : "not detected"}</p>
    ${interactiveOnboarding
      ? `<div class="toolbar">
          <form method="POST" action="/actions/start-from-now"><button type="submit">Start from now</button></form>
          <form method="POST" action="/actions/refresh-today"><button type="submit">Refresh today</button></form>
          <form method="POST" action="/actions/import-history">
            <input type="hidden" name="selected" value="${selectedValue}" />
            <button type="submit" ${onboarding.selectedDates.length === 0 ? "disabled" : ""}>Import selected history</button>
          </form>
        </div>
        ${previewMarkup}
        ${historyControls}`
      : `<div class="toolbar">
          <code>${escapeHtml(onboarding.historyImportCommand)}</code>
          <code>${escapeHtml(onboarding.refreshTodayCommand)}</code>
          <code>${escapeHtml(onboarding.dashboardServeCommand)}</code>
        </div>`}
  </div>`;
}

export function renderTodayDashboardPage(data: TodayDashboardData, options: DashboardRenderOptions = {}): string {
  const interactiveOnboarding = options.interactiveOnboarding !== false;
  if (data.onboarding && !data.summary && data.newCards.length === 0) {
    const onboarding = data.onboarding;
    const selectedDates = new Set(onboarding.selectedDates);
    const daysMarkup = onboarding.historyDays.length === 0
      ? `<p class="empty">No stable history days are available yet.</p>`
      : interactiveOnboarding
        ? `<div class="toolbar">
              <form method="GET" action="/"><input type="hidden" name="selected" value="${escapeHtml(onboarding.historyDays.slice(0, 7).map((day) => day.date).join(","))}" /><button type="submit">Recent 7 days</button></form>
              <form method="GET" action="/"><input type="hidden" name="selected" value="${escapeHtml(onboarding.historyDays.slice(0, 30).map((day) => day.date).join(","))}" /><button type="submit">Recent 30 days</button></form>
              <form method="GET" action="/"><input type="hidden" name="selected" value="${escapeHtml(onboarding.historyDays.map((day) => day.date).join(","))}" /><button type="submit">Select all</button></form>
              <form method="GET" action="/"><button type="submit">Clear all</button></form>
            </div>
            <form method="GET" action="/" class="selection-form">
            <div class="card-grid">${onboarding.historyDays.map((day) => `
              <label class="card selectable">
                <input type="checkbox" name="selected" value="${escapeHtml(day.date)}" ${selectedDates.has(day.date) ? "checked" : ""} />
                <p class="eyebrow">${escapeHtml(day.date)}</p>
                <h3>${day.threadCount} thread(s)</h3>
                <p>Estimated learnings: ${day.estimatedLearningPoints}</p>
                <p>Estimated cards: ${day.estimatedCards}</p>
              </label>
            `).join("")}</div>
            <div class="toolbar" style="margin-top:16px;">
              <button type="submit">Update preview</button>
              <button type="submit" formaction="/actions/import-history" formmethod="POST">Import selected history</button>
            </div>
          </form>`
        : `<div class="card-grid">${onboarding.historyDays.map((day) => `
              <article class="card">
                <p class="eyebrow">${escapeHtml(day.date)}</p>
                <h3>${day.threadCount} thread(s)</h3>
                <p>Estimated learnings: ${day.estimatedLearningPoints}</p>
                <p>Estimated cards: ${day.estimatedCards}</p>
              </article>
            `).join("")}</div>`;

    const previewMarkup = onboarding.preview
      ? `<div class="stats">
          <div class="stat"><strong>${onboarding.preview.totalDays}</strong><span>Selected days</span></div>
          <div class="stat"><strong>${onboarding.preview.totalThreads}</strong><span>Selected threads</span></div>
          <div class="stat"><strong>${onboarding.preview.totalEstimatedLearningPoints}</strong><span>Learning points</span></div>
          <div class="stat"><strong>${onboarding.preview.totalEstimatedCards}</strong><span>Estimated persisted cards</span></div>
        </div>`
      : `<p class="empty">Select one or more days to preview import totals.</p>`;

    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Codex Recall Setup</title>
    <style>
      :root {
        color-scheme: light;
        --bg: #f4efe6;
        --panel: rgba(255, 252, 246, 0.92);
        --ink: #1f2933;
        --muted: #52606d;
        --accent: #b45309;
        --line: rgba(82, 96, 109, 0.18);
        --shadow: 0 20px 40px rgba(31, 41, 51, 0.08);
        --radius: 22px;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: "Segoe UI", "Helvetica Neue", sans-serif;
        color: var(--ink);
        background:
          radial-gradient(circle at top left, rgba(246, 173, 85, 0.28), transparent 34%),
          linear-gradient(180deg, #f7f1e8 0%, var(--bg) 100%);
      }
      main { max-width: 1120px; margin: 0 auto; padding: 32px 20px 64px; }
      .hero, .panel {
        background: var(--panel);
        border: 1px solid var(--line);
        border-radius: 28px;
        padding: 24px;
        box-shadow: var(--shadow);
      }
      .hero h1 { margin: 0 0 10px; font-size: clamp(2rem, 4vw, 3.1rem); }
      .hero p { margin: 8px 0; line-height: 1.6; }
      .eyebrow { color: var(--accent); font-size: 0.82rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
      .muted, .empty { color: var(--muted); }
      .layout { display: grid; grid-template-columns: 1fr; gap: 20px; margin-top: 20px; }
      .card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
      .card {
        border-radius: 18px;
        background: rgba(255,255,255,0.72);
        border: 1px solid var(--line);
        padding: 16px;
      }
      .card.selectable { display: block; cursor: pointer; }
      .card.selectable input { margin-bottom: 10px; }
      .toolbar { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
      button {
        border: 0;
        border-radius: 999px;
        padding: 10px 16px;
        background: #fff7ed;
        color: var(--ink);
        font-weight: 600;
        cursor: pointer;
      }
      code {
        display: block;
        margin-top: 10px;
        background: rgba(31, 41, 51, 0.06);
        border-radius: 12px;
        padding: 12px;
        overflow-x: auto;
      }
    </style>
  </head>
  <body>
    <main>
      <section class="hero">
        <p class="eyebrow">Codex Recall Setup</p>
        <h1>Import local Codex sessions</h1>
        <p>This workspace has not completed local-session setup yet.</p>
        <p class="muted">Detected sessions: ${onboarding.sessionsDetected ? "yes" : "no"} · archived: ${onboarding.archivedSessionsDetected ? "yes" : "no"} · Anki: ${onboarding.ankiAvailable ? "available" : "not detected"}</p>
        <p class="muted">Choose whether to start from now or import selected history days directly inside this dashboard.</p>
        ${interactiveOnboarding
          ? `<div class="toolbar">
               <form method="POST" action="/actions/start-from-now">
                 <button type="submit">Start from now</button>
               </form>
               <form method="POST" action="/actions/refresh-today">
                 <button type="submit">Refresh today</button>
               </form>
             </div>`
           : `<div class="toolbar">
                <code>${escapeHtml(onboarding.historyImportCommand)}</code>
                <code>${escapeHtml(onboarding.refreshTodayCommand)}</code>
                <code>${escapeHtml(onboarding.dashboardServeCommand)}</code>
              </div>`}
      </section>
      <section class="panel">
        <h2>History Estimate</h2>
        ${previewMarkup}
        ${daysMarkup}
        ${interactiveOnboarding
          ? ``
          : `<p class="muted">Static snapshots are read-only. Open the interactive dashboard server to run setup actions.</p>`}
      </section>
    </main>
  </body>
</html>`;
  }

  const summary = data.summary;
  const onboardingPanelMarkup = data.onboarding ? renderOnboardingPanel(data.onboarding, interactiveOnboarding) : "";
  const newCardsMarkup = data.newCards.length === 0
    ? `<p class="empty">No new cards captured today.</p>`
    : `<div class="card-grid">${data.newCards.map((card) => `
        <article class="card">
          <p class="eyebrow">${escapeHtml(card.tags.join(" · ") || "Knowledge card")}</p>
          <h3>${escapeHtml(card.question)}</h3>
          <p>${escapeHtml(card.answer)}</p>
        </article>
      `).join("")}</div>`;

  const dueCardsMarkup = data.reminder.dueCards.length === 0
    ? `<p class="empty">Nothing is due right now.</p>`
    : `<div class="card-grid">${data.reminder.dueCards.map((card) => `
        <article class="card">
          <p class="eyebrow">${escapeHtml(card.deckName)} · Due ${card.due}</p>
          <h3>${escapeHtml(card.question)}</h3>
          <p>${escapeHtml(card.answer)}</p>
        </article>
      `).join("")}</div>`;
  const reminderState = data.reminder.error
    ? `<p class="empty">Reminder data is temporarily unavailable: ${escapeHtml(data.reminder.error)}</p>`
    : `<p class="muted">Topics: ${escapeHtml(data.reminder.topics.join(" · ") || "No due topics")}</p>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Codex Recall Today · ${escapeHtml(data.date)}</title>
    <style>
      :root {
        color-scheme: light;
        --bg: #f4efe6;
        --panel: rgba(255, 252, 246, 0.92);
        --ink: #1f2933;
        --muted: #52606d;
        --accent: #b45309;
        --accent-soft: #f6ad55;
        --line: rgba(82, 96, 109, 0.18);
        --shadow: 0 20px 40px rgba(31, 41, 51, 0.08);
        --radius: 22px;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: "Segoe UI", "Helvetica Neue", sans-serif;
        color: var(--ink);
        background:
          radial-gradient(circle at top left, rgba(246, 173, 85, 0.28), transparent 34%),
          linear-gradient(180deg, #f7f1e8 0%, var(--bg) 100%);
      }
      main {
        max-width: 1120px;
        margin: 0 auto;
        padding: 32px 20px 64px;
      }
      .hero {
        background: linear-gradient(135deg, rgba(180, 83, 9, 0.94), rgba(120, 53, 15, 0.9));
        color: white;
        border-radius: 28px;
        padding: 28px;
        box-shadow: var(--shadow);
      }
      .hero h1 { margin: 0 0 10px; font-size: clamp(2rem, 4vw, 3.4rem); }
      .hero p { margin: 0; max-width: 720px; line-height: 1.6; color: rgba(255,255,255,0.88); }
      .hero-actions { margin-top: 20px; display: flex; flex-wrap: wrap; gap: 12px; }
      .hero-actions a {
        text-decoration: none;
        color: var(--ink);
        background: #fff7ed;
        padding: 12px 16px;
        border-radius: 999px;
        font-weight: 600;
      }
      .layout {
        display: grid;
        grid-template-columns: 1.25fr 0.95fr;
        gap: 20px;
        margin-top: 24px;
      }
      .panel {
        background: var(--panel);
        border: 1px solid var(--line);
        border-radius: var(--radius);
        padding: 22px;
        box-shadow: var(--shadow);
      }
      h2 { margin: 0 0 14px; font-size: 1.2rem; }
      h3 { margin: 8px 0 10px; font-size: 1rem; }
      .stats {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 14px;
        margin-top: 18px;
      }
      .stat {
        background: rgba(255,255,255,0.72);
        border-radius: 18px;
        padding: 16px;
        border: 1px solid rgba(255,255,255,0.45);
      }
      .stat strong { display: block; font-size: 1.8rem; margin-bottom: 6px; }
      .muted, .empty { color: var(--muted); }
      .eyebrow { color: var(--accent); font-size: 0.82rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
      .card-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 14px;
      }
      .card {
        border-radius: 18px;
        background: rgba(255,255,255,0.72);
        border: 1px solid var(--line);
        padding: 16px;
      }
      ul { margin: 0; padding-left: 18px; line-height: 1.7; }
      @media (max-width: 860px) {
        .layout { grid-template-columns: 1fr; }
        .stats { grid-template-columns: 1fr; }
      }
    </style>
  </head>
  <body>
    <main>
      <section class="hero">
        <p class="eyebrow">Codex Recall Today</p>
        <h1>${escapeHtml(data.date)}</h1>
        <p>${escapeHtml(summary?.summary ?? "A focused view of what you learned today and what Anki says you should review next.")}</p>
        <div class="stats">
          <div class="stat"><strong>${data.summary?.threadsCount ?? 0}</strong><span>Threads captured</span></div>
          <div class="stat"><strong>${data.newCards.length}</strong><span>New cards today</span></div>
          <div class="stat"><strong>${data.reminder.dueCount}</strong><span>Due reviews</span></div>
        </div>
        <div class="hero-actions">
          <a href="${escapeHtml(data.reminder.openInAnkiUrl)}">Open in Anki</a>
        </div>
      </section>
      <section class="layout">
        ${onboardingPanelMarkup}
        <div class="panel">
          <h2>Today&apos;s Learning Summary</h2>
          ${summary ? `
            <p class="muted">${escapeHtml(summary.title)}</p>
            <h3>Key Learnings</h3>
            ${renderList(summary.keyLearnings)}
            <h3>Problems Solved</h3>
            ${renderList(summary.problemsSolved)}
            <h3>Review Suggestions</h3>
            ${renderList(summary.reviewSuggestions)}
          ` : `<p class="empty">No summary is available for this date yet.</p>`}
        </div>
        <div class="panel">
          <h2>Due Reviews</h2>
          ${reminderState}
          ${dueCardsMarkup}
        </div>
      </section>
      <section class="panel" style="margin-top: 20px;">
        <h2>New Knowledge Cards</h2>
        ${newCardsMarkup}
      </section>
    </main>
  </body>
</html>`;
}
