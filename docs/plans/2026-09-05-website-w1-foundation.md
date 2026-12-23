# Website Module W1 — Foundation + Public Site Core: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working public medical website served by a second listener in the
existing EasyMed process — all core pages, uz/ru/en, request submission wired
into the CRM — with the ERP untouched.

**Architecture:** `server/site/` holds a separate Express app (`createSiteApp`)
started by `server/index.js` on `SITE_PORT` (default 8001). It renders HTML
server-side from JS template literals, reads only published content through
whitelisted read models, and never touches `/api/db`, `/api/rpc`, or sessions.
One additive migration (`083_website.sql`) adds the publication-overlay and
request tables.

**Tech Stack:** Node ESM, Express 5, better-sqlite3, node:test. No new
dependencies. No build step.

**Spec:** `docs/specs/2026-09-05-website-module-design.md`

## Global Constraints

- Git: a local repo was initialized at execution time (baseline `bb3a7ea`,
  branch `website-w1`). Commit at the end of every task with a
  `feat(website): ...` message. `data/`, `node_modules/`, `backups/` are
  ignored — never force-add them.
- **This is a live production folder** (`data/easymed.db` is the real clinic
  DB). Tests must use `openDb(':memory:')` + `migrate(db)` only. Never open
  `data/easymed.db` in a test. Never write to `data/` except via the running
  server's own code paths.
- Migration file name: `083_website.sql` (highest existing is 082; the
  migrate.js regex requires `NNN_name.sql`).
- All timestamps UTC ISO-8601 via `strftime('%Y-%m-%dT%H:%M:%SZ','now')`
  (house default in every table).
- Comments in migrations and server code follow house style: Russian, with a
  `WEBSITE_V1` feature tag.
- Error responses on the site app's JSON endpoints use the house envelope
  `{ error: { code, message } }`.
- Languages: `uz` (default), `ru`, `en`.
- Test runner: `npm test` runs everything; a single file runs with
  `node --experimental-vm-modules --test server/site/<file>.test.js`
  (run from the project root, `c:\Program Files\easymed.uz`).
- Do not modify any existing table, trigger, or route. Only `server/index.js`
  (add the second listener) and `server/routes/storage.js` (add `'website'`
  to `BUCKETS`) may be edited, exactly as specified in their tasks.
- The dev machine has internet; the deployed clinic may not. All site assets
  (fonts, CSS, JS) must be local files under `public/site/`.
- **MOBILE-FIRST IS MANDATORY** (user: ~90% of visitors are on phones). CSS
  base styles ARE the phone layout; desktop is layered on with
  `@media (min-width: 720px)` / `(min-width: 900px)` only — never the
  reverse. Every page: `<meta name="viewport" content="width=device-width,
  initial-scale=1">`, no horizontal scroll at 360 px, tap targets ≥ 44 px,
  form inputs ≥ 16 px font (prevents iOS zoom), `type="tel"` with
  `inputmode="tel"` for phone, native `type="date"`. Images get explicit
  `width`/`height` and `loading="lazy"` below the fold. The sticky bottom
  action bar is the primary mobile conversion surface.

---

### Task 1: Migration `083_website.sql` + tests

**Files:**
- Create: `server/db/migrations/083_website.sql`
- Test: `server/db/migrations/083.test.js`

**Interfaces:**
- Produces: tables `website_settings` (singleton id=1, `settings` JSON TEXT),
  `website_doctors`, `website_services`, `website_departments`,
  `website_testimonials`, `website_faq`, `website_posts`, `website_requests`,
  `website_sessions`, `website_pageviews`, `website_stats_daily` — exactly as
  in spec §5. Later tasks rely on the column names below verbatim.

- [ ] **Step 1: Write the failing test** — `server/db/migrations/083.test.js`:

```js
// WEBSITE_V1 (mig 083) — таблицы публичного сайта: оверлей публикации,
// заявки, аналитика. Проверяются свойства, на которых держится безопасность:
// приватные таблицы недостижимы через /api/db, заявка не принимает мусорные
// типы/статусы, настройки — синглтон.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { REGISTRY } from '../schema-registry.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

test('083 создаёт синглтон настроек сайта', () => {
  const db = freshDb();
  const rows = db.prepare('SELECT * FROM website_settings').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 1);
  assert.equal(rows[0].settings, '{}');
  assert.throws(() => db.prepare('INSERT INTO website_settings (id) VALUES (2)').run());
  db.close();
});

test('083 оверлей: published по умолчанию 0, слаг уникален, user_id уникален', () => {
  const db = freshDb();
  db.prepare("INSERT INTO users (username, password_hash) VALUES ('d1','x')").run();
  const uid = db.prepare("SELECT id FROM users WHERE username='d1'").get().id;
  db.prepare("INSERT INTO website_doctors (user_id, slug) VALUES (?, 'aliev')").run(uid);
  const row = db.prepare('SELECT * FROM website_doctors').get();
  assert.equal(row.published, 0, 'ничего не публикуется само по себе');
  assert.equal(row.content, '{}');
  assert.throws(() => db.prepare("INSERT INTO website_doctors (user_id, slug) VALUES (?, 'b')").run(uid),
    'у одного врача не может быть двух публичных профилей');
  db.close();
});

test('083 заявка отвергает неизвестный тип и статус, дефолт new', () => {
  const db = freshDb();
  db.prepare("INSERT INTO website_requests (type, full_name, phone) VALUES ('appointment','Ali','998900000011')").run();
  assert.equal(db.prepare('SELECT status FROM website_requests').get().status, 'new');
  assert.throws(() => db.prepare("INSERT INTO website_requests (type, full_name) VALUES ('spam_bot','X')").run());
  assert.throws(() => db.prepare("UPDATE website_requests SET status='weird'").run());
  db.close();
});

test('приватные таблицы сайта НЕ зарегистрированы в schema-registry', () => {
  for (const t of ['website_settings', 'website_requests', 'website_sessions',
                   'website_pageviews', 'website_stats_daily']) {
    assert.equal(REGISTRY[t], undefined, `${t} не должна быть доступна через /api/db`);
  }
});

test('083 аналитика: pageview требует сессию, rollup — составной ключ', () => {
  const db = freshDb();
  db.prepare("INSERT INTO website_sessions (id, day, first_seen, last_seen) VALUES ('s1','2026-09-05','2026-09-05T10:00:00Z','2026-09-05T10:00:00Z')").run();
  db.prepare("INSERT INTO website_pageviews (session_id, path, page_type) VALUES ('s1','/uz/','home')").run();
  db.prepare("INSERT INTO website_stats_daily (day, metric, key, value) VALUES ('2026-09-05','pageviews','/uz/',3)").run();
  assert.throws(() => db.prepare("INSERT INTO website_stats_daily (day, metric, key, value) VALUES ('2026-09-05','pageviews','/uz/',9)").run(),
    'один день+метрика+ключ — одна строка');
  db.close();
});

test('083 идемпотентна при повторном прогоне мигратора', () => {
  const db = freshDb();
  migrate(db);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM website_settings').get().c, 1);
  db.close();
});
```

- [ ] **Step 2: Run it, verify it fails** with "no such table: website_settings":
  `node --experimental-vm-modules --test server/db/migrations/083.test.js`

- [ ] **Step 3: Write the migration** — `server/db/migrations/083_website.sql`:

