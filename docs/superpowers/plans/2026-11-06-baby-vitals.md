# Baby Vitals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Read the "Execution notes" at the end first.** After this plan was written the design changed by the user’s decision: the sheet is shown on the bed card of a baby admitted as its own patient, and everything about linking a baby to the mother’s admission (Task 3, `baby_patient_id`, `set_admission_baby`, the picker, the Escape change in `ward-beds.js`) was removed. The spec describes the final design; the task text below is the original plan and is kept as a record.

**Goal:** Add a «Витальные показатели ребёнка» card to the inpatient bed card: link a baby (its own patient) to the mother's stay, record the paper form's observations per day and shift, and show them as a 7-day Kun/Tun sheet.

**Architecture:** The baby is an ordinary patient referenced by a new `admissions.baby_patient_id`. Each sheet cell is a `patient_vitals` row of the baby with two new columns, `obs_date` and `shift` (plus `pain_score`); a partial unique index allows one row per cell. Two new RPCs write (`set_admission_baby`, `save_baby_vitals`), and the existing `admission_health` RPC returns the baby and its cells. Date/shift arithmetic and value limits live in one DOM-free shared module used by the server, the browser and the tests.

**Tech Stack:** Node 24, Express, better-sqlite3 (SQLite 3.53), vanilla ES modules in the browser (no build step), `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-06-baby-vitals-design.md`

---

## Read this first

- **Run all commands from the project root** (`C:\Users\Desinger\Desktop\easymed.uz (Chilla)`).
- **One test file:** `node --test <path>`. **Whole suite:** `npm test`.
- **Known baseline (2026-11-06):** `npm test` reports 2474 tests, 2468 pass, **6 fail**. The 6 failures are old and unrelated (they look for files under `c:\Program Files\easymed.uz`): 3 in `discount-field-typing.test.mjs`, 1 each in `telegram-attach.test.mjs`, `telegram-draft.test.mjs`, `telegram-funnel.test.mjs`. Do not try to fix them. After this plan the suite must show the same 6 failures and no others.
- **Git is broken in this folder** (`.git/refs` is missing, so `git` says "not a git repository"). Every task ends with a commit step; **skip the commit steps unless the repository has been repaired**. Do not repair it yourself.
- **Russian is the source language of the UI.** `h()` in `public/js/admin/ui.js` passes every text child and every `placeholder` / `title` through `tr()`, which looks the string up in `public/js/admin/i18n-strings.js`. `toast()` does **not** translate, so toasts are wrapped in `tr()` by hand.
- **Comments in this codebase are written in Russian** and each feature carries a tag. This feature's tag is `BABY_VITALS_V1`.
- **Do not change the mother's vitals card** (`vitalsCard` / `vitalsForm` in `admission-health.js`) in any way.

## File structure

| File | Status | Responsibility |
|---|---|---|
| `server/db/migrations/106_baby_vitals.sql` | create | Schema: baby link on the admission, sheet columns on `patient_vitals`. |
| `server/db/migrations/106.test.js` | create | Schema constraints. |
| `public/js/shared/baby-sheet.js` | create | Pure functions and constants: dates, day numbers, shifts, pages, age, limits, newborn ranges. No DOM. |
| `public/js/shared/baby-sheet.test.js` | create | Unit tests for the above. |
| `server/services/rpc/admission-baby.js` | create | `setAdmissionBaby`, `saveBabyVitals`, `loadBabyBlock`. |
| `server/services/rpc/admission-baby.test.js` | create | Tests for the above. |
| `server/services/rpc/admission-health.js` | modify | Return `baby` in the `admission_health` response. |
| `server/services/rpc/admission-health.test.js` | modify | One added test. |
| `server/services/rpc/index.js` | modify | Register the two new RPCs. |
| `public/js/admin/i18n-strings.js` | modify | ru / en / uz for every new string. |
| `public/js/admin/__tests__/baby-vitals-strings.test.mjs` | create | Every new key is translated, and defined once. |
| `public/js/admin/views/baby-vitals.js` | create | The card: link picker, sheet, pager, form. |
| `public/css/admin-views.css` | modify | Sheet and picker styles. |
| `public/js/admin/__tests__/baby-vitals-view.test.mjs` | create | Static checks of the view. |
| `public/js/admin/views/admission-health.js` | modify | Mount the card; accept `opts.createPatient`. |
| `public/js/admin/views/ward-beds.js` | modify | Pass `createPatient`; Escape fix; version tag. |
| `public/js/admin.js`, `public/admin.html` | modify | Version tags only. |
| `public/js/admin/__tests__/baby-vitals-wiring.test.mjs` | create | Static checks of the wiring. |

---

### Task 1: Migration 106 — schema

**Files:**
- Create: `server/db/migrations/106_baby_vitals.sql`
- Test: `server/db/migrations/106.test.js`

Before starting, list `server/db/migrations` and confirm `105_medrep_doctors.sql` is still the highest number. If a `106_…` file already exists, use the next free number for both files and in the test names.

- [ ] **Step 1: Write the failing test**

Create `server/db/migrations/106.test.js`:

```js
// BABY_VITALS_V1 (mig 106) — ребёнок госпитализации и его лист наблюдения.
//
// Ребёнок — отдельный пациент, привязанный к госпитализации матери. Клетка
// листа — строка patient_vitals с днём (obs_date) и сменой (shift); обычные
// замеры живут в той же таблице без них и ничем не ограничены.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

function fresh() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1,'Мать'),(2,'Ребёнок')").run();
  db.prepare("INSERT INTO admissions (id, patient_id, pathway, admitted_at, status) VALUES (1,1,'therapy','2026-11-06T05:00:00Z','active')").run();
  return db;
}
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

test('106: колонки ребёнка и листа на месте', () => {
  const db = fresh();
  assert.ok(columns(db, 'admissions').includes('baby_patient_id'));
  for (const c of ['pain_score', 'obs_date', 'shift']) assert.ok(columns(db, 'patient_vitals').includes(c), c);
  db.close();
});

test('106: ребёнок госпитализации — только существующий пациент', () => {
  const db = fresh();
  db.prepare('UPDATE admissions SET baby_patient_id = 2 WHERE id = 1').run();
  assert.throws(() => db.prepare('UPDATE admissions SET baby_patient_id = 999 WHERE id = 1').run(), /FOREIGN KEY/);
  db.close();
});

test('106: боль — только 0–10, смена — только day/night', () => {
  const db = fresh();
  const ins = db.prepare('INSERT INTO patient_vitals (patient_id, pain_score, obs_date, shift) VALUES (2, ?, ?, ?)');
  ins.run(0, '2026-11-06', 'day');
  ins.run(10, '2026-11-06', 'night');
  assert.throws(() => ins.run(11, '2026-11-07', 'day'), /CHECK/);
  assert.throws(() => ins.run(-1, '2026-11-07', 'day'), /CHECK/);
  assert.throws(() => ins.run(3, '2026-11-07', 'evening'), /CHECK/);
  db.close();
});

test('106: одна запись на клетку листа; обычных замеров — сколько угодно', () => {
  const db = fresh();
  const cell = db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (2, 140, '2026-11-06', 'day')");
  cell.run();
  assert.throws(() => cell.run(), /UNIQUE/);
  // Другая смена того же дня и тот же день у другого пациента — отдельные клетки.
  db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (2, 136, '2026-11-06', 'night')").run();
  db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (1, 72, '2026-11-06', 'day')").run();
  // Обычные замеры (obs_date NULL) индексом не ограничены.
  const plain = db.prepare('INSERT INTO patient_vitals (patient_id, pulse_bpm) VALUES (1, 72)');
  plain.run(); plain.run();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patient_vitals').get().n, 5);
  db.close();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test server/db/migrations/106.test.js`
Expected: 4 tests, 4 fail. The first fails on the `baby_patient_id` assertion; the others fail with `no such column`.

- [ ] **Step 3: Write the migration**

Create `server/db/migrations/106_baby_vitals.sql`:

```sql
-- BABY_VITALS_V1 — показатели ребёнка в карточке койки матери.
--
-- Ребёнок — отдельный пациент. К госпитализации матери он привязан явно, а не
-- угадывается по семейным связям: детей у пациентки может быть несколько, и
-- «младший из записанных» — не обязательно тот, что лежит с ней сейчас.
ALTER TABLE admissions ADD COLUMN baby_patient_id INTEGER REFERENCES patients(id);
CREATE INDEX idx_admissions_baby ON admissions(baby_patient_id);

-- Лист наблюдения («7 kunlik kuzatuv»): одна запись на день и смену.
-- obs_date — календарный день клиники (YYYY-MM-DD), а не момент записи: ночную
-- смену часто вносят утром, и recorded_at увёл бы её в чужую клетку.
-- У обычных замеров (карточка матери, полоса в кабинете врача) obs_date и shift
-- остаются NULL — для них ничего не меняется.
ALTER TABLE patient_vitals ADD COLUMN pain_score INTEGER
  CHECK (pain_score IS NULL OR pain_score BETWEEN 0 AND 10);
ALTER TABLE patient_vitals ADD COLUMN obs_date TEXT;
ALTER TABLE patient_vitals ADD COLUMN shift TEXT
  CHECK (shift IS NULL OR shift IN ('day','night'));

CREATE UNIQUE INDEX idx_patient_vitals_cell
  ON patient_vitals(patient_id, obs_date, shift) WHERE obs_date IS NOT NULL;
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test server/db/migrations/106.test.js`
Expected: 4 tests, 4 pass.

- [ ] **Step 5: Check nothing else in the database layer broke**

Run: `node --test "server/db/**/*.test.js"` (a bare directory is not accepted by `node --test` on Node 24 — pass a glob)
Expected: all pass, 0 fail.

- [ ] **Step 6: Commit** (skip if git is not repaired)

```bash
git add server/db/migrations/106_baby_vitals.sql server/db/migrations/106.test.js
git commit -m "feat(inpatient): schema for baby link and observation sheet (mig 106)"
```

---

### Task 2: Shared sheet arithmetic

**Files:**
- Create: `public/js/shared/baby-sheet.js`
- Test: `public/js/shared/baby-sheet.test.js`

This module has no DOM and no imports. The server imports it from `public/js/shared/` (an established pattern here — see `server/services/rpc/accommodation.js`).

- [ ] **Step 1: Write the failing test**

Create `public/js/shared/baby-sheet.test.js`:

```js
// BABY_VITALS_V1 — арифметика листа наблюдения ребёнка.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS, SHIFTS, ymdLocal, isYmd, addDays, dayNumber, dateOfDay, defaultCell,
  pageOfDay, daysOfPage, cellKey, babyAge, initialsOf, isOutOfRange,
} from './baby-sheet.js';

test('календарный день — по местному времени', () => {
  assert.equal(ymdLocal(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
  assert.equal(ymdLocal(new Date(2026, 10, 6, 0, 0)), '2026-11-06');
});

test('не-дата отвергается', () => {
  assert.equal(isYmd('2026-11-06'), true);
  assert.equal(isYmd('2026-02-31'), false);
  assert.equal(isYmd('06.11.2026'), false);
  assert.equal(isYmd(null), false);
  assert.equal(addDays('nope', 1), null);
  assert.equal(dayNumber('2026-11-06', 'x'), null);
});

test('сдвиг дня, в том числе через границу месяца и года', () => {
  assert.equal(addDays('2026-11-06', 1), '2026-11-07');
  assert.equal(addDays('2026-11-06', -6), '2026-10-31');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('день листа: первый — день поступления', () => {
  assert.equal(dayNumber('2026-11-06', '2026-11-06'), 1);
  assert.equal(dayNumber('2026-11-06', '2026-11-12'), 7);
  assert.equal(dayNumber('2026-11-06', '2026-11-05'), 0);
  assert.equal(dateOfDay('2026-11-06', 1), '2026-11-06');
  assert.equal(dateOfDay('2026-11-06', 8), '2026-11-13');
  assert.equal(dateOfDay('2026-12-29', 5), '2027-01-02');
});

test('клетка «сейчас»: ночь после дня принадлежит этому дню', () => {
  const at = (hh, mm) => new Date(2026, 10, 6, hh, mm);   // 6 ноября, местное время
  assert.deepEqual(defaultCell(at(7, 59)),  { obs_date: '2026-11-05', shift: 'night' });
  assert.deepEqual(defaultCell(at(8, 0)),   { obs_date: '2026-11-06', shift: 'day' });
  assert.deepEqual(defaultCell(at(19, 59)), { obs_date: '2026-11-06', shift: 'day' });
  assert.deepEqual(defaultCell(at(20, 0)),  { obs_date: '2026-11-06', shift: 'night' });
});

test('страницы листа — по семь дней', () => {
  assert.equal(pageOfDay(1), 0);
  assert.equal(pageOfDay(7), 0);
  assert.equal(pageOfDay(8), 1);
  assert.equal(pageOfDay(40), 5);
  assert.equal(pageOfDay(0), 0);
  assert.equal(pageOfDay(-3), 0);
  assert.equal(pageOfDay(null), 0);
  assert.deepEqual(daysOfPage(0), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(daysOfPage(1), [8, 9, 10, 11, 12, 13, 14]);
});

test('ключ клетки и список смен', () => {
  assert.equal(cellKey('2026-11-06', 'night'), '2026-11-06|night');
  assert.deepEqual(SHIFTS, ['day', 'night']);
});

test('возраст ребёнка: до месяца — в днях, дальше — в месяцах', () => {
  assert.deepEqual(babyAge('2026-11-06', '2026-11-06'), { n: 0, unit: 'day' });
  assert.deepEqual(babyAge('2026-11-03', '2026-11-06'), { n: 3, unit: 'day' });
  assert.deepEqual(babyAge('2026-10-07', '2026-11-06'), { n: 30, unit: 'day' });
  assert.deepEqual(babyAge('2026-10-06', '2026-11-06'), { n: 1, unit: 'month' });
  assert.deepEqual(babyAge('2026-01-15', '2026-11-06'), { n: 9, unit: 'month' });
  assert.equal(babyAge('', '2026-11-06'), null);
  assert.equal(babyAge('2026-11-07', '2026-11-06'), null);   // дата рождения в будущем
});

test('инициалы медсестры', () => {
  assert.equal(initialsOf('Каримова Нигора Бахтиёровна'), 'К.Н.');
  assert.equal(initialsOf('admin'), 'A.');
  assert.equal(initialsOf('  '), '');
  assert.equal(initialsOf(null), '');
});

test('подсветка: нормы новорождённого', () => {
  assert.equal(isOutOfRange('temp_c', 36.4), true);
  assert.equal(isOutOfRange('temp_c', 36.5), false);
  assert.equal(isOutOfRange('temp_c', 37.5), false);
  assert.equal(isOutOfRange('temp_c', 37.6), true);
  assert.equal(isOutOfRange('pulse_bpm', 99), true);
  assert.equal(isOutOfRange('pulse_bpm', 100), false);
  assert.equal(isOutOfRange('pulse_bpm', 160), false);
  assert.equal(isOutOfRange('pulse_bpm', 161), true);
  assert.equal(isOutOfRange('resp_rate', 29), true);
  assert.equal(isOutOfRange('resp_rate', 30), false);
  assert.equal(isOutOfRange('resp_rate', 60), false);
  assert.equal(isOutOfRange('resp_rate', 61), true);
  assert.equal(isOutOfRange('spo2', 94), true);
  assert.equal(isOutOfRange('spo2', 95), false);
  assert.equal(isOutOfRange('pain_score', 3), false);
  assert.equal(isOutOfRange('pain_score', 4), true);
  // Давление и вес не подсвечиваются; пустая клетка — тоже.
  assert.equal(isOutOfRange('bp_sys', 300), false);
  assert.equal(isOutOfRange('weight_g', 100), false);
  assert.equal(isOutOfRange('temp_c', null), false);
});

test('границы правдоподобия заданы для каждого поля формы', () => {
  assert.deepEqual(Object.keys(LIMITS),
    ['temp_c', 'bp_sys', 'bp_dia', 'pulse_bpm', 'resp_rate', 'spo2', 'weight_g', 'pain_score']);
  assert.deepEqual(LIMITS.temp_c, { min: 30, max: 43, integer: false });
  assert.deepEqual(LIMITS.weight_g, { min: 300, max: 20000, integer: true });
  assert.deepEqual(LIMITS.pain_score, { min: 0, max: 10, integer: true });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test public/js/shared/baby-sheet.test.js`
Expected: FAIL with `Cannot find module … baby-sheet.js`.

- [ ] **Step 3: Write the module**

Create `public/js/shared/baby-sheet.js`:

```js
// public/js/shared/baby-sheet.js
// BABY_VITALS_V1 — арифметика листа наблюдения ребёнка («7 kunlik kuzatuv»).
//
// Чистые функции без DOM: их зовёт карточка (views/baby-vitals.js), сервер
// (rpc/admission-baby.js — границы значений и проверка даты) и тесты под Node.
// День листа — календарная дата клиники 'YYYY-MM-DD'; счёт дней идёт через
// UTC-полночь, чтобы переход на летнее время не дал 23- или 25-часовых суток.

export const DAY_START_HOUR = 8;      // с 08:00 — дневная смена
export const NIGHT_START_HOUR = 20;   // с 20:00 — ночная
export const SHIFTS = ['day', 'night'];
export const DAYS_PER_PAGE = 7;

// Границы правдоподобия: отсекают опечатки (36.6 → 366), а не ставят диагноз.
export const LIMITS = {
  temp_c:     { min: 30,  max: 43,    integer: false },
  bp_sys:     { min: 20,  max: 200,   integer: true },
  bp_dia:     { min: 10,  max: 150,   integer: true },
  pulse_bpm:  { min: 30,  max: 250,   integer: true },
  resp_rate:  { min: 5,   max: 120,   integer: true },
  spo2:       { min: 50,  max: 100,   integer: true },
  weight_g:   { min: 300, max: 20000, integer: true },
  pain_score: { min: 0,   max: 10,    integer: true },
};

// Нормы новорождённого — только для подсветки клетки. Числа подтверждает
// педиатр клиники; давление и вес не подсвечиваются.
export const NEWBORN_RANGES = {
  temp_c:     { low: 36.5, high: 37.5 },
  pulse_bpm:  { low: 100,  high: 160 },
  resp_rate:  { low: 30,   high: 60 },
  spo2:       { low: 95 },
  pain_score: { high: 3 },
};

export function isOutOfRange(key, value) {
  const r = NEWBORN_RANGES[key];
  if (!r || value == null) return false;
  return (r.low != null && value < r.low) || (r.high != null && value > r.high);
}

const pad = (n) => String(n).padStart(2, '0');
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Календарный день клиники для момента времени (местное время машины).
export function ymdLocal(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 'YYYY-MM-DD' → номер суток от эпохи; null для не-даты (в том числе 31 февраля).
function dayIndex(ymd) {
  const m = YMD_RE.exec(String(ymd == null ? '' : ymd));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return Math.round(ms / 86400000);
}

export function isYmd(value) { return dayIndex(value) != null; }

export function addDays(ymd, n) {
  const i = dayIndex(ymd);
  if (i == null) return null;
  return new Date((i + n) * 86400000).toISOString().slice(0, 10);
}

// Номер дня листа: 1 — день поступления. Для даты раньше поступления — 0 и меньше.
export function dayNumber(admitYmd, obsYmd) {
  const a = dayIndex(admitYmd), o = dayIndex(obsYmd);
  if (a == null || o == null) return null;
  return o - a + 1;
}

export function dateOfDay(admitYmd, n) { return addDays(admitYmd, n - 1); }

// Клетка листа для момента времени. Ночь после дня принадлежит этому дню, как
// на бумаге: 02:00 седьмого числа — это ночная смена шестого.
export function defaultCell(now) {
  const hour = now.getHours();
  if (hour < DAY_START_HOUR) return { obs_date: addDays(ymdLocal(now), -1), shift: 'night' };
  return { obs_date: ymdLocal(now), shift: hour < NIGHT_START_HOUR ? 'day' : 'night' };
}

// Страница листа (0 — дни 1–7), на которой лежит день n.
export function pageOfDay(n) {
  return Math.max(0, Math.floor(((n == null ? 1 : n) - 1) / DAYS_PER_PAGE));
}

export function daysOfPage(page) {
  const first = page * DAYS_PER_PAGE + 1;
  return Array.from({ length: DAYS_PER_PAGE }, (_, i) => first + i);
}

export function cellKey(obsDate, shift) { return obsDate + '|' + shift; }

// Возраст ребёнка: до месяца — в днях, дальше — в полных месяцах.
export function babyAge(dobYmd, todayYmd) {
  const b = dayIndex(dobYmd), t = dayIndex(todayYmd);
  if (b == null || t == null || t < b) return null;
  const days = t - b;
  if (days < 31) return { n: days, unit: 'day' };
  const [by, bm, bd] = String(dobYmd).split('-').map(Number);
  const [ty, tm, td] = String(todayYmd).split('-').map(Number);
  let months = (ty - by) * 12 + (tm - bm);
  if (td < bd) months -= 1;
  return { n: Math.max(1, months), unit: 'month' };
}

// «Каримова Нигора Бахтиёровна» → «К.Н.» — в клетку «Медсестра».
export function initialsOf(fullName) {
  const parts = String(fullName == null ? '' : fullName).trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0].toUpperCase() + '.').join('');
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test public/js/shared/baby-sheet.test.js`
Expected: 11 tests, 11 pass.

- [ ] **Step 5: Commit** (skip if git is not repaired)

```bash
git add public/js/shared/baby-sheet.js public/js/shared/baby-sheet.test.js
git commit -m "feat(inpatient): shared date/shift arithmetic for the baby sheet"
```

---

### Task 3: Server — link and unlink the baby

**Files:**
- Create: `server/services/rpc/admission-baby.js`
- Test: `server/services/rpc/admission-baby.test.js`

Background you need:
- Every RPC handler has the signature `(db, args, user)`. `db` is a better-sqlite3 handle. `user` is `{ id, role, extra_roles? }`.
- An error with a `status` below 500 is sent to the browser with its message. Each RPC module declares its own `RpcError` class (see `admission-date.js`); follow that.
- `patient_relationships` stores an undirected pair once. `relation_type` reads as "`patient_id_a` is the {type} of `patient_id_b`". The pair order is decided by one shared rule, `relationshipRow` in `public/js/shared/mother-link.js` (smaller numeric id in `_a`), which the browser uses too. The server must use the same function, or the same pair could later be stored twice. **(Changed during execution — see "Execution notes" at the end: the code and the test in this task as first written compared ids as strings.)**

- [ ] **Step 1: Write the failing test**

Create `server/services/rpc/admission-baby.test.js`:

```js
// server/services/rpc/admission-baby.test.js
// BABY_VITALS_V1 — ребёнок в стационаре при матери и его лист наблюдения.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { setAdmissionBaby } from './admission-baby.js';

const ADMIN = { id: 1, role: 'admin' };
const NURSE = { id: 2, role: 'nurse' };
const CASHIER = { id: 4, role: 'cashier' };

// Даты считаем от «сейчас»: сервер сверяет день наблюдения с сегодняшним.
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const ADMITTED = day(-3) + 'T05:00:00Z';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, specialty, is_active) VALUES
    (1,'adm','x','admin','Админ','',1),(2,'n','x','nurse','Каримова Нигора','',1),(4,'c','x','cashier','Кассир','',1)`).run();
  db.prepare(`INSERT INTO patients (id, full_name, date_of_birth, gender) VALUES
    (1,'Алиева Мадина','1998-04-02','female'),(2,'Алиева (ребёнок)',?,'female'),
    (3,'Другая пациентка','1995-01-01','female'),(4,'Чужой ребёнок',?,'male')`).run(day(-3), day(-1));
  db.prepare(`INSERT INTO admissions (id, patient_id, pathway, admitted_at, status) VALUES
    (1,1,'therapy',?,'active'),(2,3,'therapy',?,'active')`).run(ADMITTED, ADMITTED);
  db.prepare(`INSERT INTO admissions (id, patient_id, pathway, admitted_at, discharged_at, status) VALUES
    (3,3,'therapy','2026-03-01T05:00:00Z','2026-03-08T05:00:00Z','discharged')`).run();
  return db;
}
const relations = (db) => db.prepare('SELECT patient_id_a a, patient_id_b b, relation_type t FROM patient_relationships ORDER BY id').all();

test('привязка: ребёнок записывается в госпитализацию и в семейные связи', () => {
  const db = seed();
  const r = setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, NURSE);
  assert.deepEqual(r, { admission_id: 1, baby_patient_id: 2 });
  assert.equal(db.prepare('SELECT baby_patient_id b FROM admissions WHERE id = 1').get().b, 2);
  // Мать (id 1) — «родитель» ребёнка (id 2).
  assert.deepEqual(relations(db), [{ a: 1, b: 2, t: 'parent' }]);
});

test('привязка: повтор не плодит семейных связей', () => {
  const db = seed();
  setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, NURSE);
  setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, ADMIN);
  assert.equal(relations(db).length, 1);
});

test('привязка: порядок пары — как в карточке пациента (id сравниваются как строки)', () => {
  const db = seed();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Ребёнок десятый')").run();
  // Мать id 3, ребёнок id 10: строка '10' меньше строки '3' — ребёнок встаёт в patient_id_a.
  setAdmissionBaby(db, { admission_id: 2, baby_patient_id: 10 }, NURSE);
  assert.deepEqual(relations(db), [{ a: 10, b: 3, t: 'child' }]);
});

test('привязка: уже существующую связь пары не трогаем', () => {
  const db = seed();
  db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (2,1,'other')").run();
  setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, NURSE);
  assert.deepEqual(relations(db), [{ a: 2, b: 1, t: 'other' }]);
});

test('отвязка: ссылка снимается, семейная связь остаётся', () => {
  const db = seed();
  setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, NURSE);
  const r = setAdmissionBaby(db, { admission_id: 1, baby_patient_id: null }, NURSE);
  assert.deepEqual(r, { admission_id: 1, baby_patient_id: null });
  assert.equal(db.prepare('SELECT baby_patient_id b FROM admissions WHERE id = 1').get().b, null);
  assert.equal(relations(db).length, 1);
});

