# Website Module W3 — Analytics, Reporting, Notifications: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** First-party, privacy-clean website analytics (sessions, pageviews,
rollups), a Website report inside the ERP, and Telegram staff notifications
for new website requests.

**Architecture:** A `POST /api/beacon` endpoint on the site app records
pageviews against cookie-identified sessions (`wsid` 30-min sliding, `wvid`
1-year returning flag — random ids, zero PII); rollups update incrementally
into `website_stats_daily`; raw pageviews are pruned on the ERP's hourly
timer. `/api/requests` links submissions to sessions by reading the `wsid`
cookie server-side. A new `website_report` RPC feeds a dedicated admin
report view (own route — `reports-hub.js` is foreign-held; the hub tile is
deferred like the settings tile). Telegram notify reuses the existing bot.

**Tech Stack:** unchanged (Node ESM, Express 5, better-sqlite3, node:test,
vanilla JS). No new dependencies.

**Spec:** `docs/specs/2026-09-05-website-module-design.md` §7 (analytics),
§8 (reports), §9 (notifications) + the W3 precondition notes in §4.

## Global Constraints

- Branch `website-w1`; live production folder; tests `openDb(':memory:')` +
  `migrate(db)` only; never `data/easymed.db`; never `npm start`.
- **Migration numbers 084–086 are RESERVED by a concurrent session (files
  exist untracked in the migrations dir). W3's migration is `087_*.sql`.**
- **Foreign files — never stage/touch:** the W2 list PLUS
  `public/js/admin/views/reports-hub.js` and the untracked
  `084/085/086` migrations + their tests + `telegram/daily-starts.test.js`.
  Explicit-path staging only.
- **The site app has NO app-level `/api` body parser** (spec §4 note): the
  beacon route attaches its own `express.json({limit:'8kb'})` AFTER its rate
  limiter, exactly like `/api/requests` does.
- Full suite baseline 1713 green; full `npm test` (~300s) before each commit.
- Analytics privacy rules (spec §10, binding): no raw IP anywhere in
  analytics tables; cookies are random ids only; bot UAs (regex
  `/bot|crawler|spider|preview|fetch|monitor/i`) are dropped before any
  write; response to the beacon is always 204 regardless.
- Russian comments (`WEBSITE_V1` site / `WEBSITE_ADMIN_V1` admin); i18n
  en+uz for every new admin literal (appended block).
- Commit per task, `feat(website-analytics): ...`.

---

### Task 1: Migration 087 + beacon endpoint + session engine + sender

**Files:**
- Create: `server/db/migrations/087_website_request_session.sql`,
  `server/db/migrations/087.test.js`, `server/site/analytics.js`,
  `server/site/analytics.test.js`
- Modify: `server/site/app.js` (beacon route), `public/site/site.js` (sender)

**Interfaces:**
- Migration 087: `ALTER TABLE website_requests ADD COLUMN session_id TEXT;`
  (nullable, no FK — sessions may be pruned later; comment explains). Test:
  column exists, insert works with and without it, migration idempotent via
  tracking (mirror 083.test.js style).
- `recordBeacon(db, { path, page_type, ref, lang }, { wsid, wvid, ua }) =>
  { wsid, wvid, isNew }` in analytics.js — pure DB logic, no Express:
  - Drop (return null) when ua matches the bot regex or path invalid
    (must start with '/', ≤ 300 chars).
  - Session: if wsid exists in `website_sessions` AND `last_seen` within 30
    minutes → update last_seen + pageviews+1; else create a new session row
    (new random 24-hex id via crypto): day = today UTC, entry_path = path,
    referrer_host = hostname parsed from `ref` (empty for same-site/absent/
    unparseable), utm_* parsed from the path's query string, device =
    'mobile' when ua matches /mobile|android|iphone/i else 'desktop', lang,
    is_returning = wvid present ? 1 : 0.
  - Insert `website_pageviews` row (session_id, path with query string
    stripped, page_type ∈ fixed set home|doctors|doctor|services|service|
    departments|department|about|contact|appointment|faq|news|legal|other
    (else 'other'), created_at default).
  - Returns ids so the route can set cookies.