```sql
-- WEBSITE_V1 (слайс 1) — публичный сайт клиники.
--
-- Сайт живёт во втором HTTP-слушателе того же процесса (server/site/) и
-- показывает ТОЛЬКО то, что явно опубликовано здесь. Таблицы-оверлеи
-- (website_doctors и т.п.) добавляют к записям ЕРП флаг публикации, слаг и
-- публичный контент по языкам (JSON {"uz":{...},"ru":{...},"en":{...}});
-- сами записи ЕРП не меняются никогда.
--
-- website_settings, website_requests и таблицы аналитики НАМЕРЕННО НЕ
-- РЕГИСТРИРУЮТСЯ в server/db/schema-registry.js (прецедент —
-- telegram_settings): заявки содержат персональные данные, настройки —
-- конфигурацию уведомлений. Путь к ним — только admin-RPC (фаза W2).

CREATE TABLE website_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  -- JSON: { enabled, default_lang, langs, hero, stats, why_us, contact,
  --         social, seo, analytics, notify } — форма в спеке §5.
  settings   TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
INSERT INTO website_settings (id) VALUES (1);

CREATE TABLE website_doctors (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL UNIQUE REFERENCES users(id),
  published        INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  slug             TEXT NOT NULL UNIQUE,
  sort_order       INTEGER NOT NULL DEFAULT 0,
  photo_path       TEXT NOT NULL DEFAULT '',
  experience_years INTEGER,
  langs_spoken     TEXT NOT NULL DEFAULT '',
  -- по языкам: { name, specialty, bio, education, focus }
  content          TEXT NOT NULL DEFAULT '{}',
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE website_services (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id INTEGER NOT NULL UNIQUE REFERENCES services(id),
  published  INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  slug       TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  featured   INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0,1)),
  image_path TEXT NOT NULL DEFAULT '',
  -- по языкам: { name, short_desc, body, preparation }
  content    TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE website_departments (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  department_id INTEGER NOT NULL UNIQUE REFERENCES departments(id),
  published     INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  slug          TEXT NOT NULL UNIQUE,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  image_path    TEXT NOT NULL DEFAULT '',
  content       TEXT NOT NULL DEFAULT '{}',
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE website_testimonials (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  published   INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  author_name TEXT NOT NULL DEFAULT '',
  rating      INTEGER CHECK (rating BETWEEN 1 AND 5),
  content     TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE website_faq (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  published  INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  -- по языкам: { q, a }
  content    TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Новости — фаза W4; таблица заводится сейчас, чтобы схема не менялась
-- под работающим сайтом (тот же приём, что у telegram-миграции 060).
CREATE TABLE website_posts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  published    INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  slug         TEXT NOT NULL UNIQUE,
  cover_path   TEXT NOT NULL DEFAULT '',
  -- по языкам: { title, excerpt, body }
  content      TEXT NOT NULL DEFAULT '{}',
  published_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Входящие заявки с сайта — неизменяемая запись того, что отправил пациент.
-- Заявка-запись дополнительно рождает лид в crm_requests (source='website');
-- ссылка crm_request_id связывает их. Статус здесь — только триаж входящих
-- (new/in_progress/done/spam); операционный конвейер — статус CRM-лида.
CREATE TABLE website_requests (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  type           TEXT NOT NULL CHECK (type IN ('appointment','contact','callback')),
  status         TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_progress','done','spam')),
  full_name      TEXT NOT NULL,
  phone          TEXT NOT NULL DEFAULT '',
  email          TEXT NOT NULL DEFAULT '',
  message        TEXT NOT NULL DEFAULT '',
  service_id     INTEGER REFERENCES services(id),
  doctor_id      INTEGER REFERENCES users(id),
  department_id  INTEGER REFERENCES departments(id),
  preferred_date TEXT,
  preferred_time TEXT NOT NULL DEFAULT '' CHECK (preferred_time IN ('','morning','afternoon','evening')),
  locale         TEXT NOT NULL DEFAULT '',
  page           TEXT NOT NULL DEFAULT '',
  crm_request_id INTEGER REFERENCES crm_requests(id),
  assigned_to    INTEGER REFERENCES users(id),
  staff_notes    TEXT NOT NULL DEFAULT '',
  -- Сырые IP не храним: суточно-солёный хэш достаточен против злоупотреблений.
  ip_hash        TEXT NOT NULL DEFAULT '',
  user_agent     TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_website_requests_status ON website_requests(status, created_at);
CREATE INDEX idx_website_requests_created ON website_requests(created_at);

-- Аналитика: без персональных данных вообще. Сессия — случайный id из
-- первосторонней куки; сырые просмотры чистятся по сроку хранения, суточные
-- свёртки живут вечно (фаза W3 наполняет их).
CREATE TABLE website_sessions (
  id            TEXT PRIMARY KEY,
  day           TEXT NOT NULL,
  first_seen    TEXT NOT NULL,
  last_seen     TEXT NOT NULL,
  pageviews     INTEGER NOT NULL DEFAULT 0,
  entry_path    TEXT NOT NULL DEFAULT '',
  referrer_host TEXT NOT NULL DEFAULT '',
  utm_source    TEXT NOT NULL DEFAULT '',
  utm_medium    TEXT NOT NULL DEFAULT '',
  utm_campaign  TEXT NOT NULL DEFAULT '',
  device        TEXT NOT NULL DEFAULT '',
  lang          TEXT NOT NULL DEFAULT '',
  is_returning  INTEGER NOT NULL DEFAULT 0 CHECK (is_returning IN (0,1))
);
CREATE INDEX idx_website_sessions_day ON website_sessions(day);

CREATE TABLE website_pageviews (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES website_sessions(id),
  path       TEXT NOT NULL,
  page_type  TEXT NOT NULL DEFAULT '',
  entity_id  INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_website_pageviews_session ON website_pageviews(session_id);
CREATE INDEX idx_website_pageviews_created ON website_pageviews(created_at);

CREATE TABLE website_stats_daily (
  day    TEXT NOT NULL,
  metric TEXT NOT NULL,
  key    TEXT NOT NULL DEFAULT '',
  value  REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric, key)
);
```

- [ ] **Step 4: Run the test file — PASS.**
- [ ] **Step 5: Run the full suite (`npm test`) — everything green.**

---

### Task 2: Site app skeleton + second listener

**Files:**
- Create: `server/site/app.js`
- Modify: `server/index.js` (add listener after the ERP `server` block, ~L75)
- Test: `server/site/app.test.js`

**Interfaces:**
- Produces: `createSiteApp(db) => express app`. Root-level middleware order:
  `slowLog()`, `compress()`, security headers, then routes. Exports nothing
  else. Later tasks add routes inside `createSiteApp` — each page task states
  its exact mount line.
- Produces: helper `siteError(res, status, code, message)` — JSON envelope for
  the site's API endpoints.

- [ ] **Step 1: Failing test** — `server/site/app.test.js`:

```js
// WEBSITE_V1 — второй слушатель: у публичного сайта нет НИЧЕГО от ЕРП.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { createSiteApp } from './app.js';

export function startSite(prep) {
  const db = openDb(':memory:');
  migrate(db);
  if (prep) prep(db);
  return new Promise((resolve) => {
    const server = createSiteApp(db).listen(0, '127.0.0.1', () => {
      resolve({ db, server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

test('корень отвечает редиректом на язык по умолчанию', async () => {
  const { server, base } = await startSite();
  try {
    const res = await fetch(base + '/', { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/uz/');
  } finally { server.close(); }
});

test('заголовки безопасности стоят на каждом ответе', async () => {
  const { server, base } = await startSite();
  try {
    const res = await fetch(base + '/uz/', { redirect: 'manual' });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
    assert.ok(res.headers.get('referrer-policy'));
  } finally { server.close(); }
});

test('поверхностей ЕРП на сайте не существует', async () => {
  const { server, base } = await startSite();
  try {
    for (const p of ['/admin.html', '/admin', '/users', '/index.html',
                     '/js/admin/permissions.js', '/css/admin.css',
                     '/api/health', '/api/auth/login', '/api/db', '/api/rpc/run_report',
                     '/api/storage/clinic-docs/x', '/api/users']) {
      const res = await fetch(base + p, { redirect: 'manual' });
      assert.equal(res.status, 404, `${p} должен быть 404 на публичном сайте`);
    }
  } finally { server.close(); }
});

test('неизвестная страница — HTML 404 на языке из пути', async () => {
  const { server, base } = await startSite();
  try {
    const res = await fetch(base + '/uz/no-such-page');
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /text\/html/);
  } finally { server.close(); }
});
```

- [ ] **Step 2: Run — FAIL** ("Cannot find module './app.js'").
- [ ] **Step 3: Implement** — `server/site/app.js`:

```js
// WEBSITE_V1 — публичный сайт клиники: отдельный Express-app без сессий,
// без /api/db и /api/rpc. Единственный слушатель, который можно выставлять
// в интернет; ЕРП-порт наружу не открывается никогда (спека §4).
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compress } from '../middleware/compress.js';
import { slowLog } from '../middleware/slow-log.js';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
export const LANGS = ['uz', 'ru', 'en'];
export const DEFAULT_LANG = 'uz';

export function siteError(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

export function createSiteApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.use(slowLog());
  app.use(compress());
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.set('Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
    // HSTS только когда TLS уже снят прокси — на голом LAN-HTTP он вреден.
    if (req.headers['x-forwarded-proto'] === 'https')
      res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use('/api', express.json({ limit: '32kb' }));

  app.get('/', (req, res) => res.redirect(302, `/${DEFAULT_LANG}/`));

  // Статика сайта — СВОЯ папка public/site, не public/ ЕРП: admin.html и
  // js/admin/* не должны существовать на этом слушателе даже случайно.
  app.use('/assets', express.static(path.join(ROOT, 'public', 'site'), {
    setHeaders: (res, fp) => {
      if (/\.(?:css|js|mjs)$/i.test(fp)) res.setHeader('Cache-Control', 'no-cache');
      else res.setHeader('Cache-Control', 'public, max-age=604800');
    },
  }));

  // <-- страницы (задачи 6–11) монтируются здесь, до 404 -->

  app.use((req, res) => {
    const m = /^\/(uz|ru|en)(\/|$)/.exec(req.path);
    res.status(404).type('html').send(renderNotFoundStub(m ? m[1] : DEFAULT_LANG));
  });
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error('[site error]', err.stack || err);
    if (res.headersSent) return next(err);
    if (req.path.startsWith('/api/')) {
      return siteError(res, status, status >= 500 ? 'internal' : 'bad_request',
        status >= 500 ? 'Server error.' : 'Malformed request.');
    }
    res.status(status).type('html').send(renderNotFoundStub(DEFAULT_LANG));
  });
  return app;
}

// Заглушка до задачи 5 (layout); задача 5 заменяет её импортом notfound.js.
function renderNotFoundStub(lang) {
  return `<!doctype html><html lang="${lang}"><body><h1>404</h1></body></html>`;
}
```

- [ ] **Step 4: Run test file — PASS.**
- [ ] **Step 5: Wire the listener** — in `server/index.js`, add after the ERP
  `server.on('error', ...)` block (import `createSiteApp` at the top):

```js
// WEBSITE_V1 — публичный сайт: второй слушатель в том же процессе.
// SITE_PORT=0 выключает сайт полностью; наружу открывается только этот порт.
const SITE_PORT = Number(process.env.SITE_PORT ?? 8001);
if (SITE_PORT > 0) {
  const site = createSiteApp(db).listen(SITE_PORT, '0.0.0.0', () => {
    console.log(`  Public website:  http://localhost:${SITE_PORT}`);
  });
  site.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Public website not started: port ${SITE_PORT} is already in use.`);
      return; // сайт — необязательная часть; ЕРП продолжает работать
    }
    throw err;
  });
}
```

- [ ] **Step 6: Full suite green (`npm test`).**

---

### Task 3: i18n helpers + UI dictionaries

**Files:**
- Create: `server/site/i18n.js`
- Test: `server/site/i18n.test.js`

**Interfaces:**
- Produces: `t(lang, key) => string` (dot-keys, fallback uz→ru→key),
  `pickContent(jsonText, lang) => object` (parses entity `content` JSON,
  returns the requested language object merged over the fallback chain
  `lang → uz → ru → en`, `{}` on garbage), `langUrl(lang, path)`,
  `otherLangs(lang)`.
- Dictionary keys used by every page task (define all of them now):
  `nav.home nav.doctors nav.services nav.departments nav.about nav.contact
  nav.appointment cta.book cta.call cta.directions cta.all_doctors
  cta.all_services cta.learn_more form.name form.phone form.email form.message
  form.service form.doctor form.any_doctor form.date form.time form.morning
  form.afternoon form.evening form.submit form.sent_title form.sent_text
  form.error form.required form.phone_invalid section.services section.doctors
  section.departments section.testimonials section.faq section.why_us
  section.contacts footer.rights notfound.title notfound.text price.from
  minutes years_exp langs_label`.
  Values: uz (Latin), ru, en — write real, natural clinic copy, not
  machine-literal translations.

- [ ] **Step 1: Failing test** — `server/site/i18n.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { t, pickContent, langUrl, otherLangs } from './i18n.js';

test('t: все три языка отвечают на каждый ключ формы', () => {
  for (const lang of ['uz', 'ru', 'en']) {
    for (const key of ['form.name', 'form.phone', 'form.submit', 'cta.book', 'nav.doctors']) {
      const v = t(lang, key);
      assert.ok(v && v !== key, `${lang}:${key} должен быть переведён`);
    }
  }
});

test('t: неизвестный ключ возвращает сам ключ, не падает', () => {
  assert.equal(t('uz', 'no.such.key'), 'no.such.key');
});

test('pickContent: цепочка фолбэков и устойчивость к мусору', () => {
  const json = JSON.stringify({ ru: { name: 'Хирургия', body: 'Т' }, uz: { name: 'Jarrohlik' } });
  assert.equal(pickContent(json, 'uz').name, 'Jarrohlik');
  assert.equal(pickContent(json, 'uz').body, 'Т', 'недостающее поле берётся из другого языка');
  assert.equal(pickContent(json, 'en').name, 'Jarrohlik', 'en падает на uz');
  assert.deepEqual(pickContent('not json', 'uz'), {});
  assert.deepEqual(pickContent(null, 'uz'), {});
});

test('langUrl и otherLangs', () => {
  assert.equal(langUrl('ru', '/uz/doctors/aliev'), '/ru/doctors/aliev');
  assert.deepEqual(otherLangs('uz'), ['ru', 'en']);
});
```