test('привязка: отказы', () => {
  const db = seed();
  assert.throws(() => setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 1 }, NURSE), /самому себе/);
  assert.throws(() => setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 999 }, NURSE), /Пациент не найден/);
  assert.throws(() => setAdmissionBaby(db, { admission_id: 1, baby_patient_id: '2' }, NURSE), /positive integer/);
  assert.throws(() => setAdmissionBaby(db, { admission_id: 3, baby_patient_id: 2 }, NURSE), /не активна/);
  assert.throws(() => setAdmissionBaby(db, { admission_id: 99, baby_patient_id: 2 }, NURSE), /Госпитализация не найдена/);
  assert.throws(() => setAdmissionBaby(db, { admission_id: 'x', baby_patient_id: 2 }, NURSE), /positive integer/);
  assert.throws(() => setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, CASHIER), /not allowed/);
  // Один ребёнок — у одной активной госпитализации.
  setAdmissionBaby(db, { admission_id: 2, baby_patient_id: 4 }, NURSE);
  assert.throws(() => setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 4 }, NURSE), /уже привязан/);
  assert.equal(db.prepare('SELECT baby_patient_id b FROM admissions WHERE id = 1').get().b, null);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test server/services/rpc/admission-baby.test.js`
Expected: FAIL with `Cannot find module … admission-baby.js`.

- [ ] **Step 3: Write the module**

Create `server/services/rpc/admission-baby.js`:

```js
// server/services/rpc/admission-baby.js
// BABY_VITALS_V1 — ребёнок в стационаре при матери и его лист наблюдения.
//
// Ребёнок — отдельный пациент со своей картой. К госпитализации матери он
// привязан явно (admissions.baby_patient_id): детей у пациентки может быть
// несколько, и угадывать «того самого» по семейным связям нельзя. Показатели
// пишутся в карту РЕБЁНКА (patient_vitals.patient_id = ребёнок), поэтому
// карточка матери их не видит и никак не меняется.
//
// Запись идёт здесь, а не через реестр /api/db: у клетки листа своё правило
// («одна запись на день и смену, повторное сохранение заменяет»), и в реестре
// его пришлось бы повторять в каждом экране.
import { addDays } from '../../../public/js/shared/baby-sheet.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Тот же круг, что видит и правит «Здоровье пациента» (admission-health.js).
const ROLES = ['admin', 'registrar', 'doctor', 'nurse'];

function requireRole(user) {
  const roles = [user && user.role, ...((user && user.extra_roles) || [])].filter(Boolean);
  if (!roles.some((r) => ROLES.includes(r))) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
}

const posInt = (v) => Number.isInteger(v) && v > 0;

function loadAdmission(db, id) {
  if (!posInt(id)) throw new RpcError('admission_id must be a positive integer.', 400);
  const a = db.prepare('SELECT id, patient_id, baby_patient_id, admitted_at, status FROM admissions WHERE id = ?').get(id);
  if (!a) throw new RpcError('Госпитализация не найдена.', 404);
  return a;
}

// Семейная связь «родитель — ребёнок». Пару кладём в том же порядке, что и
// карточка пациента (data.js, addPatientRelationship сравнивает id как СТРОКИ),
// иначе одна и та же пара легла бы двумя строками. relation_type читается как
// «a — {тип} для b». Уже существующую связь пары, в любом порядке, не трогаем.
function linkFamily(db, motherId, babyId) {
  const exists = db.prepare(`
    SELECT 1 FROM patient_relationships
     WHERE (patient_id_a = ? AND patient_id_b = ?) OR (patient_id_a = ? AND patient_id_b = ?)`)
    .get(motherId, babyId, babyId, motherId);
  if (exists) return;
  const motherFirst = String(motherId) < String(babyId);
  db.prepare('INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, ?)')
    .run(motherFirst ? motherId : babyId, motherFirst ? babyId : motherId, motherFirst ? 'parent' : 'child');
}

// Привязать ребёнка к госпитализации матери или отвязать (baby_patient_id: null).
// При отвязке записи показателей остаются в карте ребёнка, семейная связь —
// тоже: родство не заканчивается с выпиской.
export function setAdmissionBaby(db, args, user) {
  requireRole(user);
  const a = args || {};
  const adm = loadAdmission(db, a.admission_id);
  if (adm.status !== 'active') throw new RpcError('Госпитализация не активна — ребёнка изменить нельзя.', 400);

  if (a.baby_patient_id == null) {
    db.prepare('UPDATE admissions SET baby_patient_id = NULL WHERE id = ?').run(adm.id);
    return { admission_id: adm.id, baby_patient_id: null };
  }

  const babyId = a.baby_patient_id;
  if (!posInt(babyId)) throw new RpcError('baby_patient_id must be a positive integer or null.', 400);
  if (babyId === adm.patient_id) throw new RpcError('Нельзя привязать пациента к самому себе.', 400);
  if (!db.prepare('SELECT 1 FROM patients WHERE id = ?').get(babyId)) throw new RpcError('Пациент не найден.', 404);
  // Один ребёнок — у одной активной госпитализации: иначе два листа писали бы
  // в одну карту, и клетки перетирали бы друг друга.
  const other = db.prepare("SELECT id FROM admissions WHERE baby_patient_id = ? AND status = 'active' AND id <> ?")
    .get(babyId, adm.id);
  if (other) throw new RpcError('Этот пациент уже привязан как ребёнок к другой госпитализации.', 400);

  db.transaction(() => {
    db.prepare('UPDATE admissions SET baby_patient_id = ? WHERE id = ?').run(babyId, adm.id);
    linkFamily(db, adm.patient_id, babyId);
  })();
  return { admission_id: adm.id, baby_patient_id: babyId };
}
```

Note: `addDays` is imported now but first used in Task 4. That is intentional — leave the import.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test server/services/rpc/admission-baby.test.js`
Expected: 6 tests, 6 pass.

- [ ] **Step 5: Commit** (skip if git is not repaired)

```bash
git add server/services/rpc/admission-baby.js server/services/rpc/admission-baby.test.js
git commit -m "feat(inpatient): link a baby patient to the mother's admission"
```

---

### Task 4: Server — save a sheet cell and load the sheet

**Files:**
- Modify: `server/services/rpc/admission-baby.js`
- Modify: `server/services/rpc/admission-baby.test.js`

- [ ] **Step 1: Add the failing tests**

In `server/services/rpc/admission-baby.test.js`, change the import line

```js
import { setAdmissionBaby } from './admission-baby.js';
```

to

```js
import { setAdmissionBaby, saveBabyVitals, loadBabyBlock } from './admission-baby.js';
```

and append these tests at the end of the file:

```js
// ---------------- лист наблюдения ----------------
function seedLinked() {
  const db = seed();
  setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, NURSE);
  return db;
}
const vitalsCount = (db) => db.prepare('SELECT COUNT(*) n FROM patient_vitals').get().n;

test('запись: новая клетка листа — в карте ребёнка', () => {
  const db = seedLinked();
  const row = saveBabyVitals(db, {
    admission_id: 1, obs_date: day(0), shift: 'day',
    temp_c: 36.6, bp_sys: 70, bp_dia: 45, pulse_bpm: 140, resp_rate: 44, spo2: 98, weight_g: 3250, pain_score: 0,
    notes: '  спит  ',
  }, NURSE);
  assert.equal(row.obs_date, day(0));
  assert.equal(row.shift, 'day');
  assert.equal(row.temp_c, 36.6);
  assert.equal(row.bp_sys, 70);
  assert.equal(row.bp_dia, 45);
  assert.equal(row.pulse_bpm, 140);
  assert.equal(row.resp_rate, 44);
  assert.equal(row.spo2, 98);
  assert.equal(row.weight_kg, 3.25);        // вводят в граммах, хранится в килограммах
  assert.equal(row.pain_score, 0);
  assert.equal(row.notes, 'спит');
  assert.equal(row.recorded_by_name, 'Каримова Нигора');
  assert.equal(db.prepare('SELECT patient_id p FROM patient_vitals WHERE id = ?').get(row.id).p, 2);
});

test('запись: повторное сохранение клетки заменяет её целиком', () => {
  const db = seedLinked();
  const cell = { admission_id: 1, obs_date: day(0), shift: 'day' };
  saveBabyVitals(db, { ...cell, temp_c: 36.6, pulse_bpm: 140, notes: 'первая' }, NURSE);
  const row = saveBabyVitals(db, { ...cell, temp_c: 37.9 }, ADMIN);
  assert.equal(vitalsCount(db), 1);
  assert.equal(row.temp_c, 37.9);
  assert.equal(row.pulse_bpm, null);        // не передали — значит, очистили
  assert.equal(row.notes, null);
  assert.equal(row.recorded_by_name, 'Админ');
});

test('запись: день и ночь одного дня — разные клетки', () => {
  const db = seedLinked();
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'day', pulse_bpm: 140 }, NURSE);
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'night', pulse_bpm: 136 }, NURSE);
  assert.equal(vitalsCount(db), 2);
});

test('запись: пустое сохранение удаляет клетку, а пустую новую не создаёт', () => {
  const db = seedLinked();
  const cell = { admission_id: 1, obs_date: day(0), shift: 'day' };
  saveBabyVitals(db, { ...cell, temp_c: 36.6 }, NURSE);
  assert.deepEqual(saveBabyVitals(db, cell, NURSE), { deleted: true, obs_date: day(0), shift: 'day' });
  assert.equal(vitalsCount(db), 0);
  assert.throws(() => saveBabyVitals(db, { ...cell, shift: 'night' }, NURSE), /хотя бы один показатель/);
  // Заметка без показателей клеткой не считается.
  assert.throws(() => saveBabyVitals(db, { ...cell, shift: 'night', notes: 'спит' }, NURSE), /хотя бы один показатель/);
  assert.equal(vitalsCount(db), 0);
});

test('запись: отказы', () => {
  const db = seed();
  const base = { admission_id: 1, obs_date: day(0), shift: 'day', temp_c: 36.6 };
  assert.throws(() => saveBabyVitals(db, base, NURSE), /привяжите ребёнка/);
  setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, NURSE);
  assert.throws(() => saveBabyVitals(db, base, CASHIER), /not allowed/);
  assert.throws(() => saveBabyVitals(db, { ...base, admission_id: 99 }, NURSE), /Госпитализация не найдена/);
  assert.throws(() => saveBabyVitals(db, { ...base, obs_date: '06.11.2026' }, NURSE), /YYYY-MM-DD/);
  assert.throws(() => saveBabyVitals(db, { ...base, obs_date: '2026-02-31' }, NURSE), /YYYY-MM-DD/);
  assert.throws(() => saveBabyVitals(db, { ...base, obs_date: day(-10) }, NURSE), /раньше поступления/);
  assert.throws(() => saveBabyVitals(db, { ...base, obs_date: day(3) }, NURSE), /в будущем/);
  assert.throws(() => saveBabyVitals(db, { ...base, shift: 'evening' }, NURSE), /shift/);
  assert.throws(() => saveBabyVitals(db, { ...base, temp_c: 366 }, NURSE), /temp_c/);          // опечатка: 36.6 без точки
  assert.throws(() => saveBabyVitals(db, { ...base, temp_c: '36.6' }, NURSE), /must be a number/);
  assert.throws(() => saveBabyVitals(db, { ...base, pulse_bpm: 140.5 }, NURSE), /whole number/);
  assert.throws(() => saveBabyVitals(db, { ...base, pain_score: 11 }, NURSE), /pain_score/);
  assert.throws(() => saveBabyVitals(db, { ...base, weight_g: 3.25 }, NURSE), /whole number/);   // граммы, не килограммы
  assert.throws(() => saveBabyVitals(db, { ...base, notes: 'x'.repeat(2001) }, NURSE), /too long/);
  assert.throws(() => saveBabyVitals(db, { ...base, notes: 5 }, NURSE), /must be a string/);
  assert.equal(vitalsCount(db), 0);
});

test('отвязка: записи остаются в карте ребёнка', () => {
  const db = seedLinked();
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'day', temp_c: 36.6 }, NURSE);
  setAdmissionBaby(db, { admission_id: 1, baby_patient_id: null }, NURSE);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patient_vitals WHERE patient_id = 2').get().n, 1);
});

test('блок ребёнка: без привязки — null; с привязкой — пациент и клетки листа этой госпитализации', () => {
  const db = seed();
  const adm = () => db.prepare('SELECT id, patient_id, baby_patient_id, admitted_at, status FROM admissions WHERE id = 1').get();
  assert.equal(loadBabyBlock(db, adm()), null);

  setAdmissionBaby(db, { admission_id: 1, baby_patient_id: 2 }, NURSE);
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'night', pulse_bpm: 136 }, NURSE);
  saveBabyVitals(db, { admission_id: 1, obs_date: day(0), shift: 'day', pulse_bpm: 140 }, NURSE);
  saveBabyVitals(db, { admission_id: 1, obs_date: day(-1), shift: 'night', pulse_bpm: 150 }, NURSE);
  // В лист не попадают: обычный замер ребёнка (не клетка) и клетка давней госпитализации.
  db.prepare('INSERT INTO patient_vitals (patient_id, pulse_bpm) VALUES (2, 120)').run();
  db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift) VALUES (2, 130, '2020-01-01', 'day')").run();

  const b = loadBabyBlock(db, adm());
  assert.equal(b.patient.id, 2);
  assert.equal(b.patient.full_name, 'Алиева (ребёнок)');
  assert.equal(b.patient.gender, 'female');
  assert.equal(b.patient.date_of_birth, day(-3));
  assert.deepEqual(b.sheet.map((c) => [c.obs_date, c.shift, c.pulse_bpm]),
    [[day(-1), 'night', 150], [day(0), 'day', 140], [day(0), 'night', 136]]);
  assert.equal(b.sheet[0].recorded_by_name, 'Каримова Нигора');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test server/services/rpc/admission-baby.test.js`
