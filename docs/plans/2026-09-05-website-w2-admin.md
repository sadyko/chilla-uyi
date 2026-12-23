# Website Module W2 — ERP Admin: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Manage the public website from inside EasyMed — a `website`
permission key, section-gated admin RPCs, a Website settings area (content,
publish toggles, media), a website-requests inbox with sidebar badge — all
native to the ERP's patterns.

**Architecture:** All admin access to website data goes through NEW
section-gated RPCs in `server/services/rpc/website.js` (the
`custdev`/`telegram` house pattern). **`server/db/schema-registry.js` is NOT
touched** (W2 ruling: a concurrent workstream holds uncommitted changes
there, and RPC-only access is also the tighter security posture — website
tables stay unreachable via `/api/db`, like `telegram_settings`). The admin
UI is two new top-level routes (`website-settings`, `website-requests`)
reached from a sidebar entry; the one-line Settings-hub tile is DEFERRED
(same workstream holds `settings-hub.js`).

**Tech Stack:** Node ESM, Express 5, better-sqlite3, node:test, vanilla JS
admin views (house `h()`/`ui.js` atoms). No new dependencies.

**Spec:** `docs/specs/2026-09-05-website-module-design.md` (§8 Admin, §9
Notifications; W1 landed the tables and site).

## Global Constraints

- Branch `website-w1`, live production folder. Tests: `openDb(':memory:')` +
  `migrate(db)` only; never open `data/easymed.db`; never `npm start`.
- **NEVER stage, edit, or revert these foreign-workstream files:**
  `public/js/admin/views/{reports-hub,services,settings-hub,telegram-chat,telegram-report,visit-wizard}.js`,
  `public/js/shared/{doc-act.test.js,doc-render.js}`,
  `server/db/schema-registry.js`, `server/services/rpc/reports.js` (+ its
  revenue-columns test), `server/services/telegram/broadcast.js`.
  Check `git status --short` before every commit; stage only your own files.
- Full suite baseline: 1668 green. Run the focused file while iterating,
  full `npm test` (~300s timeout) once before each commit.
- Commit per task, `feat(website-admin): ...` messages.
- Admin-UI strings are RUSSIAN source literals run through `tr()`
  automatically by `h()`; add translations for every new literal to
  `public/js/admin/i18n-strings.js` (en + uz) in ONE contiguous appended
  block per task, at the END of the STRINGS object (minimizes future merge
  surface). Edit-tool only, no file rewrites, no BOM.
- Server code comments: Russian, `WEBSITE_ADMIN_V1` tag.
- RPC access rule for every website RPC: admins always allowed; other roles
  via section levels — reads need `canViewSection(db, user, 'website')`,
  writes need `canEditSection(db, user, 'website')` (import from
  `../roles.js`; mirror `server/services/rpc/custdev.js`).
- After ANY RPC write that affects public content or settings, call
  `invalidateContentCache()` imported from `../../site/content.js` (same
  process — this is what makes admin edits appear on the site immediately).
- The `emsid` ERP session/auth machinery is untouched; all new RPCs mount
  through the existing `/api/rpc` dispatcher by registration in
  `server/services/rpc/index.js`.

---

### Task 1: `website` permission key + RPC module skeleton + settings RPCs

**Files:**
- Create: `server/services/rpc/website.js`, `server/services/rpc/website.test.js`
- Modify: `server/services/rpc/index.js` (register), `public/js/admin/permissions.js`
  (NAV_MODULES + isRouteAllowed + isModuleAllowed settings-list),
  `server/db/migrations/055.test.js` (ONLY if it pins the key list — read it
  first; if it enumerates NAV_MODULE_KEYS, add `'website'` to the expected
  list with a comment)

**Interfaces:**
- Produces RPCs: `website_settings_get(db, args, user)` → `{ settings: <parsed JSON>, site_port: Number(process.env.SITE_PORT ?? 8001), updated_at }`
  (viewer); `website_settings_save(db, {settings}, user)` → `{ ok: true }`
  (editor) — validates: settings must be a plain object ≤ 64KB serialized;
  `default_lang` ∈ uz|ru|en if present; `langs` ⊆ [uz,ru,en] if present;
  strings inside are NOT html-sanitized (trusted admin input, same trust
  model as doc_settings) but the JSON is round-tripped through
  JSON.parse(JSON.stringify()) to drop functions/undefined.
- Produces permission key `'website'` (grantable, levels viewer/editor/admin)
  in the "Администрирование" NAV_MODULES group, label `'Веб-сайт'`.