- [ ] **Step 2: Run — FAIL.**
- [ ] **Step 3: Implement** `server/site/i18n.js` — structure:

```js
// WEBSITE_V1 — словари интерфейса сайта. Контент сущностей живёт в БД
// (content JSON по языкам); здесь только слова самого интерфейса.
import { LANGS, DEFAULT_LANG } from './app.js';

const DICT = {
  uz: { nav: { home: 'Bosh sahifa', doctors: 'Shifokorlar', /* ... все ключи ... */ },
        form: { /* ... */ }, cta: { /* ... */ }, section: { /* ... */ },
        footer: { /* ... */ }, notfound: { /* ... */ },
        price: { from: '...' }, minutes: 'daqiqa', years_exp: 'yil tajriba', langs_label: 'Tillar' },
  ru: { /* полный зеркальный набор */ },
  en: { /* полный зеркальный набор */ },
};

function dig(obj, key) { return key.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), obj); }

export function t(lang, key) {
  return dig(DICT[lang], key) ?? dig(DICT.uz, key) ?? dig(DICT.ru, key) ?? key;
}

export function pickContent(jsonText, lang) {
  let all = {};
  try { const p = JSON.parse(jsonText || '{}'); if (p && typeof p === 'object') all = p; } catch {}
  const chain = [lang, 'uz', 'ru', 'en'];
  const out = {};
  for (const l of chain.reverse()) Object.assign(out, {});
  // порядок: от самого дальнего фолбэка к запрошенному языку
  for (const l of ['en', 'ru', 'uz']) if (l !== lang && all[l]) Object.assign(out, onlyStrings(all[l]));
  if (all[lang]) Object.assign(out, onlyStrings(all[lang]));
  return out;
}
function onlyStrings(o) {
  const r = {};
  for (const [k, v] of Object.entries(o || {})) if (typeof v === 'string') r[k] = v;
  return r;
}

export function langUrl(lang, path) { return path.replace(/^\/(uz|ru|en)(?=\/|$)/, '/' + lang); }
export function otherLangs(lang) { return LANGS.filter((l) => l !== lang); }
```

  Fill **every** dictionary key listed in Interfaces for all three languages
  with natural clinic copy (e.g. uz `cta.book: "Qabulga yozilish"`,
  ru `"Записаться на приём"`, en `"Book an appointment"`).

- [ ] **Step 4: Test file PASS; Step 5: full suite green.**

---

### Task 4: Content read models

**Files:**
- Create: `server/site/content.js`
- Test: `server/site/content.test.js`

**Interfaces:**
- Consumes: tables from Task 1; `pickContent` from Task 3.
- Produces (all take `(db)` first; all return plain objects with ONLY the
  fields listed — this whitelist is the security boundary):
  - `getSettings(db) => object` — parsed `website_settings.settings` merged
    over defaults `{ default_lang:'uz', langs:['uz','ru','en'], hero:{},
    stats:[], why_us:[], contact:{}, social:{}, seo:{}, notify:{} }`; falls
    back `contact.phone/address` from `doc_settings` row when absent.
  - `publishedDoctors(db) => [{ id, slug, photo_path, experience_years,
    langs_spoken, sort_order, content }]` (content = raw JSON text; pages
    apply `pickContent`).
  - `doctorBySlug(db, slug) => row | undefined` (same fields + `user_id` for
    join use only — never rendered).
  - `publishedServices(db) => [{ id, slug, featured, image_path, sort_order,
    content, price, duration_minutes, department_id }]` (price/duration
    joined live from `services`).
  - `serviceBySlug(db, slug)`, `publishedDepartments(db)`,
    `departmentBySlug(db, slug)`, `departmentDoctors(db, department_id)`,
    `departmentServices(db, department_id)`, `publishedTestimonials(db)`,
    `publishedFaq(db)`.
  - `invalidateContentCache()` — clears the 30 s TTL cache (tests + W2 admin
    saves call it).

- [ ] **Step 1: Failing test** — `server/site/content.test.js`. Include a
  shared seed helper other test files will import:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import * as content from './content.js';

export function seedSite(db) {
  db.prepare("INSERT INTO users (username, password_hash, full_name, role, specialty, phone) VALUES ('doc1','x','Алиев Шерзод','doctor','Кардиолог','+998 90 000 00 21')").run();
  db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES ('doc2','x','Скрытый Врач','doctor')").run();
  db.prepare("INSERT INTO departments (name, kind) VALUES ('Кардиология','clinical')").run();
  db.prepare("INSERT INTO services (name, price, duration_minutes, department_id) VALUES ('ЭКГ', 50000, 15, 1)").run();
  db.prepare("INSERT INTO services (name, price) VALUES ('Секретная услуга', 1)").run();
  const d1 = db.prepare("SELECT id FROM users WHERE username='doc1'").get().id;
  db.prepare(`INSERT INTO website_doctors (user_id, published, slug, experience_years, content)
              VALUES (?, 1, 'aliev-sherzod', 12, '{"uz":{"name":"Aliyev Sherzod","specialty":"Kardiolog"},"ru":{"name":"Алиев Шерзод","specialty":"Кардиолог","bio":"Опытный кардиолог."}}')`).run(d1);
  db.prepare(`INSERT INTO website_services (service_id, published, featured, slug, content)
              VALUES (1, 1, 1, 'ekg', '{"ru":{"name":"ЭКГ","short_desc":"Электрокардиограмма"}}')`).run();
  db.prepare(`INSERT INTO website_departments (department_id, published, slug, content)
              VALUES (1, 1, 'kardiologiya', '{"ru":{"name":"Кардиология"}}')`).run();
  db.prepare(`INSERT INTO website_faq (published, sort_order, content) VALUES (1, 1, '{"ru":{"q":"Как записаться?","a":"Через сайт."}}')`).run();
  db.prepare(`INSERT INTO website_testimonials (published, author_name, rating, content) VALUES (1, 'Малика', 5, '{"ru":{"text":"Отличная клиника."}}')`).run();
  db.prepare(`UPDATE website_settings SET settings = '{"hero":{"uz":{"title":"Sog'' + 'liq"},"ru":{"title":"Здоровье"}},"contact":{"phone":"+998 71 200 00 00"}}'`).run();
  return { d1 };
}

function freshDb() { const db = openDb(':memory:'); migrate(db); content.invalidateContentCache(); return db; }

test('published-модели видят только опубликованное', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  const docs = content.publishedDoctors(db);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].slug, 'aliev-sherzod');
  assert.equal(content.publishedServices(db).length, 1, 'неопубликованная услуга невидима');
  db.close();
});

test('строки моделей не содержат ничего, кроме белого списка полей', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  const doc = content.publishedDoctors(db)[0];
  const allowed = ['id', 'slug', 'photo_path', 'experience_years', 'langs_spoken', 'sort_order', 'content'];
  for (const k of Object.keys(doc)) assert.ok(allowed.includes(k), `лишнее поле у врача: ${k}`);
  const svc = content.publishedServices(db)[0];
  assert.equal(svc.price, 50000);
  assert.equal(svc.duration_minutes, 15);
  assert.ok(!('code' in svc) && !('ref_low' in svc), 'внутренние поля услуги не выходят наружу');
  db.close();
});

