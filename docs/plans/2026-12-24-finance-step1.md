# Finance step 1: «Финансист» role, dashboard rule, rate window — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** add the «Финансист» role (`finance`), make «Дашборд» and the new «Финансы» section a fixed admin-and-finance rule on the server and in the browser, and move the dollar-rate window out of Settings into «Финансы» and a button in the cashier banner, with a month table of rates by day.

**Architecture:** One constant, `FIN_ROLES = ['admin', 'finance']`, lives in `server/services/roles.js` and has a twin in `public/js/admin/permissions.js`. The dashboard RPC, the rate-editing RPCs, the sidebar and the router ask `hasAnyRole(user, FIN_ROLES)` / `hasFinRole(user)` (primary plus extra roles) instead of a role row; migration 115 seeds the finance row and strips the now-dead `dashboard` key from every other row. A new RPC `fx_rates_month` feeds one shared panel, `fx-window.js`, which the cashier banner opens as a window and «Финансы» shows as its only tab; the editing controls appear only for admin and finance.

**Tech stack:** Node 24 ESM, Express RPC (`server/services/rpc/*`), better-sqlite3 13 (SQLite 3.53, JSON functions), vanilla JS views built with `h()` from `public/js/admin/ui.js`, `node:test`.

**Spec:** `docs/specs/2026-12-24-finance-module-design.md` (§1, §2). Read §1, §2, «When something goes wrong» and «Tests» first. Nothing from §3–§9 is built here.

**Ground rules for every task:**
- Work only in the worktree `c:\Users\user\Desktop\chilla uyi\easymed.uz (Chilla)\.claude\worktrees\finance` (branch `finance`), and run every command from its root. Never touch the main checkout.
- Never open, list or grep anything under any `data/` folder (real clinic data). Never run the server.
- Never bind or connect to ports 9000, 8001, 2575, 47218 or 47219. Route tests listen on port 0 at 127.0.0.1, which `scripts/test-safe-ports.mjs` allows; no test may reach the network.
- Run one test file with `node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test <file>` (the plan writes this out in full each time).
- Before each commit run `npm test` (about 2 minutes) and expect `ℹ fail 0`. Known flake: `server/db/migrations/112.test.js` sometimes fails at file level in the full run. If it is the only failure, run it alone (it passes) and commit.
- Never use `git stash`. Commit with the repo's configured author (`sadyko`, noreply email); don't pass `--author`. Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` (the second `-m` in each commit step).
- UI strings are Russian. `h()` translates string children and `title`/`placeholder` through `tr()`; `toast()` does not, so wrap toast text in `tr()`. Every new string gets en and uz in Task C1, not earlier (no test before C1 needs them).
- Add nothing to `RELEASE_NOTES.md` (written at release time). Change only the files a task names.
- Code comments follow the codebase: Russian, with the feature tag (`FIN_ROLE_V1`, `FX_DESK_V1`).

## Amendments (controller review, 2026-12-24) — they override the tasks below

1. **Who saved a rate stays visible (Tasks A3, B2).** The old window showed «вручную · <имя>»
   (`fx_rates.saved_by` → `users.full_name`). Keep it: each day row of `fx_rates_month` gets one
   more key, `saved_by_name` — the saver's full name for a day with its own row
   (`LEFT JOIN users u ON u.id = fx_rates.saved_by`; null when nobody is recorded, e.g. OFB rows),
   and null for carried and empty days. In A3 add the join to the month query, add
   `saved_by_name` to every pushed day object, and update the tests: the exact-keys test lists
   `saved_by_name`, the `deepEqual` day objects include `saved_by_name: null`, and one new
   assertion checks that a manual rate saved by user 1 through `fxRateSet` shows
   `saved_by_name: 'Финансист'` on its day and null on the carried days after it. In B2 the
   «Источник» cell of an own manual day reads `вручную · <имя>` (as before), and the panel test
   checks it.
2. **The admin's «View as role» preview (Task B1).** `hasFinRole(currentActor())` uses the real
   user, so a super admin previewing «Кассир» would still see «Дашборд» and «Финансы». While a
   preview is active, the fixed rule must answer for the previewed role instead. Find how the
   switcher applies a role (`admin.js` ~1711 `setEffectiveFromRole(role)` and where the preview
   is cleared). Add `setPreviewRole(key|null)` to `permissions.js`. The fixed rule then checks
   `hasFinRole({ role: previewKey, extra_roles: [] })` when a preview key is set, and
   `currentActor()` otherwise. Call it from the switcher with the previewed role's key, and with
   null when the preview ends. Add tests in `fin-role-gate.test.mjs`: a preview of cashier hides
   both screens for an admin; a preview of finance shows them; after `setPreviewRole(null)` the
   real user decides again. Keep `055.test.js`'s `FIN_GATE` patterns matching: the first line of
   both checks may call a small helper (e.g. `finAllowed()`), and the patterns are updated to
   match. The point of `FIN_GATE` stays: the fixed rule is the first line of both checks.

---

## File map

| File | New / changed | Responsibility |
|---|---|---|
| `server/services/roles.js` | changed | `finance` in `VALID_ROLES`; `FIN_ROLES` |
| `server/db/schema-registry.js` | changed | `SHELL_READERS`: finance reads the 7 tables the shell loads, no patient table |
| `server/services/rpc/fin-role.test.js` | new | role, `FIN_ROLES`, extra role, read ACL |
| `server/db/migrations/115_finance_role.sql` | new | finance row; `dashboard` removed from every non-admin row |
| `server/db/migrations/115.test.js` | new | fresh DB, upgraded DB, custom rows, malformed JSON, re-run |
| `server/db/migrations/059.test.js` | changed | inventory's seeded sections without `dashboard` |
| `server/services/rpc/report-access.js` | changed | `dashboardForUser` asks `FIN_ROLES` |
| `server/services/rpc/report-access.test.js` | changed | dashboard role matrix; finance reports |
| `server/services/rpc/dashboard.js` | changed | header comment only |
| `server/services/rpc/fx-rates.js` | changed | `requireRole`; editors check `FIN_ROLES`; new `fxRatesMonth` |
| `server/services/rpc/index.js` | changed | register `fx_rates_month` |
| `server/services/rpc/fx-rates.test.js` | changed | two test titles |
| `server/services/rpc/fx-rates-month.test.js` | new | days, carried days, paging, 400s, role matrix, editors |
| `server/routes/finance-role.test.js` | new | HTTP: finance logs in, shell reads 200, patient tables 403, RPCs 200, admin creates a finance user |
| `public/js/admin/permissions.js` | changed | `FIN_ROLES`, `hasFinRole`, the fixed rule in `isModuleAllowed`/`isRouteAllowed`; `dashboard` out of `NAV_MODULES` |
| `server/db/migrations/055.test.js` | changed | explicit exceptions for `dashboard`/`finance`; finance's core screen |
| `public/js/admin/__tests__/fin-role-gate.test.mjs` | new | client rule, extra roles, server/client `FIN_ROLES` equal |
| `public/js/admin/views/fx-window.js` | new | `renderFxPanel` (today + month table + editing for admin/finance), `openFxWindow` |
| `public/js/admin/views/finance.js` | new | «Финансы» page, one tab «Курс доллара» |
| `public/js/admin/__tests__/fx-window.test.mjs` | new | panel, window, «Финансы» page, cashier banner button |
| `public/js/admin.js` | changed | NAV `finance`, CRUMBS, route, doctor fallback without `dashboard`, patients badge gated |
| `public/js/admin/views/registration.js` | changed | «Отмена» goes to patients |
| `public/js/admin/__tests__/finance-nav.test.mjs` | new | shell wiring (source checks) |
| `public/js/admin/views/cashier-desk.js` | changed | «Курс доллара» banner button; `__test_shiftBanner` |
| `public/js/admin/views/settings-hub.js` | changed | Settings item removed; «Финансист» in Roles; hint |
| `public/js/admin/views/fx-settings.js`, `__tests__/fx-settings.test.mjs` | deleted | replaced by `fx-window.js` and its test |
| `public/js/admin/__tests__/settings-fx-admin.test.mjs` | changed | nobody sees the Settings item |
| `public/js/admin/views/employees.js`, `views/section-import-export.js` | changed | `finance` in the role lists |
| `public/js/admin/__tests__/fin-role-lists.test.mjs` | new | role lists in the browser |
| `public/js/admin/i18n-strings.js`, `public/js/admin/i18n.js` | changed | en/uz for the new strings; sidebar label |
| `public/js/admin/__tests__/fin-strings.test.mjs` | new | translations present and well-formed |
| `public/js/admin/__tests__/import-tags-usd.test.mjs` | changed | watches `fx-window.js` instead of `fx-settings.js` |
| `CLAUDE.md` | changed | where the OFB reading is switched off |

---

## Batches

The tasks run in this order. A batch ends with a green `npm test`.

- **Batch A — server** (roles, registry, migration 115, dashboard gate, fx RPCs):
  - A1 — the `finance` role and what it may read;
  - A2 — migration 115 and the dashboard rule (one task: the migration alone would break the old dashboard tests, the gate alone the new ones);
  - A3 — `fx_rates_month` and who may edit the rate;
  - A4 — end to end over HTTP.
- **Batch B — browser** (permissions helper, NAV/routing, «Финансы» hub, fx-window, cashier banner button, Settings item removed, Roles editor):
  - B1 — `hasFinRole` and the client gate;
  - B2 — the rate panel and window `fx-window.js`;
  - B3 — «Финансы» in the sidebar and the shell;
  - B4 — «Курс доллара» in the cashier banner;
  - B5 — the Settings item goes;
  - B6 — «Финансист» in the role lists and the Roles editor.
- **Batch C — finish** (i18n strings, import tags, CLAUDE.md, full suite):
  - C1 — translations;
  - C2 — import tags;
  - C3 — CLAUDE.md and the full suite.

B depends on A: `fin-role-gate.test.mjs` compares the browser's `FIN_ROLES` with the server's, and the panel calls `fx_rates_month`. Inside B, B2 comes before B3 and B4 (both import `fx-window.js`); B3 and B4 each append a block to `fx-window.test.mjs`.

---

### Task A1: The `finance` role and what it may read

The role exists on the server, and `FIN_ROLES` is the one constant every finance check uses. Like `medrep`, the role is **not** added to `ALL_STAFF`, so it reads no patient table. It reads only what the program's shell loads for any logged-in user (traced through `admin.js` and its helpers):
- `users` and `role_permissions` — `applyActorPermissions`;
- `doc_settings` and `doc_branding` — `loadDocBrandingAsync`, the clinic header;
- `companies` — `notifications.js`;
- `user_branches` (with its `branches` embed) and `branches` — `branch-context.js`; `branches` is also the reports hub's branch filter.

The spec names only `users` and `role_permissions`. The other five are the «reference table a Финансы screen proves to need» it allows (Task A4 proves it over HTTP).

**Files:**
- Modify: `server/services/roles.js:12-14`
- Modify: `server/db/schema-registry.js:6` (after `ALL_STAFF`), `:225` (branches), `:258` (users), `:286-287` (doc_settings), `:300-301` (doc_branding), `:402-403` (role_permissions), `:663-664` (user_branches), `:709-710` (companies)
- Test: `server/services/rpc/fin-role.test.js` (new)

- [ ] **Step 1: Write the failing test.** Create `server/services/rpc/fin-role.test.js`:

```js
// FIN_ROLE_V1 — роль «Финансист» (finance) существует, есть во всех списках
// ролей и НЕ читает таблицы пациентов: её экраны — курс, отчёты, а с шагом 2 —
// деньги клиники. Читает только то, что оболочка программы грузит при входе.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VALID_ROLES, FIN_ROLES, hasAnyRole } from '../roles.js';
import { canRead } from '../../db/schema-registry.js';

test('finance — допустимая роль; FIN_ROLES = админ и финансист', () => {
  assert.ok(VALID_ROLES.includes('finance'));
  assert.deepEqual(FIN_ROLES, ['admin', 'finance']);
});

test('доп. роль finance считается', () => {
  assert.equal(hasAnyRole({ role: 'cashier', extra_roles: ['finance'] }, FIN_ROLES), true);
  assert.equal(hasAnyRole({ role: 'cashier', extra_roles: [] }, FIN_ROLES), false);
});

// То, что admin.js и его помощники читают через /api/db у ЛЮБОГО вошедшего:
// users и role_permissions (applyActorPermissions), doc_settings и doc_branding
// (loadDocBrandingAsync), companies (notifications.js), user_branches и branches
// (branch-context.js; branches ещё и фильтр филиалов в «Отчётах»).
const SHELL = ['users', 'role_permissions', 'doc_settings', 'doc_branding', 'companies', 'user_branches', 'branches'];
const PATIENT_TABLES = ['patients', 'visits', 'lab_results', 'patient_vitals', 'admission_prescriptions', 'patient_conditions', 'invoices', 'payments'];

test('finance читает то, что оболочка грузит при входе', () => {
  for (const t of SHELL) assert.ok(canRead(t, ['finance']), 'должен читать ' + t);
});