- Routes `'website-settings'`/`'website-requests'` map to key `'website'` in
  `isRouteAllowed`; `'website'` added to the special settings-page key list
  inside `isModuleAllowed('settings')` handling.

- [ ] **Step 1: failing test** `server/services/rpc/website.test.js`:

```js
// WEBSITE_ADMIN_V1 — доступ к разделу «Веб-сайт»: admin всегда; роль — по
// уровню секции website (viewer читает, editor пишет), как в custdev.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }
const admin = { id: 1, role: 'admin', extra_roles: [] };
const doctor = { id: 2, role: 'doctor', extra_roles: [] };
function grant(db, role, level) {
  db.prepare(`INSERT INTO role_permissions (role, permissions) VALUES (?, ?)
              ON CONFLICT(role) DO UPDATE SET permissions = excluded.permissions`)
    .run(role, JSON.stringify({ sections: ['website'], levels: { website: level } }));
}

test('website_settings: get/save зарегистрированы и гейтятся по секции', () => {
  const db = freshDb();
  const get = getRpc('website_settings_get');
  const save = getRpc('website_settings_save');
  assert.ok(get && save, 'RPC зарегистрированы');
  assert.throws(() => get(db, {}, doctor), /403|не/i);
  grant(db, 'doctor', 'viewer');
  const out = get(db, {}, doctor);
  assert.deepEqual(out.settings, {});
  assert.ok(out.site_port > 0);
  assert.throws(() => save(db, { settings: { x: 1 } }, doctor), /403|не/i, 'viewer не пишет');
  grant(db, 'doctor', 'editor');
  save(db, { settings: { default_lang: 'ru' } }, doctor);
  assert.equal(get(db, {}, doctor).settings.default_lang, 'ru');
  assert.equal(get(db, {}, admin).settings.default_lang, 'ru', 'admin без грантов видит всё');
});

test('website_settings_save: валидация', () => {
  const db = freshDb();
  const save = getRpc('website_settings_save');
  assert.throws(() => save(db, { settings: 'not an object' }, admin));
  assert.throws(() => save(db, { settings: { default_lang: 'de' } }, admin));
  assert.throws(() => save(db, { settings: { langs: ['uz', 'xx'] } }, admin));
});
```

- [ ] **Step 2: run — FAIL** (unknown RPC). Command:
  `node --experimental-vm-modules --test server/services/rpc/website.test.js`
- [ ] **Step 3: implement** `website.js` (mirror `custdev.js` structure:
  local `RpcError`, `SECTION = 'website'`, `canSee`/`canWrite` helpers,
  `hasAnyRole(user, ['admin'])` bypass) + register both names in
  `index.js`. `website_settings_save` runs
  `UPDATE website_settings SET settings = ?, updated_at = strftime(...) WHERE id = 1`
  and then `invalidateContentCache()`.
- [ ] **Step 4: permissions.js** — read the file, find `NAV_MODULES` and add
  `{ key: 'website', label: 'Веб-сайт' }` to the Администрирование group;
  add explicit lines in `isRouteAllowed` mapping `'website-settings'` and
  `'website-requests'` → `'website'`; add `'website'` to the special-keys
  array inside the `'settings'` branch of `isModuleAllowed`. Read
  `server/db/migrations/055.test.js` and update its pinned key list if (and
  only if) it enumerates the grantable keys.
- [ ] **Step 5: tests PASS; full suite green; commit**
  `feat(website-admin): website permission key + settings RPCs`.

---

### Task 2: requests RPCs + badge count

**Files:**
- Create: (extends) `server/services/rpc/website.js`, tests in `website.test.js`
- Modify: `server/services/rpc/index.js`