test('serviceBySlug/doctorBySlug: только опубликованные, иначе undefined', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  assert.ok(content.serviceBySlug(db, 'ekg'));
  assert.equal(content.serviceBySlug(db, 'missing'), undefined);
  db.prepare('UPDATE website_services SET published = 0').run();
  content.invalidateContentCache();
  assert.equal(content.serviceBySlug(db, 'ekg'), undefined);
  db.close();
});

test('getSettings: дефолты + фолбэк контактов из doc_settings', () => {
  const db = freshDb();
  db.prepare("UPDATE doc_settings SET clinic_name='Клиника', phone='+998 71 123 45 67', address='Ташкент' WHERE id=1").run();
  content.invalidateContentCache();
  const s = content.getSettings(db);
  assert.equal(s.default_lang, 'uz');
  assert.equal(s.contact.phone, '+998 71 123 45 67');
  assert.equal(s.clinic_name, 'Клиника');
  db.close();
});

test('кэш: повторное чтение не ходит в БД, invalidate сбрасывает', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  assert.equal(content.publishedDoctors(db).length, 1);
  db.prepare('UPDATE website_doctors SET published = 0').run();
  assert.equal(content.publishedDoctors(db).length, 1, 'TTL-кэш ещё держит старое');
  content.invalidateContentCache();
  assert.equal(content.publishedDoctors(db).length, 0);
  db.close();
});
```

- [ ] **Step 2: Run — FAIL.**
- [ ] **Step 3: Implement** `server/site/content.js`. Pattern:

```js
// WEBSITE_V1 — читающие модели сайта. ЕДИНСТВЕННОЕ место, где сайт трогает
// БД для контента. Каждый SELECT перечисляет колонки явно — это и есть
// граница безопасности: у users наружу не выходит НИЧЕГО, кроме id
// (имя/специальность врача берутся из website_doctors.content).
const TTL_MS = 30_000;
let cache = new Map();
export function invalidateContentCache() { cache = new Map(); }
function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = fn();
  cache.set(key, { exp: Date.now() + TTL_MS, val });
  return val;
}

export function getSettings(db) {
  return cached('settings', () => {
    let s = {};
    try { s = JSON.parse(db.prepare('SELECT settings FROM website_settings WHERE id=1').get()?.settings || '{}'); } catch {}
    const doc = db.prepare('SELECT clinic_name, address, phone, email FROM doc_settings WHERE id=1').get() || {};
    return {
      default_lang: 'uz', langs: ['uz', 'ru', 'en'],
      hero: {}, stats: [], why_us: [], seo: {}, social: {}, notify: {},
      ...s,
      clinic_name: doc.clinic_name || '',
      contact: { phone: doc.phone || '', address: doc.address || '', email: doc.email || '', ...(s.contact || {}) },
    };
  });
}

export function publishedDoctors(db) {
  return cached('doctors', () => db.prepare(`
    SELECT id, slug, photo_path, experience_years, langs_spoken, sort_order, content
      FROM website_doctors WHERE published = 1
     ORDER BY sort_order, id`).all());
}
// ... остальные модели по тому же образцу; serviceBySlug присоединяет
// services (price, duration_minutes, department_id) LEFT JOIN по service_id.
```

  Implement every function in the interface list. `departmentDoctors` joins
  `website_doctors` → `users.department_id`; `departmentServices` joins
  `website_services` → `services.department_id` (published only, both).
- [ ] **Step 4: Test file PASS; Step 5: full suite green.**

---

### Task 5: Design system + layout + 404

**Files:**
- Create: `public/site/site.css`, `public/site/site.js`,
  `public/site/fonts/` (Manrope woff2, 400/600/800, Latin+Cyrillic subsets),
  `server/site/render/layout.js`, `server/site/render/notfound.js`
- Modify: `server/site/app.js` (replace `renderNotFoundStub` with the real
  `renderNotFound` import)
- Test: `server/site/render/layout.test.js`

**Interfaces:**
- Produces: `esc(s)` (HTML-escape `& < > " '`), and
  `page({ db, lang, path, title, description, body, jsonLd, noindex }) =>
  html string` — full document: `<!doctype html>`, `<html lang>`, meta +
  OG tags, hreflang alternates for all three langs + `x-default`, canonical
  (path-based, no host until domain arrives — use relative canonicals only
  when `settings.seo.base_url` is empty), `/assets/site.css`, header with
  nav (keys `nav.*` from Task 3) + language switcher + phone + CTA button,
  `<main>{body}</main>`, footer (clinic name, address, phone, social links,
  `footer.rights`), sticky mobile action bar (Call / Book / Directions),
  `/assets/site.js` deferred.
- Produces: `renderNotFound(db, lang)` — branded 404 using `notfound.*` keys.

- [ ] **Step 1: Failing test** — `server/site/render/layout.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { esc, page } from './layout.js';
import { invalidateContentCache } from '../content.js';

test('esc обезвреживает HTML', () => {
  assert.equal(esc(`<img src=x onerror="a('b')">`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;');
});

test('page: полный документ с hreflang, языком и без утечек', () => {
  const db = openDb(':memory:'); migrate(db); invalidateContentCache();
  const html = page({ db, lang: 'ru', path: '/ru/doctors', title: 'Врачи <script>', description: 'x', body: '<p>тело</p>' });
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<html lang="ru"/);
  assert.match(html, /name="viewport" content="width=device-width, initial-scale=1"/,
    'мобильный viewport обязателен — 90% посетителей с телефона');
  assert.match(html, /hreflang="uz"/);
  assert.match(html, /hreflang="en"/);
  assert.match(html, /hreflang="x-default"/);
  assert.ok(!html.includes('Врачи <script>'), 'title экранируется');
  assert.ok(html.includes('<p>тело</p>'), 'body вставляется как есть');
  assert.ok(!/admin|emsid|supabase/i.test(html), 'ничего внутреннего в разметке');
  db.close();
});
```

- [ ] **Step 2: Run — FAIL. Step 3: Implement.**
  - `layout.js`: build `esc` with a replace map; `page()` pulls
    `getSettings(db)` for clinic name/phone/social; nav links
    `/{lang}/`, `/{lang}/doctors`, `/{lang}/services`, `/{lang}/departments`,
    `/{lang}/about`, `/{lang}/contact`; CTA → `/{lang}/appointment`.
  - `site.css` design system (own token set, NOT admin.css):
    - Tokens: `--brand:#167873; --brand-600:#116560; --brand-050:#e8f4f2;
      --ink:#132125; --ink-2:#3f565b; --line:#dce8e6; --bg:#ffffff;
      --bg-soft:#f4f9f8; --amber:#c9972c; --radius:14px; --radius-lg:22px;
      --shadow:0 10px 30px rgba(19,33,37,.08); --maxw:1140px`.
    - `@font-face` Manrope 400/600/800 from `/assets/fonts/` with
      `font-display:swap`; body stack `Manrope,'Segoe UI',system-ui,sans-serif`.
    - Fluid type scale via `clamp()`; components: `.container`, `.btn`
      (+`.btn-primary`, `.btn-ghost`, `.btn-lg`), `.card`, `.grid-3`/`.grid-4`
      (collapse to 1 col under 720px), `.section` + `.section-head`, `.badge`,
      `.hero`, `.stat`, `.form-field` (label+input+error state), `.site-header`
      (sticky), `.site-footer`, `.mobile-bar` (fixed bottom, hidden ≥ 900px),
      `.doctor-card` (photo or initials-avatar block), `.testimonial`,
      `.faq-item` (`<details>`), `.lang-switch`.
    - `prefers-reduced-motion: reduce` disables all transitions.
  - Fonts step: download Manrope subsets once on the dev machine:
    `curl` the css2 URL `https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;800&subset=latin,cyrillic&display=swap`
    with a browser User-Agent, extract the woff2 URLs, save as
    `public/site/fonts/manrope-{400,600,800}.woff2`. If download fails,
    ship without the files — the stack falls back to Segoe UI and a comment
    in site.css notes the retry.
  - `site.js` (vanilla, < 100 lines): mobile nav toggle, smooth-scroll for
    same-page anchors, appointment form enhancement hook (Task 10),
    FAQ `<details>` needs no JS.
  - `notfound.js`: `renderNotFound(db, lang)` → `page({...})` with a big 404,
    `notfound.title/text`, buttons home + appointment.
  - In `app.js`, replace the 404/error stub with `renderNotFound`.