- Route in app.js (before lang routers):

```js
app.post('/api/beacon',
  rateLimit({ windowMs: 60_000, max: 60 }),
  express.json({ limit: '8kb' }),
  (req, res) => {
    try {
      const c = parseCookies(req.headers.cookie || '');
      const out = recordBeacon(db, req.body || {}, { wsid: c.wsid, wvid: c.wvid, ua: req.headers['user-agent'] || '' });
      if (out) {
        res.setHeader('Set-Cookie', [
          `wsid=${out.wsid}; Path=/; Max-Age=1800; SameSite=Lax`,
          `wvid=${out.wvid}; Path=/; Max-Age=31536000; SameSite=Lax`,
        ]);
      }
    } catch (e) { console.error('[beacon]', e.message); }
    res.status(204).end();   // ВСЕГДА 204 — аналитика никогда не мешает сайту
  });
```
  `parseCookies`: minimal local helper in analytics.js (split on `;`,
  last-wins, decode-safe — mirror server/middleware/auth.js's parser).
  `wvid`: reuse incoming or mint new (returned by recordBeacon).
- `public/site/site.js`: on DOMContentLoaded,
  `navigator.sendBeacon('/api/beacon', new Blob([JSON.stringify({ path: location.pathname + location.search, page_type: document.body.dataset.pageType || 'other', ref: document.referrer, lang: document.documentElement.lang })], {type:'application/json'}))`
  with a `fetch(..., {keepalive:true})` fallback. Add
  `data-page-type="..."` to `<body>` in `server/site/render/layout.js`
  (page() gains an optional `pageType` param, default 'other'; each renderer
  passes its type — home 'home', doctors list 'doctors', doctor 'doctor',
  etc. — ~10 one-line renderer edits).
- Tests (analytics.test.js, using startSite/seedSite): beacon 204 always
  (even garbage body); first beacon creates session+pageview and sets both
  cookies; second beacon with the wsid cookie within window reuses the
  session (pageviews=2, one session row); bot UA writes nothing; query
  string stripped from stored path but utm captured on the session; returning
  flag set when wvid presented; rate limit 61st → still... NOTE: rate limit
  429 would break "always 204" — RULING: the beacon's limiter must ALSO
  answer 204 (silently dropped): pass an option to rateLimit or wrap it —
  simplest: custom inline limiter reusing the same bucket logic with a 204
  response. Test asserts the 61st beacon is 204 but writes no row.

- [ ] Steps: 087 test RED → migration → GREEN; analytics tests RED →
  implement → GREEN; full suite; commit
  `feat(website-analytics): beacon, sessions, pageviews (migration 087)`.

---

### Task 2: Rollups + retention pruning + request↔session link

**Files:**
- Modify: `server/site/analytics.js` (+rollup inside recordBeacon; export
  `pruneWebsiteAnalytics(db)`), `server/index.js` (hourly prune),
  `server/site/requests.js` (session link), tests in analytics.test.js +
  requests.test.js

**Interfaces:**
- Rollups (incremental, same transaction as the pageview insert):
  `website_stats_daily` upserts (`INSERT ... ON CONFLICT(day,metric,key) DO
  UPDATE SET value = value + 1`) for: (`day`,'pageviews',''), (`day`,
  'pageviews_by_path', path), (`day`,'sessions','') +
  (`day`,'sessions_returning','') only when a NEW session row is created,
  (`day`,'sessions_by_source', referrer_host||'direct') on new session,
  (`day`,'sessions_by_device', device) on new session.
- `pruneWebsiteAnalytics(db)`: reads retention days from
  `website_settings.settings` JSON (`analytics.retention_days`, default 90,
  min 7); deletes `website_pageviews` older than that, then
  `website_sessions` older than that with no remaining pageviews. Returns
  `{pageviews, sessions}` deleted counts.
- `server/index.js`: extend the existing hourly prune timer block to also
  call `pruneWebsiteAnalytics(db)` in its own try/catch (never let analytics
  break session pruning).
- `server/site/requests.js` `handleRequest`: new `meta.wsid` (app.js passes
  the parsed cookie); stored into `website_requests.session_id` when it
  matches `/^[0-9a-f]{24}$/`. Plus rollup (`day`,'requests','') on non-spam
  insert (same transaction).
- Tests: rollup counters correct across 2 sessions × 3 pageviews; prune
  deletes old rows and keeps rollups; request with wsid cookie stores
  session_id; spam request does NOT increment the 'requests' rollup.

- [ ] Steps: tests RED → implement → GREEN; full suite; commit
  `feat(website-analytics): daily rollups, retention pruning, request-session link`.

---

### Task 3: `website_report` RPC

**Files:**
- Create: `server/services/rpc/website-report.js`,
  `server/services/rpc/website-report.test.js`
- Modify: `server/services/rpc/index.js`

**Interfaces:**
- `website_report(db, {from, to}, user)` — access: any authenticated user
  (house convention for chart reports — reports.js documents the same;
  contains no PII). from/to = 'YYYY-MM-DD' inclusive, default last 30 days.
  Returns:

```js
{
  kpis: { visitors, sessions, pageviews, requests, appointment_requests,
          conversion_pct },        // visitors = distinct sessions in range;
                                   // conversion = non-spam requests / sessions * 100 (1 decimal, 0 when no sessions)
  by_day: [{ day, sessions, pageviews, requests }],   // continuous range, zero-filled
  top_pages: [{ path, views }],                        // top 10 from rollups
  sources: [{ source, sessions }],                     // rollup sessions_by_source
  devices: [{ device, sessions }],
  request_types: [{ type, count }],                    // from website_requests (non-spam) in range
  request_statuses: [{ status, count }],
  crm_outcomes: [{ status, count }],                   // crm_requests WHERE source='website' joined via website_requests in range
  peak_hours: [{ hour, requests }],                    // strftime('%H', created_at) over website_requests non-spam
  peak_weekdays: [{ weekday, requests }],              // strftime('%w', ...)
}
```
  Sources: kpis/by_day/top_pages/sources/devices from `website_stats_daily`
  + `website_sessions` (visitors/sessions via rollups; pageviews via
  rollups); request_* directly from `website_requests` (exclude spam
  everywhere). All SQL bound params; date strings validated by regex.
- Tests: seed sessions/pageviews/rollups via recordBeacon (import from
  '../../site/analytics.js') + requests via handleRequest (import from
  '../../site/requests.js') — end-to-end truth, not hand-inserted rollups;
  assert each block's math incl. zero-filled by_day and conversion rounding;
  spam excluded; date validation rejects garbage.

- [ ] Steps: RED → implement → GREEN; full suite; commit
  `feat(website-analytics): website_report RPC`.

---

### Task 4: Website report admin view

**Files:**
- Create: `public/js/admin/views/website-report.js`
- Modify: `public/js/admin.js` (import/case/CRUMBS — NO new sidebar entry:
  reachable via buttons), `public/js/admin/views/website-settings.js` +
  `website-requests.js` (PageHead gains an «Отчёт сайта» button →
  `onNavigate('website-report')`), `public/js/admin/permissions.js`
  (isRouteAllowed + isModuleAllowed: 'website-report' → 'website'),
  `server/db/migrations/055.test.js` (alias line if the drift check needs
  it — same treatment as website-requests), `i18n-strings.js`
- Test: extend `server/services/rpc/website-admin-flow.test.js` pinning the
  report response shape the view consumes.

**Interfaces:**
- `renderWebsiteReport(container, ctx)`: PageHead «Отчёт по сайту» +
  period presets (Сегодня/7 дней/30 дней/Этот месяц + two date inputs) →
  `supabase.rpc('website_report', {from, to})`.
- Layout (house cards, self-contained chart helpers in THIS file — do NOT
  import from reports-hub.js which is foreign-held; model the look on the
  house style: KPI tiles = bordered cards with big tabular-nums number;
  bars = div-grid rows with a colored fill span; line = inline SVG path
  with viewBox, area fill opacity .08): KPI row (6 tiles), «Посещения по
  дням» line (sessions), «Заявки по дням» line, Top-10 pages bars, sources
  bars, devices bars, request types/statuses bars, CRM outcomes bars
  (label statuses with the CRM russian labels: В обработке/Перезвонить/
  Записан/Подтверждён/Пришёл/Не пришёл/Обработка остановлена/Нецелевой),
  peak hours bars (00-23), weekdays bars (Пн..Вс — remap %w 0=Вс).
- Empty state when no data («Пока нет данных — статистика появится после
  первых посещений сайта»).
- Viewer access is enough (read-only view by nature).

- [ ] Steps: flow-test pin → implement → tests + full suite; commit
  `feat(website-analytics): website report view`.

---

### Task 5: Telegram notification on new website request

**Files:**
- Modify: `server/site/requests.js` (post-commit hook), `server/site/app.js`
  (only if wiring needs it), tests in `server/site/requests.test.js`
- Possibly create: `server/site/notify.js` (keep requests.js focused)

**Interfaces:**
- After a successful NON-SPAM insert (outside the transaction, fire-and-
  forget): `notifyNewRequest(db, { id, type, full_name, phone, service_id,
  preferred_date })` in `server/site/notify.js`:
  - Reads `website_settings.settings.notify.telegram_chat_id` (non-empty
    string of digits/-) AND telegram enabled — study
    `server/services/telegram/settings.js` + `api.js` for the house way to
    check enabled + send a message with the stored token (there is an
    existing send helper used by broadcast/chat — REUSE it; report which).
  - Message (Russian): `🌐 Новая заявка с сайта №{id}\nТип: {label}\nИмя:
    {full_name}\nТелефон: {phone}\n{Дата: preferred_date}` — plain text.
  - Errors swallowed with `console.warn('[site notify]', e.message)` —
    notification failure must NEVER affect the patient's request.
  - The call from requests.js must be non-blocking (`setImmediate` or a
    floating promise with catch) and skipped entirely in tests unless
    stubbed: make notify.js export a `_setSender(fn)` test hook OR accept a
    sender param defaulting to the real one — pick the house-compatible
    pattern after reading how telegram broadcast tests stub sends; report
    which you chose.
- Tests: with notify configured (settings row + a stub sender), a non-spam
  appointment request triggers exactly one send with the right chat_id and
  a message containing the name; spam triggers none; unconfigured (no
  chat_id) triggers none; a throwing sender does not affect the 200
  response.
- Also fix the W2 carry: the notify hint text in website-settings.js
  General tab now becomes true — reword if needed («Бот пришлёт новую
  заявку в этот чат» stays accurate; verify).

- [ ] Steps: tests RED → implement → GREEN; full suite; commit
  `feat(website-analytics): telegram notify on new website request`.

---

### Task 6: W3 wrap

- [ ] Spec status line ("W3 implemented <date>"); ledger; full suite green;
  commit `docs(website-analytics): W3 status`. Final whole-phase review
  follows (controller-run).

## Self-review notes

- Spec §10 coverage: definitions (pageview/session/visitor/returning/
  source/conversion) → T1-T3; retention/rollups → T2; report §11 blocks →
  T3/T4; notifications §9 → T5. GA snippet injection remains W4 (settings
  field exists).
- reports-hub REPORT_DEFS entry deferred (foreign file) — ledgered like the
  settings-hub tile; own route instead.
- Beacon always-204 including rate-limit path (T1 ruling inline).
- Type consistency: recordBeacon return consumed by route cookies; wsid
  regex shared between analytics.js and requests.js (24-hex).