**Interfaces:**
- `website_requests_list(db, {from, to, type, status, q, limit, offset}, user)`
  (viewer) → `{ rows, total }`; rows = full website_requests columns EXCEPT
  `ip_hash`/`user_agent` (staff don't need them) JOINed with: linked CRM
  status (`crm_requests.status AS crm_status`), service name, doctor
  full_name, assigned user full_name. Filters: date range on created_at
  (from/to as YYYY-MM-DD inclusive), exact type/status, `q` matched against
  full_name/phone via LIKE (use `lower_uni`). Default order created_at DESC,
  limit ≤ 200 default 50.
- `website_request_update(db, {id, status, assigned_to, note}, user)` (editor)
  → `{ ok: true }`. `status` optional ∈ new|in_progress|done|spam;
  `assigned_to` optional user id (verify exists); `note` optional — APPENDS
  to staff_notes as `[YYYY-MM-DD HH:MM <full_name>] <note>\n` (never
  replaces). Sets updated_at.
- `website_request_to_crm(db, {id}, user)` (editor) → `{ crm_request_id }`.
  Only for rows with `crm_request_id IS NULL` (else RpcError 400): inserts
  `crm_requests` (source='website', status 'in_process', full_name, phone,
  note from message) and links it. Transaction.
- `website_counts(db, args, user)` → `{ new_requests: <count status='new'> }`
  — any authenticated user (needed by the nav badge poll for users who hold
  the website grant; return `{ new_requests: 0 }` for users WITHOUT
  canViewSection instead of throwing, so the badge poll never errors).

- [ ] **Step 1: failing tests** — seed two website_requests rows (one
  appointment with a linked crm row built by hand, one callback unlinked);
  assert: list gating (doctor w/o grant → throws; viewer sees rows without
  ip_hash key); filter by type; q by phone digits; update appends note and
  sets status; to_crm creates + links exactly once (second call throws);
  counts returns 1 then 0 after update to done; counts returns 0 (not
  throw) for ungranted user.
- [ ] **Step 2: FAIL → Step 3: implement → Step 4: PASS; full suite; commit**
  `feat(website-admin): requests inbox RPCs + badge count`.

---

### Task 3: content RPCs (doctors/services/departments/testimonials/faq) + slug helper

**Files:**
- Create: `server/services/rpc/website-content.js`,
  `server/services/rpc/website-content.test.js`,
  `server/services/rpc/website-slug.js` (+ tests inside content test file)
- Modify: `server/services/rpc/index.js`

**Interfaces:**
- `website_pick_lists(db, args, user)` (viewer) → `{ doctors: [{user_id,
  full_name, specialty}], services: [{service_id, name, price,
  department_id}], departments: [{department_id, name}] }` — ERP entities
  eligible for publication: users `is_active=1 AND (staff_type='doctor' OR
  is_doctor=1)`; services `active=1`; departments `active=1`. Admin-side
  only (this data never reaches the public site through here).
- `website_content_list(db, {kind}, user)` (viewer) → `{ rows }` — kind ∈
  doctors|services|departments|testimonials|faq; full overlay rows (incl.
  unpublished), ordered sort_order, id; content returned parsed (object).
- `website_content_save(db, {kind, row}, user)` (editor) → `{ id }` —
  upsert. For doctors/services/departments: upsert by the entity FK
  (`user_id`/`service_id`/`department_id`; verify the FK exists in the ERP
  table and — for doctors/services — is active); slug: use `row.slug` if
  valid (`/^[a-z0-9-]{2,80}$/`) else auto-generate via `makeSlug()` from the
  ru/uz content name; on UNIQUE conflict append `-2`, `-3`, … (max 20 tries
  then RpcError). `content` must be an object of shape `{uz|ru|en: {string
  fields only}}` — strip everything else. Scalar fields whitelisted per kind
  (doctors: photo_path, experience_years, langs_spoken, sort_order;
  services: image_path, featured, sort_order; departments: image_path,
  sort_order; testimonials: author_name, rating, sort_order; faq:
  sort_order).
- `website_content_publish(db, {kind, id, published}, user)` (editor) → `{ok:true}`.
- `website_content_delete(db, {kind, id}, user)` (editor) → `{ok:true}` —
  deletes the overlay row (public disappearance; ERP entity untouched).
- `website_content_reorder(db, {kind, ids}, user)` (editor) → `{ok:true}` —
  sets sort_order = index for each id (transaction).
- `makeSlug(name)` in `website-slug.js`: lowercase, RU/UZ Cyrillic→Latin
  transliteration map (а→a … я→ya, ў→o, қ→q, ғ→g, ҳ→h), spaces/punct→`-`,
  collapse dashes, trim, max 80; returns '' for empty input.
- EVERY write ends with `invalidateContentCache()`.

- [ ] **Step 1: failing tests** — cover: gating; pick_lists excludes
  inactive; save auto-slug from ru name ('Кардиология' → 'kardiologiya');
  slug collision appends -2; save rejects unknown kind / bad FK / non-object
  content; publish toggle reflected via `serviceBySlug` from
  `server/site/content.js` after invalidation (import it directly — proves
  the admin→site pipe); reorder persists; delete removes.
- [ ] **Step 2: FAIL → 3: implement → 4: PASS; full suite; commit**
  `feat(website-admin): content management RPCs + slug generation`.

---

### Task 4: admin route wiring + Website settings view shell + General/SEO tabs

**Files:**
- Create: `public/js/admin/views/website-settings.js`
- Modify: `public/js/admin/admin.js`… **CORRECTION — the shell file is
  `public/js/admin.js`** (import block, `renderViewInner` case, `CRUMBS`
  entry, sidebar `NAV` entry), `public/js/admin/i18n-strings.js` (append block)

**Interfaces:**
- Route `'website-settings'` → `renderWebsiteSettings(container, ctx)`.
- Sidebar: add `{ id: 'website-settings', label: 'Веб-сайт', icon: 'Globe' }`
  to the NAV array in the "Analytics" section (after 'reports-hub', before
  'settings'); it is auto-hidden for roles without the key because
  `isModuleAllowed('website-settings')` falls through to
  `_effective.has('website-settings')`… **verify**: explicit route→key
  mapping was added in Task 1's `isRouteAllowed`, but `isModuleAllowed` (nav
  visibility) is a separate function — read it; if it doesn't map
  `website-settings`→`website`, add that mapping there too (one line, same
  style as its existing special cases).