- [ ] **Step 4: Test file PASS. Step 5: Full suite green.**

---

### Task 6: Home page

**Files:**
- Create: `server/site/render/home.js`
- Modify: `server/site/app.js` (mount `GET /:lang(uz|ru|en)/` before the 404)
- Test: `server/site/render/home.test.js`

**Interfaces:**
- Consumes: `page`, `esc` (Task 5), content models (Task 4), `t`,
  `pickContent` (Task 3).
- Produces: `renderHome(db, lang) => html`. Mount:
  `app.get('/:lang(uz|ru|en)/', (req, res) => res.type('html').send(renderHome(db, req.params.lang)));`

- [ ] **Step 1: Failing test** — `home.test.js` (uses `startSite` from Task 2's
  app.test.js and `seedSite` from Task 4's content.test.js):

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { startSite } from '../app.test.js';
import { seedSite } from '../content.test.js';
import { invalidateContentCache } from '../content.js';

test('главная: секции из настроек и только опубликованный контент', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/ru/');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Здоровье/, 'hero из настроек');
    assert.match(html, /Алиев Шерзод/, 'опубликованный врач на главной');
    assert.match(html, /ЭКГ/, 'featured-услуга на главной');
    assert.match(html, /Отличная клиника/, 'отзыв');
    assert.match(html, /Как записаться\?/, 'FAQ');
    assert.ok(!html.includes('Скрытый Врач'), 'неопубликованный врач невидим');
    assert.ok(!html.includes('Секретная услуга'), 'неопубликованная услуга невидима');
  } finally { server.close(); }
});

test('главная на пустой БД рендерится без ошибок (мягкий «скоро»)', async () => {
  const { server, base } = await startSite();
  invalidateContentCache();
  try {
    const res = await fetch(base + '/uz/');
    assert.equal(res.status, 200);
  } finally { server.close(); }
});
```

- [ ] **Step 2: FAIL. Step 3: Implement `renderHome`** — sections in order,
  each rendered only when it has data: hero (settings.hero[lang] via
  `pickContent(JSON.stringify(settings.hero), lang)` or direct lang pick;
  fallback title = clinic name; CTAs book + services), stats row
  (settings.stats), featured services (`featured=1`, else first 6), doctors
  strip (first 8 by sort), departments grid, why_us, testimonials,
  FAQ (`<details>`), contact block (phone/address/map embed if
  `settings.contact.map_embed` — insert as-is inside a fixed-size wrapper,
  it is admin-provided), final CTA band. Empty DB → hero with clinic name +
  contact only.
- [ ] **Step 4: PASS. Step 5: Full suite green.**

---

### Task 7: Doctors list + doctor profile

**Files:**
- Create: `server/site/render/doctors.js` (both pages)
- Modify: `server/site/app.js` (mount both routes)
- Test: `server/site/render/doctors.test.js`

**Interfaces:**
- Produces: `renderDoctors(db, lang)`, `renderDoctor(db, lang, slug) =>
  html | null` (null → caller 404s). Mounts:

```js
app.get('/:lang(uz|ru|en)/doctors', (req, res) => res.type('html').send(renderDoctors(db, req.params.lang)));
app.get('/:lang(uz|ru|en)/doctors/:slug', (req, res) => {
  const html = renderDoctor(db, req.params.lang, req.params.slug);
  if (!html) return res.status(404).type('html').send(renderNotFound(db, req.params.lang));
  res.type('html').send(html);
});
```

- [ ] **Step 1: Failing test** — list shows published doctor with specialty
  from content JSON; profile page 200 for `aliev-sherzod` with bio, includes
  "Записаться" CTA linking `/ru/appointment?doctor=aliev-sherzod`; unknown
  slug → 404; unpublished (flip flag + invalidate) → 404; page contains
  Physician JSON-LD `"@type":"Physician"`.
- [ ] **Step 2: FAIL. Step 3: Implement.** List: grid of `.doctor-card`
  (photo `/media/<photo_path>` when set, else initials avatar div; name,
  specialty, experience_years + `t(lang,'years_exp')`, langs_spoken badges).
  Profile: hero row (photo, name, specialty, experience, langs, book CTA),
  bio/education/focus sections (each only if present), Physician JSON-LD via
  Task 11's `jsonLd` param — until Task 11 lands, inline a
  `<script type="application/ld+json">` built with `JSON.stringify` here and
  move it in Task 11.
- [ ] **Step 4: PASS. Step 5: Full suite green.**

---

### Task 8: Services + service detail + departments + department detail

**Files:**
- Create: `server/site/render/services.js`, `server/site/render/departments.js`
- Modify: `server/site/app.js` (mount 4 routes, same shape as Task 7)
- Test: `server/site/render/services.test.js`

**Interfaces:**
- Produces: `renderServices(db, lang)` (grouped by department when the
  department is published, "other" group otherwise), `renderService(db, lang,
  slug) | null` (name, short_desc, body, preparation, price formatted with
  thousands spaces + `сум/so'm/UZS` per lang, duration + `t(lang,'minutes')`,
  department link, book CTA `/{lang}/appointment?service=<slug>`),
  `renderDepartments(db, lang)`, `renderDepartment(db, lang, slug) | null`
  (description + its published doctors + its published services).

- [ ] **Step 1: Failing test** — mirrors Task 7's: list shows ЭКГ with price
  "50 000"; detail 200 with duration "15"; unknown/unpublished slug → 404;
  department page shows the department's doctor and service; unpublished
  department slug → 404.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: suite green.**

---

### Task 9: About, contact, FAQ, privacy/terms pages

**Files:**
- Create: `server/site/render/static-pages.js`
- Modify: `server/site/app.js` (mount `/about`, `/contact`, `/faq`,
  `/privacy`, `/terms` under the lang prefix)
- Test: `server/site/render/static-pages.test.js`

**Interfaces:**
- Produces: `renderAbout` (settings.about content + stats + why_us +
  testimonials), `renderContact` (address, phone click-to-call, email,
  working hours from `branches.working_hours` of the first active branch
  formatted per-day, map embed, contact + callback forms posting to
  `/api/requests` with `type=contact|callback`), `renderFaq`,
  `renderLegal(db, lang, kind)` for `privacy|terms` (settings.legal[kind]
  per-lang text rendered as paragraphs; default skeleton text when empty,
  marked for the clinic to replace in W2 admin).

- [ ] **Step 1: Failing test** — contact page contains the phone from
  doc_settings fallback, a `<form` with `name="website"` honeypot input and
  hidden `type` field; faq page renders the seeded question; `/ru/privacy`
  200. **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: green.**