Expected: FAIL with `does not provide an export named 'saveBabyVitals'` (the whole file fails to load).

- [ ] **Step 3: Implement**

In `server/services/rpc/admission-baby.js`:

(a) Replace the import line

```js
import { addDays } from '../../../public/js/shared/baby-sheet.js';
```

with

```js
import { LIMITS, SHIFTS, isYmd, addDays } from '../../../public/js/shared/baby-sheet.js';
```

(b) Directly below the line `const posInt = (v) => Number.isInteger(v) && v > 0;` add:

```js
const MAX_NOTES = 2000;

// Поля запроса save_baby_vitals; границы — общие с формой (shared/baby-sheet.js).
const FIELDS = Object.keys(LIMITS);

// Колонки клетки листа — одни и те же в ответе admission_health и save_baby_vitals.
const SHEET_COLS = `pv.id, pv.obs_date, pv.shift, pv.temp_c, pv.bp_sys, pv.bp_dia, pv.pulse_bpm, pv.resp_rate,
       pv.spo2, pv.weight_kg, pv.pain_score, pv.notes, pv.recorded_at, u.full_name AS recorded_by_name`;

// Первый день, который может попасть в лист этой госпитализации. Дата
// поступления в базе — по UTC, а лист ведут по местному календарю, и поступивший
// до 08:00 относится к ночи предыдущего дня: сутки запаса закрывают и то, и другое.
const sheetStart = (adm) => addDays(String(adm.admitted_at).slice(0, 10), -1);
```

(c) Append at the end of the file:

```js
// Блок «ребёнок» для admission_health: пациент и клетки его листа за эту
// госпитализацию. adm — строка admissions с baby_patient_id и admitted_at.
export function loadBabyBlock(db, adm) {
  if (!adm.baby_patient_id) return null;
  const patient = db.prepare('SELECT id, mrn, full_name, date_of_birth, gender FROM patients WHERE id = ?')
    .get(adm.baby_patient_id);
  if (!patient) return null;
  const sheet = db.prepare(`
    SELECT ${SHEET_COLS}
      FROM patient_vitals pv LEFT JOIN users u ON u.id = pv.recorded_by
     WHERE pv.patient_id = ? AND pv.obs_date IS NOT NULL AND pv.obs_date >= ?
     ORDER BY pv.obs_date, pv.shift`).all(patient.id, sheetStart(adm));
  return { patient, sheet };
}

function cleanNumber(v, key) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new RpcError(key + ' must be a number.', 400);
  const lim = LIMITS[key];
  if (lim.integer && !Number.isInteger(v)) throw new RpcError(key + ' must be a whole number.', 400);
  if (v < lim.min || v > lim.max) throw new RpcError(`${key}: допустимо ${lim.min}–${lim.max}.`, 400);
  return v;
}

// Записать клетку листа: одна запись на день и смену. Повторное сохранение
// заменяет клетку целиком — форма открывается с прежними значениями, и убранное
// из неё поле должно исчезнуть. Сохранение без единого показателя удаляет
// существующую клетку (так исправляют запись «не в тот день»), а новую пустую
// не создаёт.
export function saveBabyVitals(db, args, user) {
  requireRole(user);
  const a = args || {};
  const adm = loadAdmission(db, a.admission_id);
  if (!adm.baby_patient_id) throw new RpcError('Сначала привяжите ребёнка.', 400);

  if (!isYmd(a.obs_date)) throw new RpcError('obs_date must be YYYY-MM-DD.', 400);
  if (!SHIFTS.includes(a.shift)) throw new RpcError("shift must be 'day' or 'night'.", 400);
  if (a.obs_date < sheetStart(adm)) throw new RpcError('День наблюдения раньше поступления.', 400);
  // «Завтра» по UTC допускаем: местный календарь клиники может опережать UTC.
  const today = db.prepare("SELECT strftime('%Y-%m-%d','now') d").get().d;
  if (a.obs_date > addDays(today, 1)) throw new RpcError('День наблюдения не может быть в будущем.', 400);

  const v = {};
  for (const k of FIELDS) v[k] = cleanNumber(a[k], k);
  let notes = null;
  if (a.notes != null) {
    if (typeof a.notes !== 'string') throw new RpcError('notes must be a string.', 400);
    notes = a.notes.trim() || null;
    if (notes && notes.length > MAX_NOTES) throw new RpcError('notes is too long.', 400);
  }
  const empty = FIELDS.every((k) => v[k] === null);

  return db.transaction(() => {
    const cell = db.prepare('SELECT id FROM patient_vitals WHERE patient_id = ? AND obs_date = ? AND shift = ?')
      .get(adm.baby_patient_id, a.obs_date, a.shift);
    if (empty) {
      if (!cell) throw new RpcError('Заполните хотя бы один показатель.', 400);
      db.prepare('DELETE FROM patient_vitals WHERE id = ?').run(cell.id);
      return { deleted: true, obs_date: a.obs_date, shift: a.shift };
    }
    const values = [v.temp_c, v.bp_sys, v.bp_dia, v.pulse_bpm, v.resp_rate, v.spo2,
      v.weight_g === null ? null : v.weight_g / 1000, v.pain_score, notes, (user && user.id) || null];
    let id;
    if (cell) {
      db.prepare(`
        UPDATE patient_vitals
           SET temp_c = ?, bp_sys = ?, bp_dia = ?, pulse_bpm = ?, resp_rate = ?, spo2 = ?,
               weight_kg = ?, pain_score = ?, notes = ?, recorded_by = ?,
               recorded_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id = ?`).run(...values, cell.id);
      id = cell.id;
    } else {
      id = db.prepare(`
        INSERT INTO patient_vitals (patient_id, obs_date, shift, temp_c, bp_sys, bp_dia, pulse_bpm, resp_rate, spo2,
                                    weight_kg, pain_score, notes, recorded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(adm.baby_patient_id, a.obs_date, a.shift, ...values).lastInsertRowid;
    }
    return db.prepare(`
      SELECT ${SHEET_COLS}
        FROM patient_vitals pv LEFT JOIN users u ON u.id = pv.recorded_by
       WHERE pv.id = ?`).get(id);
  })();
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test server/services/rpc/admission-baby.test.js`
Expected: 13 tests, 13 pass.

- [ ] **Step 5: Commit** (skip if git is not repaired)

```bash
git add server/services/rpc/admission-baby.js server/services/rpc/admission-baby.test.js
git commit -m "feat(inpatient): save and load the baby's observation sheet"
```

---

### Task 5: Server — expose it: `admission_health` and the RPC map

**Files:**
- Modify: `server/services/rpc/admission-health.js`
- Modify: `server/services/rpc/admission-health.test.js`
- Modify: `server/services/rpc/index.js`

- [ ] **Step 1: Add the failing test**

Append to the end of `server/services/rpc/admission-health.test.js`:

```js
// BABY_VITALS_V1
test('ребёнок: без привязки — null; его показатели не смешиваются с показателями матери', () => {
  const db = seed();
  assert.equal(admissionHealth(db, { admission_id: 1 }, NURSE).baby, null);

  db.prepare("INSERT INTO patients (id, full_name, date_of_birth, gender) VALUES (2,'Ребёнок А','2026-10-24','male')").run();
  db.prepare('UPDATE admissions SET baby_patient_id = 2 WHERE id = 1').run();
  db.prepare("INSERT INTO patient_vitals (patient_id, pulse_bpm, obs_date, shift, recorded_by) VALUES (2, 140, '2026-10-25', 'day', 2)").run();

  const r = admissionHealth(db, { admission_id: 1 }, NURSE);
  assert.equal(r.baby.patient.full_name, 'Ребёнок А');
  assert.deepEqual(r.baby.sheet.map((c) => [c.obs_date, c.shift, c.pulse_bpm, c.recorded_by_name]),
    [['2026-10-25', 'day', 140, 'Сестра']]);
  // Карточка матери — как была: в ней только её собственный замер.
  assert.equal(r.vitals.length, 1);
  assert.equal(r.vitals[0].bp_sys, 150);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test server/services/rpc/admission-health.test.js`
Expected: 5 tests, 4 pass, 1 fail — `baby` is `undefined`, not `null`.

- [ ] **Step 3: Return `baby` from `admission_health`**

In `server/services/rpc/admission-health.js` make three edits.

(a) Directly above the line `export class RpcError extends Error {` add:

```js
import { loadBabyBlock } from './admission-baby.js';   // BABY_VITALS_V1

```

(b) In `loadAdmission`, replace

```js
    SELECT a.id, a.admission_no, a.patient_id, a.pathway, a.chief_complaint, a.admission_diagnosis,
```

with

```js
    SELECT a.id, a.admission_no, a.patient_id, a.baby_patient_id, a.pathway, a.chief_complaint, a.admission_diagnosis,
```

(c) In the object returned by `admissionHealth`, replace

```js
    visits_total: visitsTotal,
    admissions,
  };
```

with

```js
    visits_total: visitsTotal,
    admissions,
    // BABY_VITALS_V1 — ребёнок при матери и его лист наблюдения (null, если не привязан).
    baby: loadBabyBlock(db, adm),
  };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test server/services/rpc/admission-health.test.js`
Expected: 5 tests, 5 pass.

- [ ] **Step 5: Register the RPCs**

In `server/services/rpc/index.js`:

(a) Directly below the line

```js
import { admissionHealth, updateAdmissionHealth } from './admission-health.js';   // ADMISSION_HEALTH_V1
```

add

```js
import { setAdmissionBaby, saveBabyVitals } from './admission-baby.js';   // BABY_VITALS_V1
```

(b) Directly below the line

```js
  update_admission_health:        (db, args, user) => updateAdmissionHealth(db, args, user),
```

add

```js
  // BABY_VITALS_V1 — ребёнок при матери: привязка к госпитализации и клетка
  // листа наблюдения. Чтение идёт в ответе admission_health (поле baby).
  set_admission_baby:             (db, args, user) => setAdmissionBaby(db, args, user),
  save_baby_vitals:               (db, args, user) => saveBabyVitals(db, args, user),
```

- [ ] **Step 6: Run the RPC wiring guard**

`index.test.js` calls every registered handler once and fails if any call dies with a `ReferenceError` (a handler listed in the map but not imported).

Run: `node --test server/services/rpc/index.test.js`
Expected: all pass, 0 fail.

- [ ] **Step 7: Commit** (skip if git is not repaired)

```bash
git add server/services/rpc/admission-health.js server/services/rpc/admission-health.test.js server/services/rpc/index.js
git commit -m "feat(inpatient): return the baby in admission_health and register baby RPCs"
```

---

### Task 6: Translations

**Files:**
- Modify: `public/js/admin/i18n-strings.js`
- Test: `public/js/admin/__tests__/baby-vitals-strings.test.mjs`

`STRINGS` is one big object keyed by the Russian source string. A key that appears twice in the file silently overwrites the earlier one, so the test also checks that each new key is defined exactly once. All keys below were verified absent on 2026-11-06.

- [ ] **Step 1: Write the failing test**

Create `public/js/admin/__tests__/baby-vitals-strings.test.mjs`:

```js
// public/js/admin/__tests__/baby-vitals-strings.test.mjs
// BABY_VITALS_V1 — строки карточки ребёнка переведены на три языка.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');

const KEYS = [
  // карточка
  'Витальные показатели ребёнка', 'Ребёнок не привязан.', 'Привязать ребёнка', 'Записать показатели',
  'Создать карточку ребёнка', 'Поиск ребёнка: имя, номер карты, телефон…',
  'Найдите карточку ребёнка или создайте новую.', 'Поиск не сработал.',
  'Отвязать ребёнка от этой госпитализации? Записи показателей останутся в карте ребёнка.',
  // лист
  'Что измеряем', '{n}-й день', 'Днём', 'Ночью', 'дни {a}–{b}', 'Предыдущая неделя', 'Следующая неделя',
  'Температура тела, °C', 'АД, мм рт.ст.', 'ЧДД, /мин', 'SpO₂, %', 'Вес, г', 'Боль 0–10',
  '{n} дн.', '{n} мес.', 'мальчик', 'девочка',
  // форма
  'День наблюдения', 'АД сист., мм рт.ст.', 'АД диаст., мм рт.ст.', 'Заметка',
  // сообщения
  'Показатели записаны.', 'Запись удалена.', 'Ребёнок привязан.', 'Ребёнок отвязан.',
  'Заполните хотя бы один показатель.', 'Проверьте значение: {field} ({min}–{max}).', 'Проверьте день наблюдения.',
  // отказы сервера, которые видит человек
  'Сначала привяжите ребёнка.', 'Этот пациент уже привязан как ребёнок к другой госпитализации.',
  'Нельзя привязать пациента к самому себе.', 'Госпитализация не активна — ребёнка изменить нельзя.',
  'День наблюдения раньше поступления.', 'День наблюдения не может быть в будущем.',
];

test('каждая строка карточки ребёнка переведена на ru / en / uz', () => {
  for (const k of KEYS) {
    const e = STRINGS[k];
    assert.ok(e, 'нет записи: ' + k);
    assert.equal(e.ru, k, 'ru должен совпадать с ключом: ' + k);
    assert.ok(e.en && e.uz, 'нет en или uz: ' + k);
  }
});

test('каждый ключ определён в словаре ровно один раз', () => {
  for (const k of KEYS) {
    const n = source.split('\n  ' + JSON.stringify(k) + ':').length - 1;
    assert.equal(n, 1, `ключ «${k}» определён ${n} раз`);
  }
});

test('подстановки сохранены во всех языках', () => {
  for (const k of KEYS) {
    const vars = k.match(/\{\w+\}/g) || [];
    for (const lang of ['en', 'uz']) for (const v of vars) {
      assert.ok(STRINGS[k][lang].includes(v), `${lang}: в «${k}» потеряна подстановка ${v}`);
    }
  }
});

test('узбекские подписи листа — с бумажной формы', () => {
  assert.equal(STRINGS['Температура тела, °C'].uz, 'Tana harorati, °C');
  assert.equal(STRINGS['Днём'].uz, 'Kun');
  assert.equal(STRINGS['Ночью'].uz, 'Tun');
  assert.equal(STRINGS['{n}-й день'].uz, '{n}-kun');
  assert.equal(STRINGS['Боль 0–10'].uz, "Og'riq darajasi 0–10");
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test public/js/admin/__tests__/baby-vitals-strings.test.mjs`
Expected: 4 tests, 4 fail (`нет записи: Витальные показатели ребёнка`, and so on).

- [ ] **Step 3: Add the strings**

Open `public/js/admin/i18n-strings.js`. The file ends with the last entry of `STRINGS` followed by a line containing only `};`. Insert this block immediately **before** that final `};` line (keep the two-space indentation; every line ends with a comma):

```js
  // BABY_VITALS_V1 — «Витальные показатели ребёнка» в карточке койки — added 2026-11-06.
  // Узбекские подписи листа — с бумажной формы «Bemorning 7 kunlik kuzatuvi».
  // Свои ключи там, где общий переведён не к месту («День» → Afternoon) или
  // занят формой матери: её подписи не должны поменяться ни в одном языке.
  "Витальные показатели ребёнка": {"en":"Baby vitals","ru":"Витальные показатели ребёнка","uz":"Chaqaloqning hayotiy ko'rsatkichlari"},
  "Ребёнок не привязан.": {"en":"No baby linked.","ru":"Ребёнок не привязан.","uz":"Chaqaloq biriktirilmagan."},
  "Привязать ребёнка": {"en":"Link baby","ru":"Привязать ребёнка","uz":"Chaqaloqni biriktirish"},
  "Записать показатели": {"en":"Record vitals","ru":"Записать показатели","uz":"Ko'rsatkichlarni yozish"},
  "Создать карточку ребёнка": {"en":"Create baby record","ru":"Создать карточку ребёнка","uz":"Chaqaloq kartasini yaratish"},
  "Поиск ребёнка: имя, номер карты, телефон…": {"en":"Search for the baby: name, card number, phone…","ru":"Поиск ребёнка: имя, номер карты, телефон…","uz":"Chaqaloqni qidirish: ism, karta raqami, telefon…"},
  "Найдите карточку ребёнка или создайте новую.": {"en":"Find the baby's record or create a new one.","ru":"Найдите карточку ребёнка или создайте новую.","uz":"Chaqaloq kartasini toping yoki yangisini yarating."},
  "Поиск не сработал.": {"en":"Search failed.","ru":"Поиск не сработал.","uz":"Qidiruv ishlamadi."},
  "Отвязать ребёнка от этой госпитализации? Записи показателей останутся в карте ребёнка.": {"en":"Unlink the baby from this stay? The recorded vitals stay on the baby's record.","ru":"Отвязать ребёнка от этой госпитализации? Записи показателей останутся в карте ребёнка.","uz":"Chaqaloqni ushbu yotqizishdan ajratasizmi? Yozilgan ko'rsatkichlar chaqaloq kartasida qoladi."},
  "Что измеряем": {"en":"Indicator","ru":"Что измеряем","uz":"Ko'rsatkich"},
  "{n}-й день": {"en":"Day {n}","ru":"{n}-й день","uz":"{n}-kun"},
  "Днём": {"en":"Day","ru":"Днём","uz":"Kun"},
  "Ночью": {"en":"Night","ru":"Ночью","uz":"Tun"},
  "дни {a}–{b}": {"en":"days {a}–{b}","ru":"дни {a}–{b}","uz":"{a}–{b}-kunlar"},
  "Предыдущая неделя": {"en":"Previous week","ru":"Предыдущая неделя","uz":"Oldingi hafta"},
  "Следующая неделя": {"en":"Next week","ru":"Следующая неделя","uz":"Keyingi hafta"},
  "Температура тела, °C": {"en":"Body temperature, °C","ru":"Температура тела, °C","uz":"Tana harorati, °C"},
  "АД, мм рт.ст.": {"en":"Blood pressure, mmHg","ru":"АД, мм рт.ст.","uz":"Qon bosimi, mm sim. ust."},
  "ЧДД, /мин": {"en":"Breathing rate, /min","ru":"ЧДД, /мин","uz":"Nafas olish chastotasi, /daq"},
  "SpO₂, %": {"en":"SpO₂, %","ru":"SpO₂, %","uz":"SpO₂, %"},
  "Вес, г": {"en":"Weight, g","ru":"Вес, г","uz":"Vazn, g"},
  "Боль 0–10": {"en":"Pain 0–10","ru":"Боль 0–10","uz":"Og'riq darajasi 0–10"},
  "{n} дн.": {"en":"{n} d","ru":"{n} дн.","uz":"{n} kun"},
  "{n} мес.": {"en":"{n} mo","ru":"{n} мес.","uz":"{n} oy"},
  "мальчик": {"en":"boy","ru":"мальчик","uz":"o'g'il bola"},
  "девочка": {"en":"girl","ru":"девочка","uz":"qiz bola"},
  "День наблюдения": {"en":"Observation day","ru":"День наблюдения","uz":"Kuzatuv kuni"},
  "АД сист., мм рт.ст.": {"en":"BP systolic, mmHg","ru":"АД сист., мм рт.ст.","uz":"Qon bosimi (sistolik)"},
  "АД диаст., мм рт.ст.": {"en":"BP diastolic, mmHg","ru":"АД диаст., мм рт.ст.","uz":"Qon bosimi (diastolik)"},
  "Заметка": {"en":"Note","ru":"Заметка","uz":"Izoh"},
  "Показатели записаны.": {"en":"Vitals recorded.","ru":"Показатели записаны.","uz":"Ko'rsatkichlar yozildi."},
  "Запись удалена.": {"en":"Reading removed.","ru":"Запись удалена.","uz":"Yozuv o'chirildi."},
  "Ребёнок привязан.": {"en":"Baby linked.","ru":"Ребёнок привязан.","uz":"Chaqaloq biriktirildi."},
  "Ребёнок отвязан.": {"en":"Baby unlinked.","ru":"Ребёнок отвязан.","uz":"Chaqaloq ajratildi."},
  "Заполните хотя бы один показатель.": {"en":"Fill in at least one value.","ru":"Заполните хотя бы один показатель.","uz":"Kamida bitta ko'rsatkichni kiriting."},
  "Проверьте значение: {field} ({min}–{max}).": {"en":"Check the value: {field} ({min}–{max}).","ru":"Проверьте значение: {field} ({min}–{max}).","uz":"Qiymatni tekshiring: {field} ({min}–{max})."},
  "Проверьте день наблюдения.": {"en":"Check the observation day.","ru":"Проверьте день наблюдения.","uz":"Kuzatuv kunini tekshiring."},
  "Сначала привяжите ребёнка.": {"en":"Link the baby first.","ru":"Сначала привяжите ребёнка.","uz":"Avval chaqaloqni biriktiring."},
  "Этот пациент уже привязан как ребёнок к другой госпитализации.": {"en":"This patient is already linked as a baby to another stay.","ru":"Этот пациент уже привязан как ребёнок к другой госпитализации.","uz":"Bu bemor boshqa yotqizishga chaqaloq sifatida biriktirilgan."},
  "Нельзя привязать пациента к самому себе.": {"en":"A patient cannot be linked to themselves.","ru":"Нельзя привязать пациента к самому себе.","uz":"Bemorni o'ziga biriktirib bo'lmaydi."},
  "Госпитализация не активна — ребёнка изменить нельзя.": {"en":"The stay is not active — the baby cannot be changed.","ru":"Госпитализация не активна — ребёнка изменить нельзя.","uz":"Yotqizish faol emas — chaqaloqni o'zgartirib bo'lmaydi."},
  "День наблюдения раньше поступления.": {"en":"The observation day is before admission.","ru":"День наблюдения раньше поступления.","uz":"Kuzatuv kuni yotqizilgan kundan oldin."},
  "День наблюдения не может быть в будущем.": {"en":"The observation day cannot be in the future.","ru":"День наблюдения не может быть в будущем.","uz":"Kuzatuv kuni kelajakda bo'lishi mumkin emas."},
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test public/js/admin/__tests__/baby-vitals-strings.test.mjs`
Expected: 4 tests, 4 pass.

If "определён 2 раз" appears for a key, someone added that key since this plan was written: delete **your** new line for it and check that the existing entry's `en` / `uz` are acceptable for this card; if not, stop and report.

- [ ] **Step 5: Commit** (skip if git is not repaired)

```bash
git add public/js/admin/i18n-strings.js public/js/admin/__tests__/baby-vitals-strings.test.mjs
git commit -m "feat(inpatient): ru/en/uz strings for the baby vitals card"
```

---

### Task 7: The card — view and styles

**Files:**
- Create: `public/js/admin/views/baby-vitals.js`
- Modify: `public/css/admin-views.css`
- Test: `public/js/admin/__tests__/baby-vitals-view.test.mjs`

There is no DOM test harness in this project; views are checked statically (see `funds-view.test.mjs`) and then by hand in the running app (Task 9).

Things to know about `h()` (`public/js/admin/ui.js`):
- `h(tag, props, ...children)`. A `null` / `false` prop or child is skipped. `disabled` / `selected` / `checked` are set only when truthy.
- Text children and `placeholder` / `title` are translated automatically. A string built with a number in it (for example «3-й день») is not a dictionary key, so it passes through unchanged — that is why such strings are built with the local `fmt()` helper first.
- An `<input>` whose placeholder contains «поиск» / "search" / "qidir" gets its `input` listeners debounced by 500 ms centrally. The picker relies on this and has no timer of its own.

- [ ] **Step 1: Write the failing test**

Create `public/js/admin/__tests__/baby-vitals-view.test.mjs`:

```js
// public/js/admin/__tests__/baby-vitals-view.test.mjs
// BABY_VITALS_V1 — карточка «Витальные показатели ребёнка»: статические проверки.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRINGS } from '../i18n-strings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const view = read('public', 'js', 'admin', 'views', 'baby-vitals.js');
const css = read('public', 'css', 'admin-views.css');

test('карточка экспортирует babyVitalsCard', () => {
  assert.match(view, /export function babyVitalsCard\(d, ctx\)/);
});

test('карточка зовёт серверные функции ребёнка', () => {
  assert.match(view, /'set_admission_baby'/);
  assert.match(view, /'save_baby_vitals'/);
});

test('арифметика листа — из общего модуля, поиск — тот же, что в окне госпитализации', () => {
  assert.match(view, /from '\.\.\/\.\.\/shared\/baby-sheet\.js\?v=bv1'/);
  assert.match(view, /from '\.\.\/patient-search\.js\?v=ps3'/);
  assert.match(view, /searchTokens\(/);
  assert.match(view, /searchOrTerms\(/);
});

test('каждая русская строка карточки есть в словаре на трёх языках', () => {
  const code = view
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').map((line) => line.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, '')).join('\n');
  const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)]
    .map((m) => m[1].trim()).filter((s) => /[А-Яа-яЁё]/.test(s));
  assert.ok(literals.length > 20, 'строки не извлеклись: ' + literals.length);
  for (const s of new Set(literals)) {
    const e = STRINGS[s];
    assert.ok(e && e.ru && e.en && e.uz, 'нет перевода: ' + s);
  }
});

test('сообщения проходят через tr(): toast сам не переводит', () => {
  const toasts = [...view.matchAll(/toast\(([^\n]*)/g)].map((m) => m[1]);
  assert.ok(toasts.length >= 6, 'toast-вызовов: ' + toasts.length);
  for (const t of toasts) assert.match(t, /^(tr|fmt)\(/, 'toast без перевода: ' + t);
});

test('стили листа и выбора ребёнка есть в CSS', () => {
  for (const cls of ['ahx__sheet-wrap', 'ahx__sheet', 'ahx__sheet-k', 'ahx__sheet-c', 'ahx__sheet-n',
    'ahx__sheet-tools', 'ahx__pager', 'ahx__baby', 'ahx__form-grid--sheet', 'ahx__pick', 'ahx__pick-row']) {
    assert.ok(css.includes('.' + cls), 'нет стиля .' + cls);
  }
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test public/js/admin/__tests__/baby-vitals-view.test.mjs`
Expected: FAIL — `ENOENT … baby-vitals.js` (the file is read at module load, so every test in the file fails).

- [ ] **Step 3: Write the view**

Create `public/js/admin/views/baby-vitals.js`:

```js
// public/js/admin/views/baby-vitals.js
// BABY_VITALS_V1 — «Витальные показатели ребёнка» в карточке койки матери.
//
// Ребёнок — отдельный пациент, привязанный к госпитализации матери
// (admissions.baby_patient_id). Карточка повторяет бумажный лист «Bemorning
// 7 kunlik kuzatuvi»: строки — показатели, столбцы — дни, каждый день разбит на
// дневную и ночную смену. Данные приходят в ответе admission_health (поле baby);
// своего запроса на загрузку у карточки нет.
//
// Форма и выбор ребёнка — по месту, внутри карточки: у окна койки свой Escape,
// и второе модальное окно поверх закрывалось бы вместе с ним (см.
// admission-health.js). Исключение — создание карточки ребёнка: это общая форма
// регистратуры, её открывает ward-beds.js и передаёт сюда как ctx.createPatient.
import { supabase } from '../../supabase.js';
import { h, Icon, toast, clear, fmtDate, fmtDateTime } from '../ui.js';
import { tr } from '../i18n.js';
import { searchTokens, searchOrTerms } from '../patient-search.js?v=ps3';
import { LIMITS, SHIFTS, ymdLocal, dayNumber, dateOfDay, defaultCell, pageOfDay, daysOfPage,
         cellKey, babyAge, initialsOf, isOutOfRange } from '../../shared/baby-sheet.js?v=bv1';

const TITLE = 'Витальные показатели ребёнка';
const SHIFT_LABEL = { day: 'Днём', night: 'Ночью' };
const GENDER = { male: 'мальчик', female: 'девочка' };
const grams = (c) => (c.weight_kg != null ? Math.round(c.weight_kg * 1000) : null);

// Строки листа — в порядке бумажной формы. raw — число для подсветки (null —
// строка не подсвечивается), text — то, что стоит в клетке.
const ROWS = [
  { key: 'temp_c',     label: 'Температура тела, °C', raw: (c) => c.temp_c,     text: (c) => (c.temp_c != null ? Number(c.temp_c).toFixed(1) : '') },
  { key: 'bp',         label: 'АД, мм рт.ст.',        raw: () => null,          text: (c) => (c.bp_sys != null || c.bp_dia != null ? `${c.bp_sys ?? '—'}/${c.bp_dia ?? '—'}` : '') },
  { key: 'pulse_bpm',  label: 'Пульс, уд/мин',        raw: (c) => c.pulse_bpm,  text: (c) => c.pulse_bpm ?? '' },
  { key: 'resp_rate',  label: 'ЧДД, /мин',            raw: (c) => c.resp_rate,  text: (c) => c.resp_rate ?? '' },
  { key: 'spo2',       label: 'SpO₂, %',              raw: (c) => c.spo2,       text: (c) => c.spo2 ?? '' },
  { key: 'weight_g',   label: 'Вес, г',               raw: () => null,          text: (c) => grams(c) ?? '' },
  { key: 'pain_score', label: 'Боль 0–10',            raw: (c) => c.pain_score, text: (c) => c.pain_score ?? '' },
];

// Поля формы: key — имя аргумента save_baby_vitals и ключ границ в LIMITS.
const FIELDS = [
  { key: 'temp_c',     label: 'Температура тела, °C', step: '0.1', ph: '36.6', from: (c) => c.temp_c },
  { key: 'bp_sys',     label: 'АД сист., мм рт.ст.',  step: '1',   ph: '70',   from: (c) => c.bp_sys },
  { key: 'bp_dia',     label: 'АД диаст., мм рт.ст.', step: '1',   ph: '45',   from: (c) => c.bp_dia },
  { key: 'pulse_bpm',  label: 'Пульс, уд/мин',        step: '1',   ph: '140',  from: (c) => c.pulse_bpm },
  { key: 'resp_rate',  label: 'ЧДД, /мин',            step: '1',   ph: '44',   from: (c) => c.resp_rate },
  { key: 'spo2',       label: 'SpO₂, %',              step: '1',   ph: '98',   from: (c) => c.spo2 },
  { key: 'weight_g',   label: 'Вес, г',               step: '1',   ph: '3250', from: grams },
  { key: 'pain_score', label: 'Боль 0–10',            step: '1',   ph: '0',    from: (c) => c.pain_score },
];

// Перевод с подстановкой: fmt('{n}-й день', { n: 3 }) → «3-й день» / «Day 3» / «3-kun».
function fmt(key, vars) {
  return tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
}
const shortDate = (ymd) => ymd.slice(8, 10) + '.' + ymd.slice(5, 7);

function card(right, ...children) {
  return h('div', { class: 'card ahx__card' },
    h('div', { class: 'ahx__head' },
      h('span', { class: 'ahx__h' }, Icon('Heart', { size: 14 }), ' ', TITLE),
      h('span', { class: 'grow' }), right || null),
    ...children);
}
function fld(label, input) {
  return h('label', { class: 'ahx__field' }, h('span', { class: 'muted' }, label), input);
}

/**
 * Карточка ребёнка для блока «Здоровье пациента».
 * @param d    ответ admission_health; d.baby — null или { patient, sheet }
 * @param ctx  { admissionId, state, repaint, reload, createPatient }
 *             state = { page, form, picker } живёт у вызывающего и переживает
 *             перерисовку; repaint() — перерисовать блок; reload() — перечитать
 *             с сервера и перерисовать; createPatient(onCreated) — открыть общую
 *             форму нового пациента (может отсутствовать).
 */
export function babyVitalsCard(d, ctx) {
  return d.baby ? sheetCard(d, ctx) : linkCard(d, ctx);
}

// ---------------- ребёнок не привязан ----------------
function linkCard(d, ctx) {
  const st = ctx.state;
  if (!st.picker) {
    const open = h('button', { class: 'btn btn-outline btn-sm', type: 'button',
      onclick: () => { st.picker = true; ctx.repaint(); } }, Icon('Plus', { size: 13 }), ' Привязать ребёнка');
    return card(open, h('div', { class: 'muted ahx__empty' }, 'Ребёнок не привязан.'));
  }

  async function link(babyId) {
    const { error } = await supabase.rpc('set_admission_baby', { admission_id: ctx.admissionId, baby_patient_id: Number(babyId) });
    if (error) { toast(tr(error.message || String(error)), 'fail'); return; }
    toast(tr('Ребёнок привязан.'), 'ok');
    st.picker = false; st.form = null; st.page = null;
    await ctx.reload();
  }

  const results = h('div', { class: 'ahx__pick-list' });
  const search = h('input', { type: 'text', class: 'ahx__inp', autocomplete: 'off',
    placeholder: 'Поиск ребёнка: имя, номер карты, телефон…' });
  let seq = 0;
  // Паузу в наборе держит сам h() (SEARCH_DEBOUNCE_V1) — своего таймера не нужно.
  search.addEventListener('input', async () => {
    const my = ++seq;
    const q = search.value.trim();
    clear(results);
    if (q.length < 2) return;
    try {
      let sel = supabase.from('patients').select('id, mrn, full_name, date_of_birth');
      for (const token of searchTokens(q)) sel = sel.or(searchOrTerms(token).join(','));
      const { data, error } = await sel.order('id', { ascending: false }).limit(8);
      if (my !== seq) return;   // ответ на уже устаревший запрос
      if (error) throw new Error(error.message || String(error));
      const rows = (data || []).filter((p) => p.id !== d.admission.patient_id);
      clear(results);
      if (!rows.length) {
        results.appendChild(h('div', { class: 'muted ahx__pick-empty' }, 'Ничего не найдено.'));
        return;
      }
      for (const p of rows) {
        results.appendChild(h('button', { class: 'ahx__pick-row', type: 'button', onclick: () => link(p.id) },
          h('b', null, p.full_name || '—'),
          h('span', { class: 'muted' }, [p.mrn, p.date_of_birth ? fmtDate(p.date_of_birth) : ''].filter(Boolean).join(' · '))));
      }
    } catch (e) {
      if (my !== seq) return;
      // Сбой поиска обязан быть виден: молчащий список неотличим от «такого пациента нет».
      clear(results);
      results.appendChild(h('div', { class: 'ahx__pick-empty ahx__pick-fail' },
        tr('Поиск не сработал.') + ' ' + ((e && e.message) || e)));
    }
  });

  const create = ctx.createPatient
    ? h('button', { class: 'btn btn-outline btn-sm', type: 'button',
        onclick: () => ctx.createPatient((p) => { if (p && p.id) link(p.id); }) },
        Icon('Plus', { size: 13 }), ' Создать карточку ребёнка')
    : null;
  const cancel = h('button', { class: 'btn btn-ghost btn-sm', type: 'button',
    onclick: () => { st.picker = false; ctx.repaint(); } }, 'Отмена');

  return card(cancel,
    h('div', { class: 'muted', style: { fontSize: '12.5px', marginBottom: '8px' } }, 'Найдите карточку ребёнка или создайте новую.'),
    h('div', { class: 'ahx__pick' }, search, create),
    results);
}

// ---------------- лист наблюдения ----------------
function sheetCard(d, ctx) {
  const st = ctx.state;
  const { patient, sheet } = d.baby;
  // День 1 — «лист-день» момента поступления: до 08:00 это ещё ночь предыдущего дня.
  const admitYmd = defaultCell(new Date(d.admission.admitted_at)).obs_date;
  const todayYmd = ymdLocal(new Date());
  const todayNo = dayNumber(admitYmd, todayYmd);
  if (st.page == null) st.page = pageOfDay(todayNo);
  const days = daysOfPage(st.page);
  const cells = new Map(sheet.map((c) => [cellKey(c.obs_date, c.shift), c]));
  const cellOf = (n, shift) => cells.get(cellKey(dateOfDay(admitYmd, n), shift));
  const isOpen = (n, shift) => !!st.form && st.form.obs_date === dateOfDay(admitYmd, n) && st.form.shift === shift;
  const cellTitle = (c) => [c.recorded_by_name, fmtDateTime(c.recorded_at), c.notes].filter(Boolean).join(' · ');

  function openCell(n, shift) {
    st.form = { obs_date: dateOfDay(admitYmd, n), shift };
    ctx.repaint();
  }

  function valueCell(row, n, shift) {
    const c = cellOf(n, shift);
    const future = dateOfDay(admitYmd, n) > todayYmd;
    const bad = !!c && isOutOfRange(row.key, row.raw(c));
    return h('td', {
      class: 'ahx__sheet-c' + (bad ? ' is-bad' : '') + (future ? ' is-future' : '') + (isOpen(n, shift) ? ' is-open' : ''),
      title: c ? cellTitle(c) : null,
      onclick: future ? null : () => openCell(n, shift),
    }, c ? row.text(c) : '');
  }

  function nurseCell(n, shift) {
    const c = cellOf(n, shift);
    return h('td', { class: 'ahx__sheet-c ahx__sheet-n', title: c ? cellTitle(c) : null },
      c ? initialsOf(c.recorded_by_name) : '');
  }

  async function unlink() {
    if (!confirm(tr('Отвязать ребёнка от этой госпитализации? Записи показателей останутся в карте ребёнка.'))) return;
    const { error } = await supabase.rpc('set_admission_baby', { admission_id: ctx.admissionId, baby_patient_id: null });
    if (error) { toast(tr(error.message || String(error)), 'fail'); return; }
    toast(tr('Ребёнок отвязан.'), 'ok');
    st.picker = false; st.form = null; st.page = null;
    await ctx.reload();
  }

  function formEl() {
    const f = st.form;   // { obs_date, shift, draft? }
    const cur = cells.get(cellKey(f.obs_date, f.shift)) || null;
    const dateInp = h('input', { type: 'date', class: 'ahx__inp', min: admitYmd, max: todayYmd, value: f.obs_date });
    const shiftSel = h('select', { class: 'ahx__inp' },
      ...SHIFTS.map((s) => h('option', { value: s, selected: s === f.shift }, SHIFT_LABEL[s])));
    const inputs = {};
    for (const fd of FIELDS) {
      const lim = LIMITS[fd.key];
      const inp = h('input', { type: 'number', class: 'ahx__inp', step: fd.step,
        min: String(lim.min), max: String(lim.max), placeholder: fd.ph });
      const v = f.draft ? f.draft[fd.key] : (cur ? fd.from(cur) : null);
      if (v != null && v !== '') inp.value = String(v);
      inputs[fd.key] = inp;
    }
    const notes = h('input', { type: 'text', class: 'ahx__inp', maxlength: '2000', placeholder: 'Заметка' });
    notes.value = f.draft ? f.draft.notes : ((cur && cur.notes) || '');

    // Другой день или смена — другая клетка. Если в ней уже есть запись,
    // показываем её: перенести набранное поверх значило бы молча стереть чужую
    // запись. В пустую клетку набранное переносим.
    const retarget = () => {
      if (!dateInp.value) return;
      const next = { obs_date: dateInp.value, shift: shiftSel.value };
      if (!cells.has(cellKey(next.obs_date, next.shift))) {
        next.draft = { notes: notes.value };
        for (const fd of FIELDS) next.draft[fd.key] = inputs[fd.key].value;
      }
      st.form = next;
      const n = dayNumber(admitYmd, next.obs_date);
      if (n >= 1) st.page = pageOfDay(n);
      ctx.repaint();
    };
    dateInp.addEventListener('change', retarget);
    shiftSel.addEventListener('change', retarget);

    async function submit() {
      const args = { admission_id: ctx.admissionId, obs_date: dateInp.value, shift: shiftSel.value,
        notes: notes.value.trim() || null };
      if (!args.obs_date || args.obs_date < admitYmd || args.obs_date > todayYmd) {
        toast(tr('Проверьте день наблюдения.'), 'fail');
        return false;
      }
      let any = false;
      for (const fd of FIELDS) {
        const raw = inputs[fd.key].value.trim();
        if (raw === '') { args[fd.key] = null; continue; }
        const val = Number(raw);
        const lim = LIMITS[fd.key];
        if (!Number.isFinite(val) || val < lim.min || val > lim.max || (lim.integer && !Number.isInteger(val))) {
          toast(fmt('Проверьте значение: {field} ({min}–{max}).', { field: tr(fd.label), min: lim.min, max: lim.max }), 'fail');
          inputs[fd.key].focus();
          return false;
        }
        args[fd.key] = val;
        any = true;
      }
      // Пустая форма поверх существующей клетки — это её удаление; поверх пустой — ошибка.
      if (!any && !cells.has(cellKey(args.obs_date, args.shift))) {
        toast(tr('Заполните хотя бы один показатель.'), 'fail');
        return false;
      }
      const { data, error } = await supabase.rpc('save_baby_vitals', args);
      if (error) { toast(tr(error.message || String(error)), 'fail'); return false; }
      toast(tr(data && data.deleted ? 'Запись удалена.' : 'Показатели записаны.'), 'ok');
      st.form = null;
      st.page = pageOfDay(dayNumber(admitYmd, args.obs_date));
      await ctx.reload();
      return true;
    }

    const saveBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, Icon('Check', { size: 13 }), ' Сохранить');
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      const ok = await submit();
      if (!ok) saveBtn.disabled = false;
    });

    return h('div', { class: 'ahx__form' },
      h('div', { class: 'ahx__form-grid ahx__form-grid--sheet' },
        fld('День наблюдения', dateInp), fld('Смена', shiftSel),
        ...FIELDS.map((fd) => fld(fd.label, inputs[fd.key]))),
      notes,
      h('div', { class: 'row', style: { gap: '8px', marginTop: '8px', justifyContent: 'flex-end' } },
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { st.form = null; ctx.repaint(); } }, 'Отмена'),
        saveBtn));
  }

  // -- шапка: кто ребёнок, листание недель, запись --
  const age = babyAge(String(patient.date_of_birth || '').slice(0, 10), todayYmd);
  const who = [patient.full_name, tr(GENDER[patient.gender] || ''),
    age ? fmt(age.unit === 'day' ? '{n} дн.' : '{n} мес.', { n: age.n }) : '', patient.mrn]
    .filter(Boolean).join(' · ');
  const babyLine = h('div', { class: 'ahx__baby' }, Icon('User', { size: 13 }), h('span', null, who),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: unlink }, 'Отвязать'));

  const pager = h('span', { class: 'ahx__pager' },
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Предыдущая неделя', disabled: st.page === 0,
      onclick: () => { st.page -= 1; ctx.repaint(); } }, Icon('ChevronLeft', { size: 13 })),
    h('span', { class: 'muted' }, fmt('дни {a}–{b}', { a: days[0], b: days[days.length - 1] })),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Следующая неделя',
      onclick: () => { st.page += 1; ctx.repaint(); } }, Icon('ChevronRight', { size: 13 })));
  const add = h('button', { class: 'btn btn-outline btn-sm', type: 'button',
    onclick: () => {
      st.form = st.form ? null : defaultCell(new Date());
      if (st.form) st.page = pageOfDay(dayNumber(admitYmd, st.form.obs_date));
      ctx.repaint();
    } }, Icon('Plus', { size: 13 }), ' Записать показатели');

  // -- лист --
  const head = h('thead', null,
    h('tr', null,
      h('th', { class: 'ahx__sheet-k', rowspan: '2' }, 'Что измеряем'),
      ...days.map((n) => h('th', { class: 'ahx__sheet-d' + (n === todayNo ? ' is-today' : ''), colspan: '2' },
        fmt('{n}-й день', { n }),
        h('div', { class: 'muted ahx__sheet-date' }, shortDate(dateOfDay(admitYmd, n)))))),
    h('tr', null, ...days.flatMap(() => SHIFTS.map((s) => h('th', { class: 'ahx__sheet-s' }, SHIFT_LABEL[s])))));
  const body = h('tbody', null,
    ...ROWS.map((row) => h('tr', null,
      h('th', { class: 'ahx__sheet-k', scope: 'row' }, row.label),
      ...days.flatMap((n) => SHIFTS.map((s) => valueCell(row, n, s))))),
    h('tr', null,
      h('th', { class: 'ahx__sheet-k', scope: 'row' }, 'Медсестра'),
      ...days.flatMap((n) => SHIFTS.map((s) => nurseCell(n, s)))));

  return card(h('span', { class: 'ahx__sheet-tools' }, pager, add),
    babyLine,
    st.form ? formEl() : null,
    h('div', { class: 'ahx__sheet-wrap' }, h('table', { class: 'ahx__sheet' }, head, body)));
}
```

- [ ] **Step 4: Add the styles**

In `public/css/admin-views.css`, find the line

```css
.ahx__flag.is-crit { color: var(--crit-700); }
```

(the last line of the `ADMISSION_HEALTH_V1` block) and insert directly after it:

```css