- `CRUMBS['website-settings'] = ['Настройки', 'Веб-сайт']`.
- View structure (house style: `clear()`, `.fade-in`, `PageHead`, `.card`s):
  a left tab rail (`Основное`, `Главная страница`, `Врачи`, `Услуги`,
  `Отделения`, `Отзывы`, `Вопросы и ответы`, `SEO`) — this task builds the
  shell + `Основное` + `SEO`; Tasks 5–6 fill the rest (leave stubs calling
  `renderPlaceholderTab()` that show «Скоро» styled like the house
  comingSoon).
- `Основное` tab: fields bound to settings JSON — site enabled info text
  (read-only note that the site runs on port `site_port` with an «Открыть
  сайт» link `http://<location.hostname>:<site_port>/<default_lang>/`,
  target _blank), default_lang select, langs checkboxes, contact
  (phone/address per-lang/email/map_url/map_embed textarea), social
  (instagram/telegram/facebook/youtube), notify.telegram_chat_id text field
  with help text. Save button → `supabase.rpc('website_settings_save',
  { settings })` → toast; reload via `website_settings_get`.
- `SEO` tab: base_url field (+ explanation that sitemap/canonical activate
  with it), per-lang default title/description. Same save path.
- Data access: ONLY `supabase.rpc(...)` — never `supabase.from('website_*')`
  (tables aren't in the registry; a `.from` call will 403 — that's by design).

- [ ] **Step 1** (no server change): write the view + wiring; manual-check
  step: since views lack a test harness, verification = (a) full `npm test`
  stays green (no server regressions), (b) a NEW node test
  `server/services/rpc/website-admin-flow.test.js` exercising the exact RPC
  sequences the view issues (get → save → get roundtrip with the fields the
  General tab writes), asserting shapes the view depends on.
- [ ] **Step 2: implement view + wiring + i18n block. Step 3: tests PASS;
  full suite; commit** `feat(website-admin): website settings view (shell, general, seo)`.

---

### Task 5: content tabs — Врачи / Услуги / Отделения

**Files:**
- Modify: `public/js/admin/views/website-settings.js`,
  `public/js/admin/i18n-strings.js` (append block)
- Test: extend `server/services/rpc/website-admin-flow.test.js`

**Interfaces (per tab, all three follow one generic builder):**
- List card: rows from `website_content_list` merged with `website_pick_lists`
  labels; each row: publish toggle (`website_content_publish`), name (from
  content.ru/uz fallback), slug (muted), completeness hint chips (missing
  photo / missing uz / missing ru — computed client-side), ↑/↓ reorder
  buttons (`website_content_reorder` with the new id order), edit button,
  delete (confirm modal, house `.modal` classes).
- «Добавить» button → picker modal listing unpublished-eligible entities
  from `website_pick_lists` (search field, house `.tbl`), pick → opens the
  editor with a fresh overlay row.
- Editor modal: per-language sub-tabs (uz/ru/en) over the kind's content
  fields (doctors: name, specialty, bio, education, focus; services: name,
  short_desc, body, preparation; departments: name, description) +
  scalar fields (experience_years, langs_spoken / featured / …) + photo:
  file input → POST `/api/storage/website/<kind>/<entityId>-<ts>.<ext>`
  (raw body, existing authenticated storage route), store returned path in
  photo_path/image_path, preview via `<img src="/api/storage/website/...">`
  (authenticated GET works in the admin). Save → `website_content_save`.
- The server flow test extends with: the exact save payload shape the editor
  produces (content object with 3 langs, scalars), then asserts the public
  site models see the published entity.