---

### Task 10: Appointment page + request submission + CRM bridge

**Files:**
- Create: `server/site/render/appointment.js`, `server/site/requests.js`,
  `server/site/rate-limit.js`
- Modify: `server/site/app.js` (mount `GET /:lang/appointment`,
  `POST /api/requests`)
- Test: `server/site/requests.test.js`

**Interfaces:**
- Consumes: content models; `siteError`.
- Produces:
  - `renderAppointment(db, lang, query)` — form: service `<select>`
    (published services, preselected via `?service=slug`), doctor `<select>`
    (published doctors + `form.any_doctor`, preselected via `?doctor=slug`),
    date `<input type=date>` (min = today), part-of-day radio
    (morning/afternoon/evening), name, phone, message, honeypot
    `<input name="website" class="hp">` (CSS-hidden), hidden `ts` field
    (epoch ms, set server-side at render), hidden `type=appointment`,
    hidden `lang`, submit. Progressive enhancement: plain POST works
    (no-JS), site.js upgrades to fetch + inline thank-you.
  - `renderThanks(db, lang)` — confirmation page (`form.sent_title/text`).
  - `handleRequest(db, body, meta) => { id }` in `requests.js` — validation +
    the transaction; throws `{ status, code, message }`-shaped errors.
  - `rateLimit({ windowMs, max }) => express middleware` in `rate-limit.js` —
    in-memory token bucket per IP (map bounded to 500 IPs, house pattern from
    `routes/auth.js`).
  - Route wiring in app.js:

```js
app.post('/api/requests', rateLimit({ windowMs: 60_000, max: 5 }), (req, res) => {
  try {
    const out = handleRequest(db, req.body || {}, { ip: req.ip, ua: req.headers['user-agent'] || '' });
    res.json({ data: out });
  } catch (e) {
    siteError(res, e.status || 400, e.code || 'bad_request', e.message || 'Invalid request.');
  }
});
```

- [ ] **Step 1: Failing tests** — `server/site/requests.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { startSite } from './app.test.js';
import { seedSite } from './content.test.js';
import { invalidateContentCache } from './content.js';

const NOW = Date.now();
function goodBody(over = {}) {
  return { type: 'appointment', full_name: 'Test Bemor', phone: '+998 90 000 00 40',
           service: 'ekg', doctor: 'aliev-sherzod', preferred_date: '2026-12-01',
           preferred_time: 'morning', message: 'Salom', lang: 'uz',
           website: '', ts: NOW - 10_000, ...over };
}

test('заявка на приём: website_requests + crm_requests + строка услуг, всё связано', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/api/requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody()) });
    assert.equal(res.status, 200);
    const wr = db.prepare('SELECT * FROM website_requests').get();
    assert.equal(wr.type, 'appointment');
    assert.equal(wr.status, 'new');
    assert.ok(wr.crm_request_id, 'мост в CRM создан');
    const crm = db.prepare('SELECT * FROM crm_requests WHERE id = ?').get(wr.crm_request_id);
    assert.equal(crm.source, 'website');
    assert.equal(crm.status, 'in_process');
    assert.equal(crm.scheduled_date, '2026-12-01');
    const line = db.prepare('SELECT * FROM crm_request_services WHERE request_id = ?').get(crm.id);
    assert.equal(line.status, 'pending');
    assert.ok(line.service_id, 'услуга проставлена');
    assert.ok(line.doctor_id, 'врач проставлен');
    assert.equal(wr.ip_hash.length > 0 && wr.ip_hash.includes('.') === false, true, 'ip хэширован, не хранится сырым');
  } finally { server.close(); }
});

test('contact/callback: только website_requests, без CRM', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/api/requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ type: 'callback', service: '', doctor: '' })) });
    assert.equal(res.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM crm_requests').get().c, 0);
  } finally { server.close(); }
});

test('валидация: имя и телефон обязательны, телефон нормализуется', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    let res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ full_name: '  ' })) });
    assert.equal(res.status, 400);
    res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ phone: '12' })) });
    assert.equal(res.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM website_requests').get().c, 0);
  } finally { server.close(); }
});

test('мусорные слаги услуг/врача не валят заявку, а отбрасываются', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ service: 'DROP TABLE', doctor: 'nobody' })) });
    assert.equal(res.status, 200, 'пациент не должен страдать из-за битой ссылки');
    const wr = db.prepare('SELECT service_id, doctor_id FROM website_requests').get();
    assert.equal(wr.service_id, null);
    assert.equal(wr.doctor_id, null);
  } finally { server.close(); }
});

test('honeypot и слишком быстрая отправка тихо съедаются (200, но spam)', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ website: 'http://spam' })) });
    await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ ts: Date.now() - 500 })) });
    const rows = db.prepare('SELECT status FROM website_requests').all();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.status === 'spam'), 'бот получает 200, заявка помечена spam');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM crm_requests').get().c, 0, 'spam не попадает в CRM');
  } finally { server.close(); }
});

test('rate limit: шестая заявка за минуту с одного IP — 429', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    let last;
    for (let i = 0; i < 6; i++) {
      last = await fetch(base + '/api/requests', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(goodBody()) });
    }
    assert.equal(last.status, 429);
  } finally { server.close(); }
});

test('страница записи: селекты только из опубликованного', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const html = await (await fetch(base + '/ru/appointment')).text();
    assert.match(html, /ЭКГ/);
    assert.ok(!html.includes('Секретная услуга'));
    assert.ok(!html.includes('Скрытый Врач'));
    assert.match(html, /name="website"/, 'honeypot на месте');
  } finally { server.close(); }
});
```

- [ ] **Step 2: FAIL. Step 3: Implement.** `handleRequest` core:

```js
// WEBSITE_V1 — приём заявки. Слаги из формы разрешаются В опубликованные
// id здесь, на сервере; клиентские id не принимаются вообще.
import crypto from 'node:crypto';
import { serviceBySlug, doctorBySlug } from './content.js';
import { phoneKey } from '../../public/js/admin/views/crm-phone-match.js'; // тот же приём, что в db/phone-key.js

const err = (status, code, message) => Object.assign(new Error(message), { status, code });

export function handleRequest(db, body, meta) {
  const type = ['appointment', 'contact', 'callback'].includes(body.type) ? body.type : null;
  if (!type) throw err(400, 'bad_request', 'Unknown request type.');
  const fullName = String(body.full_name || '').trim().slice(0, 200);
  if (!fullName) throw err(400, 'bad_request', 'Name is required.');
  const phoneRaw = String(body.phone || '').trim().slice(0, 32);
  if (phoneKey(phoneRaw).length < 7) throw err(400, 'bad_request', 'Phone is invalid.');
  const message = String(body.message || '').trim().slice(0, 2000);
  const email = String(body.email || '').trim().slice(0, 200);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.preferred_date || '') ? body.preferred_date : null;
  const time = ['morning', 'afternoon', 'evening'].includes(body.preferred_time) ? body.preferred_time : '';
  const lang = ['uz', 'ru', 'en'].includes(body.lang) ? body.lang : '';
  const svc = body.service ? serviceBySlug(db, String(body.service)) : undefined;
  const doc = body.doctor ? doctorBySlug(db, String(body.doctor)) : undefined;
  // Спам-ловушки: боту отвечаем 200, заявку топим в spam и не трогаем CRM.
  const isSpam = String(body.website || '') !== '' ||
    !(Number(body.ts) > 0 && Date.now() - Number(body.ts) >= 3000);
  const day = new Date().toISOString().slice(0, 10);
  const ipHash = crypto.createHash('sha256').update(day + '|' + (meta.ip || '')).digest('hex').slice(0, 24);

  const tx = db.transaction(() => {
    let crmId = null;
    if (type === 'appointment' && !isSpam) {
      const info = db.prepare(`INSERT INTO crm_requests (full_name, phone, source, note, status, service_id, scheduled_date)
        VALUES (?,?,?,?, 'in_process', ?, ?)`).run(fullName, phoneRaw, 'website',
        (message ? message + ' ' : '') + '[сайт' + (lang ? ', ' + lang : '') + ']',
        svc ? svc.service_id : null, date);
      crmId = info.lastInsertRowid;
      db.prepare(`INSERT INTO crm_request_services (request_id, service_id, scheduled_date, status, doctor_id, note)
        VALUES (?,?,?, 'pending', ?, ?)`).run(crmId, svc ? svc.service_id : null, date,
        doc ? doc.user_id : null, time || null);
    }
    const wr = db.prepare(`INSERT INTO website_requests
      (type, status, full_name, phone, email, message, service_id, doctor_id,
       preferred_date, preferred_time, locale, page, crm_request_id, ip_hash, user_agent)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      type, isSpam ? 'spam' : 'new', fullName, phoneRaw, email, message,
      svc ? svc.service_id : null, doc ? doc.user_id : null,
      date, time, lang, String(body.page || '').slice(0, 200), crmId,
      ipHash, String(meta.ua || '').slice(0, 300));
    return { id: wr.lastInsertRowid };
  });
  return tx();
}
```

  **Check before coding:** confirm `crm-phone-match.js` exports `phoneKey`
  for server import exactly the way `server/db/phone-key.js` already imports
  it — copy that import path style. `doctorBySlug` must include `user_id`
  (Task 4 interface). `rate-limit.js`: copy the shape of the per-IP limiter
  in `server/routes/auth.js:9-31` (window array per IP, cap 500 IPs, returns
  429 JSON envelope via `siteError`).
- [ ] **Step 4: PASS. Step 5: Full suite green.**

---

### Task 11: SEO — meta builders, JSON-LD, sitemap, robots

**Files:**
- Create: `server/site/seo.js`
- Modify: `server/site/app.js` (mount `/sitemap.xml`, `/robots.txt`),
  `server/site/render/layout.js` (accept + emit `jsonLd`),
  `server/site/render/doctors.js` / `services.js` / `home.js` (pass jsonLd)
- Test: `server/site/seo.test.js`

**Interfaces:**
- Produces: `orgJsonLd(db, lang)` (MedicalOrganization: name, address, phone,
  from settings), `physicianJsonLd(doc, c, lang)`, `serviceJsonLd(svc, c,
  lang)`, `faqJsonLd(items, lang)`, `sitemapXml(db)` (all published slugs ×
  3 langs, home/list pages; absolute URLs only when `settings.seo.base_url`
  set, else path-relative entries are omitted and sitemap lists nothing —
  test both), `robotsTxt(db)` (allow all + `Sitemap:` line when base_url set).

- [ ] **Step 1: Failing test** — sitemap contains
  `<loc>https://example.uz/ru/doctors/aliev-sherzod</loc>` after setting
  `settings.seo.base_url='https://example.uz'` + invalidate; robots.txt 200
  text/plain; doctor page contains `"@type":"Physician"`; home contains
  `"@type":"MedicalOrganization"`; unpublished entities absent from sitemap.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: green.**

---

### Task 12: Public media route + storage bucket

**Files:**
- Modify: `server/routes/storage.js` (BUCKETS set: add `'website'` — one
  line; the comment gains: `// 'website' — картинки публичного сайта; отдача
  наружу идёт через GET /media сайта, а не через этот авторизованный маршрут`)
- Modify: `server/site/app.js` (mount `GET /media/*`)
- Test: `server/site/media.test.js`

**Interfaces:**
- Produces: `GET /media/<path>` on the site app serving files from
  `data/storage/website/<path>`; extension whitelist
  `png|jpg|jpeg|webp|gif|svg`; `Cache-Control: public, max-age=86400`;
  404 (site HTML) on anything else. Reuses the `safeResolve` idea from
  `routes/storage.js`: reject segments `.`/`..`/containing `\`, verify the
  resolved path stays inside the bucket dir.

- [ ] **Step 1: Failing test** — write a temp png into a temp storage dir
  (the test passes a `mediaDir` override: give `createSiteApp(db, { mediaDir })`
  an options param defaulting to `ROOT/data/storage/website`); GET it → 200
  `image/png`; `GET /media/../../../server/index.js` → 404;
  `GET /media/x.txt` → 404; upload via authorized ERP `/api/storage/website/...`
  still works (existing storage tests keep passing).
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: green.**

---

### Task 13: Security regression suite + W1 wrap-up

**Files:**
- Create: `server/site/security.test.js`
- Modify: `docs/specs/2026-09-05-website-module-design.md` (status note:
  "W1 implemented <date>")

**Interfaces:** none produced; this task locks the boundary.

- [ ] **Step 1: Write the suite** — seed a DB with a real-looking patient
  (`full_name='Иванов Секрет'`, phone), a staff row with `phone`, `email`,
  `salary_fixed=9999999`, `password_hash='SECRETHASH'`, plus `seedSite`.
  Fetch EVERY public page (`/`, home, doctors, doctor, services, service,
  departments, department, about, contact, faq, appointment, privacy, terms,
  sitemap, robots, 404) in all three langs and assert the response text never
  contains: `SECRETHASH`, the staff phone/email/salary value, the patient
  name, `emsid`, `mrn`, `P-26-`. Assert every HTML response carries the CSP
  header AND the mobile viewport meta tag (mobile-first constraint). Assert
  `POST /api/requests` with a 40 KB body → 4xx (body cap).
  Assert `express.static` for `/assets` cannot serve `../../admin.html`.
- [ ] **Step 2: Run — must PASS immediately** (it verifies, not drives, the
  boundary; any failure is a real leak — fix the leak, never the test).
- [ ] **Step 3: `npm test` — entire suite green.**
- [ ] **Step 4: Manual smoke** — `npm start` is NOT run by the agent against
  the live DB; instead note in the summary that the operator should restart
  Easy-Med to apply migration 083 and see the site on
  `http://localhost:8001/` (or `SITE_PORT`).

---

## Self-review notes

- Spec coverage W1: topology (§4→T2), data (§5→T1), requests+CRM (§6→T10),
  pages/design/i18n (§7→T3–T9), SEO (§7→T11), media (§8/§11→T12), security
  tests (§11/§15→T13). Analytics beacon, admin views, reports, Telegram
  notify are W2/W3 plans by design.
- Type consistency: `createSiteApp(db, opts?)` (T12 adds the optional
  `mediaDir`); `renderNotFound(db, lang)` used by T2 (via replacement in T5),
  T7, T8; content model field lists in T4 match what T7/T8/T10 read
  (`doctorBySlug().user_id` consumed by T10).
- The two cross-file test imports (`startSite` from `app.test.js`, `seedSite`
  from `content.test.js`) are deliberate named exports — node:test files are
  ESM modules and export fine.