/* BABY_VITALS_V1 — «Витальные показатели ребёнка»: лист наблюдения (baby-vitals.js). */
.ahx__baby { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; font-size: 12.5px; font-weight: 600; }
.ahx__sheet-tools { display: inline-flex; align-items: center; gap: 8px; }
.ahx__pager { display: inline-flex; align-items: center; gap: 2px; font-size: 11.5px; white-space: nowrap; }
.ahx__sheet-wrap { overflow-x: auto; border: 1px solid var(--ink-100); border-radius: 10px; }
.ahx__sheet { width: 100%; min-width: 780px; margin: 0; border-collapse: collapse; table-layout: fixed; font-size: 12px; }
.ahx__sheet th, .ahx__sheet td { border: 1px solid var(--ink-100); padding: 5px 4px; text-align: center; }
.ahx__sheet-k { position: sticky; left: 0; z-index: 1; width: 158px; text-align: left !important; background: var(--ink-25);
  font-weight: 600; white-space: nowrap; }
.ahx__sheet-d { font-weight: 700; }
.ahx__sheet-d.is-today { background: var(--primary-50); }
.ahx__sheet-date { font-size: 10.5px; font-weight: 400; }
.ahx__sheet-s { font-size: 10.5px; font-weight: 600; color: var(--ink-500); }
.ahx__sheet-c { height: 30px; cursor: pointer; font-weight: 700; font-variant-numeric: tabular-nums; }
.ahx__sheet-c:hover { background: var(--primary-50); }
.ahx__sheet-c.is-bad { background: var(--warn-50); color: var(--warn-700); }
.ahx__sheet-c.is-open { box-shadow: 0 0 0 2px var(--primary-500) inset; }
.ahx__sheet-c.is-future, .ahx__sheet-c.is-future:hover { cursor: default; background: var(--ink-25); }
.ahx__sheet-n, .ahx__sheet-n:hover { cursor: default; background: transparent; font-size: 11px; font-weight: 500; color: var(--ink-500); }
.ahx__form-grid--sheet { grid-template-columns: repeat(5, minmax(0, 1fr)); }
.ahx__pick { display: flex; align-items: center; gap: 8px; }
.ahx__pick .ahx__inp { flex: 1 1 auto; }
.ahx__pick .btn { flex: 0 0 auto; white-space: nowrap; }
.ahx__pick-list { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
.ahx__pick-row { display: flex; align-items: baseline; gap: 8px; width: 100%; padding: 7px 10px; border: 1px solid var(--ink-100);
  border-radius: 8px; background: var(--ink-25); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
.ahx__pick-row:hover { border-color: var(--primary-500); }
.ahx__pick-empty { padding: 8px 10px; font-size: 12.5px; }
.ahx__pick-fail { color: var(--crit-700); }
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test public/js/admin/__tests__/baby-vitals-view.test.mjs`
Expected: 6 tests, 6 pass.

If «нет перевода: …» names a string, either the literal in the view does not match its dictionary key character for character (check `–` vs `-`, `…` vs `...`, `ё` vs `е`), or the key is missing from Task 6. Fix the mismatch; do not weaken the test.

- [ ] **Step 6: Check the module parses**

Run: `node --check public/js/admin/views/baby-vitals.js`
Expected: no output, exit code 0.

- [ ] **Step 7: Commit** (skip if git is not repaired)

```bash
git add public/js/admin/views/baby-vitals.js public/css/admin-views.css public/js/admin/__tests__/baby-vitals-view.test.mjs
git commit -m "feat(inpatient): baby vitals card with the 7-day observation sheet"
```

---

### Task 8: Mount the card on the bed card

**Files:**
- Modify: `public/js/admin/views/admission-health.js`
- Modify: `public/js/admin/views/ward-beds.js`
- Modify: `public/js/admin.js`
- Modify: `public/admin.html`
- Test: `public/js/admin/__tests__/baby-vitals-wiring.test.mjs`

Why the Escape change: the bed card closes on Escape through a document-level listener. «Создать карточку ребёнка» opens the registration form in a second `.modal` on top of the bed card; without the change, Escape there would close the bed card underneath it as well.

Why the `?v=` changes: browser modules are identified by their full URL, and this project bumps the tag when a module changes so that a cached copy is not reused.

- [ ] **Step 1: Write the failing test**

Create `public/js/admin/__tests__/baby-vitals-wiring.test.mjs`:

```js
// public/js/admin/__tests__/baby-vitals-wiring.test.mjs
// BABY_VITALS_V1 — карточка ребёнка подключена к карточке койки.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const health = read('public', 'js', 'admin', 'views', 'admission-health.js');
const beds = read('public', 'js', 'admin', 'views', 'ward-beds.js');
const admin = read('public', 'js', 'admin.js');
const html = read('public', 'admin.html');

test('карточка ребёнка стоит после сетки карточек и перед анализами', () => {
  assert.match(health, /import \{ babyVitalsCard \} from '\.\/baby-vitals\.js\?v=bv1'/);
  const paint = health.slice(health.indexOf('function paint()'), health.indexOf('// ---------------- предупреждения'));
  const grid = paint.indexOf("class: 'ahx__grid'");
  const baby = paint.indexOf('babyVitalsCard(');
  const labs = paint.indexOf('labsCard(d)');
  assert.ok(grid >= 0 && baby > grid && labs > baby, `порядок: сетка ${grid}, ребёнок ${baby}, анализы ${labs}`);
});

test('состояние карточки ребёнка живёт в блоке и переживает перерисовку', () => {
  assert.match(health, /baby: \{ page: null, form: null, picker: false \}/);
  assert.match(health, /state: st\.baby/);
  assert.match(health, /createPatient: opts\.createPatient/);
});

test('карточка матери не тронута', () => {
  assert.match(health, /supabase\.from\('patient_vitals'\)\.insert\(row\)/);
  assert.match(health, /return card\('Витальные показатели', 'Pulse', add, \.\.\.body\);/);
  assert.match(health, /Icon\('Plus', \{ size: 13 \}\), ' Записать'\);/);
});

test('койка передаёт создание пациента в блок здоровья', () => {
  assert.match(beds, /renderAdmissionHealth\(healthEl, adm\.id, \{ createPatient: quickCreatePatient \}\)/);
});

test('Escape в окне поверх карточки койки её не закрывает', () => {
  assert.match(beds, /modals\[modals\.length - 1\] !== overlay/);
});

test('метки версий обновлены', () => {
  assert.match(beds, /'\.\/admission-health\.js\?v=ahx2'/);
  assert.match(admin, /'\.\/admin\/views\/ward-beds\.js\?v=ahx2'/);
  assert.match(html, /css\/admin-views\.css\?v=ahx2"/);
  for (const src of [beds, admin, html]) assert.doesNotMatch(src, /\?v=ahx1/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test public/js/admin/__tests__/baby-vitals-wiring.test.mjs`
Expected: 6 tests; 5 fail, and «карточка матери не тронута» passes (it guards code that already exists).

- [ ] **Step 3: Mount the card in `admission-health.js`**

Four edits in `public/js/admin/views/admission-health.js`.

(a) Replace

```js
import { h, Icon, Tag, toast, clear } from '../ui.js';
```

with

```js
import { h, Icon, Tag, toast, clear } from '../ui.js';
import { babyVitalsCard } from './baby-vitals.js?v=bv1';   // BABY_VITALS_V1
```

(b) Replace

```js
/**
 * Рисует блок в container и возвращает { reload }.
 * @param admissionId  admissions.id
 */
export function renderAdmissionHealth(container, admissionId) {
  const st = { data: null, edit: null, vitalsForm: false, openLab: new Set(), allVisits: false };
```

with

```js
/**
 * Рисует блок в container и возвращает { reload }.
 * @param admissionId  admissions.id
 * @param opts         { createPatient } — BABY_VITALS_V1: открыть общую форму
 *                     нового пациента; её даёт экран койки (ward-beds.js).
 */
export function renderAdmissionHealth(container, admissionId, opts = {}) {
  const st = { data: null, edit: null, vitalsForm: false, openLab: new Set(), allVisits: false,
    // BABY_VITALS_V1 — страница листа, открытая форма и выбор ребёнка: paint()
    // пересобирает карточки целиком, поэтому их состояние держим здесь.
    baby: { page: null, form: null, picker: false } };
```

(c) Replace

```js
    root.appendChild(h('div', { class: 'ahx__grid' },
      patientCard(d), admissionCard(d), vitalsCard(d), medsCard(d)));
    root.appendChild(labsCard(d));
```

with

```js
    root.appendChild(h('div', { class: 'ahx__grid' },
      patientCard(d), admissionCard(d), vitalsCard(d), medsCard(d)));
    // BABY_VITALS_V1 — лист наблюдения ребёнка. Во всю ширину: четырнадцать
    // столбцов (семь дней × две смены) в карточку сетки не помещаются.
    root.appendChild(babyVitalsCard(d, {
      admissionId, state: st.baby, repaint: paint, reload, createPatient: opts.createPatient,
    }));
    root.appendChild(labsCard(d));
```

(d) Do not touch `vitalsCard` or `vitalsForm`.

- [ ] **Step 4: Pass `createPatient` and fix Escape in `ward-beds.js`**

Three edits in `public/js/admin/views/ward-beds.js`.

(a) Replace

```js
import { renderAdmissionHealth } from './admission-health.js?v=ahx1';   // ADMISSION_HEALTH_V1
```

with

```js
import { renderAdmissionHealth } from './admission-health.js?v=ahx2';   // ADMISSION_HEALTH_V1
```

(b) In `bedDetailModal`, replace

```js
    const onKey = (ev) => { if (ev.key === 'Escape') close(); };
```

with

```js
    const onKey = (ev) => {
        if (ev.key !== 'Escape') return;
        // BABY_VITALS_V1 — поверх карточки койки открывается форма нового
        // пациента (карточка ребёнка). Escape там не должен закрывать ещё и
        // карточку под ней: закрываемся, только когда мы — верхнее окно.
        const modals = document.querySelectorAll('.modal');
        if (modals.length && modals[modals.length - 1] !== overlay) return;
        close();
    };
```

(c) Replace

```js
    renderAdmissionHealth(healthEl, adm.id);
```

with

```js
    renderAdmissionHealth(healthEl, adm.id, { createPatient: quickCreatePatient });   // BABY_VITALS_V1
```

`quickCreatePatient` is a function declared at module level in the same file (around line 307); it calls its argument with `{ id, full_name, mrn }` for both a newly created and an already existing patient.

- [ ] **Step 5: Bump the version tags**

(a) In `public/js/admin.js` replace

```js
import { renderWardBeds }     from './admin/views/ward-beds.js?v=ahx1';
```

with

```js
import { renderWardBeds }     from './admin/views/ward-beds.js?v=ahx2';
```

(the trailing comment on that line stays as it is).

(b) In `public/admin.html` replace

```html
    <link rel="stylesheet" href="css/admin-views.css?v=ahx1">
```

with

```html
    <link rel="stylesheet" href="css/admin-views.css?v=ahx2">
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `node --test public/js/admin/__tests__/baby-vitals-wiring.test.mjs`
Expected: 6 tests, 6 pass.

- [ ] **Step 7: Check the edited modules parse**

Run: `node --check public/js/admin/views/admission-health.js`
Run: `node --check public/js/admin/views/ward-beds.js`
Expected: no output from either.

- [ ] **Step 8: Commit** (skip if git is not repaired)

```bash
git add public/js/admin/views/admission-health.js public/js/admin/views/ward-beds.js public/js/admin.js public/admin.html public/js/admin/__tests__/baby-vitals-wiring.test.mjs
git commit -m "feat(inpatient): show the baby vitals card on the bed card"
```

---

### Task 9: Whole suite, then the real app

**Files:** none changed, unless a check below finds a defect.

- [ ] **Step 1: Run the whole suite**

Run: `npm test`
Expected: `tests 2519`, `pass 2513`, `fail 6` (this plan adds 45 tests: 4 + 11 + 13 + 1 + 4 + 6 + 6). The 6 failures must be exactly the baseline ones listed in "Read this first" (`discount-field-typing` ×3, `telegram-attach`, `telegram-draft`, `telegram-funnel`). Any other failing test is a regression from this work: fix it before going on.

- [ ] **Step 2: Back up the database before the first start**

Starting the server applies migration 106 to `data/easymed.db`, which is the real clinic data. Make sure the server is **not running**, then copy the database together with its WAL files (the database runs in WAL mode; the `-wal` / `-shm` files exist only if the last shutdown left them, and the copy is incomplete without them):

PowerShell:

```powershell
Get-ChildItem data -Filter 'easymed.db*' | ForEach-Object { Copy-Item $_.FullName ("data\backup-before-106-" + $_.Name) }
```

Expected: `data\backup-before-106-easymed.db` exists (plus `…-easymed.db-wal` / `…-easymed.db-shm` if those were present). This follows the naming of the backups already in `data\`. Do not start the server before this copy is made.

- [ ] **Step 3: Start the app**

Run: `npm start`
Expected: the server reports it is listening on http://localhost:9000 and does not print a migration error.

- [ ] **Step 4: Check the card by hand**

Log in as an admin or a nurse, open «Стационар», and open the bed card of an admitted patient. Scroll to «Здоровье пациента».

1. Under the four cards there is a full-width card «Витальные показатели ребёнка» with «Ребёнок не привязан.» and the button «Привязать ребёнка».
2. The mother's card «Витальные показатели» looks and works exactly as before (record one reading to confirm, if the patient is a test patient).
3. Press «Привязать ребёнка». Type two letters of an existing patient's name: results appear after a short pause; the mother herself is not in the list. Press «Отмена», then open it again.
4. Press «Создать карточку ребёнка»: the standard new-patient form opens on top. Press Escape (or its ×): only that form closes; **the bed card stays open**. Open it again, create a baby (name, date of birth, gender) and save. The card switches to the sheet and the header shows the baby's name, gender and age in days.
5. The sheet shows rows Температура тела, АД, Пульс, ЧДД, SpO₂, Вес, Боль 0–10, Медсестра and seven days, each with «Днём» / «Ночью». Today's column is tinted. Day 1 is the admission date.
6. Press «Записать показатели»: the form opens for today and the current shift. Enter 36.6 / 140 / 44 / 98 / 3250 / 0 and save: the values appear in the cell and your initials in «Медсестра». Hover the cell: your name and the time.
7. Click the same cell: the form opens pre-filled. Change temperature to 37.9 and save: the cell is replaced and highlighted.
8. Click that cell, clear every field, save: the cell becomes empty («Запись удалена.»).
9. In the form, enter temperature 366: «Проверьте значение…» appears and nothing is saved.
10. Click a cell of a future day: nothing happens.
11. Press ›: days 8–14 appear. Press ‹: back. On days 1–7 the ‹ button is disabled.
12. Close the bed card and open it again: the readings are still there.
13. Switch the interface language to Oʻzbek, then English: the card's title, buttons, row labels («Tana harorati», «Kun» / «Tun», «1-kun») and messages are translated; the mother's card is unchanged from how it looked in that language before.
14. Press «Отвязать» and confirm: the card returns to «Ребёнок не привязан.». Link the same baby again through the search: the earlier readings reappear.
15. Open the browser console: no errors were logged during the steps above.

- [ ] **Step 5: Stop the server and report**

Stop the server. Report which of the 15 checks passed. If one failed, fix the cause, re-run the test file for the code you touched, and repeat the failed check. Leave the `data\backup-before-106-*` files in place; removing them is the user's decision.

- [ ] **Step 6: Commit any fixes** (skip if git is not repaired)

```bash
git add -A
git commit -m "fix(inpatient): baby vitals card — issues found in manual verification"
```

---

## Execution notes (2026-11-06)

Tasks 1–8 were carried out in one session. Where the code on disk differs from the code blocks above, the code on disk is right. The differences:

1. **Pair order of the family link (Task 3).** While this plan was being executed, another session added `MOTHER_LINK_V1` (the «Мать» block on a baby's own bed card) and changed the shared rule for `patient_relationships`: ids are now compared as numbers, in `relationshipRow` (`public/js/shared/mother-link.js`). `linkFamily` in `admission-baby.js` therefore calls `relationshipRow(babyId, motherId, 'parent')` instead of comparing ids as strings. The test «порядок пары» was rewritten for the numeric rule, and one test was added: a link made here is read by `parentLinksOf` as "the mother is the baby's parent". `admission-baby.test.js` has 14 tests, not 13.
2. **Form values (Task 7).** In `formEl`, the day and the shift are set through the `value` property after the element is created, not through `value` / `selected` attributes.
3. **A live test was added** — `public/js/admin/__tests__/baby-vitals-live.test.mjs` (11 tests). It renders the real «Здоровье пациента» block in a minimal DOM against the real server on an in-memory database and drives the card: link by search, link through "create", record, correct, typing mistake, delete, week paging, unlink, server refusal. It stands in for most of the hand checks in Task 9, Step 4, apart from the look of the card and the Escape behaviour of the bed card.
4. **`node --test server/db`** does not work on Node 24; the command in Task 1, Step 5 was corrected to a glob.
5. **Baseline moved.** The three `discount-field-typing` failures were fixed by the other session; the only remaining failures are the three old `telegram-*` ones.
6. **Change of direction (user decision, after Tasks 1–8).** Asked where the sheet belongs, given the parallel `MOTHER_LINK_V1` work, the user chose: only on the baby’s own bed card. Reworked accordingly:
   - Migration 106 was rewritten before it had been applied anywhere real: only the three `patient_vitals` columns and the cell index remain; `admissions.baby_patient_id` is gone.
   - `admission-baby.js` now exports `saveBabyVitals` and `loadBabySheet`; `setAdmissionBaby` and the family-link code were removed (so note 1 above no longer applies). `save_baby_vitals` writes to the admission’s own patient. The server does not check the age.
   - `admission_health` returns `baby_sheet` instead of `baby`, and its ordinary `vitals` list excludes sheet cells.
   - `baby-vitals.js` shows the card when the patient is under one year (`isBaby` from `shared/mother-link.js`) or already has sheet entries, and returns `null` otherwise. The link picker, unlink, and `createPatient` are gone.
   - `ward-beds.js` is back to its original call and Escape handler; only its `admission-health.js` version tag differs.
   - 15 translation keys and the `.ahx__pick*` / `.ahx__baby` styles were removed. All `baby-vitals-*` tests, `admission-baby.test.js`, `admission-health.test.js` and `106.test.js` were rewritten for the new model.
7. **Final state of the suite:** 2553 tests, 2550 pass, 3 fail — the three old `telegram-*` failures.
8. **Task 9, Steps 2–3 are done.** A verified backup was taken with SQLite’s backup API (`data/backup-before-106-20261106-122719.db`), the server that had been running since 10:26 was stopped and started again with `start-easymed.bat`, and migration 106 is applied to `data/easymed.db` (integrity check ok). Step 4 (looking at the card in a browser) is left to the user; the live test covers its behaviour but not its appearance.
9. **Placement (user request after seeing the card): "Baby weekly vitals should be on top".** The sheet is now the first block of the bed card, right after the action panel and above «Услуги» / «Товары». `renderAdmissionHealth` takes `opts.babySheetEl`; `ward-beds.js` creates that element and appends it first in `paintRight`. Without the element the sheet is the first card of the health block. Tags: `admission-health.js?v=ahx3`, `ward-beds.js?v=ahx3`. Browser files only — no server restart was needed.