- [ ] **Steps: extend flow test (RED for any new RPC behavior) → implement
  tabs → tests PASS; full suite; commit**
  `feat(website-admin): doctors/services/departments content tabs`.

---

### Task 6: Главная страница + Отзывы + FAQ tabs

**Files:**
- Modify: `public/js/admin/views/website-settings.js`, `i18n-strings.js`
- Test: extend `website-admin-flow.test.js`

**Interfaces:**
- «Главная страница» tab edits settings JSON sections via
  `website_settings_save`: hero per-lang (title, subtitle, cta), stats list
  editor (value + label per-lang, add/remove/reorder), why_us list editor
  (title + text per-lang), legal texts per-lang (privacy/terms textareas —
  they feed the site's legal pages), about per-lang (title, body).
- «Отзывы»: CRUD via content RPCs kind='testimonials' (author_name, rating
  1–5 select, text per-lang, publish, order).
- «Вопросы и ответы»: kind='faq' (q + a per-lang, publish, order).
- Flow test: settings hero roundtrip; testimonial + faq create→publish→
  appear via `publishedTestimonials`/`publishedFaq` (site models) after
  invalidation.

- [ ] **Steps: extend flow test → implement → PASS; full suite; commit**
  `feat(website-admin): homepage, testimonials, faq tabs`.

---

### Task 7: Website requests inbox view + sidebar badge

**Files:**
- Create: `public/js/admin/views/website-requests.js`
- Modify: `public/js/admin.js` (import, case, CRUMBS, NAV entry under the
  website one OR reachable via a button on website-settings PageHead — put
  it in NAV: `{ id: 'website-requests', label: 'Заявки с сайта', icon:
  'Inbox' }` — check `icons.js` for an existing suitable icon name (`Send`,
  `Bell`, `Folder` …) and use one that exists; also extend `loadNavCounts`
  to call `supabase.rpc('website_counts')` and set the badge on
  `website-requests`, following exactly how existing badges are wired)
- Modify: `public/js/admin/i18n-strings.js` (append)
- Test: extend `website-admin-flow.test.js` (list/update/convert sequences
  the view issues)

**Interfaces:**
- View: filter bar (period preset select + two date inputs, type select,
  status select, search input), `.tbl` table: date, type tag, name, phone
  (click-to-copy), service, doctor, status tag (+ linked CRM status tag when
  present), assigned select (users list from `supabase.from('users')`? —
  users table is NOT in the registry; use the existing `/api/users` GET
  (admin-only)… **that's admin-only**; instead extend `website_requests_list`
  response with `assignable: [{id, full_name}]` server-side (users with the
  website grant or admin/registrar/callcenter roles — implement simply: all
  active users, id+full_name only) — one more reason everything flows
  through the RPC), row click → detail drawer (`.modal`): full message,
  meta, staff notes history, note input + save, status buttons, «Создать
  лид» button for unlinked contact/callback (calls `website_request_to_crm`).
- Badge: `website_counts.new_requests` polled by the existing nav-badge
  cycle.

- [ ] **Steps: extend flow test (assignable list, the exact sequences) →
  implement view + badge wiring → PASS; full suite; commit**
  `feat(website-admin): requests inbox view + badge`.

---

### Task 8: W2 wrap — spec note, deferred settings-hub tile note, suite

**Files:**
- Modify: `docs/specs/2026-09-05-website-module-design.md` (status line:
  "W2 implemented <date> (branch website-w1). Settings-hub tile deferred
  until the concurrent settings-hub.js workstream lands — Website is in the
  sidebar."), ledger note.

- [ ] Full `npm test` green; commit `docs(website-admin): W2 status`.

---

## Self-review notes

- Spec §8 coverage: permission key (T1), settings/content/media admin
  (T4-T6), requests inbox + filters + assignment (T2, T7), badge (T7).
  Settings-hub tile deferred with recorded reason (foreign workstream) —
  sidebar entry satisfies "reachable in ≤3 clicks".
- schema-registry.js untouched by design (W2 ruling) — website tables stay
  RPC-only; `.from('website_*')` calls are intentionally impossible.
- Cross-task interfaces: `website_counts` non-throwing contract (T2) is what
  T7's badge polling relies on; `website_pick_lists` (T3) feeds T5's picker;
  flow test file accumulates across T4-T7.
- Type consistency: kinds enum identical in T3 RPCs and T5/T6 view calls;
  content JSON shape `{lang:{stringfields}}` matches W1's `pickContent`.