test('finance не читает таблицы пациентов', () => {
  for (const t of PATIENT_TABLES) assert.equal(canRead(t, ['finance']), false, 'не должен читать ' + t);
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test server/services/rpc/fin-role.test.js
```

Expected: FAIL at load with `SyntaxError: The requested module '../roles.js' does not provide an export named 'FIN_ROLES'`.

- [ ] **Step 3: Add the role.**

In `server/services/roles.js`, lines 12–14, replace:

```js
// FUND_CASES_V1 — 'fund_manager' — менеджер по фондам: ведёт случаи пациентов,
// чьё лечение оплачивает фонд (раздел «Фонды»).
export const VALID_ROLES = ['admin', 'registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep', 'fund_manager'];
```

with:

```js
// FUND_CASES_V1 — 'fund_manager' — менеджер по фондам: ведёт случаи пациентов,
// чьё лечение оплачивает фонд (раздел «Фонды»).
// FIN_ROLE_V1 — 'finance' — «Финансист»: курс доллара, деньги клиники, отчёты.
// Как и medrep, НЕ входит в ALL_STAFF (schema-registry.js): таблиц пациентов
// не читает, только то, что оболочка программы грузит при входе.
export const VALID_ROLES = ['admin', 'registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep', 'fund_manager', 'finance'];

// FIN_ROLE_V1 — кому открыты «Финансы» и «Дашборд». Это постоянное правило, а
// не раздел из «Настройки → Роли»: проверка hasAnyRole(user, FIN_ROLES) считает
// и дополнительные роли. Браузер держит ту же пару (permissions.js FIN_ROLES).
export const FIN_ROLES = ['admin', 'finance'];
```

- [ ] **Step 4: Open the shell tables to the role.** Eight edits in `server/db/schema-registry.js`. First the list:

In `server/db/schema-registry.js`, line 6, replace:

```js
const ALL_STAFF = ['admin','registrar','doctor','cashier','lab','nurse','inventory','callcenter','fund_manager'];   // FUND_CASES_V1 — форма регистрации читает справочники
```

with:

```js
const ALL_STAFF = ['admin','registrar','doctor','cashier','lab','nurse','inventory','callcenter','fund_manager'];   // FUND_CASES_V1 — форма регистрации читает справочники
// FIN_ROLE_V1 — финансист в ALL_STAFF НЕ входит: таблицы пациентов ему закрыты.
// Он читает только то, что оболочка (admin.js и её помощники) грузит у любого
// вошедшего: users и role_permissions (права), doc_settings, doc_branding и
// companies (шапка клиники), user_branches и branches (филиалы, фильтр отчётов).
const SHELL_READERS = [...ALL_STAFF, 'finance'];
```

Then the seven read lists (only `roles:` changes; columns stay):

In `server/db/schema-registry.js`, line 225, replace:

```js
  branches: { read:{roles:ALL_STAFF, columns:['id','name','phone','address','is_24_7','working_hours','active']},
```

with:

```js
  branches: { read:{roles:SHELL_READERS, columns:['id','name','phone','address','is_24_7','working_hours','active']},
```

In `server/db/schema-registry.js`, line 258, replace:

```js
  users:     { read:{roles:ALL_STAFF, columns:['id','username','full_name','role','is_active','active','extra_roles',
```

with:

```js
  users:     { read:{roles:SHELL_READERS, columns:['id','username','full_name','role','is_active','active','extra_roles',
```

In `server/db/schema-registry.js`, lines 286–287, replace:

```js
  doc_settings: {
    read:  { roles: ALL_STAFF,
```

with:

```js
  doc_settings: {
    read:  { roles: SHELL_READERS,
```

In `server/db/schema-registry.js`, lines 300–301, replace:

```js
  doc_branding: {
    read:  { roles: ALL_STAFF,
```

with:

```js
  doc_branding: {
    read:  { roles: SHELL_READERS,
```

In `server/db/schema-registry.js`, lines 402–403, replace:

```js
  role_permissions: {
    read:  { roles: ALL_STAFF,
```

with:

```js
  role_permissions: {
    read:  { roles: SHELL_READERS,
```

In `server/db/schema-registry.js`, lines 663–664, replace:

```js
  user_branches: {
    read:  { roles: ALL_STAFF,
```

with:

```js
  user_branches: {
    read:  { roles: SHELL_READERS,
```

In `server/db/schema-registry.js`, lines 709–710, replace:

```js
  companies: {
    read:  { roles: ALL_STAFF,
```

with:

```js
  companies: {
    read:  { roles: SHELL_READERS,
```

- [ ] **Step 5: Run the test and see it pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test server/services/rpc/fin-role.test.js server/db/schema-registry.test.js server/services/rpc/fund-role.test.js
```

Expected: PASS (4 tests in `fin-role.test.js`; the registry and fund-role tests stay green).

- [ ] **Step 6: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add server/services/roles.js server/db/schema-registry.js server/services/rpc/fin-role.test.js
git commit -m "Finance role: FIN_ROLES and the tables the shell reads (FIN_ROLE_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task A2: Migration 115 and the dashboard rule

The migration and the server gate land together. The migration alone would break today's dashboard tests (nurses and cashiers lose `dashboard`, so the old gate refuses them). The gate alone would fail the new tests (no finance row yet). After this task:
- `dashboard_summary` answers only admin and finance, primary or extra role. A leftover `dashboard` key in a role row opens nothing.
- The money tiles still depend on «Отчёты» (`reports-hub`). The finance row has it by default, so a finance user whose row loses it sees counts without money.

The SQL was checked on SQLite 3.53.4 (the bundled better-sqlite3 13):
- `json_group_array(value ORDER BY key)` keeps the order of what is left, and an empty result is `[]`, not NULL.
- `json_set`/`json_remove` keep every other key (`levels`, `patient_tabs`, …).
- A row failing `json_valid` is skipped, and so is a row whose `sections` is not an array.

**Files:**
- Create: `server/db/migrations/115_finance_role.sql`
- Test: `server/db/migrations/115.test.js` (new)
- Modify: `server/db/migrations/059.test.js:31-34`
- Modify: `server/services/rpc/report-access.js:10-12`, `:16`, `:19-20`, `:79`
- Modify: `server/services/rpc/dashboard.js:4-5` (comment)
- Modify: `server/services/rpc/report-access.test.js:15`, `:17`, `:77-114`

- [ ] **Step 1: Write the migration test.** Create `server/db/migrations/115.test.js`:

```js
// FIN_ROLE_V1 (mig 115) — роль «Финансист» и закрытый дашборд.
//
// «Дашборд» перестал быть разделом из «Настройки → Роли»: его видят только
// администратор и финансист (постоянное правило hasAnyRole(user, FIN_ROLES)).
// Миграция заводит строку прав финансиста и вычищает 'dashboard' из строк
// остальных ролей, не трогая всё прочее, что в них записано.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SQL = fs.readFileSync(path.join(DIR, '115_finance_role.sql'), 'utf8');
const raw = (db, role) => db.prepare('SELECT permissions FROM role_permissions WHERE role = ?').get(role).permissions;
const perms = (db, role) => JSON.parse(raw(db, role));

// База в состоянии ДО миграции 115: все миграции, кроме неё.
function beforeMigration() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig115-'));
  try {
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && !x.startsWith('115'))) {
      fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
    }
    const db = openDb(':memory:');
    migrate(db, tmp);
    return db;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('115: у финансиста своя строка — «Отчёты» на просмотр', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.deepEqual(perms(db, 'finance'), { sections: ['reports-hub'], levels: { 'reports-hub': 'viewer' } });
  db.close();
});

test('115: «Дашборд» остался только у администратора', () => {
  const db = openDb(':memory:'); migrate(db);
  for (const { role, permissions } of db.prepare('SELECT role, permissions FROM role_permissions').all()) {
    const p = JSON.parse(permissions);
    if (role === 'admin') {
      assert.ok(p.sections.includes('dashboard'), 'админ свой ключ сохраняет');
      continue;
    }
    assert.ok(!p.sections.includes('dashboard'), role + ': dashboard в sections');
    assert.ok(!('dashboard' in (p.levels || {})), role + ': dashboard в levels');
  }
  // остальное у ролей на месте и в прежнем порядке
  assert.deepEqual(perms(db, 'registrar').sections, ['patients', 'patient-documents', 'registration', 'crm', 'queue']);
  assert.equal(perms(db, 'registrar').levels.patients, 'editor');
  assert.deepEqual(perms(db, 'inventory').sections, ['inventory', 'reports-hub']);
  db.close();
});

test('115: на рабочей базе — свои настройки ролей, patient_tabs и битый JSON переживают миграцию', () => {
  const db = beforeMigration();
  db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run(JSON.stringify({
    sections: ['labs', 'dashboard', 'patients', 'queue'],
    levels: { labs: 'admin', dashboard: 'editor', patients: 'viewer' },
    patient_tabs: { billing: 'none' },
  }), 'nurse');
  db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?')
    .run('{"sections":["dashboard"],"levels":{"dashboard":"viewer"}}', 'lab');
  db.prepare('UPDATE role_permissions SET permissions = ? WHERE role = ?').run('{битый json', 'callcenter');
  migrate(db, DIR);

  assert.deepEqual(perms(db, 'nurse'), {
    sections: ['labs', 'patients', 'queue'],
    levels: { labs: 'admin', patients: 'viewer' },
    patient_tabs: { billing: 'none' },
  });
  assert.deepEqual(perms(db, 'lab'), { sections: [], levels: {} }, 'пустой список — [], не NULL');
  assert.equal(raw(db, 'callcenter'), '{битый json', 'битая строка — как была');
  assert.ok(perms(db, 'admin').sections.includes('dashboard'));
  assert.deepEqual(perms(db, 'finance').sections, ['reports-hub']);
  db.close();
});

test('115: строку финансиста, если она уже есть, миграция не перезаписывает', () => {
  const db = beforeMigration();
  db.prepare('INSERT INTO role_permissions (role, permissions) VALUES (?, ?)')
    .run('finance', '{"sections":["reports-hub","inventory"],"levels":{"reports-hub":"admin","inventory":"viewer"}}');
  migrate(db, DIR);
  assert.deepEqual(perms(db, 'finance').sections, ['reports-hub', 'inventory']);
  db.close();
});

test('115: повторный прогон ничего не меняет', () => {
  const db = openDb(':memory:'); migrate(db);
  const before = db.prepare('SELECT role, permissions FROM role_permissions ORDER BY role').all();
  db.exec(SQL);
  db.exec(SQL);
  assert.deepEqual(db.prepare('SELECT role, permissions FROM role_permissions ORDER BY role').all(), before);
  db.close();
});
```

- [ ] **Step 2: Fix the one existing assertion that pinned `dashboard` for inventory.**

In `server/db/migrations/059.test.js`, lines 31–34, replace:

```js
  // The seeded grants of migration 013 must survive untouched — this migration
  // adds a role, it does not re-cut anyone else's access.
  const inv = JSON.parse(db.prepare("SELECT permissions FROM role_permissions WHERE role='inventory'").get().permissions);
  assert.deepEqual(inv.sections.sort(), ['dashboard', 'inventory', 'reports-hub']);
```

with:

```js
  // The seeded grants of migration 013 must survive untouched — this migration
  // adds a role, it does not re-cut anyone else's access. ('dashboard' left the
  // row in migration 115: FIN_ROLE_V1 gives it to admin and finance only.)
  const inv = JSON.parse(db.prepare("SELECT permissions FROM role_permissions WHERE role='inventory'").get().permissions);
  assert.deepEqual(inv.sections.sort(), ['inventory', 'reports-hub']);
```

`server/db/migrations/013.test.js:21` checks that **admin** has `dashboard`. That stays true (115 skips admin), so leave it.

- [ ] **Step 3: Rewrite the dashboard tests.** Add the two finance users and fix the cashier comment:

In `server/services/rpc/report-access.test.js`, line 15, replace:

```js
const CASHIER = { id: 3, role: 'cashier', extra_roles: [] };   // по умолчанию: dashboard + reports-hub
```

with:

```js
const CASHIER = { id: 3, role: 'cashier', extra_roles: [] };   // по умолчанию: reports-hub
```

In `server/services/rpc/report-access.test.js`, line 17, replace:

```js
const NURSE_PLUS_CASHIER = { id: 5, role: 'nurse', extra_roles: ['cashier'] };
```

with:

```js
const NURSE_PLUS_CASHIER = { id: 5, role: 'nurse', extra_roles: ['cashier'] };
const FINANCE = { id: 6, role: 'finance', extra_roles: [] };   // FIN_ROLE_V1 — по умолчанию: reports-hub
const NURSE_PLUS_FINANCE = { id: 7, role: 'nurse', extra_roles: ['finance'] };
```

Then replace the three old dashboard tests (they relied on the `dashboard` section):

In `server/services/rpc/report-access.test.js`, replace everything from line 77 (`test('dashboard_summary: без «Дашборда» — 403', () => {`) to the end of the file (line 114) with:

```js
// FIN_ROLE_V1 — дашборд только администратору и финансисту, ключ 'dashboard' в
// строке роли больше ничего не открывает. Деньги — по-прежнему по «Отчётам».
const DASH = { period: '30d' };
const OTHER_ROLES = ['registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep', 'fund_manager'];

test('dashboard_summary: всем ролям, кроме админа и финансиста, — 403', () => {
  const db = fresh();
  for (const role of OTHER_ROLES) {
    assert.throws(() => getRpc('dashboard_summary')(db, DASH, { id: 9, role, extra_roles: [] }),
      (e) => e.status === 403 && e.message === 'Раздел «Дашборд» вам не выдан.', role);
  }
});

test('dashboard_summary: старый ключ «Дашборд» в строке роли не открывает дашборд', () => {
  const db = fresh();
  db.prepare("UPDATE role_permissions SET permissions = ? WHERE role = 'nurse'").run(JSON.stringify({
    sections: ['dashboard', 'reports-hub'], levels: { dashboard: 'admin', 'reports-hub': 'viewer' },
  }));
  assert.throws(() => getRpc('dashboard_summary')(db, DASH, NURSE), (e) => e.status === 403);
});

const MONEY_TOP = ['collected_today', 'outstanding_amount', 'outstanding_count', 'by_group', 'doctors', 'top_services', 'methods', 'aging'];
const MONEY_PERIOD = ['revenue', 'paid_invoices', 'avg_check', 'produced'];

test('dashboard_summary: админ, финансист и доп. роль «Финансист» — полная сводка', () => {
  const db = fresh();
  for (const user of [ADMIN, FINANCE, NURSE_PLUS_FINANCE]) {
    const d = getRpc('dashboard_summary')(db, DASH, user);
    assert.equal(d.finance, true, user.role + '+' + user.extra_roles);
    for (const k of MONEY_TOP) assert.equal(k in d, true, 'нет ' + k);
    for (const k of MONEY_PERIOD) assert.equal(k in d.current, true, 'нет current.' + k);
    assert.equal('revenue' in d.series[0], true);
  }
});

test('dashboard_summary: финансист без «Отчётов» — без денег, счётчики на месте', () => {
  const db = fresh();
  db.prepare("UPDATE role_permissions SET permissions = ? WHERE role = 'finance'")
    .run(JSON.stringify({ sections: [], levels: {} }));
  const d = getRpc('dashboard_summary')(db, DASH, FINANCE);
  assert.equal(d.finance, false);
  for (const k of MONEY_TOP) assert.equal(k in d, false, 'не должно быть ' + k);
  for (const half of ['current', 'previous']) {
    for (const k of MONEY_PERIOD) assert.equal(k in d[half], false, `не должно быть ${half}.${k}`);
    assert.equal(typeof d[half].patients, 'number');
    assert.equal(typeof d[half].visits, 'number');
  }
  assert.ok(d.series.length > 0);
  for (const day of d.series) {
    assert.equal('revenue' in day, false);
    assert.equal(typeof day.visits, 'number');
  }
  assert.equal(typeof d.operations.beds_total, 'number');
  assert.equal(typeof d.patients_today, 'number');
});

test('отчёты: финансист и доп. роль «Финансист» проходят по своей строке «Отчёты»', () => {
  const db = fresh();
  for (const [name, args] of REPORT_CALLS) {
    assert.doesNotThrow(() => getRpc(name)(db, args, FINANCE), name);
    assert.doesNotThrow(() => getRpc(name)(db, args, NURSE_PLUS_FINANCE), name);
  }
});
```

- [ ] **Step 4: Run the tests and see them fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test server/db/migrations/115.test.js server/db/migrations/059.test.js server/services/rpc/report-access.test.js
```

Expected: FAIL, 7 failures:
- `115.test.js` fails at load with `ENOENT … 115_finance_role.sql`;
- `059 does not widen any other role` fails (`'dashboard'` is still in the list);
- in `report-access.test.js`, the five new tests fail. You will see `Missing expected exception: registrar`, `Missing expected exception.` and `Раздел «Дашборд» вам не выдан.` for the finance users, and a `Раздел «Отчёты»` 403 in the last test, because there is no finance row yet.

- [ ] **Step 5: Write the migration.** Create `server/db/migrations/115_finance_role.sql`:

```sql
-- FIN_ROLE_V1 — роль «Финансист» и дашборд только для администратора и финансиста.
--
-- 1. Строка прав новой роли. Роль без строки не видит ни одного раздела, поэтому
--    грант едет вместе с ролью (тот же приём, что 059 и 099). «Отчёты» на
--    просмотр — те отчёты, что финансисту можно открыть. «Финансы» и «Дашборд»
--    здесь не записаны: это не разделы, а постоянное правило (FIN_ROLES).
--    INSERT OR IGNORE — повторный прогон и уже заведённая строка не меняются.
INSERT OR IGNORE INTO role_permissions (role, permissions) VALUES
 ('finance', '{"sections":["reports-hub"],"levels":{"reports-hub":"viewer"}}');

-- 2. 'dashboard' убирается из sections у всех ролей, кроме admin. Массив
--    собирается заново без него, в прежнем порядке (ORDER BY key — индекс
--    элемента); пустой результат — '[]', не NULL. Остальные ключи JSON
--    (levels, patient_tabs, …) json_set не трогает. Битый JSON (json_valid = 0)
--    остаётся как был: сервер и так читает его как «нет доступа».
UPDATE role_permissions
   SET permissions = json_set(permissions, '$.sections', json((
         SELECT json_group_array(e.value ORDER BY e.key)
           FROM json_each(role_permissions.permissions, '$.sections') AS e
          WHERE e.value IS NOT 'dashboard')))
 WHERE role <> 'admin'
   AND json_valid(permissions)
   AND json_type(permissions, '$.sections') = 'array'
   AND EXISTS (SELECT 1 FROM json_each(role_permissions.permissions, '$.sections') AS e
                WHERE e.value = 'dashboard');

-- 3. И уровень доступа к нему.
UPDATE role_permissions
   SET permissions = json_remove(permissions, '$.levels.dashboard')
 WHERE role <> 'admin'
   AND json_valid(permissions)
   AND json_type(permissions, '$.levels.dashboard') IS NOT NULL;
```

- [ ] **Step 6: Change the gate** (four edits in `report-access.js`).

In `server/services/rpc/report-access.js`, lines 10–12, replace:

```js
// отчёты открывает раздел «Отчёты» (reports-hub) из «Настройки → Роли», любой
// уровень, с учётом дополнительных ролей. Дашборд требует раздел «Дашборд»; денег
// на нём нет, пока не выданы и «Отчёты».
```

with:

```js
// отчёты открывает раздел «Отчёты» (reports-hub) из «Настройки → Роли», любой
// уровень, с учётом дополнительных ролей.
//
// FIN_ROLE_V1 — дашборд видят только администратор и финансист (FIN_ROLES, с учётом
// дополнительных ролей). Это постоянное правило, а не раздел из «Настройки → Роли»:
// старый ключ 'dashboard' в строке роли ничего не открывает. Деньги на дашборде
// по-прежнему привязаны к «Отчётам»: финансист, у которого их забрали, видит сводку
// без денег.
```

In `server/services/rpc/report-access.js`, line 16, replace:

```js
import { canViewSection, hasAnyRole } from '../roles.js';
```

with:

```js
import { canViewSection, hasAnyRole, FIN_ROLES } from '../roles.js';
```

`DASHBOARD_SECTION` has no other user (`grep -rn DASHBOARD_SECTION server public` shows only this file), so remove it:

In `server/services/rpc/report-access.js`, lines 19–20, replace:

```js
export const REPORTS_SECTION = 'reports-hub';
export const DASHBOARD_SECTION = 'dashboard';
```

with:

```js
export const REPORTS_SECTION = 'reports-hub';
```

In `server/services/rpc/report-access.js`, line 79, replace:

```js
  if (!isAdmin(user) && !canViewSection(db, user, DASHBOARD_SECTION)) {
```

with:

```js
  if (!hasAnyRole(user, FIN_ROLES)) {   // FIN_ROLE_V1
```

The rest of `dashboardForUser` stays: same message, and `canSeeReports(db, user)` still decides `finance: true` or the money-less view. Then the comment in `dashboard.js`:

In `server/services/rpc/dashboard.js`, lines 4–5, replace:

```js
// entry (REPORT_ACCESS_V1, report-access.js dashboardForUser): the «Дашборд»
// section or admin, and without «Отчёты» the money fields are left out.
```

with:

```js
// entry (REPORT_ACCESS_V1, report-access.js dashboardForUser): admin or finance
// only (FIN_ROLE_V1), and without «Отчёты» the money fields are left out.
```

- [ ] **Step 7: Run the tests and see them pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test server/db/migrations/115.test.js server/db/migrations/059.test.js server/db/migrations/013.test.js server/db/migrations/055.test.js server/services/rpc/report-access.test.js server/services/rpc/dashboard.test.js
```

Expected: PASS (115: 5 tests; report-access: 23 tests).

- [ ] **Step 8: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add server/db/migrations/115_finance_role.sql server/db/migrations/115.test.js server/db/migrations/059.test.js server/services/rpc/report-access.js server/services/rpc/report-access.test.js server/services/rpc/dashboard.js
git commit -m "Migration 115 and the dashboard rule: admin and finance only (FIN_ROLE_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task A3: `fx_rates_month` and who may edit the rate

What changes:
- The four editing RPCs (`fx_rate_set`, `fx_fetch_now`, `fx_settings_save`, `fx_rates_list`) move from admin-only to `FIN_ROLES`. A refusal now says «Раздел «Финансы» вам не выдан.» (spec, «When something goes wrong»).
- The new `fx_rates_month` is open to admin, finance and cashier, extra roles counted.
- `fx_rate_for` does not change (any logged-in user).

`fxRatesMonth` contract:
- **Days.** Every day of the month, newest first. The current month stops at today (`today(db)` from `server/services/domain/day.js`, never a bare `date('now')`; `server/services/domain/no-drift.test.js` checks that).
- **Day without its own row.** It takes the latest rate before it: `buy`/`sell`/`source` of that rate and `carried_from` = its day. A day before the first rate ever is all `null`.
- **Paging.** `prev_month` is `null` when no rate exists before the month's 1st. `next_month` is `null` for the current month.
- **Refusals.** A month that is not `YYYY-MM` (or has month 00/13) gets 400 «Месяц — в виде ГГГГ-ММ.». A future month gets 400 «Этот месяц ещё не наступил.».
- **No month given.** A missing, `null` or empty `month` means the current month. The window's first call relies on this.
- **Month length.** It is computed without `Date`, leap years included.

**Files:**
- Modify: `server/services/rpc/fx-rates.js:5` (header), `:7` (import), `:18-21` (`requireAdmin`), `:72-73`, `:85-86`, `:103-104`, `:108-109` (its four callers); append `fxRatesMonth` at the end (after line 114)
- Modify: `server/services/rpc/index.js:45` (import), `:213` (registration)
- Modify: `server/services/rpc/fx-rates.test.js:72`, `:83` (titles)
- Test: `server/services/rpc/fx-rates-month.test.js` (new)

- [ ] **Step 1: Write the failing test.** Create `server/services/rpc/fx-rates-month.test.js`. It builds its months from the real `today(db)` (M0 = this month, M2 = two months back), so it holds on any date:

```js
// FX_DESK_V1 — окно «Курс доллара»: месяц курса по дням и кто что может.
//
// Месяц считается от настоящего «сегодня» клиники (today(db)), поэтому тест
// строит свои месяцы от него: M0 — текущий, M2 — позапрошлый и т. д.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { fxRatesMonth, fxRateSet, fxRatesList, fxFetchNow, fxSettingsSave, fxRateFor } from './fx-rates.js';
import { getRpc } from './index.js';
import { today } from '../domain/day.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const FINANCE = { id: 1, role: 'finance', extra_roles: [] };
const CASHIER = { id: 1, role: 'cashier', extra_roles: [] };
const CASHIER_PLUS_FINANCE = { id: 1, role: 'cashier', extra_roles: ['finance'] };
const NURSE_PLUS_CASHIER = { id: 1, role: 'nurse', extra_roles: ['cashier'] };
const NURSE = { id: 1, role: 'nurse', extra_roles: [] };
const REGISTRAR = { id: 1, role: 'registrar', extra_roles: [] };
const DOCTOR = { id: 1, role: 'doctor', extra_roles: [] };

const fresh = () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'a','x','Финансист','finance')").run();   // saved_by ссылается на users
  return db;
};
const put = (db, day, buy, source = 'ofb', sell = null) =>
  db.prepare('INSERT INTO fx_rates (day, buy, sell, source) VALUES (?, ?, ?, ?)').run(day, buy, sell, source);
const ym = (t, delta) => new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1 + delta, 1)).toISOString().slice(0, 7);
const lastDay = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
const dd = (m, d) => m + '-' + String(d).padStart(2, '0');
const notGranted = (e) => e.status === 403 && e.message === 'Раздел «Финансы» вам не выдан.';

test('fx_rates_month: прошлый месяц — все дни, свежие сверху, перенос с прошлого месяца', () => {
  const db = fresh();
  const t = today(db);
  const M2 = ym(t, -2), M3 = ym(t, -3);
  put(db, dd(M3, 28), 11900, 'ofb', 12010);
  put(db, dd(M2, 3), 12000, 'manual');
  put(db, dd(M2, 10), 12050, 'ofb', 12160);

  const r = fxRatesMonth(db, { month: M2 }, CASHIER);
  assert.equal(r.month, M2);
  assert.equal(r.days.length, lastDay(M2));
  assert.equal(r.days[0].day, dd(M2, lastDay(M2)), 'сверху — последний день месяца');
  assert.equal(r.days.at(-1).day, dd(M2, 1));
  const byDay = Object.fromEntries(r.days.map((x) => [x.day, x]));
  assert.deepEqual(byDay[dd(M2, 1)], { day: dd(M2, 1), buy: 11900, sell: 12010, source: 'ofb', carried_from: dd(M3, 28) });
  assert.deepEqual(byDay[dd(M2, 3)], { day: dd(M2, 3), buy: 12000, sell: null, source: 'manual', carried_from: null });
  assert.deepEqual(byDay[dd(M2, 9)], { day: dd(M2, 9), buy: 12000, sell: null, source: 'manual', carried_from: dd(M2, 3) });
  assert.deepEqual(byDay[dd(M2, 10)], { day: dd(M2, 10), buy: 12050, sell: 12160, source: 'ofb', carried_from: null });
  assert.equal(byDay[dd(M2, lastDay(M2))].carried_from, dd(M2, 10));
});

test('fx_rates_month: дни до первого курса — пустые, не перенесённые', () => {
  const db = fresh();
  const M2 = ym(today(db), -2);
  put(db, dd(M2, 5), 12000);
  const byDay = Object.fromEntries(fxRatesMonth(db, { month: M2 }, ADMIN).days.map((x) => [x.day, x]));
  assert.deepEqual(byDay[dd(M2, 4)], { day: dd(M2, 4), buy: null, sell: null, source: null, carried_from: null });
  assert.equal(byDay[dd(M2, 6)].carried_from, dd(M2, 5));
});

test('fx_rates_month: текущий месяц кончается сегодняшним днём', () => {
  const db = fresh();
  const t = today(db);
  put(db, dd(ym(t, -1), 15), 12000);
  const r = fxRatesMonth(db, { month: t.slice(0, 7) }, ADMIN);
  assert.equal(r.days.length, Number(t.slice(8, 10)));
  assert.equal(r.days[0].day, t);
  assert.equal(r.days[0].buy, 12000, 'сегодня — перенесённый курс');
  assert.equal(r.today, t);
  assert.equal(r.next_month, null, '› дальше текущего месяца не листает');
});

test('fx_rates_month: без месяца — текущий', () => {
  const db = fresh();
  const t = today(db);
  for (const args of [undefined, {}, { month: null }, { month: '' }]) {
    assert.equal(fxRatesMonth(db, args, ADMIN).month, t.slice(0, 7));
  }
});

test('fx_rates_month: ‹ листает до месяца первого курса, › — до текущего', () => {
  const db = fresh();
  const t = today(db);
  const M0 = t.slice(0, 7), M1 = ym(t, -1), M2 = ym(t, -2), M3 = ym(t, -3);
  assert.equal(fxRatesMonth(db, {}, ADMIN).prev_month, null, 'курсов нет — листать некуда');
  put(db, dd(M3, 20), 11900);
  assert.equal(fxRatesMonth(db, { month: M0 }, ADMIN).prev_month, M1);
  assert.equal(fxRatesMonth(db, { month: M2 }, ADMIN).prev_month, M3);
  assert.equal(fxRatesMonth(db, { month: M3 }, ADMIN).prev_month, null, 'раньше первого курса не листает');
  assert.equal(fxRatesMonth(db, { month: M3 }, ADMIN).next_month, M2);
  assert.equal(fxRatesMonth(db, { month: M1 }, ADMIN).next_month, M0);
});

test('fx_rates_month: високосный февраль и смена года', () => {
  const db = fresh();
  assert.equal(fxRatesMonth(db, { month: '2024-02' }, ADMIN).days.length, 29);
  assert.equal(fxRatesMonth(db, { month: '2025-02' }, ADMIN).days.length, 28);
  assert.equal(fxRatesMonth(db, { month: '2025-01' }, ADMIN).next_month, '2025-02');
  assert.equal(fxRatesMonth(db, { month: '2024-12' }, ADMIN).next_month, '2025-01');
  put(db, '2024-12-31', 12900);
  assert.equal(fxRatesMonth(db, { month: '2025-01' }, ADMIN).prev_month, '2024-12');
});

test('fx_rates_month: неверный и будущий месяц — 400', () => {
  const db = fresh();
  for (const month of ['2026-13', '2026-00', '2026-1', '26-12', 'декабрь', 202612, '2026-12-01']) {
    assert.throws(() => fxRatesMonth(db, { month }, ADMIN),
      (e) => e.status === 400 && e.message === 'Месяц — в виде ГГГГ-ММ.', String(month));
  }
  assert.throws(() => fxRatesMonth(db, { month: ym(today(db), 1) }, ADMIN),
    (e) => e.status === 400 && e.message === 'Этот месяц ещё не наступил.');
});

test('fx_rates_month: ответ — ровно те поля, что ждёт окно', () => {
  const db = fresh();
  put(db, today(db), 12000);
  const r = fxRatesMonth(db, {}, ADMIN);
  assert.deepEqual(Object.keys(r).sort(), ['days', 'month', 'next_month', 'prev_month', 'settings', 'today']);
  assert.deepEqual(Object.keys(r.days[0]).sort(), ['buy', 'carried_from', 'day', 'sell', 'source']);
  assert.deepEqual(Object.keys(r.settings).sort(), ['auto_fetch', 'last_error', 'last_try_at']);
});

test('fx_rates_month: смотрят админ, финансист и кассир (и по доп. роли); другим — 403', () => {
  const db = fresh();
  for (const u of [ADMIN, FINANCE, CASHIER, NURSE_PLUS_CASHIER, CASHIER_PLUS_FINANCE]) {
    assert.doesNotThrow(() => fxRatesMonth(db, {}, u), u.role + '+' + u.extra_roles);
  }
  for (const u of [NURSE, REGISTRAR, DOCTOR]) assert.throws(() => fxRatesMonth(db, {}, u), notGranted, u.role);
  assert.throws(() => fxRatesMonth(db, {}, null), (e) => e.status === 401);
});

test('fx_rates_month зарегистрирован как RPC', () => {
  const db = fresh();
  assert.equal(getRpc('fx_rates_month')(db, {}, CASHIER).month, today(db).slice(0, 7));
});

test('правка курса: финансист и доп. роль «Финансист» могут, кассир — 403 «Финансы»', async () => {
  const db = fresh();
  const t = today(db);
  assert.equal(fxRateSet(db, { day: t, buy: '12 345' }, FINANCE).rate.buy, 12345);
  assert.equal(fxRateSet(db, { day: t, buy: 12346 }, CASHIER_PLUS_FINANCE).rate.buy, 12346);
  assert.equal(fxSettingsSave(db, { auto_fetch: false }, FINANCE).settings.auto_fetch, 0);
  assert.ok(Array.isArray(fxRatesList(db, {}, FINANCE).rows));
  const page = async () => `<h3>Exchange rate <span>${t.slice(8, 10)}.${t.slice(5, 7)}.${t.slice(0, 4)}</span></h3>
  <table><tr><td><img alt="USD flag"></td><td data-label="Buy"><p>12350</p></td><td data-label="Sell"><p>12460</p></td></tr></table>`;
  const f = await fxFetchNow(db, {}, FINANCE, { fetchPage: page });
  assert.equal(f.ok, true);

  assert.throws(() => fxRateSet(db, { day: t, buy: 12000 }, CASHIER), notGranted);
  assert.throws(() => fxSettingsSave(db, { auto_fetch: true }, CASHIER), notGranted);
  assert.throws(() => fxRatesList(db, {}, CASHIER), notGranted);
  await assert.rejects(fxFetchNow(db, {}, CASHIER, { fetchPage: page }), notGranted);
  assert.throws(() => fxRateSet(db, { day: t, buy: 12000 }, null), (e) => e.status === 401);
});

test('fx_rate_for по-прежнему открыт любому вошедшему', () => {
  const db = fresh();
  put(db, today(db), 12000);
  for (const u of [NURSE, REGISTRAR, DOCTOR, CASHIER]) assert.equal(fxRateFor(db, {}, u).rate.buy, 12000);
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test server/services/rpc/fx-rates-month.test.js
```

Expected: FAIL at load with `SyntaxError: The requested module './fx-rates.js' does not provide an export named 'fxRatesMonth'`.

- [ ] **Step 3: Implement.** The header, the import and the guard:

In `server/services/rpc/fx-rates.js`, line 5, replace:

```js
// 'manual') главнее банковского: банк его никогда не перезаписывает.
```

with:

```js
// 'manual') главнее банковского: банк его никогда не перезаписывает.
//
// FX_DESK_V1 — курс правят администратор и финансист (FIN_ROLES, с учётом
// дополнительных ролей); смотреть месяц курса может и кассир — окно «Курс
// доллара» открывается и из кассы. fx_rate_for открыт любому вошедшему.
```

In `server/services/rpc/fx-rates.js`, line 7, replace:

```js
import { hasAnyRole } from '../roles.js';
```

with:

```js
import { hasAnyRole, FIN_ROLES } from '../roles.js';
```

In `server/services/rpc/fx-rates.js`, lines 18–21, replace:

```js
function requireAdmin(user) {
  if (!user) throw new RpcError('Войдите в систему.', 401);
  if (!hasAnyRole(user, ['admin'])) throw new RpcError('Your role is not allowed to perform this action.', 403);
}
```

with:

```js
const RATE_VIEWERS = [...FIN_ROLES, 'cashier'];   // FX_DESK_V1

function requireRole(user, allowed) {
  if (!user) throw new RpcError('Войдите в систему.', 401);
  if (!hasAnyRole(user, allowed)) throw new RpcError('Раздел «Финансы» вам не выдан.', 403);
}
```

Then the four callers of the old guard:

In `server/services/rpc/fx-rates.js`, lines 72–73, replace:

```js
export function fxRatesList(db, _args, user) {
  requireAdmin(user);
```

with:

```js
export function fxRatesList(db, _args, user) {
  requireRole(user, FIN_ROLES);
```

In `server/services/rpc/fx-rates.js`, lines 85–86, replace:

```js
export function fxRateSet(db, args, user) {
  requireAdmin(user);
```

with:

```js
export function fxRateSet(db, args, user) {
  requireRole(user, FIN_ROLES);
```

In `server/services/rpc/fx-rates.js`, lines 103–104, replace:

```js
export async function fxFetchNow(db, _args, user, deps = {}) {
  requireAdmin(user);
```

with:

```js
export async function fxFetchNow(db, _args, user, deps = {}) {
  requireRole(user, FIN_ROLES);
```

In `server/services/rpc/fx-rates.js`, lines 108–109, replace:

```js
export function fxSettingsSave(db, args, user) {
  requireAdmin(user);
```

with:

```js
export function fxSettingsSave(db, args, user) {
  requireRole(user, FIN_ROLES);
```

Append to the end of `server/services/rpc/fx-rates.js`:

```js

// ---- FX_DESK_V1 — окно «Курс доллара»: месяц по дням ---------------------------

const YM = /^(\d{4})-(\d{2})$/;
const pad2 = (n) => String(n).padStart(2, '0');

function lastDayOf(y, m) {
  if (m === 2) return (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + delta;
  return Math.floor(i / 12) + '-' + pad2((i % 12) + 1);
}

/**
 * Месяц курса для окна «Курс доллара», свежие дни сверху. День без своей строки
 * берёт последний курс до него (carried_from — его дата); день раньше первого
 * курса — пустой. Текущий месяц кончается сегодняшним днём. prev_month — null,
 * если раньше этого месяца курсов нет; next_month — null у текущего месяца.
 */
export function fxRatesMonth(db, args, user) {
  requireRole(user, RATE_VIEWERS);
  const t = today(db);
  const current = t.slice(0, 7);
  const a = args || {};
  const month = a.month == null || a.month === '' ? current : a.month;
  const mm = typeof month === 'string' ? YM.exec(month) : null;
  if (!mm || Number(mm[2]) < 1 || Number(mm[2]) > 12) throw new RpcError('Месяц — в виде ГГГГ-ММ.', 400);
  if (month > current) throw new RpcError('Этот месяц ещё не наступил.', 400);

  const first = month + '-01';
  const last = month === current ? Number(t.slice(8, 10)) : lastDayOf(Number(mm[1]), Number(mm[2]));
  const own = new Map(db.prepare(`SELECT day, buy, sell, source FROM fx_rates
                                    WHERE currency = 'USD' AND day BETWEEN ? AND ?`)
    .all(first, month + '-' + pad2(last)).map((r) => [r.day, r]));
  let carry = db.prepare(`SELECT day, buy, sell, source FROM fx_rates
                           WHERE currency = 'USD' AND day < ? ORDER BY day DESC LIMIT 1`).get(first) || null;
  const hasEarlier = !!carry;

  const days = [];
  for (let d = 1; d <= last; d++) {
    const day = month + '-' + pad2(d);
    const r = own.get(day);
    if (r) {
      carry = r;
      days.push({ day, buy: r.buy, sell: r.sell, source: r.source, carried_from: null });
    } else if (carry) {
      days.push({ day, buy: carry.buy, sell: carry.sell, source: carry.source, carried_from: carry.day });
    } else {
      days.push({ day, buy: null, sell: null, source: null, carried_from: null });
    }
  }
  days.reverse();

  return {
    month,
    days,
    prev_month: hasEarlier ? shiftMonth(month, -1) : null,
    next_month: month === current ? null : shiftMonth(month, 1),
    today: t,
    settings: db.prepare('SELECT auto_fetch, last_try_at, last_error FROM fx_settings WHERE id = 1').get(),
  };
}
```

Register the RPC:

In `server/services/rpc/index.js`, line 45, replace:

```js
import { fxRateFor, fxRatesList, fxRateSet, fxFetchNow, fxSettingsSave } from './fx-rates.js';   // FX_RATE_V1
```

with:

```js
import { fxRateFor, fxRatesList, fxRateSet, fxFetchNow, fxSettingsSave, fxRatesMonth } from './fx-rates.js';   // FX_RATE_V1, FX_DESK_V1
```

In `server/services/rpc/index.js`, line 213, replace:

```js
  fx_settings_save:               (db, args, user) => fxSettingsSave(db, args, user),
```

with:

```js
  fx_settings_save:               (db, args, user) => fxSettingsSave(db, args, user),
  fx_rates_month:                 (db, args, user) => fxRatesMonth(db, args, user),   // FX_DESK_V1 — окно «Курс доллара»
```

Two old test titles say «только админ»; the cashier-403 checks inside them still hold. Fix the titles:

In `server/services/rpc/fx-rates.test.js`, line 72, replace:

```js
test('fx_rate_set: только админ, ручной курс, не в будущем', () => {
```

with:

```js
test('fx_rate_set: только админ и финансист, ручной курс, не в будущем', () => {
```

In `server/services/rpc/fx-rates.test.js`, line 83, replace:

```js
test('fx_rates_list и fx_settings_save: только админ', () => {
```

with:

```js
test('fx_rates_list и fx_settings_save: только админ и финансист', () => {
```

- [ ] **Step 4: Run the tests and see them pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test server/services/rpc/fx-rates-month.test.js server/services/rpc/fx-rates.test.js server/services/domain/no-drift.test.js
```

Expected: PASS (13 tests in `fx-rates-month.test.js`; `fx-rates.test.js` and `no-drift.test.js` stay green).

- [ ] **Step 5: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add server/services/rpc/fx-rates.js server/services/rpc/index.js server/services/rpc/fx-rates.test.js server/services/rpc/fx-rates-month.test.js
git commit -m "fx_rates_month and rate editing for admin and finance (FX_DESK_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task A4: End to end — a finance user logs in

This test pins Tasks A1–A3 over HTTP, along the browser's own path: login, the shell's `/api/db` reads, the RPCs the shell and the Финансы tab call, and the reports hub. It is also where an admin creates a finance employee (`POST /api/users` validates against `VALID_ROLES`). It needs no new code, so it passes at once. If it fails, the assertion names the table or RPC that is missing.

**Files:**
- Test: `server/routes/finance-role.test.js` (new)

- [ ] **Step 1: Write the test.** Create `server/routes/finance-role.test.js`:

```js
// FIN_ROLE_V1 — «Финансист» входит в программу и видит деньги, но не пациентов.
//
// Роль не входит в ALL_STAFF (schema-registry.js): таблиц пациентов она не
// читает. Но оболочка программы при входе грузит справочники — права ролей,
// пользователя, реквизиты, филиалы — и без них экран не собирается. Тест идёт
// тем же путём, что браузер: вход, /api/db, /api/rpc.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';

function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role, extra_roles) VALUES (?,?,?,?,?)')
    .run('fin', hashPassword('password1'), 'Финансист Тест', 'finance', '');
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('boss', hashPassword('password1'), 'Админ', 'admin');
  return new Promise((resolve) => {
    const server = createApp(db).listen(0, '127.0.0.1', () => {
      resolve({ db, server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function login(base, who) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: who, password: 'password1' }),
  });
  assert.equal(res.status, 200, `login as ${who} failed`);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function post(base, cookie, path, body) {
  const res = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const select = (table, columns) => ({ table, op: 'select', columns });

// Что оболочка читает при входе любого сотрудника (admin.js, auth.js,
// branch-context.js, notifications.js, документы) и что открывает «Отчёты».
const SHELL_READS = [
  select('users', 'id, full_name, role, extra_roles'),
  select('role_permissions', 'role, permissions'),
  select('doc_settings', 'id'),
  select('doc_branding', 'id'),
  select('companies', 'id'),
  select('branches', 'id, name, active'),
  { ...select('user_branches', 'branch_id, branches(id, name, active)'), filters: [{ col: 'user_id', op: 'eq', val: 1 }] },
];

const PATIENT_TABLES = ['patients', 'visits', 'lab_results', 'patient_vitals', 'admission_prescriptions', 'patient_conditions'];

test('финансист: справочники оболочки читаются, таблицы пациентов — 403', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'fin');

  for (const desc of SHELL_READS) {
    const r = await post(base, cookie, '/api/db', desc);
    assert.equal(r.status, 200, desc.table + ': ' + JSON.stringify(r.json));
  }
  for (const table of PATIENT_TABLES) {
    const r = await post(base, cookie, '/api/db', select(table, 'id'));
    assert.equal(r.status, 403, table + ' должна быть закрыта финансисту');
  }
});

test('финансист: RPC входа, дашборд, отчёты и курс отвечают 200', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await login(base, 'fin');

  const calls = [
    ['get_clinic_by_slug', { p_slug: 'main' }],
    ['nav_visibility_get', {}],
    ['website_counts', {}],
    ['dashboard_summary', { period: 'today' }],
    ['reports_overview', {}],
    ['fx_rates_month', {}],
  ];
  for (const [name, args] of calls) {
    const r = await post(base, cookie, '/api/rpc/' + name, args);
    assert.equal(r.status, 200, name + ': ' + JSON.stringify(r.json));
  }
  const d = await post(base, cookie, '/api/rpc/dashboard_summary', { period: 'today' });
  assert.equal(d.json.data.finance, true, 'с «Отчётами» по умолчанию — сводка с деньгами');
});

test('админ заводит сотрудника с ролью «Финансист»', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const r = await post(base, await login(base, 'boss'), '/api/users',
    { username: 'fin2', password: 'password1', full_name: 'Финансист 2', role: 'finance' });
  assert.equal(r.status, 201, 'admin must be able to create a finance employee: ' + JSON.stringify(r.json));
});
```

- [ ] **Step 2: Run it.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test server/routes/finance-role.test.js
```

Expected: PASS (3 tests). It listens on a random loopback port given by `test-safe-ports.mjs`, never on the ports in the ground rules.

- [ ] **Step 3: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add server/routes/finance-role.test.js
git commit -m "A finance user end to end: shell reads, no patient tables, dashboard and rate (FIN_ROLE_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task B1: `hasFinRole` and the client gate

The browser mirror of A2:
- `hasFinRole(user)` counts the primary role and `extra_roles`.
- `isModuleAllowed` and `isRouteAllowed` answer `dashboard` and `finance` with it **before anything else**, before the full-access shortcut too. So nothing in the role row can open or close those two screens.
- `dashboard` leaves `NAV_MODULES`, so Settings → Роли stops offering it. `finance` was never there.

`hasFinRole` reads the logged-in user from `window.easymed.state.user`, the same object `scopedDoctorId()` in this file already reads (`admin.js` `startApp()` sets it before the first route is chosen).

`server/db/migrations/055.test.js` guards the NAV/grant vocabulary. It gets an explicit exception for the two NAV ids. The exception holds only while the fixed rule is the first line of both checks in `permissions.js`, so the test keeps its teeth. It also gets finance's core screen (`reports-hub`).

**Files:**
- Modify: `public/js/admin/permissions.js:12-14` (header), `:41-44` (`NAV_MODULES` Overview), `:80` (after `NAV_MODULE_KEYS`), `:84-86` (comment), `:269-270` (`isModuleAllowed`), `:347-348` (`isRouteAllowed`)
- Modify: `server/db/migrations/055.test.js:51`, `:103-104`, `:186-187`
- Test: `public/js/admin/__tests__/fin-role-gate.test.mjs` (new)

- [ ] **Step 1: Write the failing test.** Create `public/js/admin/__tests__/fin-role-gate.test.mjs`:

```js
// FIN_ROLE_V1 — «Дашборд» и «Финансы» в браузере: только администратор и
// финансист, с учётом дополнительных ролей. Строка роли из «Настройки → Роли»
// их не открывает и не закрывает.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {};
const P = await import('../permissions.js');
const { FIN_ROLES: SERVER_FIN_ROLES } = await import('../../../../server/services/roles.js');

const asUser = (user) => { window.easymed = { state: { user } }; };
const withRow = (sections) => P.setEffectiveFromRole({ name: 'Роль', permissions: { sections, levels: {} } });
const fin = (id) => [P.isModuleAllowed(id), P.isRouteAllowed(id)];

test('hasFinRole: админ и финансист — основной ролью или дополнительной', () => {
  assert.equal(P.hasFinRole({ role: 'admin', extra_roles: [] }), true);
  assert.equal(P.hasFinRole({ role: 'finance', extra_roles: [] }), true);
  assert.equal(P.hasFinRole({ role: 'cashier', extra_roles: ['finance'] }), true);
  assert.equal(P.hasFinRole({ role: 'nurse', extra_roles: ['admin'] }), true);
  assert.equal(P.hasFinRole({ role: 'cashier', extra_roles: ['registrar'] }), false);
  assert.equal(P.hasFinRole({ role: 'doctor' }), false, 'без extra_roles');
  assert.equal(P.hasFinRole(null), false);
});

test('FIN_ROLES в браузере — та же пара, что на сервере', () => {
  assert.deepEqual(P.FIN_ROLES, SERVER_FIN_ROLES);
});

test('старый ключ «Дашборд» в строке роли больше ничего не открывает', () => {
  asUser({ role: 'registrar', extra_roles: [] });
  withRow(['patients', 'dashboard', 'registration']);
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [false, false], id);
  assert.equal(P.isModuleAllowed('patients'), true, 'остальная строка работает как прежде');
});

test('финансисту строка роли не нужна: «Дашборд» и «Финансы» открыты и при __no_access__', () => {
  asUser({ role: 'finance', extra_roles: [] });
  withRow([]);
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [true, true], id);
  assert.equal(P.isModuleAllowed('patients'), false);
});

test('доп. роль «Финансист» у кассира открывает оба экрана', () => {
  asUser({ role: 'cashier', extra_roles: ['finance'] });
  withRow(['cashier', 'reports-hub']);
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [true, true], id);
});

test('полный доступ (админ) — оба экрана; без вошедшего — ни одного', () => {
  asUser({ role: 'admin', extra_roles: [] });
  P.setFullAccess('Администратор клиники');
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [true, true], id);
  window.easymed = {};
  for (const id of ['dashboard', 'finance']) assert.deepEqual(fin(id), [false, false], id);
});

test('«Дашборд» и «Финансы» не предлагаются в «Настройки → Роли»', () => {
  assert.equal(P.NAV_MODULE_KEYS.includes('dashboard'), false);
  assert.equal(P.NAV_MODULE_KEYS.includes('finance'), false);
  assert.ok(P.NAV_MODULE_KEYS.includes('reports-hub'), '«Отчёты» по-прежнему выдаются');
  const offered = P.permissionGroups().flatMap((g) => (g.items || []).map((i) => i.key));
  assert.equal(offered.includes('dashboard'), false);
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fin-role-gate.test.mjs
```

Expected: FAIL. The output shows `TypeError: P.hasFinRole is not a function` and `P.FIN_ROLES` is `undefined`. A registrar row holding `dashboard` still opens it, and `NAV_MODULE_KEYS` still has `dashboard`.

- [ ] **Step 3: Implement** (six edits in `permissions.js`).

In `public/js/admin/permissions.js`, lines 12–14, replace:

```js
//   * Set   → the role is restricted to exactly these keys. Every module,
//             including Dashboard, is gated by the role. admin.js lands a
//             restricted user on their first allowed module.
```

with:

```js
//   * Set   → the role is restricted to exactly these keys. Every module is
//             gated by the role, except «Дашборд» and «Финансы» (FIN_ROLE_V1:
//             admin and finance only, see hasFinRole). admin.js lands a
//             restricted user on their first allowed module.
```

In `public/js/admin/permissions.js`, lines 41–44, replace:

```js
    { group: 'Overview', items: [
        { key: 'dashboard',   label: 'Дашборд', desc: 'Сводка по клинике за день' },
        { key: 'reports-hub', label: 'Отчёты',  desc: 'Отчёты за период и выгрузка в Excel' },
    ] },
```

with:

```js
    // FIN_ROLE_V1 — «Дашборд» и «Финансы» здесь нет: их не выдают, их открывает
    // hasFinRole (ниже).
    { group: 'Overview', items: [
        { key: 'reports-hub', label: 'Отчёты',  desc: 'Отчёты за период и выгрузка в Excel' },
    ] },
```

In `public/js/admin/permissions.js`, line 80, replace:

```js
export const NAV_MODULE_KEYS = NAV_MODULES.flatMap(g => g.items.map(i => i.key));
```

with:

```js
export const NAV_MODULE_KEYS = NAV_MODULES.flatMap(g => g.items.map(i => i.key));

// FIN_ROLE_V1 — «Дашборд» и «Финансы» открыты только администратору и финансисту,
// с учётом дополнительных ролей. Это постоянное правило, а не раздел из
// «Настройки → Роли»: поэтому их нет в NAV_MODULES, а старый ключ 'dashboard' в
// строке роли ничего не открывает. Сервер держит ту же пару
// (server/services/roles.js FIN_ROLES) и отвечает 403 остальным.
export const FIN_ROLES = ['admin', 'finance'];
const FIN_MODULES = new Set(['dashboard', 'finance']);

export function hasFinRole(user) {
    if (!user) return false;
    const extra = Array.isArray(user.extra_roles) ? user.extra_roles : [];
    return [user.role, ...extra].some((r) => FIN_ROLES.includes(r));
}

// Вошедший сотрудник — тот же объект, что читают scopedDoctorId() и соседи.
function currentActor() {
    return (typeof window !== 'undefined' && window.easymed && window.easymed.state && window.easymed.state.user) || null;
}
```

In `public/js/admin/permissions.js`, lines 84–86, replace:

```js
// Modules that bypass role gating entirely. Empty: every module (Dashboard
// included) is controlled by the role's permission list. A restricted user
// lands on their first allowed module (see admin.js firstAllowedView()).
```

with:

```js
// Modules that bypass role gating entirely. Every other module is controlled by
// the role's permission list, except «Дашборд» and «Финансы» (FIN_MODULES). A
// restricted user lands on their first allowed module (admin.js firstAllowedView()).
```

In `public/js/admin/permissions.js`, lines 269–270, replace:

```js
export function isModuleAllowed(navId) {
    if (_effective == null) return true;
```

with:

```js
export function isModuleAllowed(navId) {
    if (FIN_MODULES.has(navId)) return hasFinRole(currentActor());   // FIN_ROLE_V1
    if (_effective == null) return true;
```

In `public/js/admin/permissions.js`, lines 347–348, replace:

```js
export function isRouteAllowed(view) {
    if (_effective == null) return true;
```

with:

```js
export function isRouteAllowed(view) {
    if (FIN_MODULES.has(view)) return hasFinRole(currentActor());   // FIN_ROLE_V1
    if (_effective == null) return true;
```

- [ ] **Step 4: Teach the vocabulary guard.** First the rule it checks for:

In `server/db/migrations/055.test.js`, line 51, replace:

```js
test('every grantable key is a real gate — no key the UI offers is dead', () => {
```

with:

```js
// FIN_ROLE_V1 — «Дашборд» и «Финансы» не выдаются в «Настройки → Роли»
// намеренно: их открывает постоянное правило (админ и финансист). Прощаем их
// тесту ниже, только пока само правило стоит первой строкой обеих проверок
// permissions.js — то есть пока роль их действительно не открывает.
const FIN_GATE = [
  /const FIN_MODULES = new Set\(\['dashboard', 'finance'\]\);/,
  /export function isModuleAllowed\(navId\) \{\s*if \(FIN_MODULES\.has\(navId\)\) return hasFinRole\(currentActor\(\)\);/,
  /export function isRouteAllowed\(view\) \{\s*if \(FIN_MODULES\.has\(view\)\) return hasFinRole\(currentActor\(\)\);/,
];

test('every grantable key is a real gate — no key the UI offers is dead', () => {
```

Then the exception inside `every sidebar module can be granted to a role`:

In `server/db/migrations/055.test.js`, lines 103–104, replace:

```js
    if (new RegExp("view === '" + id + "'\\)\\s*return false;").test(permSrc)) return false;
    return true;
```

with:

```js
    if (new RegExp("view === '" + id + "'\\)\\s*return false;").test(permSrc)) return false;
    // FIN_ROLE_V1 — см. FIN_GATE выше.
    if (id === 'dashboard' || id === 'finance') return !FIN_GATE.every((re) => re.test(permSrc));
    return true;
```

And finance's core screen in `each role can reach its core screen`:

In `server/db/migrations/055.test.js`, lines 186–187, replace:

```js
    inventory: ['inventory'],
  };
```

with:

```js
    inventory: ['inventory'],
    finance:   ['reports-hub'],   // FIN_ROLE_V1 — «Финансы» и «Дашборд» открывает роль, не строка
  };
```

`every seeded role ends up with only live keys` needs no change: admin keeps `dashboard`, which is still a NAV id.

- [ ] **Step 5: Run the tests and see them pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fin-role-gate.test.mjs server/db/migrations/055.test.js public/js/admin/__tests__/commerce-section.test.mjs
```

Expected: PASS (7 tests in `fin-role-gate.test.mjs`, 9 in `055.test.js`).

- [ ] **Step 6: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add public/js/admin/permissions.js server/db/migrations/055.test.js public/js/admin/__tests__/fin-role-gate.test.mjs
git commit -m "Client: hasFinRole opens Дашборд and Финансы; dashboard leaves the Roles editor (FIN_ROLE_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task B2: The rate panel and window `fx-window.js`

One panel, two places:
- `renderFxPanel(container)` draws it into any element; «Финансы» uses that in B3.
- `openFxWindow()` puts the same panel in a modal; the cashier banner uses that in B4.

What the panel shows:
- **Today line.** It comes from the current-month answer, where `days[0]` is today. It is kept while the user pages back, so a past month still shows today's rate on top.
- **Month table.** Newest day first. A carried day (and a day with no rate) is grey (`var(--ink-400, #9aa3ab)`). «Источник» shows `перенесён с DD.MM`, `нет курса` or OFB/вручную.
- **‹ ›.** The buttons are `disabled` when the server says `prev_month`/`next_month` is `null`.

The editing controls are the same three as the old Settings window: the OFB checkbox, «Обновить сейчас», and date + «Курс покупки» + «Сохранить курс». They are built only when `hasFinRole(user)`. A rate saved into an earlier month reloads the current month (for the today line) and then opens that month.

The old window showed who saved a manual rate (`saved_by_name`). The spec's `fx_rates_month` row has no such field, so the column «Источник» shows only the source.

**Files:**
- Create: `public/js/admin/views/fx-window.js`
- Test: `public/js/admin/__tests__/fx-window.test.mjs` (new; B3 and B4 append to it)

- [ ] **Step 1: Write the failing test.** Create `public/js/admin/__tests__/fx-window.test.mjs`. It uses the DOM stub of `till-usd.test.mjs` and a `fetch` stub that answers `/api/rpc/fx_rates_month` with a December or a November month:

```js
// FX_DESK_V1 — окно «Курс доллара»: из кассы и из «Финансы». Кассир смотрит курс
// и месяц по дням; администратор и финансист ещё и правят. Проверяется, ЧТО
// УХОДИТ НА СЕРВЕР и что видит сотрудник. Заглушка DOM — как в till-usd.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert';

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.style = {}; this.children = []; this.attrs = {};
        this.className = ''; this._text = ''; this._l = {}; this.dataset = {};
    }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i > -1) this.children.splice(i, 1); return c; }
    get firstChild() { return this.children.length ? this.children[0] : null; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    addEventListener(t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); }
    removeEventListener() {}
    click() { for (const fn of this._l.click || []) fn({ currentTarget: this, preventDefault() {}, stopPropagation() {} }); }
    querySelector() { return null; }
    remove() {}
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); this.children.length = 0; }
    get classList() {
        const s = this;
        return { contains: (c) => String(s.className).split(/\s+/).includes(c), add() {}, remove() {}, toggle() {} };
    }
    get isConnected() { return true; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.nodeType = 3; this._text = String(t); } }
function mkEl(tag) {
    const el = new FakeNode(tag);
    if (el.tagName === 'TEMPLATE') {   // ui.js Icon() строит svg через <template>
        el.content = { firstChild: null };
        Object.defineProperty(el, 'innerHTML', {
            set(v) { const s = new FakeNode('svg'); s._text = String(v); el.content.firstChild = s; },
            get() { return ''; },
        });
    }
    return el;
}

const calls = [];
globalThis.Node = FakeNode;
globalThis.document = {
    createElement: mkEl, createElementNS: (_n, t) => mkEl(t), createTextNode: (t) => new FakeText(t),
    head: mkEl('head'), body: mkEl('body'), documentElement: mkEl('html'),
    addEventListener() {}, removeEventListener() {}, getElementById() { return null; },
    querySelectorAll() { return []; },
};
globalThis.window = {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    open: () => null,
};
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const SETTINGS = { auto_fetch: 1, last_try_at: null, last_error: '' };
const DEC = () => ({
    month: '2026-12', today: '2026-12-23', prev_month: '2026-11', next_month: null, settings: { ...SETTINGS },
    days: [
        { day: '2026-12-23', buy: 12000, sell: 12110, source: 'ofb', carried_from: null },
        { day: '2026-12-22', buy: 11990, sell: null, source: 'manual', carried_from: null },
        { day: '2026-12-21', buy: 11980, sell: 12090, source: 'ofb', carried_from: '2026-12-19' },
        { day: '2026-12-20', buy: 11980, sell: 12090, source: 'ofb', carried_from: '2026-12-19' },
        { day: '2026-12-19', buy: 11980, sell: 12090, source: 'ofb', carried_from: null },
    ],
});
const NOV = () => ({
    month: '2026-11', today: '2026-12-23', prev_month: null, next_month: '2026-12', settings: { ...SETTINGS },
    days: [
        { day: '2026-11-30', buy: 11900, sell: 12010, source: 'ofb', carried_from: null },
        { day: '2026-11-29', buy: null, sell: null, source: null, carried_from: null },
    ],
});
let decReply = DEC;
globalThis.fetch = async (url, opts = {}) => {
    let body = {};
    try { body = JSON.parse(opts.body || '{}'); } catch { /* не json */ }
    const name = String(url).split('/api/rpc/')[1] || String(url);
    calls.push([name, body]);
    let data = {};
    if (name === 'fx_rates_month') data = body.month === '2026-11' ? NOV() : decReply();
    if (name === 'fx_fetch_now') data = { ok: true, day: '2026-12-23', buy: 12000, sell: 12110, saved: true };
    return { ok: true, json: async () => ({ data }), headers: { getSetCookie: () => [] } };
};

const { renderFxPanel, openFxWindow } = await import('../views/fx-window.js?v=fxw1');

const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const textOf = (n) => all(n).filter((x) => x.tagName !== 'SVG').map((x) => x._text || '').join(' ');
const flat = (s) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const btn = (root, re) => all(root).find((n) => n.tagName === 'BUTTON' && re.test(flat(textOf(n))));
const navBtn = (root, dir) => all(root).find((n) => n.tagName === 'BUTTON' && n.attrs['data-nav'] === dir);
const row = (root, day) => all(root).find((n) => n.tagName === 'TR' && n.attrs['data-day'] === day);
const monthOf = (root) => flat(textOf(all(root).find((n) => n.attrs && n.attrs['data-month'])));
const inputs = (root, type) => all(root).filter((n) => n.tagName === 'INPUT' && n.attrs.type === type);
const tick = () => new Promise((r) => setTimeout(r, 5));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }); };
const asUser = (role, extra = []) => { window.easymed = { state: { user: { id: 1, role, extra_roles: extra } } }; };
const GREY = 'var(--ink-400, #9aa3ab)';

async function panelAs(role, extra) {
    asUser(role, extra);
    calls.length = 0;
    const root = mkEl('div');
    await renderFxPanel(root);
    return root;
}

test('кассир: курс на сегодня и месяц по дням, править нечем', async () => {
    const root = await panelAs('cashier');
    assert.deepEqual(calls[0], ['fx_rates_month', {}], 'без месяца — текущий');
    const t = flat(textOf(root));
    assert.match(t, /Сегодня: 12 000 сум за \$1 · OFB/);
    assert.equal(inputs(root, 'checkbox').length, 0);
    assert.equal(inputs(root, 'date').length, 0);
    assert.equal(btn(root, /Сохранить курс/), undefined);
    assert.equal(btn(root, /Обновить сейчас/), undefined);
    assert.equal(monthOf(root), 'Декабрь 2026');
    const heads = all(root).filter((n) => n.tagName === 'TH').map((n) => flat(textOf(n)));
    assert.deepEqual(heads, ['Дата', 'Покупка', 'Продажа', 'Источник']);
    const days = all(root).filter((n) => n.tagName === 'TR' && n.attrs['data-day']).map((n) => n.attrs['data-day']);
    assert.deepEqual(days, ['2026-12-23', '2026-12-22', '2026-12-21', '2026-12-20', '2026-12-19'], 'свежие сверху');
});

test('перенесённый день серый и с подписью «перенесён с DD.MM»; свой — обычный', async () => {
    const root = await panelAs('cashier');
    const carried = row(root, '2026-12-21');
    assert.equal(carried.attrs['data-carried'], '1');
    assert.equal(carried.style.color, GREY);
    assert.match(flat(textOf(carried)), /21\.12\.2026 11 980 12 090 перенесён с 19\.12/);
    const own = row(root, '2026-12-22');
    assert.equal(own.attrs['data-carried'], undefined);
    assert.equal(own.style.color, undefined);
    assert.match(flat(textOf(own)), /22\.12\.2026 11 990 — вручную/);
});

test('‹ › листают по месяцу: › стоит на текущем, ‹ — на месяце первого курса', async () => {
    const root = await panelAs('cashier');
    assert.ok(navBtn(root, 'next').hasAttribute('disabled'), 'дальше текущего месяца не листает');
    assert.ok(!navBtn(root, 'prev').hasAttribute('disabled'));
    calls.length = 0;
    fire(navBtn(root, 'prev'), 'click'); await tick();
    assert.deepEqual(calls[0], ['fx_rates_month', { month: '2026-11' }]);
    assert.equal(monthOf(root), 'Ноябрь 2026');
    assert.ok(navBtn(root, 'prev').hasAttribute('disabled'), 'раньше первого курса не листает');
    assert.ok(!navBtn(root, 'next').hasAttribute('disabled'));
    const empty = row(root, '2026-11-29');
    assert.equal(empty.style.color, GREY);
    assert.match(flat(textOf(empty)), /— — нет курса/);
    assert.match(flat(textOf(root)), /Сегодня: 12 000 сум за \$1/, 'строка «Сегодня» на прошлом месяце остаётся');
});

test('финансист вписывает курс: fx_rate_set, затем месяц перечитан', async () => {
    const root = await panelAs('finance');
    const [day] = inputs(root, 'date');
    const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
    day.value = '2026-12-22'; buy.value = '11 990';
    calls.length = 0;
    fire(btn(root, /^Сохранить курс$/), 'click'); await tick();
    assert.deepEqual(calls.map(([n, b]) => [n, b]), [
        ['fx_rate_set', { day: '2026-12-22', buy: '11 990' }],
        ['fx_rates_month', {}],
    ]);
});

test('курс в прошлый месяц: после сохранения открыт тот месяц', async () => {
    const root = await panelAs('finance');
    const [day] = inputs(root, 'date');
    const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
    day.value = '2026-11-15'; buy.value = '11 950';
    calls.length = 0;
    fire(btn(root, /^Сохранить курс$/), 'click'); await tick();
    assert.deepEqual(calls.map(([n]) => n), ['fx_rate_set', 'fx_rates_month', 'fx_rates_month']);
    assert.deepEqual(calls[2][1], { month: '2026-11' });
    assert.equal(monthOf(root), 'Ноябрь 2026');
});

test('доп. роль «Финансист» у кассира открывает правку', async () => {
    const root = await panelAs('cashier', ['finance']);
    assert.ok(btn(root, /^Сохранить курс$/));
    assert.equal(inputs(root, 'checkbox').length, 1);
});

test('автообновление и «Обновить сейчас» — у администратора', async () => {
    const root = await panelAs('admin');
    const [box] = inputs(root, 'checkbox');
    calls.length = 0;
    box.checked = false; fire(box, 'change'); await tick();
    assert.deepEqual(calls[0], ['fx_settings_save', { auto_fetch: false }]);
    calls.length = 0;
    fire(btn(root, /Обновить сейчас/), 'click'); await tick();
    assert.deepEqual(calls.map(([n]) => n), ['fx_fetch_now', 'fx_rates_month']);
});

test('курса нет: кассиру — «Курса ещё нет.», финансисту — подсказка и ошибка банка', async () => {
    decReply = () => ({ ...DEC(), prev_month: null, settings: { ...SETTINGS, last_error: 'сайт не ответил' },
        days: [{ day: '2026-12-23', buy: null, sell: null, source: null, carried_from: null }] });
    try {
        const c = flat(textOf(await panelAs('cashier')));
        assert.match(c, /Курса ещё нет\./);
        assert.doesNotMatch(c, /впишите вручную/);
        assert.doesNotMatch(c, /сайт не ответил/, 'ошибку банка кассиру не показываем');
        const f = flat(textOf(await panelAs('finance')));
        assert.match(f, /Курса ещё нет — впишите вручную или обновите\./);
        assert.match(f, /Последняя попытка: сайт не ответил/);
    } finally { decReply = DEC; }
});

test('курс перенесён на сегодня: «курс от DD.MM.ГГГГ»', async () => {
    decReply = () => ({ ...DEC(), days: [{ day: '2026-12-23', buy: 11980, sell: 12090, source: 'ofb', carried_from: '2026-12-19' }] });
    try {
        assert.match(flat(textOf(await panelAs('cashier'))), /Сегодня: 11 980 сум за \$1 · OFB · курс от 19\.12\.2026/);
    } finally { decReply = DEC; }
});

test('openFxWindow: окно поверх экрана с заголовком и «Закрыть»', async () => {
    asUser('cashier');
    const before = document.body.children.length;
    await openFxWindow();
    const modal = document.body.children.at(-1);
    assert.equal(document.body.children.length, before + 1);
    const t = flat(textOf(modal));
    assert.match(t, /^Курс доллара/);
    assert.ok(btn(modal, /^Закрыть$/));
    assert.equal(monthOf(modal), 'Декабрь 2026');
});

```

- [ ] **Step 2: Run it and see it fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fx-window.test.mjs
```

Expected: FAIL at load with `ERR_MODULE_NOT_FOUND` for `views/fx-window.js`.

- [ ] **Step 3: Implement.** Create `public/js/admin/views/fx-window.js`:

```js
// FX_DESK_V1 — окно «Курс доллара»: курс на сегодня и месяц курса по дням, свежие
// дни сверху. Открывается кнопкой в шапке кассы (openFxWindow) и вкладкой
// «Финансы → Курс доллара» (renderFxPanel). Смотрят администратор, финансист и
// кассир; править (ручной курс, «Обновить сейчас», автообновление) могут только
// администратор и финансист. Сервер проверяет сам: fx_rates_month — смотреть,
// fx_rate_set / fx_fetch_now / fx_settings_save — править.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, field } from '../ui.js';
import { tr } from '../i18n.js';
import { formatRate } from '../../shared/fx.js?v=fx1';   // тот же адрес, что у кассы: один модуль, не два
import { hasFinRole } from '../permissions.js';

const SOURCE = { ofb: 'OFB', manual: 'вручную' };
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const GREY = 'var(--ink-400, #9aa3ab)';
// строки с числами — ключ с {n}, как у bed-bookings.js
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const ru = (ymd) => String(ymd || '').split('-').reverse().join('.');
const ddmm = (ymd) => String(ymd || '').slice(8, 10) + '.' + String(ymd || '').slice(5, 7);
const monthLabel = (ym) => tr(MONTHS[Number(ym.slice(5, 7)) - 1]) + ' ' + ym.slice(0, 4);
const currentUser = () => (window.easymed && window.easymed.state && window.easymed.state.user) || null;

/** Панель курса в контейнере. Промис — когда первый месяц нарисован. */
export function renderFxPanel(container) {
    const canEdit = hasFinRole(currentUser());
    const root = h('div', { class: 'fx-panel' });
    container.appendChild(root);
    let todayRow = null;   // курс на сегодня: в ответе за текущий месяц days[0] — сегодня

    const load = async (month) => {
        const { data, error } = await supabase.rpc('fx_rates_month', month ? { month } : {});
        clear(root);
        if (error || !data) {
            root.appendChild(h('div', { class: 'muted' }, (error && error.message) || tr('Не удалось загрузить курс.')));
            return;
        }
        if (!data.next_month) todayRow = data.days[0] || null;
        paintToday();
        if (canEdit) paintEditor(data);
        paintMonth(data);
    };

    const paintToday = () => {
        const t = todayRow && todayRow.buy != null ? todayRow : null;
        root.appendChild(h('div', { style: { fontSize: '13px', marginBottom: '10px' } },
            t ? h('span', null, 'Сегодня: ', h('strong', { class: 'num' }, fmt('{n} сум за $1', { n: formatRate(t.buy) })),
                ' · ' + tr(SOURCE[t.source] || t.source) + (t.carried_from ? ' · ' + fmt('курс от {d}', { d: ru(t.carried_from) }) : ''))
              : h('span', { style: { color: 'var(--warn-700, #b45309)' } },
                canEdit ? 'Курса ещё нет — впишите вручную или обновите.' : 'Курса ещё нет.')));
    };

    const paintEditor = (data) => {
        if (data.settings && data.settings.last_error) {
            root.appendChild(h('div', { style: { fontSize: '12px', color: 'var(--crit-700, #b91c1c)', marginBottom: '10px' } },
                fmt('Последняя попытка: {e}', { e: data.settings.last_error })));
        }
        const auto = h('input', { type: 'checkbox' });
        auto.checked = !!(data.settings && data.settings.auto_fetch);
        auto.addEventListener('change', async () => {
            const want = auto.checked;
            const { error: e } = await supabase.rpc('fx_settings_save', { auto_fetch: want });
            if (e) { auto.checked = !want; toast(e.message || tr('Не сохранилось.'), 'fail'); } else toast(tr('Сохранено'), 'ok');
        });
        root.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px', marginBottom: '10px' } },
            auto, 'Получать курс с ofb.uz автоматически'));
        root.appendChild(h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async (ev) => {
            ev.currentTarget.disabled = true;
            const { data: r, error: e } = await supabase.rpc('fx_fetch_now', {});
            if (e) toast(e.message || tr('Не получилось.'), 'fail');
            else if (r && r.ok && r.saved === false) toast(fmt('На {d} уже стоит ручной курс — он остался.', { d: ru(r.day) }), 'info');
            else if (r && r.ok) toast(fmt('Курс OFB: {rate} на {d}', { rate: formatRate(r.buy), d: ru(r.day) }), 'ok');
            else toast(fmt('Курс не получен: {e}', { e: (r && r.error) || '' }), 'fail');
            await load(null);
        } }, Icon('Refresh', { size: 14 }), ' Обновить сейчас'));

        const dayInp = h('input', { type: 'date', value: data.today, max: data.today });
        const buyInp = h('input', { type: 'text', inputmode: 'decimal', placeholder: '12 000', 'data-buy': '1' });
        root.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', marginTop: '14px' } },
            field('Дата', dayInp), field('Курс покупки', buyInp),
            h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: async (ev) => {
                const me = ev.currentTarget;
                me.disabled = true;
                const day = dayInp.value;
                const { error: e } = await supabase.rpc('fx_rate_set', { day, buy: buyInp.value });
                if (e) { me.disabled = false; toast(e.message || tr('Не сохранилось.'), 'fail'); return; }
                toast(tr('Курс сохранён'), 'ok');
                await load(null);   // строка «Сегодня» — из текущего месяца
                if (day.slice(0, 7) !== data.today.slice(0, 7)) await load(day.slice(0, 7));   // и месяц, куда вписан курс
            } }, 'Сохранить курс')));
    };

    const paintMonth = (data) => {
        const nav = (dir, target, label, title) => h('button', {
            class: 'btn btn-ghost btn-sm', type: 'button', 'data-nav': dir, title, disabled: !target,
            onclick: () => { if (target) load(target); },
        }, label);
        root.appendChild(h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '14px' } },
            nav('prev', data.prev_month, '‹', 'Предыдущий месяц'),
            h('strong', { 'data-month': data.month }, monthLabel(data.month)),
            nav('next', data.next_month, '›', 'Следующий месяц')));
        const cell = { padding: '6px' };
        root.appendChild(h('table', { style: { width: '100%', marginTop: '8px', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['Дата', 'Покупка', 'Продажа', 'Источник'].map((c) =>
                h('th', { style: { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' } }, c)))),
            h('tbody', null, ...data.days.map((r) => {
                const none = r.buy == null;
                return h('tr', { 'data-day': r.day, 'data-carried': r.carried_from ? '1' : null,
                                 style: none || r.carried_from ? { color: GREY } : null },
                    h('td', { style: cell }, ru(r.day)),
                    h('td', { class: 'num', style: cell }, none ? '—' : formatRate(r.buy)),
                    h('td', { class: 'num', style: cell }, r.sell ? formatRate(r.sell) : '—'),
                    h('td', { style: cell }, none ? tr('нет курса')
                        : r.carried_from ? fmt('перенесён с {d}', { d: ddmm(r.carried_from) })
                        : tr(SOURCE[r.source] || r.source)));
            }))));
    };

    return load(null);
}

/** То же окно поверх экрана — кнопка «Курс доллара» в шапке кассы. */
export async function openFxWindow() {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    const body = h('div', { class: 'modal-body', style: { maxHeight: '70vh', overflowY: 'auto' } });
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '560px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Coins', { size: 16 }), ' ', 'Курс доллара'),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        body,
        h('footer', { class: 'modal-foot' }, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'))));
    document.body.appendChild(overlay);
    await renderFxPanel(body);
}
```

Two import notes:
- `../../shared/fx.js?v=fx1` must stay exactly the address the cashier uses: `import-tags-usd.test.mjs` refuses two addresses for one module.
- `../permissions.js` is imported untagged, like every other view.

- [ ] **Step 4: Run the test and see it pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fx-window.test.mjs public/js/admin/__tests__/import-tags-usd.test.mjs
```

Expected: PASS (10 tests).

- [ ] **Step 5: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add public/js/admin/views/fx-window.js public/js/admin/__tests__/fx-window.test.mjs
git commit -m "The rate panel: today, the month by day, editing for admin and finance (FX_DESK_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task B3: «Финансы» in the sidebar and the shell

The page and its wiring in the shell:
- **The page.** A new view `finance.js` (page head «Финансы», a `proc-tabs` tab bar like «Закупки», one tab «Курс доллара» that renders the B2 panel).
- **NAV.** A NAV item `finance` in «Аналитика» right after «Дашборд», icon `Trend`.
- **CRUMBS.** `finance` gets an entry, so a saved route survives reload. `startApp()` accepts a saved route only if `CRUMBS[last]` exists, then still checks `isRouteAllowed`.
- **Route.** A route case for `finance`.

Three small consequences of the new rule:
- the doctor fallback (no role row) stops listing `dashboard`;
- the registration form's «Отмена» went to the dashboard, which registrars can no longer open; it now goes to patients;
- the patients badge query runs only when `isModuleAllowed('patients')`. Otherwise a finance user would get a 403 from `/api/db` every 20 seconds of the background poll, as the code already avoids for `telegram-chat`.

The registrar's «Мой дашборд» tab (`registrar-header.js`) already filters on `isModuleAllowed(t.id)`, so it follows the rule with no change. The doctor's cabinet «Дашборд» tab (`consultation.js`) is its own screen and never calls the gate or `dashboard_summary`. The test pins both. `views/dashboard.js` needs no change: its tiles already lead only to routes `isRouteAllowed` opens.

**Files:**
- Create: `public/js/admin/views/finance.js`
- Modify: `public/js/admin.js:35` (import), `:159-160` (NAV), `:186` (CRUMBS), `:864` (route), `:1142-1143` (patients badge), `:1909` (doctor fallback)
- Modify: `public/js/admin/views/registration.js:83`
- Test: `public/js/admin/__tests__/finance-nav.test.mjs` (new); `public/js/admin/__tests__/fx-window.test.mjs` (append)

- [ ] **Step 1: Write the failing tests.** Create `public/js/admin/__tests__/finance-nav.test.mjs`:

```js
// FIN_ROLE_V1 — пункт «Финансы» в меню и что вокруг «Дашборда» поменялось в
// оболочке (admin.js). Сам замок — permissions.js (fin-role-gate.test.mjs); здесь
// — что оболочка его соблюдает и не ведёт людей туда, куда им нельзя.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const admin = read('admin.js');
const navBlock = admin.slice(admin.indexOf('const NAV = ['), admin.indexOf('];', admin.indexOf('const NAV = [')));
const navIds = [...navBlock.matchAll(/\{\s*id:\s*'([^']+)'/g)].map((m) => m[1]);

test('«Финансы» — в разделе «Аналитика», сразу после «Дашборда»', () => {
  assert.match(navBlock, /\{ id: 'finance', label: 'Финансы', icon: 'Trend' \}/);
  assert.equal(navIds[navIds.indexOf('dashboard') + 1], 'finance');
  const analytics = navBlock.slice(navBlock.indexOf("{ section: 'Analytics' }"));
  assert.ok(analytics.includes("id: 'finance'"), 'пункт в «Аналитике»');
});

test('маршрут «finance» рисует renderFinance и переживает перезагрузку', () => {
  assert.match(admin, /import \{ renderFinance \}\s+from '\.\/admin\/views\/finance\.js\?v=fin1';/);
  assert.match(admin, /case 'finance':\s+return void await renderFinance\(viewRoot, ctx\);/);
  assert.match(admin, /finance:\s+\['Insights', 'Финансы'\]/, 'CRUMBS: сохранённый маршрут признаётся');
});

test('сохранённый маршрут по-прежнему проверяется замком', () => {
  assert.match(admin, /if \(!isRouteAllowed\(target\)\) target = firstAllowedView\(\);/);
});

test('врач без строки роли больше не получает «Дашборд»', () => {
  const fb = admin.slice(admin.indexOf("setEffectiveFromRole({ name: 'Doctor'"), admin.indexOf('} });', admin.indexOf("setEffectiveFromRole({ name: 'Doctor'")));
  assert.match(fb, /sections: \['patients', 'consultation', 'labs', 'patient-documents'\]/);
  assert.ok(!fb.includes("'dashboard'"));
});

test('счётчик пациентов в меню не спрашивают те, кому пациенты закрыты', () => {
  const nav = admin.slice(admin.indexOf('async function loadNavCounts()'), admin.indexOf('renderSidebar();', admin.indexOf('async function loadNavCounts()')));
  assert.match(nav, /if \(isModuleAllowed\('patients'\)\) \{\s*const pRes = await scopeCid\(supabase\.from\('patients'\)/);
});

test('«Отмена» в регистрации ведёт к пациентам, а не на дашборд', () => {
  const reg = read('admin/views/registration.js');
  assert.match(reg, /onclick: \(\) => onNavigate\('patients'\) \}, 'Отмена'\)/);
  assert.ok(!/onNavigate\('dashboard'\)/.test(reg));
});

test('«Мой дашборд» регистратора идёт через тот же замок', () => {
  const rh = read('admin/views/registrar-header.js');
  assert.match(rh, /\{ id: 'dashboard',\s+label: 'Мой дашборд'/);
  assert.match(rh, /const visibleTabs = \(\) => TABS\.filter\(t => isModuleAllowed\(t\.id\)\);/);
});

test('вкладка «Дашборд» в кабинете врача — своя, замок её не трогает', () => {
  const c = read('admin/views/consultation.js');
  assert.ok(!c.includes("isModuleAllowed('dashboard')"));
  assert.ok(!c.includes('dashboard_summary'));
});
```

Append to the end of `public/js/admin/__tests__/fx-window.test.mjs`:

```js

// ---- FIN_ROLE_V1 — раздел «Финансы»: та же панель вкладкой ----------------------
const { renderFinance } = await import('../views/finance.js?v=fin1');

test('«Финансы»: заголовок и вкладка «Курс доллара» с той же панелью', async () => {
    asUser('finance');
    calls.length = 0;
    const root = mkEl('div');
    await renderFinance(root);
    assert.equal(flat(textOf(all(root).find((n) => n.tagName === 'H1'))), 'Финансы');
    const tab = all(root).find((n) => n.tagName === 'BUTTON' && n.attrs['data-tab'] === 'fx');
    assert.equal(flat(textOf(tab)), 'Курс доллара');
    assert.ok(String(tab.className).includes('active'));
    assert.deepEqual(calls[0], ['fx_rates_month', {}]);
    assert.ok(btn(root, /^Сохранить курс$/), 'финансист правит и отсюда');
});

```

- [ ] **Step 2: Run them and see them fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/finance-nav.test.mjs public/js/admin/__tests__/fx-window.test.mjs
```

Expected: FAIL:
- in `finance-nav.test.mjs`, 5 tests fail (NAV, route, doctor fallback, badge, «Отмена»); the saved-route, registrar-header and consultation tests already pass;
- in `fx-window.test.mjs`, the 10 panel tests pass, then the file fails with `ERR_MODULE_NOT_FOUND` for `views/finance.js`.

- [ ] **Step 3: Create the page.** Create `public/js/admin/views/finance.js`:

```js
// FIN_ROLE_V1 — раздел «Финансы» (меню «Аналитика»): экраны администратора и
// финансиста. Открывает его hasFinRole (permissions.js), а не строка роли. На
// шаге 1 одна вкладка — «Курс доллара», то же окно, что кнопка в шапке кассы.
import { h, Icon, clear, PageHead } from '../ui.js';
import { renderFxPanel } from './fx-window.js?v=fxw1';   // тот же адрес, что у кассы: один модуль, не два

const TABS = [
    { id: 'fx', label: 'Курс доллара', icon: 'Coins', render: (el) => renderFxPanel(el) },
];
let _tab = 'fx';

export async function renderFinance(container) {
    clear(container);
    const bar = h('div', { class: 'proc-tabs' });
    const body = h('div', { class: 'card', style: { padding: '16px' } });
    const paint = async () => {
        clear(bar);
        for (const t of TABS) {
            bar.appendChild(h('button', {
                class: 'proc-tab' + (t.id === _tab ? ' active' : ''), type: 'button', 'data-tab': t.id,
                onclick: () => { _tab = t.id; paint(); },
            }, Icon(t.icon, { size: 14 }), t.label));
        }
        clear(body);
        await (TABS.find((t) => t.id === _tab) || TABS[0]).render(body);
    };
    container.appendChild(h('div', { class: 'fade-in' }, PageHead({ title: 'Финансы' }), bar, body));
    await paint();
}
```

- [ ] **Step 4: Wire it into `public/js/admin.js`.** The import:

In `public/js/admin.js`, line 35, replace:

```js
import { renderDashboard }    from './admin/views/dashboard.js?v=dash4';
```

with:

```js
import { renderDashboard }    from './admin/views/dashboard.js?v=dash4';
import { renderFinance }      from './admin/views/finance.js?v=fin1';   // FIN_ROLE_V1 — «Финансы»
```

The NAV item:

In `public/js/admin.js`, lines 159–160, replace:

```js
    { id: 'dashboard', label: 'Dashboard', icon: 'Dashboard' },
    { id: 'reports-hub', label: 'Reports', icon: 'Chart' },   // REPORTS_HUB_V1
```

with:

```js
    // FIN_ROLE_V1 — «Дашборд» и «Финансы» видят только администратор и финансист
    // (permissions.js hasFinRole), а не тот, кому раздел выдан в «Настройки → Роли».
    { id: 'dashboard', label: 'Dashboard', icon: 'Dashboard' },
    { id: 'finance', label: 'Финансы', icon: 'Trend' },   // FIN_ROLE_V1
    { id: 'reports-hub', label: 'Reports', icon: 'Chart' },   // REPORTS_HUB_V1
```

The crumb (it also marks the saved route as valid):

In `public/js/admin.js`, line 186, replace:

```js
    dashboard:     ['Insights', 'Dashboard'],
```

with:

```js
    dashboard:     ['Insights', 'Dashboard'],
    finance:       ['Insights', 'Финансы'],   // FIN_ROLE_V1
```

The route:

In `public/js/admin.js`, line 864, replace:

```js
            case 'dashboard':     return void await renderDashboard(viewRoot, ctx);
```

with:

```js
            case 'dashboard':     return void await renderDashboard(viewRoot, ctx);
            case 'finance':       return void await renderFinance(viewRoot, ctx);   // FIN_ROLE_V1
```

The patients badge in `loadNavCounts()`:

In `public/js/admin.js`, lines 1142–1143, replace:

```js
        const pRes = await scopeCid(supabase.from('patients').select('id', { count: 'exact', head: true }).eq('active', true));
        if (!pRes.error) navCounts.patients = pRes.count ?? 0;
```

with:

```js
        // FIN_ROLE_V1 — финансисту таблица пациентов закрыта: без проверки он
        // получал бы 403 каждые 20 секунд фонового опроса.
        if (isModuleAllowed('patients')) {
            const pRes = await scopeCid(supabase.from('patients').select('id', { count: 'exact', head: true }).eq('active', true));
            if (!pRes.error) navCounts.patients = pRes.count ?? 0;
        }
```

The doctor fallback in `applyActorPermissions()`:

In `public/js/admin.js`, line 1909, replace:

```js
            sections: ['patients', 'consultation', 'labs', 'dashboard', 'patient-documents'],
```

with:

```js
            sections: ['patients', 'consultation', 'labs', 'patient-documents'],   // FIN_ROLE_V1 — без «Дашборда»
```

`firstAllowedView()` stays as it is. Admin and finance land on «Дашборд», the first allowed NAV item. Everyone else lands where they did before, because they never reach `dashboard`.

- [ ] **Step 5: «Отмена» in registration** (the file is imported under several tags; leave the tags):

In `public/js/admin/views/registration.js`, line 83, replace:

```js
                h('button', { class: 'btn btn-danger', onclick: () => onNavigate('dashboard') }, 'Отмена'),
```

with:

```js
                h('button', { class: 'btn btn-danger', onclick: () => onNavigate('patients') }, 'Отмена'),   // FIN_ROLE_V1 — дашборд регистратору закрыт
```

- [ ] **Step 6: Run the tests and see them pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/finance-nav.test.mjs public/js/admin/__tests__/fx-window.test.mjs server/db/migrations/055.test.js public/js/admin/__tests__/commerce-section.test.mjs
```

Expected: PASS (8 tests in `finance-nav.test.mjs`, 11 in `fx-window.test.mjs`). `055.test.js` now sees the `finance` NAV id and forgives it through `FIN_GATE`.

- [ ] **Step 7: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add public/js/admin/views/finance.js public/js/admin.js public/js/admin/views/registration.js public/js/admin/__tests__/finance-nav.test.mjs public/js/admin/__tests__/fx-window.test.mjs
git commit -m "«Финансы» in the sidebar with the rate tab; shell follows the dashboard rule (FIN_ROLE_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task B4: «Курс доллара» in the cashier banner

The button goes right after «X-отчёт», with the `Coins` icon, and opens `openFxWindow()`. The cashier sees the rate and the month and has nothing to edit (B2). The import uses the same address as `finance.js` (`./fx-window.js?v=fxw1`), so the browser loads one module, not two. `shiftBanner` gets a test export like its neighbours.

**Files:**
- Modify: `public/js/admin/views/cashier-desk.js:32` (import), `:366` (banner), `:2296` (test export)
- Test: `public/js/admin/__tests__/fx-window.test.mjs` (append)

- [ ] **Step 1: Write the failing test.** Append to the end of `public/js/admin/__tests__/fx-window.test.mjs`:

```js

// ---- FX_DESK_V1 — кнопка в шапке кассы ------------------------------------------
const desk = await import('../views/cashier-desk.js');

test('касса: кнопка «Курс доллара» в шапке смены — сразу после «X-отчёт», открывает окно', async () => {
    asUser('cashier');
    const summary = { shift: { id: 7, opened_at: new Date().toISOString() }, totals: { count: 0 }, cashier_name: 'Кассир' };
    const banner = desk.__test_shiftBanner(mkEl('div'), summary);
    const labels = all(banner).filter((n) => n.tagName === 'BUTTON').map((n) => flat(textOf(n)));
    const x = labels.indexOf('X-отчёт');
    assert.ok(x >= 0, 'X-отчёт на месте: ' + labels.join(' | '));
    assert.equal(labels[x + 1], 'Курс доллара');
    calls.length = 0;
    const before = document.body.children.length;
    fire(all(banner).filter((n) => n.tagName === 'BUTTON')[x + 1], 'click'); await tick();
    assert.deepEqual(calls[0], ['fx_rates_month', {}]);
    assert.equal(document.body.children.length, before + 1, 'окно открыто');
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fx-window.test.mjs
```

Expected: FAIL, 1 test: `TypeError: desk.__test_shiftBanner is not a function`.

- [ ] **Step 3: Implement.** The import, after the `shared/fx.js` line:

In `public/js/admin/views/cashier-desk.js`, line 32, replace:

```js
import { parseRate, parseUsd, usdValue, payPlan, formatUsd, formatRate, usdPaymentsNote } from '../../shared/fx.js?v=fx1';   // USD_PAY_V1
```

with:

```js
import { parseRate, parseUsd, usdValue, payPlan, formatUsd, formatRate, usdPaymentsNote } from '../../shared/fx.js?v=fx1';   // USD_PAY_V1
import { openFxWindow } from './fx-window.js?v=fxw1';   // FX_DESK_V1 — тот же адрес, что у «Финансы»: один модуль, не два
```

The button in `shiftBanner()`:

In `public/js/admin/views/cashier-desk.js`, line 366, replace:

```js
            bannerBtn('X-отчёт', 'Doc', () => xReportModal()),
```

with:

```js
            bannerBtn('X-отчёт', 'Doc', () => xReportModal()),
            // FX_DESK_V1 — курс доллара на сегодня и за месяц; кассир только смотрит.
            bannerBtn('Курс доллара', 'Coins', () => openFxWindow()),
```

The test export:

In `public/js/admin/views/cashier-desk.js`, line 2296, replace:

```js
export const __test_kpiTiles = kpiTiles;   // USD_PAY_V1
```

with:

```js
export const __test_kpiTiles = kpiTiles;   // USD_PAY_V1
export const __test_shiftBanner = shiftBanner;   // FX_DESK_V1
```

Do not change the `?v=usdpay4` tag `admin.js` uses for `cashier-desk.js`. Static `.js` is served `Cache-Control: no-cache` (`server/app.js`, NO_STALE_CODE_V1), so the browser revalidates and gets the new file anyway. Moving the tag only risks two addresses for one module.

- [ ] **Step 4: Run the tests and see them pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fx-window.test.mjs public/js/admin/__tests__/till-usd.test.mjs public/js/admin/__tests__/import-tags-usd.test.mjs
```

Expected: PASS (12 tests in `fx-window.test.mjs`; `till-usd.test.mjs` unchanged).

- [ ] **Step 5: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add public/js/admin/views/cashier-desk.js public/js/admin/__tests__/fx-window.test.mjs
git commit -m "Cashier banner: «Курс доллара» opens the rate window (FX_DESK_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task B5: The Settings item goes

Settings → «Курс доллара» is removed (spec §2). `fx-settings.js` and its test are deleted, since `fx-window.js` replaces them. `fx-settings.js` had one importer, this Settings item (`grep -rn "fx-settings" public` shows only `settings-hub.js` and the two tests). The `adminOnly` mechanism in `settings-hub.js` (`isAdminUser`, `itemAllowed`) has no item left, but it stays: it is a working filter, and removing it is unrelated cleanup. `settings-fx-admin.test.mjs` is turned around to pin that nobody sees the item.

**Files:**
- Modify: `public/js/admin/views/settings-hub.js:166-168`
- Delete: `public/js/admin/views/fx-settings.js`, `public/js/admin/__tests__/fx-settings.test.mjs`
- Test: `public/js/admin/__tests__/settings-fx-admin.test.mjs:1-2`, `:70-80`

- [ ] **Step 1: Write the failing test.** The header:

In `public/js/admin/__tests__/settings-fx-admin.test.mjs`, lines 1–2, replace:

```js
// FX_RATE_V1 — пункт «Курс доллара» в Настройках виден только администратору:
// остальным сервер ответил бы по-английски «Your role is not allowed…».
```

with:

```js
// FX_DESK_V1 — пункта «Курс доллара» в Настройках больше нет ни у кого: окно
// курса живёт в «Финансы → Курс доллара» и в шапке кассы (fx-window.js).
```

and the three tests at the end:

In `public/js/admin/__tests__/settings-fx-admin.test.mjs`, replace everything from line 70 (`test('администратор видит «Курс доллара»', async () => {`) to the end of the file (line 80) with:

```js
test('в Настройках «Курса доллара» нет — ни у администратора, ни у кассира', async () => {
    for (const user of [{ id: 1, role: 'admin' }, { id: 2, role: 'cashier', extra_roles: ['admin'] }, { id: 3, role: 'finance' }, { id: 4, role: 'cashier' }]) {
        const t = await hubFor(user);
        assert.ok(!/Курс доллара/.test(t), user.role + ': пункт должен уйти');
        assert.match(t, /Провайдеры онлайн-платежей/, 'прочие пункты группы на месте');
    }
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/settings-fx-admin.test.mjs
```

Expected: FAIL with `admin: пункт должен уйти`.

- [ ] **Step 3: Remove the item.**

In `public/js/admin/views/settings-hub.js`, lines 166–168, replace:

```js
            // FX_RATE_V1 — курс доллара OFB для оплаты в долларах и отчётов кассы.
            { label: 'Курс доллара', desc: 'Курс OFB для оплаты в долларах и отчётов кассы', icon: 'Coins', live: true, adminOnly: true,
              action: () => import('./fx-settings.js?v=fx1').then((m) => m.openFxSettings()) },
```

with:

```js
            // FX_DESK_V1 — «Курс доллара» переехал в «Финансы» и в шапку кассы (fx-window.js).
```

Then delete the old window and its test:

```bash
git rm public/js/admin/views/fx-settings.js public/js/admin/__tests__/fx-settings.test.mjs
```

`import-tags-usd.test.mjs` still lists `fx-settings.js` in `WATCHED` until Task C2. A watched module nobody imports is simply not found, so the test stays green.

- [ ] **Step 4: Run the tests and see them pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/settings-fx-admin.test.mjs public/js/admin/__tests__/import-tags-usd.test.mjs
```

Expected: PASS.

- [ ] **Step 5: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add public/js/admin/views/settings-hub.js public/js/admin/__tests__/settings-fx-admin.test.mjs
git commit -m "Settings no longer has «Курс доллара»; fx-settings.js gives way to fx-window.js (FX_DESK_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

(The `git rm` in step 3 already staged the two deletions.)

---

### Task B6: «Финансист» in the role lists and the Roles editor

The role goes into the three browser role lists that mirror the server (spec §1, «added to every role list»; the same pattern as `fund-role.test.js`):
- **Employees.** `employees.js` `ROLES` (an admin can assign it).
- **Roles editor.** `settings-hub.js` `ROLE_LIST`, so finance's row can be edited: «Отчёты» on or off, which decides the money on the dashboard. The editor also gets one line saying «Дашборд» and «Финансы» are not granted there.
- **Staff import.** `section-import-export.js` `VALID_ROLE_KEYS`, the template's role dropdown.

The legacy page `public/js/users.js` keeps its own short list without `callcenter`, `medrep` and `fund_manager`; it is left alone like them.

**Files:**
- Modify: `public/js/admin/views/settings-hub.js:1212-1213` (`ROLE_LIST`; line numbers after B5), `:1238-1239` (help card)
- Modify: `public/js/admin/views/employees.js:24`
- Modify: `public/js/admin/views/section-import-export.js:61`
- Test: `public/js/admin/__tests__/fin-role-lists.test.mjs` (new)

- [ ] **Step 1: Write the failing test.** Create `public/js/admin/__tests__/fin-role-lists.test.mjs`:

```js
// FIN_ROLE_V1 — роль «Финансист» есть во всех списках ролей браузера: в
// «Сотрудники» (кого можно назначить), в «Настройки → Роли» (чью строку можно
// править) и в шаблоне импорта сотрудников. Список ролей сервера — эталон.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { VALID_ROLES } from '../../../../server/services/roles.js';

const src = (p) => fs.readFileSync(new URL('../views/' + p, import.meta.url), 'utf8');

test('«Сотрудники»: роль «Финансист» можно назначить', () => {
  assert.match(src('employees.js'), /\['finance', 'Финансист'\]/);
});

test('«Настройки → Роли»: строка «Финансист» и подсказка про дашборд', () => {
  const s = src('settings-hub.js');
  assert.match(s, /\{ key: 'finance',\s+label: 'Финансист' \}/);
  assert.match(s, /Дашборд и «Финансы» видят только администратор и финансист — их здесь не выдают\./);
});

test('импорт сотрудников знает ровно роли сервера', () => {
  const m = src('section-import-export.js').match(/const VALID_ROLE_KEYS = (\[[^\]]*\])/);
  assert.ok(m, 'VALID_ROLE_KEYS на месте');
  const keys = JSON.parse(m[1].replace(/'/g, '"'));
  assert.deepEqual([...keys].sort(), [...VALID_ROLES].sort());
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fin-role-lists.test.mjs
```

Expected: FAIL, 3 tests. The last one shows `VALID_ROLE_KEYS` without `'finance'` against the server's list.

- [ ] **Step 3: Implement.** The role list:

In `public/js/admin/views/settings-hub.js`, lines 1212–1213, replace:

```js
    { key: 'fund_manager', label: 'Менеджер по фондам' },   // FUND_CASES_V1
];
```

with:

```js
    { key: 'fund_manager', label: 'Менеджер по фондам' },   // FUND_CASES_V1
    { key: 'finance',   label: 'Финансист' },   // FIN_ROLE_V1
];
```

and the help card of the Roles editor (`renderRolesEditor`):

In `public/js/admin/views/settings-hub.js`, lines 1238–1239, replace:

```js
                'This controls the sidebar and edit/delete buttons each role sees. Data access is also enforced on the server by the base role — so this is a UI-access layer on top of that, not the only lock.'),
        ),
```

with:

```js
                'This controls the sidebar and edit/delete buttons each role sees. Data access is also enforced on the server by the base role — so this is a UI-access layer on top of that, not the only lock.',
                // FIN_ROLE_V1 — эти два экрана открывает роль, а не галочка ниже.
                h('div', { style: { marginTop: '4px' } }, 'Дашборд и «Финансы» видят только администратор и финансист — их здесь не выдают.')),
        ),
```

In `public/js/admin/views/employees.js`, lines 24–25, replace:

```js
    ['fund_manager', 'Менеджер по фондам'],   // FUND_CASES_V1
    ['admin', 'Администратор'],
```

with:

```js
    ['fund_manager', 'Менеджер по фондам'],   // FUND_CASES_V1
    ['finance', 'Финансист'],   // FIN_ROLE_V1
    ['admin', 'Администратор'],
```

In `public/js/admin/views/section-import-export.js`, line 61, replace:

```js
const VALID_ROLE_KEYS = ['admin', 'registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep', 'fund_manager'];   // MEDREP_ROLE_V1, FUND_CASES_V1
```

with:

```js
const VALID_ROLE_KEYS = ['admin', 'registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep', 'fund_manager', 'finance'];   // MEDREP_ROLE_V1, FUND_CASES_V1, FIN_ROLE_V1
```

- [ ] **Step 4: Run the tests and see them pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fin-role-lists.test.mjs public/js/admin/__tests__/settings-fx-admin.test.mjs server/services/rpc/fund-role.test.js
```

Expected: PASS (3 tests in `fin-role-lists.test.mjs`).

- [ ] **Step 5: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add public/js/admin/views/settings-hub.js public/js/admin/views/employees.js public/js/admin/views/section-import-export.js public/js/admin/__tests__/fin-role-lists.test.mjs
git commit -m "«Финансист» in Employees, the Roles editor and the staff import (FIN_ROLE_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task C1: Translations

Every new UI string gets en and uz. «Финансы» is also the sidebar label, which the sidebar takes from `i18n.js` (`t('sidebar.nav.' + id, label)`), so the three `sidebar.nav` dictionaries get a `finance` key.

The new strings are:
- **Names:** Финансы, Финансист.
- **Roles editor:** the hint.
- **403 text:** «Раздел «Финансы» вам не выдан.» The panel's error line is built with `h()` and translates it.
- **Panel:** «Курса ещё нет.», «перенесён с {d}», «Предыдущий месяц», «Следующий месяц» (button `title`s, translated by `h()`).
- **Month names:** the twelve, through `tr()` in `monthLabel`.

Everything else the panel shows is already translated (USD_PAY_V1/FX_RATE_V1), and the test checks that too. The two 400 texts of `fx_rates_month` are not added: the panel always sends a valid month, so they cannot reach a screen.

**Files:**
- Modify: `public/js/admin/i18n-strings.js:3030-3031` (append before the closing `};`)
- Modify: `public/js/admin/i18n.js:40`, `:121`, `:203`
- Test: `public/js/admin/__tests__/fin-strings.test.mjs` (new)

- [ ] **Step 1: Write the failing test.** Create `public/js/admin/__tests__/fin-strings.test.mjs` (same checks as `usd-strings.test.mjs`, plus the reused strings and the sidebar label):

```js
// FIN_ROLE_V1, FX_DESK_V1 — у каждой новой надписи есть en и uz: владелец смотрит
// программу по-английски. Тот же порядок проверок, что в usd-strings.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');

const NEW = [
  'Финансы',
  'Финансист',
  'Дашборд и «Финансы» видят только администратор и финансист — их здесь не выдают.',
  'Раздел «Финансы» вам не выдан.',
  'Курса ещё нет.',
  'перенесён с {d}',
  'Предыдущий месяц',
  'Следующий месяц',
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];
// Уже переведены раньше (USD_PAY_V1, FX_RATE_V1) и снова нужны окну курса.
const REUSED = ['Курс доллара', 'Сегодня:', '{n} сум за $1', 'курс от {d}', 'нет курса', 'вручную',
  'Дата', 'Покупка', 'Продажа', 'Источник', 'Курс покупки', 'Сохранить курс', 'Обновить сейчас',
  'Получать курс с ofb.uz автоматически', 'Курса ещё нет — впишите вручную или обновите.',
  'Последняя попытка: {e}', 'Не удалось загрузить курс.', 'Курс сохранён', 'Закрыть'];
const slots = (s) => (String(s).match(/\{\w+\}/g) || []).sort().join(',');

test('новые надписи переведены', () => {
  for (const s of NEW) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.equal(STRINGS[s].ru, s, 'ru должен совпадать с ключом: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
  }
});

test('надписи окна курса, переведённые раньше, на месте', () => {
  for (const s of REUSED) assert.ok(STRINGS[s] && STRINGS[s].en && STRINGS[s].uz, 'нет строки: ' + s);
});

test('в шаблонах те же {поля}, что в русском ключе', () => {
  for (const s of NEW) {
    assert.equal(slots(STRINGS[s].en), slots(s), 'en: ' + s);
    assert.equal(slots(STRINGS[s].uz), slots(s), 'uz: ' + s);
  }
});

test('каждый ключ определён в словаре один раз', () => {
  for (const s of NEW) {
    const n = source.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'ключ встречается ' + n + ' раз: ' + s);
  }
});

test('узбекский — латиницей со знаками ʻ и ʼ, без прямого апострофа', () => {
  for (const s of NEW) {
    const uz = STRINGS[s].uz;
    assert.ok(!/['`’‘]/.test(uz), 'прямой апостроф в uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'кириллица в uz: ' + uz);
  }
});

test('пункт меню «Финансы» назван на всех трёх языках (i18n.js sidebar.nav)', () => {
  const src = fs.readFileSync(path.join(HERE, '..', 'i18n.js'), 'utf8');
  const names = [...src.matchAll(/^\s+finance:\s+'([^']+)',/gm)].map((m) => m[1]);
  assert.deepEqual(names, ['Finance', 'Финансы', 'Moliya'], 'en, ru, uz — в порядке словарей');
});
```

- [ ] **Step 2: Run it and see it fail.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fin-strings.test.mjs
```

Expected: FAIL with `нет строки: Финансы` (and the cascade in the slot, duplicate and uz tests), and the sidebar test gets `[]` instead of `['Finance', 'Финансы', 'Moliya']`.

- [ ] **Step 3: Add the strings** after the last entry, before the closing `};`:

In `public/js/admin/i18n-strings.js`, lines 3030–3031, replace:

```js
  "Курс OFB для оплаты в долларах и отчётов кассы": {"en": "OFB rate for dollar payments and cash desk reports", "ru": "Курс OFB для оплаты в долларах и отчётов кассы", "uz": "Dollarda toʻlov va kassa hisobotlari uchun OFB kursi"},
};
```

with:

```js
  "Курс OFB для оплаты в долларах и отчётов кассы": {"en": "OFB rate for dollar payments and cash desk reports", "ru": "Курс OFB для оплаты в долларах и отчётов кассы", "uz": "Dollarda toʻlov va kassa hisobotlari uchun OFB kursi"},
  // FIN_ROLE_V1, FX_DESK_V1 — роль «Финансист», раздел «Финансы», окно «Курс доллара».
  "Финансы": {"en": "Finance", "ru": "Финансы", "uz": "Moliya"},
  "Финансист": {"en": "Finance manager", "ru": "Финансист", "uz": "Moliyachi"},
  "Дашборд и «Финансы» видят только администратор и финансист — их здесь не выдают.": {"en": "The Dashboard and Finance are shown only to the administrator and the finance manager — they are not granted here.", "ru": "Дашборд и «Финансы» видят только администратор и финансист — их здесь не выдают.", "uz": "Boshqaruv paneli va «Moliya» faqat administrator va moliyachiga koʻrinadi — ular bu yerda berilmaydi."},
  "Раздел «Финансы» вам не выдан.": {"en": "The Finance section is not granted to you.", "ru": "Раздел «Финансы» вам не выдан.", "uz": "«Moliya» boʻlimi sizga berilmagan."},
  "Курса ещё нет.": {"en": "No rate yet.", "ru": "Курса ещё нет.", "uz": "Kurs hali yoʻq."},
  "перенесён с {d}": {"en": "carried from {d}", "ru": "перенесён с {d}", "uz": "{d} dan koʻchirilgan"},
  "Предыдущий месяц": {"en": "Previous month", "ru": "Предыдущий месяц", "uz": "Oldingi oy"},
  "Следующий месяц": {"en": "Next month", "ru": "Следующий месяц", "uz": "Keyingi oy"},
  "Январь": {"en": "January", "ru": "Январь", "uz": "Yanvar"},
  "Февраль": {"en": "February", "ru": "Февраль", "uz": "Fevral"},
  "Март": {"en": "March", "ru": "Март", "uz": "Mart"},
  "Апрель": {"en": "April", "ru": "Апрель", "uz": "Aprel"},
  "Май": {"en": "May", "ru": "Май", "uz": "May"},
  "Июнь": {"en": "June", "ru": "Июнь", "uz": "Iyun"},
  "Июль": {"en": "July", "ru": "Июль", "uz": "Iyul"},
  "Август": {"en": "August", "ru": "Август", "uz": "Avgust"},
  "Сентябрь": {"en": "September", "ru": "Сентябрь", "uz": "Sentabr"},
  "Октябрь": {"en": "October", "ru": "Октябрь", "uz": "Oktabr"},
  "Ноябрь": {"en": "November", "ru": "Ноябрь", "uz": "Noyabr"},
  "Декабрь": {"en": "December", "ru": "Декабрь", "uz": "Dekabr"},
};
```

Then the sidebar label, in each of the three `sidebar.nav` dictionaries (16-space indent, right after `dashboard`):

In `public/js/admin/i18n.js`, line 40, replace:

```js
                dashboard:    'Dashboard',
```

with:

```js
                dashboard:    'Dashboard',
                finance:      'Finance',   // FIN_ROLE_V1
```

In `public/js/admin/i18n.js`, line 121, replace:

```js
                dashboard:    'Дашборд',
```

with:

```js
                dashboard:    'Дашборд',
                finance:      'Финансы',   // FIN_ROLE_V1
```

In `public/js/admin/i18n.js`, line 203, replace:

```js
                dashboard:    'Boshqaruv paneli',
```

with:

```js
                dashboard:    'Boshqaruv paneli',
                finance:      'Moliya',   // FIN_ROLE_V1
```

(The `crumbs` dictionaries, 12-space indent, are not touched: the crumbs bar was removed from the topbar and `renderCrumbs()` returns early.)

- [ ] **Step 4: Run the tests and see them pass.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/fin-strings.test.mjs public/js/admin/__tests__/usd-strings.test.mjs
```

Expected: PASS (6 tests in `fin-strings.test.mjs`).

- [ ] **Step 5: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add public/js/admin/i18n-strings.js public/js/admin/i18n.js public/js/admin/__tests__/fin-strings.test.mjs
git commit -m "English and Uzbek for the finance role, «Финансы» and the rate window" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task C2: Import tags

`import-tags-usd.test.mjs` checks that every import of a watched module uses one address. `fx-settings.js` is gone; `fx-window.js` is imported by both `cashier-desk.js` and `finance.js` and must stay one module (one address, `?v=fxw1`). This is a guard on what B2–B4 did, so it passes right away. If it fails, it names the importer with the other tag.

**Files:**
- Test: `public/js/admin/__tests__/import-tags-usd.test.mjs:23-24`

- [ ] **Step 1: Point the guard at the new module.**

In `public/js/admin/__tests__/import-tags-usd.test.mjs`, lines 23–24, replace:

```js
  'admin/views/fx-settings.js', 'admin/views/receipt-print.js', 'admin/views/patient-card.js',
  'admin/views/medreps.js', 'shared/fx.js'];
```

with:

```js
  'admin/views/fx-window.js', 'admin/views/receipt-print.js', 'admin/views/patient-card.js',
  'admin/views/medreps.js', 'shared/fx.js'];   // FX_DESK_V1 — fx-window.js: касса и «Финансы» под одним адресом
```

- [ ] **Step 2: Run it.**

```bash
node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test public/js/admin/__tests__/import-tags-usd.test.mjs
```

Expected: PASS.

- [ ] **Step 3: Full suite, then commit.**

```bash
npm test
```

Expected: `ℹ fail 0`.

```bash
git add public/js/admin/__tests__/import-tags-usd.test.mjs
git commit -m "Import-tag guard watches fx-window.js (FX_DESK_V1)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task C3: CLAUDE.md and the full suite

`CLAUDE.md` says where the OFB reading is switched off; that place moved. `RELEASE_NOTES.md` line 5 also says «Settings → «Курс доллара»», but it is written at release time and is not touched here. The spec itself mentions the old Settings window only as the current state, so it needs no change either.

**Files:**
- Modify: `CLAUDE.md:23-24`

- [ ] **Step 1: Edit.**

In `CLAUDE.md`, lines 23–24, replace:

```text
switched off in Settings → Курс доллара or with `FX_FETCH=0`; tests may never
reach the network (`scripts/test-safe-ports.mjs` refuses any non-loopback fetch).
```

with:

```text
switched off in Финансы → Курс доллара (admin and finance only) or with
`FX_FETCH=0`; tests may never reach the network (`scripts/test-safe-ports.mjs`
refuses any non-loopback fetch).
```

- [ ] **Step 2: The whole suite.**

```bash
npm test
```

Expected: `ℹ fail 0`. A trial run of exactly this plan on a copy of the branch gave `ℹ tests 3857`, `ℹ pass 3857`.

- [ ] **Step 3: Commit.**

```bash
git add CLAUDE.md
git commit -m "CLAUDE.md: the OFB reading is switched off in Финансы → Курс доллара" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 4: Check the branch.** `git status` is clean. `git log --oneline -14` shows the 13 commits of this plan on top of `061f29e`.

---

## Self-review notes

- **Spec coverage, §1 «Role and access (FIN_ROLE_V1)»:**

  | Spec bullet | Tasks |
  |---|---|
  | role `finance` «Финансист» in every role list | A1 (`VALID_ROLES`), B6 (Employees, Roles editor, staff import), C1 (label in en/uz) |
  | not in `ALL_STAFF`; reads `users`, `role_permissions` and the reference tables a screen proves to need | A1 (`SHELL_READERS`, unit test), A4 (logs in over HTTP; shell reads, dashboard, reports hub and the Финансы tab without 403) |
  | 403 on patients, visits, lab_results, vitals, prescriptions, patient_conditions | A1 (unit), A4 (HTTP) |
  | migration seeds the row with `INSERT OR IGNORE`, `reports-hub: viewer` | A2 |
  | `FIN_ROLES = ['admin','finance']`; finance RPCs check `hasAnyRole(user, FIN_ROLES)` | A1 (constant), A2 (dashboard), A3 (rate editors) |
  | server: `dashboardForUser` 403 «Раздел «Дашборд» вам не выдан.» unless FIN_ROLES; money tiles stay on `reports-hub` | A2 |
  | client: `hasFinRole`; `isModuleAllowed('dashboard'/'finance')` use it and nothing else | B1 (also `isRouteAllowed`) |
  | doctor fallback without `dashboard`; `firstAllowedView` unchanged; registrar's «Мой дашборд» follows | B3 |
  | neither key in `NAV_MODULES`; 055.test.js exceptions | B1 |
  | migration strips `dashboard` from `sections` and `levels` except admin, `json_valid`, other keys kept, bad JSON left | A2 |
  | sidebar module «Финансы» (`finance`, Analytics) holding «Курс доллара» | B3 |

- **Spec coverage, §2 «The rate in the cashier window (FX_DESK_V1)»:**

  | Spec bullet | Tasks |
  |---|---|
  | «Курс доллара» button in the cashier banner next to «X-отчёт»; the same window as a tab of «Финансы» | B4, B3, B2 |
  | today's rate and a month table up to today, newest first; the four columns; carried day grey with «перенесён с DD.MM»; ‹ › bounds | B2 (screen), A3 (bounds come from the server) |
  | `fx_rates_month` for admin, finance and cashier; the response shape; 400 for a future or malformed month; days from `day.js` | A3 |
  | editing only for admin and finance; `fx_rate_set`, `fx_fetch_now`, `fx_settings_save`, `fx_rates_list` on FIN_ROLES; `fx_rate_for` open | B2, A3 |
  | Settings item removed; `fx-settings.js` becomes `fx-window.js` | B5, B2, C2 |
  | money stores the rate it used (§6, §7) | nothing to build in step 1: no money entries exist yet, and `fx_rate_set` keeps its meaning |

- **«When something goes wrong»:** a role without admin/finance on a finance RPC → 403 «Раздел «Финансы» вам не выдан.» (A3: the four editors and `fx_rates_month`; the dashboard keeps its own «Дашборд» message, as §1 says). Malformed permissions JSON in migration 115 → row unchanged, no failure (A2).
- **«Tests» rows for step 1:**
  - finance in every role list: A1, B6;
  - dashboard 403 for every other seeded role, allowed for admin and finance as primary and extra role: A2;
  - client rule counts extra roles: B1, B2;
  - finance 403 from `/api/db` on the patient tables: A1, A4 (the fin tables come with step 2);
  - migration 115 fresh, upgraded with custom rows, malformed JSON, `patient_tabs`: A2;
  - 055 updated: B1;
  - `fx_rates_month` days, carried days, paging bounds, role matrix: A3;
  - import-tag test for `fx-window.js`: C2;
  - i18n: C1.
- **Checked before writing:** every task was run on a scratch copy of the branch in this order. The plan's code and edits were replayed step by step, each «see it fail» and «see it pass» was checked, and the full suite after each task ended with `ℹ fail 0` (3857 tests at the end).

- **Choices made, and why:**
  1. **Five more shell tables than the spec names.** The reads are `doc_settings`, `doc_branding`, `companies`, `user_branches` (with its `branches` embed) and `branches`, all loaded by the shell for every user. Without them the shell gets 403s on login, and `branches` is also the reports hub's filter. The spec's clause «any reference table a Финансы screen proves to need» covers them; A4 is the proof. No patient table is opened.
  2. **Real table names.** The spec's «vitals» and «prescriptions» are `patient_vitals` and `admission_prescriptions` (no tables have the short names). The tests use the real names, and A1 also checks `invoices` and `payments`.
  3. **Migration and gate in one task (A2).** Either alone leaves `npm test` red: the migration strips `dashboard` from the rows the old gate reads, and the new tests need the finance row.
  4. **`fx_rates_month` without a month means the current month.** That covers a missing month, `null` and `''`. The spec only says a month that is not `YYYY-MM` is refused. A present but malformed value is still refused (400); the window's first call sends `{}`.
  5. **The today line comes from the response.** It is `days[0]` of the current-month response, instead of a new response field. The spec's response shape is kept exactly. The line stays while paging back.
  6. **New refusal text for the rate RPCs.** It was the English «Your role is not allowed…»; it is now «Раздел «Финансы» вам не выдан.», as the spec's error table says. The status codes (401/403) did not change.
  7. **`fx_rates_list` is kept** on FIN_ROLES, as the spec says, though no screen calls it now. Who saved a manual rate (`saved_by_name`) is no longer shown: the spec's day row has no such field.
  8. **The client rule runs first.** It is the first line of `isModuleAllowed`/`isRouteAllowed`, ahead of the full-access shortcut, so no role row can open or close the two screens. A side effect: the super-admin-only «View as role» preview still shows Дашборд/Финансы to a super admin. The server answers by the real user either way.
  9. **The patients badge is gated** with `isModuleAllowed('patients')`. Otherwise finance would hit a 403 every 20 s of the background poll.
  10. **Registration «Отмена» goes to patients.** It went to the dashboard, which registrars can no longer open.
  11. **No `?v=` tags were bumped.** Static code is revalidated on every load (`Cache-Control: no-cache`, NO_STALE_CODE_V1). The new modules get `fxw1`/`fin1`, and `fx-window.js` is imported under one address by both users (C2 guards it).
  12. **Kept as they are:** the unused `adminOnly` filter in `settings-hub.js`; the legacy `public/js/users.js` role list (it already lacks `callcenter`, `medrep`, `fund_manager`); `server/db/migrations/013.test.js` (admin keeps `dashboard`); `views/dashboard.js` (its tiles already lead only to allowed routes); the `crumbs` i18n dictionaries (the crumbs bar is gone).
  13. **The two 400 texts of `fx_rates_month` are not translated.** No screen can produce them. The 403 text is translated, because the panel shows server errors through `h()`.
  14. **«Финансы» uses the `proc-tabs` bar.** It is the same bar as «Закупки», so steps 2 and 3 add their tabs as new `TABS` entries in `finance.js`.
  15. **Who lands where.** Admin and finance land on «Дашборд», the first allowed NAV item. Every other role lands where it did before (the `visits` landing rule is unchanged).
  16. **Known flake.** `112.test.js` sometimes fails at file level in the full run and passes alone. It was already failing that way on the untouched branch (3802 pass, 1 fail).
