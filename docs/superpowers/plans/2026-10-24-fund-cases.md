# Fund cases («Фонды») Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A CRM-like «Фонды» section where a fund manager opens a case per Yo'llanma for a patient, attaches the fund's required documents, and moves the case through stages.

**Architecture:** Three new tables (`fund_cases`, `fund_case_documents`, `fund_case_events`) written only through a new RPC module that enforces roles and the "all documents before «Документы готовы»" gate. One shared definition of funds/documents is imported by server and client. A new admin view renders the kanban and the case card, reusing the existing patient registration form and the existing file storage.

**Tech Stack:** Node.js + Express + better-sqlite3 (server), vanilla JS ES modules with no build step (client), `node --test` for all tests.

**Spec:** `docs/superpowers/specs/2026-10-24-fund-cases-design.md`

## Global Constraints

- Funds (keys → labels): `gov_insurance` → «Государственное страхование», `vaqf` → «VAQF», `saxovat` → «Saxovat va ko'mak».
- Documents (keys → labels): `passport` → «Паспорт», `xulosa` → «Заключение врача (XULOSA)», `vaqf_certificate` → «Сертификат VAQF», `mahalla_decision` → «Решение махалли (Mahalla 7-ligi qarori)», `order` → «Направление (Yo'llanma)».
- Required per fund: `gov_insurance` = passport, xulosa, order · `vaqf` = passport, xulosa, vaqf_certificate, order · `saxovat` = passport, xulosa, mahalla_decision, order.
- Stages (keys → labels): `new` «Новый», `collecting` «Сбор документов», `ready` «Документы готовы», `treatment` «На лечении», `done` «Завершено», `rejected` «Отказ».
- Gated stages (require every required document): `ready`, `treatment`, `done`.
- Role key `fund_manager`, label «Менеджер по фондам». RPC access: `admin`, `fund_manager`.
- No billing: never touch `invoices`, `payers`, `patients.payer_id`.
- Files: bucket `clinic-docs` (`BRANCH_BUCKET`), path prefix `fund-cases/<case_id>/<doc_key>/`, max 20 MB (server limit).
- Shared working tree with other Claude sessions: **never `git add -A`**; stage explicit paths only. Edit existing files with the Edit tool (preserves line endings); check `git diff --stat <file>` touches only your lines. `public/js/admin.js` and `public/admin.html` must stay LF.
- Migration number: use the next free number; at plan time that is `099`. Run `ls server/db/migrations | sort | tail -3` first; if `099_*` exists, use the next free number and rename the test file to match.
- Run tests with `node --experimental-vm-modules --test <files>` (that is what `npm test` uses).

---

## File Structure

| File | Responsibility |
|---|---|
| `public/js/shared/fund-docs.js` (create) | Single source of truth: funds, document labels, required documents per fund. Imported by server and client. |
| `server/db/migrations/099_fund_cases.sql` (create) | Tables + seeded `role_permissions` row for `fund_manager`. |
| `server/db/migrations/099.test.js` (create) | Migration test. |
| `server/services/roles.js` (modify) | Add `fund_manager` to `VALID_ROLES`. |
| `server/db/schema-registry.js` (modify) | `fund_manager` in `ALL_STAFF` (read lookups the registration form needs) and in `patients.write.insert.roles`. |
| `server/services/rpc/fund-cases.js` (create) | All fund-case RPCs and rules. |
| `server/services/rpc/fund-cases.test.js` (create) | RPC tests. |
| `server/services/rpc/index.js` (modify) | Register RPC names. |
| `public/js/admin/views/funds-board.js` (create) | Pure client helpers (stages, grouping, badge) — testable without DOM. |
| `public/js/admin/__tests__/funds-board.test.mjs` (create) | Tests for the helpers. |
| `public/js/admin/views/funds.js` (create) | The «Фонды» screen: kanban, new case, case card. |
| `public/js/admin/__tests__/funds-view.test.mjs` (create) | Source-level guard: helpers called in funds.js are defined; route wired. |
| `public/js/admin.js`, `public/js/admin/permissions.js`, `public/admin.html` (modify) | Menu item, crumb, route, permission module, cache keys. |
| `public/js/admin/views/settings-hub.js`, `employees.js`, `section-import-export.js` (modify) | Role label in staff editor lists. |
| `public/js/admin/i18n-strings.js` (modify) | ru/en/uz for new strings. |

---

### Task 1: Shared fund/document definition

**Files:**
- Create: `public/js/shared/fund-docs.js`
- Test: `server/services/rpc/fund-docs.test.js`

**Interfaces:**
- Produces: `FUNDS` (array of `[key, label]`), `FUND_KEYS` (array of keys), `FUND_LABEL` (object key→label), `DOC_LABEL` (object key→label), `requiredDocs(fund) → string[]` (empty array for unknown fund), `docLabel(key) → string`.

- [ ] **Step 1: Write the failing test**

```js
// server/services/rpc/fund-docs.test.js
// FUND_CASES_V1 — какие документы требует каждый фонд. Источник один: его читают
// и сервер (запрет этапа «Документы готовы»), и экран (чек-лист).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FUNDS, FUND_KEYS, FUND_LABEL, DOC_LABEL, requiredDocs, docLabel } from '../../../public/js/shared/fund-docs.js';

test('три фонда с русскими подписями', () => {
  assert.deepEqual(FUND_KEYS, ['gov_insurance', 'vaqf', 'saxovat']);
  assert.equal(FUND_LABEL.gov_insurance, 'Государственное страхование');
  assert.equal(FUND_LABEL.vaqf, 'VAQF');
  assert.equal(FUND_LABEL.saxovat, "Saxovat va ko'mak");
  assert.equal(FUNDS.length, 3);
});

test('обязательные документы по фондам — ровно как в спецификации', () => {
  assert.deepEqual(requiredDocs('gov_insurance'), ['passport', 'xulosa', 'order']);
  assert.deepEqual(requiredDocs('vaqf'), ['passport', 'xulosa', 'vaqf_certificate', 'order']);
  assert.deepEqual(requiredDocs('saxovat'), ['passport', 'xulosa', 'mahalla_decision', 'order']);
});

test('неизвестный фонд — пустой список, а не исключение', () => {
  assert.deepEqual(requiredDocs('nope'), []);
  assert.deepEqual(requiredDocs(undefined), []);
});

test('у каждого требуемого документа есть подпись', () => {
  for (const f of FUND_KEYS) for (const k of requiredDocs(f)) assert.ok(DOC_LABEL[k], k);
  assert.equal(docLabel('xulosa'), 'Заключение врача (XULOSA)');
  assert.equal(docLabel('order'), "Направление (Yo'llanma)");
  assert.equal(docLabel('zzz'), 'zzz');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules --test server/services/rpc/fund-docs.test.js`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `fund-docs.js`.

- [ ] **Step 3: Write the implementation**

```js
// public/js/shared/fund-docs.js
// FUND_CASES_V1 — фонды и документы, которые каждый из них требует.
//
// Один источник для сервера (server/services/rpc/fund-cases.js запрещает этап
// «Документы готовы», пока чего-то не хватает) и для экрана (чек-лист в
// карточке случая). Две копии списка однажды разошлись бы: экран показал бы
// «всё собрано», а сервер отказал бы — или наоборот.

export const FUNDS = [
  ['gov_insurance', 'Государственное страхование'],
  ['vaqf', 'VAQF'],
  ['saxovat', "Saxovat va ko'mak"],
];
export const FUND_KEYS = FUNDS.map(([k]) => k);
export const FUND_LABEL = Object.fromEntries(FUNDS);

export const DOC_LABEL = {
  passport: 'Паспорт',
  xulosa: 'Заключение врача (XULOSA)',
  vaqf_certificate: 'Сертификат VAQF',
  mahalla_decision: 'Решение махалли (Mahalla 7-ligi qarori)',
  order: "Направление (Yo'llanma)",
};

const REQUIRED = {
  gov_insurance: ['passport', 'xulosa', 'order'],
  vaqf: ['passport', 'xulosa', 'vaqf_certificate', 'order'],
  saxovat: ['passport', 'xulosa', 'mahalla_decision', 'order'],
};

export function requiredDocs(fund) {
  return REQUIRED[fund] ? [...REQUIRED[fund]] : [];
}

export function docLabel(key) {
  return DOC_LABEL[key] || String(key);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --experimental-vm-modules --test server/services/rpc/fund-docs.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add public/js/shared/fund-docs.js server/services/rpc/fund-docs.test.js
git commit -m "feat(funds): shared fund/document definition" -- public/js/shared/fund-docs.js server/services/rpc/fund-docs.test.js
```

---

### Task 2: Migration — tables and role grant

**Files:**
- Create: `server/db/migrations/099_fund_cases.sql`
- Test: `server/db/migrations/099.test.js`

**Interfaces:**
- Produces: tables `fund_cases(id, patient_id, fund, stage, note, created_by, created_at, updated_at)`, `fund_case_documents(id, case_id, doc_key, file_name, file_path, file_size, content_type, replaced_at, created_by, created_at)`, `fund_case_events(id, case_id, kind, detail, user_id, created_at)`; `role_permissions` row for `fund_manager` with section `funds`.

- [ ] **Step 1: Check the migration number is free**

Run: `ls server/db/migrations | sort | tail -3`
Expected: highest is `098_*`. If `099_*` exists, use the next free number for both files below.

- [ ] **Step 2: Write the failing test**

```js
// server/db/migrations/099.test.js
// FUND_CASES_V1 (mig 099) — таблицы случаев фондов и права новой роли.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

test('099 создаёт три таблицы случаев фондов', () => {
  const db = freshDb();
  for (const t of ['fund_cases', 'fund_case_documents', 'fund_case_events']) {
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t), t);
  }
  db.close();
});

test('фонд и этап ограничены CHECK — опечатка не ляжет в базу', () => {
  const db = freshDb();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'П')").run();
  assert.throws(() => db.prepare("INSERT INTO fund_cases (patient_id, fund) VALUES (1,'other')").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO fund_cases (patient_id, fund, stage) VALUES (1,'vaqf','paid')").run(), /CHECK/);
  const id = db.prepare("INSERT INTO fund_cases (patient_id, fund) VALUES (1,'vaqf')").run().lastInsertRowid;
  assert.equal(db.prepare('SELECT stage FROM fund_cases WHERE id=?').get(id).stage, 'new');
  db.close();
});

test('роль fund_manager получает раздел «Фонды» сразу', () => {
  const db = freshDb();
  const row = db.prepare("SELECT permissions FROM role_permissions WHERE role='fund_manager'").get();
  assert.ok(row, 'без строки роль не видит ни одного раздела');
  const p = JSON.parse(row.permissions);
  assert.deepEqual(p.sections, ['funds']);
  assert.equal(p.levels.funds, 'admin');
  db.close();
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --experimental-vm-modules --test server/db/migrations/099.test.js`
Expected: FAIL — `fund_cases` table missing.

- [ ] **Step 4: Write the migration**

```sql
-- server/db/migrations/099_fund_cases.sql
-- FUND_CASES_V1 — «Фонды»: случаи пациентов, лечение которых оплачивает фонд
-- (государственное страхование, VAQF, «Saxovat va ko'mak»). Один случай = одно
-- направление (Yo'llanma). Счета и плательщики здесь НЕ участвуют — это воронка.

CREATE TABLE fund_cases (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id  INTEGER NOT NULL REFERENCES patients(id),
  fund        TEXT NOT NULL CHECK (fund IN ('gov_insurance','vaqf','saxovat')),
  stage       TEXT NOT NULL DEFAULT 'new'
              CHECK (stage IN ('new','collecting','ready','treatment','done','rejected')),
  note        TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_fund_cases_patient ON fund_cases(patient_id);
CREATE INDEX idx_fund_cases_stage   ON fund_cases(stage);

-- Один ТЕКУЩИЙ файл на слот (replaced_at IS NULL). Замена ставит replaced_at
-- старой строке; строки и файлы не удаляются — это история случая.
CREATE TABLE fund_case_documents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id      INTEGER NOT NULL REFERENCES fund_cases(id),
  doc_key      TEXT NOT NULL,
  file_name    TEXT NOT NULL,
  file_path    TEXT NOT NULL,
  file_size    INTEGER,
  content_type TEXT,
  replaced_at  TEXT,
  created_by   INTEGER REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_fund_case_docs_case ON fund_case_documents(case_id, doc_key);

CREATE TABLE fund_case_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id    INTEGER NOT NULL REFERENCES fund_cases(id),
  kind       TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  user_id    INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idx_fund_case_events_case ON fund_case_events(case_id);

-- Роль без строки здесь не видит ни одного раздела — грант едет вместе с ролью
-- (тот же приём, что 059_callcenter_role.sql). INSERT OR IGNORE — повторный
-- прогон ничего не ломает.
INSERT OR IGNORE INTO role_permissions (role, permissions) VALUES
 ('fund_manager', '{"sections":["funds"],"levels":{"funds":"admin"}}');
```

- [ ] **Step 5: Run test to verify it passes**

Run: `node --experimental-vm-modules --test server/db/migrations/099.test.js server/db/migrations/059.test.js`
Expected: PASS (all).

- [ ] **Step 6: Commit**

```bash
git add server/db/migrations/099_fund_cases.sql server/db/migrations/099.test.js
git commit -m "feat(funds): fund case tables and fund_manager role grant" -- server/db/migrations/099_fund_cases.sql server/db/migrations/099.test.js
```

---

### Task 3: The `fund_manager` role (server + staff editor)

**Files:**
- Modify: `server/services/roles.js:12` (`VALID_ROLES`)
- Modify: `server/db/schema-registry.js` (`ALL_STAFF` const near top; `patients.write.insert.roles`)
- Modify: `public/js/admin/views/settings-hub.js` (`ROLE_LIST`, after the `medrep` entry)
- Modify: `public/js/admin/views/employees.js` (role options, after `['medrep', 'Медпредставитель']`)
- Modify: `public/js/admin/views/section-import-export.js` (`VALID_ROLE_KEYS`)
- Test: `server/services/rpc/fund-role.test.js`

**Interfaces:**
- Produces: role key `fund_manager` accepted everywhere a role is validated; that role can read all-staff tables and insert into `patients`.

- [ ] **Step 1: Write the failing test**

```js
// server/services/rpc/fund-role.test.js
// FUND_CASES_V1 — роль «Менеджер по фондам» существует и может завести пациента:
// «Новый случай» открывает ту же форму регистрации, что регистратура, и без
// права на вставку в patients отказал бы ровно той роли, для которой он сделан.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { VALID_ROLES } from '../roles.js';
import { REGISTRY } from '../../db/schema-registry.js';

test('fund_manager — допустимая роль', () => {
  assert.ok(VALID_ROLES.includes('fund_manager'));
});

test('fund_manager читает общие справочники и заводит пациентов', () => {
  assert.ok(REGISTRY.patients.read.roles.includes('fund_manager'), 'чтение пациентов (поиск, проверка дубликата)');
  assert.ok(REGISTRY.patients.write.insert.roles.includes('fund_manager'), 'вставка в patients');
  assert.ok(!REGISTRY.patients.write.update.roles.includes('fund_manager'), 'правка чужих карт — не его работа');
});

test('роль есть во всех списках редактора сотрудников', () => {
  for (const f of ['public/js/admin/views/settings-hub.js', 'public/js/admin/views/employees.js', 'public/js/admin/views/section-import-export.js']) {
    assert.match(fs.readFileSync(f, 'utf8'), /fund_manager/, f);
  }
});
```

Before writing it, confirm the registry's export name: `grep -n "^export" server/db/schema-registry.js`. If the object is not exported as `REGISTRY`, use the actual exported name in the import and in the three `REGISTRY.patients…` lines.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules --test server/services/rpc/fund-role.test.js`
Expected: FAIL — `VALID_ROLES` lacks `fund_manager`.

- [ ] **Step 3: Implement (Edit tool, one change each)**

`server/services/roles.js` — replace the `VALID_ROLES` line with:

```js
// FUND_CASES_V1 — 'fund_manager' — менеджер по фондам: ведёт случаи пациентов,
// чьё лечение оплачивает фонд (раздел «Фонды»).
export const VALID_ROLES = ['admin', 'registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep', 'fund_manager'];
```

`server/db/schema-registry.js` — replace the `ALL_STAFF` line with:

```js
const ALL_STAFF = ['admin','registrar','doctor','cashier','lab','nurse','inventory','callcenter','fund_manager'];   // FUND_CASES_V1 — форма регистрации читает справочники
```

and in the `patients` entry change `insert: { roles: ['admin','registrar','callcenter'],` to:

```js
      insert: { roles: ['admin','registrar','callcenter','fund_manager'],   // FUND_CASES_V1
```

`settings-hub.js` — after the line `{ key: 'medrep',    label: 'Медпредставитель' },   // MEDREP_ROLE_V1` add:

```js
    { key: 'fund_manager', label: 'Менеджер по фондам' },   // FUND_CASES_V1
```

`employees.js` — after `['medrep', 'Медпредставитель'],   // MEDREP_ROLE_V1` add:

```js
    ['fund_manager', 'Менеджер по фондам'],   // FUND_CASES_V1
```

`section-import-export.js` — append `'fund_manager'` to `VALID_ROLE_KEYS`:

```js
const VALID_ROLE_KEYS = ['admin', 'registrar', 'doctor', 'cashier', 'lab', 'nurse', 'inventory', 'callcenter', 'medrep', 'fund_manager'];   // MEDREP_ROLE_V1, FUND_CASES_V1
```

Also check the users table accepts the role: `grep -n "role" server/db/migrations/0*.sql | grep -i check | head`. If a migration put a `CHECK (role IN (...))` on `users.role`, stop and report — a new migration rebuilding that CHECK would be needed (none existed for `medrep`, so none is expected).

- [ ] **Step 4: Run tests**

Run: `node --experimental-vm-modules --test server/services/rpc/fund-role.test.js server/db/migrations/*.test.js server/routes/*.test.js`
Expected: PASS. If a test asserts the exact `ALL_STAFF` or role list, update its expectation to include `fund_manager` and nothing else.

- [ ] **Step 5: Commit**

```bash
git add server/services/roles.js server/db/schema-registry.js public/js/admin/views/settings-hub.js public/js/admin/views/employees.js public/js/admin/views/section-import-export.js server/services/rpc/fund-role.test.js
git commit -m "feat(funds): fund_manager role" -- server/services/roles.js server/db/schema-registry.js public/js/admin/views/settings-hub.js public/js/admin/views/employees.js public/js/admin/views/section-import-export.js server/services/rpc/fund-role.test.js
```

Note: `schema-registry.js` and `settings-hub.js` may carry other sessions' uncommitted work. If `git diff --stat` shows more than your lines, **do not commit those files** — commit only the test and your untouched-by-others files, and report which files are left uncommitted.

---

### Task 4: Server RPCs

**Files:**
- Create: `server/services/rpc/fund-cases.js`
- Modify: `server/services/rpc/index.js` (import + six `RPC` entries)
- Test: `server/services/rpc/fund-cases.test.js`

**Interfaces:**
- Consumes: `requiredDocs`, `docLabel`, `FUND_KEYS` from `public/js/shared/fund-docs.js`; `hasAnyRole` from `server/services/roles.js`.
- Produces (RPC name → args → result):
  - `fund_case_create` `{patient_id, fund, note?}` → `{ case }`
  - `fund_case_attach` `{case_id, doc_key, file_name, file_path, file_size?, content_type?}` → `{ document, replaced: boolean }`
  - `fund_case_reuse_doc` `{case_id, from_document_id}` → `{ document }`
  - `fund_case_set_stage` `{case_id, stage}` → `{ case }`
  - `fund_case_board` `{fund?, search?, from?, to?}` (dates `YYYY-MM-DD`, local day of `created_at`) → `{ rows: [{id, patient_id, patient_name, phone, mrn, fund, stage, note, created_at, docs_have, docs_need}] }`
  - `fund_case_get` `{case_id}` → `{ case: {...fund_cases row, patient_name, phone, mrn}, docs: [current rows + user_name], missing: [doc_key], events: [{kind, detail, created_at, user_name}], reusable: [{id, doc_key, file_name, created_at, case_id}] }`
  - Errors: `RpcError` with `.status` 400/403/404; stage-gate message starts with `Не хватает документов: `.

- [ ] **Step 1: Write the failing tests**

```js
// server/services/rpc/fund-cases.test.js
// FUND_CASES_V1 — правила случаев фондов.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import {
  fundCaseCreate, fundCaseAttach, fundCaseReuseDoc, fundCaseSetStage, fundCaseBoard, fundCaseGet,
} from './fund-cases.js';

const FM = { id: 1, role: 'fund_manager' };
function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'fm','x','fund_manager','Менеджер'),(2,'cc','x','callcenter','Оператор'),(3,'d','x','doctor','Врач')").run();
  db.prepare("INSERT INTO patients (id, full_name, phone, mrn) VALUES (1,'Каримов Азиз','+998900000021','P-1'),(2,'Другой Пациент','+998907776655','P-2')").run();
  return db;
}
const attach = (db, caseId, key, name = key + '.pdf') => fundCaseAttach(db, {
  case_id: caseId, doc_key: key, file_name: name, file_path: `fund-cases/${caseId}/${key}/${name}`, file_size: 100, content_type: 'application/pdf',
}, FM);

test('создание: этап «Новый», событие в истории', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf', note: 'по звонку' }, FM);
  assert.equal(c.stage, 'new');
  assert.equal(c.fund, 'vaqf');
  assert.equal(db.prepare("SELECT kind FROM fund_case_events WHERE case_id=?").get(c.id).kind, 'created');
});

test('создание: неизвестный фонд и чужой пациент отклоняются', () => {
  const db = seed();
  assert.throws(() => fundCaseCreate(db, { patient_id: 1, fund: 'other' }, FM), /fund/);
  assert.throws(() => fundCaseCreate(db, { patient_id: 999, fund: 'vaqf' }, FM), /patient/);
});

test('доступ: менеджер фондов и админ — да; колл-центр и врач — нет', () => {
  const db = seed();
  assert.ok(fundCaseCreate(db, { patient_id: 1, fund: 'saxovat' }, { id: 9, role: 'admin' }).case.id);
  for (const u of [{ id: 2, role: 'callcenter' }, { id: 3, role: 'doctor' }]) {
    assert.throws(() => fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, u), /not allowed/);
    assert.throws(() => fundCaseBoard(db, {}, u), /not allowed/);
  }
});

test('документ не из списка фонда отклоняется', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  assert.throws(() => attach(db, c.id, 'vaqf_certificate'), /not required/);
});

test('путь файла обязан лежать в папке этого случая и слота', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  assert.throws(() => fundCaseAttach(db, { case_id: c.id, doc_key: 'passport', file_name: 'p.pdf', file_path: 'patients/2/docs/p.pdf' }, FM), /file_path/);
});

test('повторная загрузка в слот заменяет: один текущий файл, старый в истории', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  assert.equal(attach(db, c.id, 'passport', 'old.pdf').replaced, false);
  assert.equal(attach(db, c.id, 'passport', 'new.pdf').replaced, true);
  const rows = db.prepare("SELECT file_name, replaced_at FROM fund_case_documents WHERE case_id=? ORDER BY id").all(c.id);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].replaced_at, 'старый помечен заменённым');
  assert.equal(rows[1].replaced_at, null);
  const kinds = db.prepare("SELECT kind FROM fund_case_events WHERE case_id=? ORDER BY id").all(c.id).map((r) => r.kind);
  assert.deepEqual(kinds, ['created', 'doc_added', 'doc_replaced']);
});

test('«Документы готовы» запрещено, пока не хватает документов; список недостающих по-русски', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'saxovat' }, FM);
  attach(db, c.id, 'passport'); attach(db, c.id, 'xulosa');
  assert.throws(() => fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM),
    (e) => e.status === 400 && /^Не хватает документов: /.test(e.message) && /Решение махалли/.test(e.message) && /Yo'llanma/.test(e.message));
  assert.throws(() => fundCaseSetStage(db, { case_id: c.id, stage: 'treatment' }, FM), /Не хватает/);
  attach(db, c.id, 'mahalla_decision'); attach(db, c.id, 'order');
  assert.equal(fundCaseSetStage(db, { case_id: c.id, stage: 'ready' }, FM).case.stage, 'ready');
});

test('«Отказ», «Сбор документов» и откат назад разрешены всегда', () => {
  const db = seed();
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  assert.equal(fundCaseSetStage(db, { case_id: c.id, stage: 'collecting' }, FM).case.stage, 'collecting');
  assert.equal(fundCaseSetStage(db, { case_id: c.id, stage: 'rejected' }, FM).case.stage, 'rejected');
  assert.equal(fundCaseSetStage(db, { case_id: c.id, stage: 'new' }, FM).case.stage, 'new');
  assert.throws(() => fundCaseSetStage(db, { case_id: c.id, stage: 'paid' }, FM), /stage/);
});

test('паспорт из прошлого случая того же пациента переносится; чужого — нет', () => {
  const db = seed();
  const { case: old } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  const { document: pass } = attach(db, old.id, 'passport');
  const { case: fresh } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  const { document } = fundCaseReuseDoc(db, { case_id: fresh.id, from_document_id: pass.id }, FM);
  assert.equal(document.case_id, fresh.id);
  assert.equal(document.file_path, pass.file_path, 'тот же файл, без повторной загрузки');
  const { case: other } = fundCaseCreate(db, { patient_id: 2, fund: 'vaqf' }, FM);
  assert.throws(() => fundCaseReuseDoc(db, { case_id: other.id, from_document_id: pass.id }, FM), /same patient/);
});

test('доска: прогресс документов и фильтры по фонду и поиску', () => {
  const db = seed();
  const { case: a } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  attach(db, a.id, 'passport'); attach(db, a.id, 'passport', 'again.pdf');
  fundCaseCreate(db, { patient_id: 2, fund: 'saxovat' }, FM);
  const all = fundCaseBoard(db, {}, FM).rows;
  assert.equal(all.length, 2);
  const ra = all.find((r) => r.id === a.id);
  assert.equal(ra.docs_have, 1, 'замена не считается вторым документом');
  assert.equal(ra.docs_need, 4);
  assert.equal(ra.patient_name, 'Каримов Азиз');
  assert.equal(fundCaseBoard(db, { fund: 'saxovat' }, FM).rows.length, 1);
  assert.equal(fundCaseBoard(db, { search: '1112233' }, FM).rows.length, 1);
  assert.equal(fundCaseBoard(db, { search: 'P-2' }, FM).rows[0].patient_name, 'Другой Пациент');
});

test('доска: период по дате создания случая (местные сутки)', () => {
  const db = seed();
  const { case: a } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  db.prepare("UPDATE fund_cases SET created_at = '2026-09-01T07:00:00Z' WHERE id = ?").run(a.id);
  fundCaseCreate(db, { patient_id: 2, fund: 'vaqf' }, FM);
  assert.equal(fundCaseBoard(db, { from: '2026-09-01', to: '2026-09-30' }, FM).rows.length, 1);
  assert.equal(fundCaseBoard(db, {}, FM).rows.length, 2, 'без периода — все');
  assert.throws(() => fundCaseBoard(db, { from: 'вчера' }, FM), /from/);
});

test('карточка случая: документы, недостающие, история, кандидаты на перенос', () => {
  const db = seed();
  const { case: old } = fundCaseCreate(db, { patient_id: 1, fund: 'vaqf' }, FM);
  attach(db, old.id, 'passport');
  const { case: c } = fundCaseCreate(db, { patient_id: 1, fund: 'gov_insurance' }, FM);
  attach(db, c.id, 'xulosa');
  const g = fundCaseGet(db, { case_id: c.id }, FM);
  assert.equal(g.case.patient_name, 'Каримов Азиз');
  assert.deepEqual(g.docs.map((d) => d.doc_key), ['xulosa']);
  assert.deepEqual(g.missing, ['passport', 'order']);
  assert.ok(g.events.length >= 2);
  assert.deepEqual(g.reusable.map((r) => r.doc_key), ['passport']);
  assert.throws(() => fundCaseGet(db, { case_id: 999 }, FM), /not found/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --experimental-vm-modules --test server/services/rpc/fund-cases.test.js`
Expected: FAIL — module `./fund-cases.js` not found.

- [ ] **Step 3: Write the implementation**

```js
// server/services/rpc/fund-cases.js
// FUND_CASES_V1 — «Фонды»: случаи пациентов, лечение которых оплачивает фонд.
//
// Все записи идут через эти функции, а не прямой записью в таблицы: правила
// (кто может, какой документ к какому фонду, запрет «Документы готовы», пока
// чего-то не хватает) живут в одном месте и не обходятся с экрана.
// Счетов и плательщиков здесь нет намеренно — это воронка (см. спецификацию).
import { hasAnyRole } from '../roles.js';
import { localDate } from '../domain/day.js';
import { FUND_KEYS, requiredDocs, docLabel } from '../../../public/js/shared/fund-docs.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const ROLES = ['admin', 'fund_manager'];
const STAGES = ['new', 'collecting', 'ready', 'treatment', 'done', 'rejected'];
const GATED = new Set(['ready', 'treatment', 'done']);
const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

function requireRole(user) {
  if (!hasAnyRole(user, ROLES)) throw new RpcError('Your role is not allowed to perform this action.', 403);
}
const posInt = (v) => Number.isInteger(v) && v > 0;
const str = (v) => (typeof v === 'string' ? v.trim() : '');

function loadCase(db, id) {
  if (!posInt(id)) throw new RpcError('case_id must be a positive integer.', 400);
  const c = db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(id);
  if (!c) throw new RpcError('fund case not found.', 404);
  return c;
}

function logEvent(db, caseId, kind, detail, user) {
  db.prepare('INSERT INTO fund_case_events (case_id, kind, detail, user_id) VALUES (?,?,?,?)')
    .run(caseId, kind, detail || '', (user && user.id) || null);
}

function currentDocs(db, caseId) {
  return db.prepare(`
    SELECT d.*, u.full_name AS user_name
      FROM fund_case_documents d LEFT JOIN users u ON u.id = d.created_by
     WHERE d.case_id = ? AND d.replaced_at IS NULL
     ORDER BY d.id`).all(caseId);
}

function missingFor(db, c) {
  const have = new Set(currentDocs(db, c.id).map((d) => d.doc_key));
  return requiredDocs(c.fund).filter((k) => !have.has(k));
}

function touch(db, caseId) {
  db.prepare(`UPDATE fund_cases SET updated_at = ${NOW} WHERE id = ?`).run(caseId);
}

// Вставка текущего файла слота: прежний текущий получает replaced_at.
function putDocument(db, c, docKey, file, user) {
  const prev = db.prepare('SELECT id FROM fund_case_documents WHERE case_id = ? AND doc_key = ? AND replaced_at IS NULL').get(c.id, docKey);
  if (prev) db.prepare(`UPDATE fund_case_documents SET replaced_at = ${NOW} WHERE id = ?`).run(prev.id);
  const id = db.prepare(`
    INSERT INTO fund_case_documents (case_id, doc_key, file_name, file_path, file_size, content_type, created_by)
    VALUES (?,?,?,?,?,?,?)`).run(c.id, docKey, file.file_name, file.file_path,
      Number.isFinite(file.file_size) ? file.file_size : null, file.content_type || null, (user && user.id) || null).lastInsertRowid;
  logEvent(db, c.id, prev ? 'doc_replaced' : 'doc_added', docLabel(docKey) + ': ' + file.file_name, user);
  touch(db, c.id);
  return { document: db.prepare('SELECT * FROM fund_case_documents WHERE id = ?').get(id), replaced: !!prev };
}

export function fundCaseCreate(db, args, user) {
  requireRole(user);
  const a = args || {};
  if (!posInt(a.patient_id)) throw new RpcError('patient_id must be a positive integer.', 400);
  if (!FUND_KEYS.includes(a.fund)) throw new RpcError('fund must be one of: ' + FUND_KEYS.join(', '), 400);
  if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(a.patient_id)) throw new RpcError('patient not found.', 400);
  return db.transaction(() => {
    const id = db.prepare('INSERT INTO fund_cases (patient_id, fund, note, created_by) VALUES (?,?,?,?)')
      .run(a.patient_id, a.fund, str(a.note), (user && user.id) || null).lastInsertRowid;
    logEvent(db, id, 'created', '', user);
    return { case: db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(id) };
  })();
}

export function fundCaseAttach(db, args, user) {
  requireRole(user);
  const a = args || {};
  const c = loadCase(db, a.case_id);
  if (!requiredDocs(c.fund).includes(a.doc_key)) {
    throw new RpcError(`document ${a.doc_key} is not required for fund ${c.fund}.`, 400);
  }
  const fileName = str(a.file_name);
  const filePath = str(a.file_path);
  if (!fileName) throw new RpcError('file_name is required.', 400);
  // Путь — только в папке этого случая и слота: иначе к случаю можно было бы
  // «приложить» чужой файл, просто передав его путь.
  if (!filePath.startsWith(`fund-cases/${c.id}/${a.doc_key}/`) || filePath.includes('..')) {
    throw new RpcError('file_path must be inside this case and document folder.', 400);
  }
  return db.transaction(() => putDocument(db, c, a.doc_key, {
    file_name: fileName, file_path: filePath, file_size: a.file_size, content_type: a.content_type,
  }, user))();
}

// Перенос документа (паспорта) из прошлого случая ТОГО ЖЕ пациента: та же
// запись файла, без повторной загрузки.
export function fundCaseReuseDoc(db, args, user) {
  requireRole(user);
  const a = args || {};
  const c = loadCase(db, a.case_id);
  if (!posInt(a.from_document_id)) throw new RpcError('from_document_id must be a positive integer.', 400);
  const src = db.prepare(`
    SELECT d.*, fc.patient_id FROM fund_case_documents d JOIN fund_cases fc ON fc.id = d.case_id
     WHERE d.id = ?`).get(a.from_document_id);
  if (!src) throw new RpcError('document not found.', 404);
  if (src.patient_id !== c.patient_id) throw new RpcError('document must belong to the same patient.', 400);
  if (src.case_id === c.id) throw new RpcError('document already belongs to this case.', 400);
  if (!requiredDocs(c.fund).includes(src.doc_key)) {
    throw new RpcError(`document ${src.doc_key} is not required for fund ${c.fund}.`, 400);
  }
  return db.transaction(() => {
    const r = putDocument(db, c, src.doc_key, src, user);
    return { document: r.document };
  })();
}

export function fundCaseSetStage(db, args, user) {
  requireRole(user);
  const a = args || {};
  const c = loadCase(db, a.case_id);
  if (!STAGES.includes(a.stage)) throw new RpcError('stage must be one of: ' + STAGES.join(', '), 400);
  if (GATED.has(a.stage)) {
    const missing = missingFor(db, c);
    if (missing.length) throw new RpcError('Не хватает документов: ' + missing.map(docLabel).join(', '), 400);
  }
  return db.transaction(() => {
    db.prepare(`UPDATE fund_cases SET stage = ?, updated_at = ${NOW} WHERE id = ?`).run(a.stage, c.id);
    logEvent(db, c.id, 'stage', c.stage + ' → ' + a.stage, user);
    return { case: db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(c.id) };
  })();
}

export function fundCaseBoard(db, args, user) {
  requireRole(user);
  const a = args || {};
  const where = [];
  const params = [];
  if (a.fund) {
    if (!FUND_KEYS.includes(a.fund)) throw new RpcError('unknown fund.', 400);
    where.push('c.fund = ?'); params.push(a.fund);
  }
  // Период — по дате создания случая, в МЕСТНЫХ сутках (как весь остальной код,
  // domain/day.js). Границы необязательны и независимы.
  for (const [key, op] of [['from', '>='], ['to', '<=']]) {
    if (a[key] == null || a[key] === '') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a[key]))) throw new RpcError(key + ' must be YYYY-MM-DD.', 400);
    where.push(`${localDate('c.created_at')} ${op} date(?)`); params.push(a[key]);
  }
  const q = str(a.search);
  if (q) {
    where.push('(p.full_name LIKE ? OR p.phone LIKE ? OR p.mrn LIKE ?)');
    const like = '%' + q.replace(/[%_]/g, '') + '%';
    params.push(like, like, like);
  }
  const rows = db.prepare(`
    SELECT c.id, c.patient_id, c.fund, c.stage, c.note, c.created_at,
           p.full_name AS patient_name, p.phone, p.mrn,
           (SELECT COUNT(DISTINCT d.doc_key) FROM fund_case_documents d
             WHERE d.case_id = c.id AND d.replaced_at IS NULL) AS docs_have
      FROM fund_cases c JOIN patients p ON p.id = c.patient_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT 1000`).all(...params);
  return { rows: rows.map((r) => ({ ...r, docs_need: requiredDocs(r.fund).length })) };
}

export function fundCaseGet(db, args, user) {
  requireRole(user);
  const c = loadCase(db, (args || {}).case_id);
  const p = db.prepare('SELECT full_name, phone, mrn FROM patients WHERE id = ?').get(c.patient_id) || {};
  const docs = currentDocs(db, c.id);
  const have = new Set(docs.map((d) => d.doc_key));
  const events = db.prepare(`
    SELECT e.kind, e.detail, e.created_at, u.full_name AS user_name
      FROM fund_case_events e LEFT JOIN users u ON u.id = e.user_id
     WHERE e.case_id = ? ORDER BY e.id DESC LIMIT 100`).all(c.id);
  // Кандидаты на перенос: текущие документы других случаев этого пациента по
  // слотам, которые здесь нужны и ещё пусты. Самый свежий на каждый слот.
  const reusable = [];
  const seen = new Set();
  for (const r of db.prepare(`
      SELECT d.id, d.doc_key, d.file_name, d.created_at, d.case_id
        FROM fund_case_documents d JOIN fund_cases fc ON fc.id = d.case_id
       WHERE fc.patient_id = ? AND fc.id <> ? AND d.replaced_at IS NULL
       ORDER BY d.id DESC`).all(c.patient_id, c.id)) {
    if (seen.has(r.doc_key) || have.has(r.doc_key) || !requiredDocs(c.fund).includes(r.doc_key)) continue;
    seen.add(r.doc_key);
    reusable.push(r);
  }
  return {
    case: { ...c, patient_name: p.full_name || '', phone: p.phone || '', mrn: p.mrn || '' },
    docs,
    missing: requiredDocs(c.fund).filter((k) => !have.has(k)),
    events,
    reusable,
  };
}
```

- [ ] **Step 4: Register the RPCs**

In `server/services/rpc/index.js`, add after the queue-reservation import line:

```js
import { fundCaseCreate, fundCaseAttach, fundCaseReuseDoc, fundCaseSetStage, fundCaseBoard, fundCaseGet } from './fund-cases.js';   // FUND_CASES_V1
```

and inside `export const RPC = {`, after the `reserve_queue_number:` entry:

```js
  fund_case_create:          (db, args, user) => fundCaseCreate(db, args, user),      // FUND_CASES_V1
  fund_case_attach:          (db, args, user) => fundCaseAttach(db, args, user),
  fund_case_reuse_doc:       (db, args, user) => fundCaseReuseDoc(db, args, user),
  fund_case_set_stage:       (db, args, user) => fundCaseSetStage(db, args, user),
  fund_case_board:           (db, args, user) => fundCaseBoard(db, args, user),
  fund_case_get:             (db, args, user) => fundCaseGet(db, args, user),
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --experimental-vm-modules --test server/services/rpc/fund-cases.test.js server/services/rpc/fund-docs.test.js`
Expected: PASS (all).

- [ ] **Step 6: Commit**

```bash
git add server/services/rpc/fund-cases.js server/services/rpc/fund-cases.test.js server/services/rpc/index.js
git commit -m "feat(funds): fund case RPCs with document gate" -- server/services/rpc/fund-cases.js server/services/rpc/fund-cases.test.js server/services/rpc/index.js
```

If `git diff --stat server/services/rpc/index.js` shows other sessions' lines, commit only the two new files and report `index.js` as left uncommitted.

---

### Task 5: Client helpers (pure)

**Files:**
- Create: `public/js/admin/views/funds-board.js`
- Test: `public/js/admin/__tests__/funds-board.test.mjs`

**Interfaces:**
- Produces: `STAGES` (array of `[key, label]`), `STAGE_LABEL` (object), `BOARD_STAGES` (keys shown as kanban columns, without `rejected`), `GATED_STAGES` (array), `groupByStage(rows) → {stageKey: row[]}`, `docsBadge(have, need) → {text, complete}`.

- [ ] **Step 1: Write the failing test**

```js
// public/js/admin/__tests__/funds-board.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { STAGES, STAGE_LABEL, BOARD_STAGES, GATED_STAGES, groupByStage, docsBadge } from '../views/funds-board.js';

test('этапы и подписи — как в спецификации', () => {
  assert.deepEqual(STAGES.map(([k]) => k), ['new', 'collecting', 'ready', 'treatment', 'done', 'rejected']);
  assert.equal(STAGE_LABEL.ready, 'Документы готовы');
  assert.equal(STAGE_LABEL.rejected, 'Отказ');
  assert.deepEqual(BOARD_STAGES, ['new', 'collecting', 'ready', 'treatment', 'done']);
  assert.deepEqual(GATED_STAGES, ['ready', 'treatment', 'done']);
});

test('группировка по этапам: у каждого этапа есть колонка, даже пустая', () => {
  const g = groupByStage([{ id: 1, stage: 'new' }, { id: 2, stage: 'ready' }, { id: 3, stage: 'new' }]);
  assert.deepEqual(g.new.map((r) => r.id), [1, 3]);
  assert.deepEqual(g.ready.map((r) => r.id), [2]);
  assert.deepEqual(g.done, []);
  assert.deepEqual(g.rejected, []);
});

test('значок документов: «N/M», зелёный только когда всё собрано', () => {
  assert.deepEqual(docsBadge(2, 4), { text: 'Документы 2/4', complete: false });
  assert.deepEqual(docsBadge(4, 4), { text: 'Документы 4/4', complete: true });
  assert.equal(docsBadge(0, 0).complete, false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules --test public/js/admin/__tests__/funds-board.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```js
// public/js/admin/views/funds-board.js
// FUND_CASES_V1 — чистые помощники экрана «Фонды» (без DOM — проверяются тестом).
export const STAGES = [
  ['new', 'Новый'],
  ['collecting', 'Сбор документов'],
  ['ready', 'Документы готовы'],
  ['treatment', 'На лечении'],
  ['done', 'Завершено'],
  ['rejected', 'Отказ'],
];
export const STAGE_LABEL = Object.fromEntries(STAGES);
export const BOARD_STAGES = STAGES.map(([k]) => k).filter((k) => k !== 'rejected');
// Должно совпадать с GATED в server/services/rpc/fund-cases.js: экран лишь
// заранее гасит кнопки, решает сервер.
export const GATED_STAGES = ['ready', 'treatment', 'done'];

export function groupByStage(rows) {
  const g = Object.fromEntries(STAGES.map(([k]) => [k, []]));
  for (const r of rows || []) (g[r.stage] || (g[r.stage] = [])).push(r);
  return g;
}

export function docsBadge(have, need) {
  return { text: `Документы ${have}/${need}`, complete: need > 0 && have >= need };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --experimental-vm-modules --test public/js/admin/__tests__/funds-board.test.mjs`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add public/js/admin/views/funds-board.js public/js/admin/__tests__/funds-board.test.mjs
git commit -m "feat(funds): board helpers" -- public/js/admin/views/funds-board.js public/js/admin/__tests__/funds-board.test.mjs
```

---

### Task 6: The «Фонды» screen, menu, permissions, translations

**Files:**
- Create: `public/js/admin/views/funds.js`
- Create: `public/js/admin/__tests__/funds-view.test.mjs`
- Modify: `public/js/admin.js` (import near the `renderCrm` import; NAV entry after `{ id: 'crm', … }`; CRUMBS after `crm:`; route case after `case 'crm':`)
- Modify: `public/js/admin/permissions.js` (`NAV_MODULES`, after the `crm` entry)
- Modify: `public/js/admin/i18n-strings.js` (append before the final `};`)
- Modify: `public/admin.html` (`js/admin.js?v=` key)

**Interfaces:**
- Consumes: RPC names from Task 4; `FUNDS`, `FUND_LABEL`, `docLabel`, `requiredDocs` (Task 1); `STAGES`, `STAGE_LABEL`, `BOARD_STAGES`, `GATED_STAGES`, `groupByStage`, `docsBadge` (Task 5); `patientFormCard`, `openDuplicatePatientDialog` from `./registration.js?v=pf1`; `uploadFile`, `signedUrl`, `BRANCH_BUCKET` from `../storage.js`; `h`, `Icon`, `clear`, `toast`, `PageHead` from `../ui.js`.
- Produces: `export async function renderFunds(container)`.

Before coding, confirm the imported names exist: `grep -n "^export" public/js/admin/storage.js public/js/admin/ui.js | grep -E "uploadFile|signedUrl|BRANCH_BUCKET| h\b|Icon|clear|toast|PageHead"` and `grep -n "export function patientFormCard\|export function openDuplicatePatientDialog" public/js/admin/views/registration.js`. Confirm the CRM import specifier for registration: `grep -n "registration.js" public/js/admin/views/crm.js` — use the **same** specifier (`./registration.js?v=pf1` at plan time) so both screens share one module instance.

- [ ] **Step 1: Write the failing source-level test**

```js
// public/js/admin/__tests__/funds-view.test.mjs
// FUND_CASES_V1 — экран «Фонды» подключён и не зовёт несуществующих помощников
// (тот же класс поломки, что CRM_HELPERS_DEFINED_V1 поймал в crm.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const src = read('public', 'js', 'admin', 'views', 'funds.js');
const admin = read('public', 'js', 'admin.js');
const perms = read('public', 'js', 'admin', 'permissions.js');

const defined = (name) => new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).test(src);

for (const name of ['renderFunds', 'load', 'paintBoard', 'openNewCase', 'openCase']) {
  test(`${name} определена`, () => assert.ok(defined(name), name));
}

test('экран зовёт серверные функции случаев фондов', () => {
  for (const rpc of ['fund_case_board', 'fund_case_create', 'fund_case_get', 'fund_case_attach', 'fund_case_set_stage', 'fund_case_reuse_doc']) {
    assert.match(src, new RegExp(`'${rpc}'`), rpc);
  }
});

test('пациент заводится той же формой, что регистратура', () => {
  assert.match(src, /patientFormCard\(/);
  assert.match(src, /openDuplicatePatientDialog\(/);
});

test('пункт меню, хлебные крошки, маршрут и модуль прав', () => {
  assert.match(admin, /\{ id: 'funds', label: 'Фонды'/);
  assert.match(admin, /funds:\s*\['Operations', 'Фонды'\]/);
  assert.match(admin, /case 'funds': return void await renderFunds\(viewRoot/);
  assert.match(perms, /key: 'funds'/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules --test public/js/admin/__tests__/funds-view.test.mjs`
Expected: FAIL — `funds.js` not found.

- [ ] **Step 3: Write the screen**

```js
// public/js/admin/views/funds.js
// FUND_CASES_V1 — «Фонды»: пациенты, чьё лечение оплачивает фонд
// (государственное страхование, VAQF, «Saxovat va ko'mak»).
//
// Один случай = одно направление (Yo'llanma). Канбан по этапам; в карточке —
// чек-лист документов, которые требует фонд случая. Пациент заводится ТОЙ ЖЕ
// формой, что в регистратуре и CRM (с проверкой на дубликат). Правила — на
// сервере (server/services/rpc/fund-cases.js); экран лишь заранее гасит кнопки.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, PageHead } from '../ui.js';
import { patientFormCard, openDuplicatePatientDialog } from './registration.js?v=pf1';
import { uploadFile, signedUrl, BRANCH_BUCKET } from '../storage.js';
import { FUNDS, FUND_LABEL, docLabel, requiredDocs } from '../../shared/fund-docs.js';
import { STAGES, STAGE_LABEL, BOARD_STAGES, GATED_STAGES, groupByStage, docsBadge } from './funds-board.js';

const MAX_FILE = 20 * 1024 * 1024;   // предел сервера (/api/storage)
const state = { fund: '', search: '', from: '', to: '', showRejected: false, rows: [] };
let boardEl = null;

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args || {});
  if (error) throw new Error(error.message || String(error));
  return data;
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '');

export async function renderFunds(container) {
  clear(container);
  boardEl = h('div', { class: 'fund-board', style: { display: 'grid', gridTemplateColumns: 'repeat(5, minmax(220px, 1fr))', gap: '12px', overflowX: 'auto', alignItems: 'start' } });

  const fundSel = h('select', { style: { height: '34px' } },
    h('option', { value: '' }, 'Все фонды'),
    ...FUNDS.map(([k, label]) => h('option', { value: k }, label)));
  fundSel.addEventListener('change', async () => { state.fund = fundSel.value; await load(); paintBoard(); });

  const search = h('input', { type: 'search', placeholder: 'ФИО, телефон или номер карты', style: { height: '34px', minWidth: '260px' } });
  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => { state.search = search.value; await load(); paintBoard(); }, 300);
  });

  // Период по дате создания случая: «с» и «по» необязательны и независимы.
  const dateInp = (key) => {
    const inp = h('input', { type: 'date', style: { height: '34px' } });
    inp.addEventListener('change', async () => { state[key] = inp.value; await load(); paintBoard(); });
    return inp;
  };
  const fromInp = dateInp('from');
  const toInp = dateInp('to');

  const rejectedCb = h('input', { type: 'checkbox' });
  rejectedCb.addEventListener('change', () => { state.showRejected = rejectedCb.checked; paintBoard(); });

  const newBtn = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => openNewCase() },
    Icon('Plus', { size: 14 }), ' Новый случай');

  container.appendChild(h('div', { class: 'fade-in' },
    PageHead({ title: 'Фонды', subtitle: 'Пациенты по фондам: случаи, документы и этапы', right: [newBtn] }),
    h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap', margin: '0 0 14px' } },
      fundSel, search,
      h('span', { class: 'muted', style: { fontSize: '12.5px' } }, 'Период'), fromInp,
      h('span', { class: 'muted' }, '—'), toInp,
      h('label', { class: 'row', style: { gap: '6px', alignItems: 'center', fontSize: '12.5px', cursor: 'pointer' } },
        rejectedCb, h('span', null, 'Показать «Отказ»'))),
    boardEl));
  await load();
  paintBoard();
}

async function load() {
  try {
    const d = await rpc('fund_case_board', {
      fund: state.fund || undefined, search: state.search.trim() || undefined,
      from: state.from || undefined, to: state.to || undefined,
    });
    state.rows = (d && d.rows) || [];
  } catch (e) {
    state.rows = [];
    toast('Не удалось загрузить случаи: ' + e.message, 'fail');
  }
}

function paintBoard() {
  if (!boardEl) return;
  clear(boardEl);
  const groups = groupByStage(state.rows);
  const columns = state.showRejected ? [...BOARD_STAGES, 'rejected'] : BOARD_STAGES;
  boardEl.style.gridTemplateColumns = `repeat(${columns.length}, minmax(220px, 1fr))`;
  for (const key of columns) {
    const rows = groups[key] || [];
    boardEl.appendChild(h('div', { style: { background: 'var(--ink-25, #f6f8f9)', border: '1px solid var(--ink-100)', borderRadius: '12px', padding: '10px', minHeight: '120px' } },
      h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' } },
        h('b', { style: { fontSize: '13px' } }, STAGE_LABEL[key]),
        h('span', { class: 'muted', style: { fontSize: '12px' } }, String(rows.length))),
      ...rows.map(caseCard),
      rows.length ? null : h('div', { class: 'muted', style: { fontSize: '12px', padding: '8px 2px' } }, 'Пусто')));
  }
}

function caseCard(r) {
  const badge = docsBadge(r.docs_have, r.docs_need);
  return h('div', {
    role: 'button', tabindex: '0',
    style: { background: 'var(--white, #fff)', border: '1px solid var(--ink-100)', borderRadius: '10px', padding: '10px', marginBottom: '8px', cursor: 'pointer' },
    onclick: () => openCase(r.id),
    onkeydown: (e) => { if (e.key === 'Enter') openCase(r.id); },
  },
    h('div', { style: { fontWeight: 600, fontSize: '13px' } }, r.patient_name),
    h('div', { class: 'muted', style: { fontSize: '12px' } }, [r.phone, r.mrn].filter(Boolean).join(' · ')),
    h('div', { class: 'row', style: { gap: '6px', marginTop: '6px', flexWrap: 'wrap', alignItems: 'center' } },
      h('span', { style: { fontSize: '11px', padding: '2px 8px', borderRadius: '999px', background: 'var(--primary-50)', color: 'var(--primary-700)' } }, FUND_LABEL[r.fund] || r.fund),
      h('span', { style: { fontSize: '11px', padding: '2px 8px', borderRadius: '999px', background: badge.complete ? 'var(--ok-50, #e8f6ed)' : 'var(--warn-50, #fdf3e1)', color: badge.complete ? 'var(--ok-700, #2e8b52)' : 'var(--warn-700, #b07d1f)' } }, badge.text),
      h('span', { class: 'muted', style: { fontSize: '11px' } }, fmtDate(r.created_at))));
}

function modal(width) {
  const overlay = h('div', { class: 'modal' });
  const close = () => overlay.remove();
  overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
  const card = h('div', { class: 'modal-card', style: { width, maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 60px)', display: 'flex', flexDirection: 'column' } });
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  return { card, close };
}

function openNewCase() {
  const { card, close } = modal('960px');
  const fundSel = h('select', { style: { height: '34px' } },
    h('option', { value: '' }, '— выберите фонд —'),
    ...FUNDS.map(([k, label]) => h('option', { value: k }, label)));
  const noteInp = h('textarea', { rows: '2', placeholder: 'Комментарий (необязательно)', style: { width: '100%', boxSizing: 'border-box' } });

  async function createFor(patient) {
    if (!fundSel.value) { toast('Выберите фонд.', 'fail'); return; }
    try {
      const d = await rpc('fund_case_create', { patient_id: Number(patient.id), fund: fundSel.value, note: noteInp.value.trim() });
      close();
      toast('Случай создан.', 'ok');
      await load(); paintBoard();
      openCase(d.case.id);
    } catch (e) { toast('Случай не создан: ' + e.message, 'fail'); }
  }

  // Нашли уже заведённого пациента в шапке формы — случай открывается на НЕГО.
  const form = patientFormCard({ onPickExisting: (p) => { if (p) createFor(p); } });
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, Icon('Check', { size: 14 }), ' Создать случай');
  const submit = async ({ force = false } = {}) => {
    if (!fundSel.value) { toast('Выберите фонд.', 'fail'); return; }
    saveBtn.disabled = true;
    try {
      const p = await form.save({ force });
      if (p) await createFor(p);
    } catch (e) {
      if (e && e.code === 'DUPLICATE_PATIENT') {
        openDuplicatePatientDialog(e, { onOpenExisting: (c) => createFor(c), onForceCreate: () => submit({ force: true }) });
      } else {
        toast('Пациент не сохранён: ' + ((e && e.message) || e), 'fail');
      }
    } finally { saveBtn.disabled = false; }
  };
  saveBtn.addEventListener('click', () => submit());

  card.append(
    h('header', { class: 'modal-head' }, h('h2', { style: { margin: 0 } }, 'Новый случай'),
      h('button', { class: 'modal-close', onclick: close }, '×')),
    h('div', { class: 'modal-body', style: { display: 'block', overflowY: 'auto' } },
      h('div', { class: 'row', style: { gap: '12px', alignItems: 'flex-start', marginBottom: '12px', flexWrap: 'wrap' } },
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '260px' } }, h('span', null, 'Фонд *'), fundSel),
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 300px' } }, h('span', null, 'Комментарий'), noteInp)),
      h('div', { class: 'muted', style: { fontSize: '12px', margin: '0 0 8px' } }, 'Найдите пациента в поиске формы или заведите нового.'),
      form.card),
    h('footer', { class: 'modal-foot' },
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'),
      h('span', { class: 'grow' }),
      saveBtn));
}

async function openCase(caseId) {
  const { card, close } = modal('820px');
  const body = h('div', { class: 'modal-body', style: { display: 'block', overflowY: 'auto' } }, 'Загрузка…');
  const headTitle = h('h2', { style: { margin: 0 } }, 'Случай');
  card.append(
    h('header', { class: 'modal-head' }, headTitle, h('button', { class: 'modal-close', onclick: close }, '×')),
    body);

  async function refresh() {
    let g;
    try { g = await rpc('fund_case_get', { case_id: caseId }); }
    catch (e) { clear(body); body.append('Не удалось открыть случай: ' + e.message); return; }
    const c = g.case;
    headTitle.textContent = c.patient_name + ' — ' + (FUND_LABEL[c.fund] || c.fund);
    clear(body);

    const docsByKey = new Map(g.docs.map((d) => [d.doc_key, d]));
    const reuseByKey = new Map(g.reusable.map((r) => [r.doc_key, r]));
    const list = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
    for (const key of requiredDocs(c.fund)) list.appendChild(docRow(c, key, docsByKey.get(key), reuseByKey.get(key)));

    const missingText = g.missing.length ? 'Не хватает: ' + g.missing.map(docLabel).join(', ') : '';
    const stageBtns = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
      ...STAGES.filter(([k]) => k !== c.stage).map(([k, label]) => {
        const blocked = GATED_STAGES.includes(k) && g.missing.length > 0;
        return h('button', {
          class: 'btn btn-sm', type: 'button', disabled: blocked, title: blocked ? missingText : '',
          onclick: async () => {
            try { await rpc('fund_case_set_stage', { case_id: c.id, stage: k }); toast('Этап: ' + label, 'ok'); await load(); paintBoard(); await refresh(); }
            catch (e) { toast(e.message, 'fail'); }
          },
        }, label);
      }));

    body.append(
      h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '10px' } },
        [c.phone, c.mrn].filter(Boolean).join(' · '), ' · Этап: ', h('b', null, STAGE_LABEL[c.stage] || c.stage),
        c.note ? ' · ' + c.note : ''),
      h('h3', { style: { fontSize: '14px', margin: '6px 0 8px' } }, 'Документы'),
      list,
      h('h3', { style: { fontSize: '14px', margin: '16px 0 8px' } }, 'Перевести на этап'),
      missingText ? h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '6px' } }, missingText) : null,
      stageBtns,
      h('h3', { style: { fontSize: '14px', margin: '16px 0 8px' } }, 'История'),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' } },
        ...g.events.map((e) => h('div', null,
          h('span', { class: 'muted' }, new Date(e.created_at).toLocaleString('ru-RU') + ' · ' + (e.user_name || '—') + ' · '),
          eventText(e)))));
  }

  function eventText(e) {
    if (e.kind === 'created') return 'Случай создан';
    if (e.kind === 'stage') {
      const [from, to] = String(e.detail).split(' → ');
      return 'Этап: ' + (STAGE_LABEL[from] || from) + ' → ' + (STAGE_LABEL[to] || to);
    }
    if (e.kind === 'doc_added') return 'Загружен документ — ' + e.detail;
    if (e.kind === 'doc_replaced') return 'Заменён документ — ' + e.detail;
    return e.detail || e.kind;
  }

  function docRow(c, key, doc, reuse) {
    const fileInp = h('input', { type: 'file', accept: 'application/pdf,image/*', style: { display: 'none' } });
    fileInp.addEventListener('change', async () => {
      const f = fileInp.files && fileInp.files[0];
      if (!f) return;
      if (f.size > MAX_FILE) { toast('Файл больше 20 МБ.', 'fail'); return; }
      try {
        const up = await uploadFile(BRANCH_BUCKET, f, `fund-cases/${c.id}/${key}/`);
        await rpc('fund_case_attach', { case_id: c.id, doc_key: key, file_name: f.name, file_path: up.path, file_size: f.size, content_type: f.type || null });
        toast('Документ загружен.', 'ok');
        await load(); paintBoard(); await refresh();
      } catch (e) { toast('Не удалось загрузить: ' + e.message, 'fail'); }
    });
    const openBtn = doc ? h('button', {
      class: 'btn btn-sm', type: 'button',
      onclick: async () => { const url = await signedUrl(BRANCH_BUCKET, doc.file_path); if (url) window.open(url, '_blank'); else toast('Файл недоступен.', 'fail'); },
    }, 'Открыть') : null;
    const uploadBtn = h('button', { class: 'btn btn-sm' + (doc ? '' : ' btn-primary'), type: 'button', onclick: () => fileInp.click() },
      doc ? 'Заменить' : 'Загрузить');
    const reuseBtn = (!doc && reuse) ? h('button', {
      class: 'btn btn-sm', type: 'button', title: reuse.file_name,
      onclick: async () => {
        try { await rpc('fund_case_reuse_doc', { case_id: c.id, from_document_id: reuse.id }); toast('Документ перенесён.', 'ok'); await load(); paintBoard(); await refresh(); }
        catch (e) { toast(e.message, 'fail'); }
      },
    }, 'Взять из прошлого случая') : null;

    return h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', padding: '9px 11px', border: '1px solid ' + (doc ? 'var(--ok-200, #bfe5cc)' : 'var(--ink-100)'), borderRadius: '10px', flexWrap: 'wrap' } },
      h('span', { style: { fontSize: '16px' } }, doc ? '✔' : '○'),
      h('div', { style: { flex: '1 1 200px', minWidth: 0 } },
        h('div', { style: { fontWeight: 600, fontSize: '13px' } }, docLabel(key)),
        h('div', { class: 'muted', style: { fontSize: '11.5px', overflowWrap: 'anywhere' } },
          doc ? (doc.file_name + ' · ' + fmtDate(doc.created_at) + (doc.user_name ? ' · ' + doc.user_name : '')) : 'Не приложен')),
      openBtn, reuseBtn, uploadBtn, fileInp);
  }

  await refresh();
}
```

- [ ] **Step 4: Wire the menu, route and permission (Edit tool; admin.js stays LF)**

`public/js/admin.js` — after the line importing `renderCrm` add:

```js
import { renderFunds }        from './admin/views/funds.js?v=funds1';   // FUND_CASES_V1
```

after the NAV line `{ id: 'crm', label: 'CRM · Заявки', icon: 'Headset' },` add:

```js
    { id: 'funds', label: 'Фонды', icon: 'Folder' },   // FUND_CASES_V1
```

after the CRUMBS line `crm:           ['Operations', 'CRM · Заявки'],   // CRM_IN_OPERATIONS_V1` add:

```js
    funds:         ['Operations', 'Фонды'],   // FUND_CASES_V1
```

after `case 'crm': return void await renderCrm(viewRoot, ctx);` add:

```js
            case 'funds': return void await renderFunds(viewRoot, ctx);   // FUND_CASES_V1
```

`public/js/admin/permissions.js` — after the `{ key: 'crm', … }` line in `NAV_MODULES` add:

```js
        { key: 'funds',             label: 'Фонды',         desc: 'Пациенты по фондам: случаи, документы, этапы' },   // FUND_CASES_V1
```

Check the icon exists: `grep -n "Folder:" public/js/admin/icons.js`. If absent, use `'Layers'`.

`public/admin.html` — change `js/admin.js?v=<current>` to `js/admin.js?v=funds1`.

- [ ] **Step 5: Translations**

Append before the final `};` of `public/js/admin/i18n-strings.js` (keep the file's line endings — use the Edit tool anchored on the last existing entry line):

```js
  // FUND_CASES_V1 — «Фонды»
  "Фонды": {"en": "Funds", "ru": "Фонды", "uz": "Fondlar"},
  "Пациенты по фондам: случаи, документы и этапы": {"en": "Fund patients: cases, documents and stages", "ru": "Пациенты по фондам: случаи, документы и этапы", "uz": "Fond bemorlari: holatlar, hujjatlar va bosqichlar"},
  "Новый случай": {"en": "New case", "ru": "Новый случай", "uz": "Yangi holat"},
  "Все фонды": {"en": "All funds", "ru": "Все фонды", "uz": "Barcha fondlar"},
  "Период": {"en": "Period", "ru": "Период", "uz": "Davr"},
  "ФИО, телефон или номер карты": {"en": "Name, phone or card number", "ru": "ФИО, телефон или номер карты", "uz": "F.I.Sh., telefon yoki karta raqami"},
  "Показать «Отказ»": {"en": "Show «Rejected»", "ru": "Показать «Отказ»", "uz": "«Rad etildi»ni ko'rsatish"},
  "Пусто": {"en": "Empty", "ru": "Пусто", "uz": "Bo'sh"},
  "— выберите фонд —": {"en": "— choose a fund —", "ru": "— выберите фонд —", "uz": "— fondni tanlang —"},
  "Фонд *": {"en": "Fund *", "ru": "Фонд *", "uz": "Fond *"},
  "Комментарий (необязательно)": {"en": "Comment (optional)", "ru": "Комментарий (необязательно)", "uz": "Izoh (ixtiyoriy)"},
  "Найдите пациента в поиске формы или заведите нового.": {"en": "Find the patient with the form's search or register a new one.", "ru": "Найдите пациента в поиске формы или заведите нового.", "uz": "Bemorni forma qidiruvida toping yoki yangisini ro'yxatdan o'tkazing."},
  "Создать случай": {"en": "Create case", "ru": "Создать случай", "uz": "Holat yaratish"},
  "Документы": {"en": "Documents", "ru": "Документы", "uz": "Hujjatlar"},
  "Перевести на этап": {"en": "Move to stage", "ru": "Перевести на этап", "uz": "Bosqichga o'tkazish"},
  "История": {"en": "History", "ru": "История", "uz": "Tarix"},
  "Открыть": {"en": "Open", "ru": "Открыть", "uz": "Ochish"},
  "Заменить": {"en": "Replace", "ru": "Заменить", "uz": "Almashtirish"},
  "Загрузить": {"en": "Upload", "ru": "Загрузить", "uz": "Yuklash"},
  "Взять из прошлого случая": {"en": "Use from previous case", "ru": "Взять из прошлого случая", "uz": "Oldingi holatdan olish"},
  "Не приложен": {"en": "Not attached", "ru": "Не приложен", "uz": "Biriktirilmagan"},
  "Новый": {"en": "New", "ru": "Новый", "uz": "Yangi"},
  "Сбор документов": {"en": "Collecting documents", "ru": "Сбор документов", "uz": "Hujjatlar yig'ilmoqda"},
  "Документы готовы": {"en": "Documents ready", "ru": "Документы готовы", "uz": "Hujjatlar tayyor"},
  "На лечении": {"en": "In treatment", "ru": "На лечении", "uz": "Davolanmoqda"},
  "Завершено": {"en": "Completed", "ru": "Завершено", "uz": "Yakunlandi"},
  "Отказ": {"en": "Rejected", "ru": "Отказ", "uz": "Rad etildi"},
  "Государственное страхование": {"en": "Government insurance", "ru": "Государственное страхование", "uz": "Davlat sug'urtasi"},
  "Паспорт": {"en": "Passport", "ru": "Паспорт", "uz": "Pasport"},
  "Заключение врача (XULOSA)": {"en": "Doctor's conclusion (XULOSA)", "ru": "Заключение врача (XULOSA)", "uz": "Shifokor xulosasi (XULOSA)"},
  "Сертификат VAQF": {"en": "VAQF certificate", "ru": "Сертификат VAQF", "uz": "VAQF sertifikati"},
  "Решение махалли (Mahalla 7-ligi qarori)": {"en": "Mahalla decision (Mahalla 7-ligi qarori)", "ru": "Решение махалли (Mahalla 7-ligi qarori)", "uz": "Mahalla 7-ligi qarori"},
  "Направление (Yo'llanma)": {"en": "Referral order (Yo'llanma)", "ru": "Направление (Yo'llanma)", "uz": "Yo'llanma"},
  "Менеджер по фондам": {"en": "Fund manager", "ru": "Менеджер по фондам", "uz": "Fondlar bo'yicha menejer"},
```

If any of these keys already exists in the file (e.g. «Документы», «История», «Открыть»), skip it — a duplicate key would silently override the earlier entry. Check with: `grep -n '^  "Документы":\|^  "История":\|^  "Открыть":\|^  "Загрузить":\|^  "Заменить":\|^  "Отказ":\|^  "Новый":\|^  "Пусто":' public/js/admin/i18n-strings.js`.

- [ ] **Step 6: Run tests**

Run: `node --experimental-vm-modules --test public/js/admin/__tests__/funds-view.test.mjs public/js/admin/__tests__/funds-board.test.mjs public/js/admin/__tests__/commerce-section.test.mjs public/js/admin/__tests__/clinic-after-login.test.mjs public/js/admin/__tests__/sources-parse.test.mjs server/db/migrations/055.test.js`
Expected: PASS (all). Then check line endings did not change: `node -e "for (const f of ['public/js/admin.js','public/admin.html']) { const s=require('fs').readFileSync(f,'utf8'); console.log(f, (s.match(/\r\n/g)||[]).length); }"` → both `0`.

- [ ] **Step 7: Commit**

```bash
git add public/js/admin/views/funds.js public/js/admin/__tests__/funds-view.test.mjs
git commit -m "feat(funds): «Фонды» screen — kanban, new case, case card" -- public/js/admin/views/funds.js public/js/admin/__tests__/funds-view.test.mjs
```

`admin.js`, `permissions.js`, `admin.html`, `i18n-strings.js` are shared and usually carry other sessions' uncommitted work: commit them only if `git diff --stat <file>` shows nothing but your lines; otherwise leave them uncommitted and report.

---

### Task 7: Full verification

- [ ] **Step 1: Run the whole suite**

Run: `npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)|^✖ "`
Expected: `fail 0`. If failures appear in files you did not touch, re-run once and compare file mtimes before attributing (other sessions edit the tree concurrently).

- [ ] **Step 2: Restart the server and smoke-test**

The server must be restarted to apply migration 099 and load the RPCs. Then, as a `fund_manager` user (create one in Сотрудники with role «Менеджер по фондам»):
1. «Фонды» appears in the sidebar under Operations; nothing else does.
2. «Новый случай» → choose VAQF → create a patient → case appears in «Новый».
3. Open the case → upload a PDF to «Паспорт» → «Открыть» shows it; board badge reads «Документы 1/4».
4. «Документы готовы» is disabled with «Не хватает: …»; after uploading the rest it is enabled and works.
5. New case for the same patient (Government insurance) offers «Взять из прошлого случая» for the passport.
