# Dollar payments, the OFB rate and «Касса за месяц» — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** let the Chilla cashier take US dollars at a per-payment rate (prefilled with Orient Finans Bank's buy rate), keep dollars apart in the till, and show сум and $ in the cashier report and in a new per-day report.

**Architecture:**
- Pure money rules live in one shared module, `public/js/shared/fx.js`, used by the server and the screens.
- The bank rate is read once an hour in the daytime by a small job, until today's rate is saved. The job is modelled on the Telegram daily-report job and stores one row per day in `fx_rates`.
- Dollar payments go through `record_payment_split`, which works out the сум value, the change or the deposit leftover itself.
- The till keeps one сум formula and one $ formula.
- Reports read the new columns. «Касса за месяц» is a table report built from `cashierReport` day by day, so the two can never disagree.

**Tech stack:** Node 24 ESM, better-sqlite3, Express RPC (`server/services/rpc/*`), vanilla JS views with `h()` from `public/js/admin/ui.js`, `node:test`.

**Spec:** `docs/specs/2026-12-23-dollar-payments-design.md`. Read it first.

**Ground rules for every task:**
- Work only in the worktree `c:\Users\user\Desktop\chilla uyi\easymed.uz (Chilla)\.claude\worktrees\usd` (branch `usd`).
- Never open, list or grep any `data/` folder.
- Never bind or connect to ports 9000, 8001, 2575, 47218 or 47219.
- Run one test file with `node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test <file>`. Before a commit, run the whole suite with `npm test` and expect `ℹ fail 0`.
- Commit with the repo's configured author (noreply), and end the message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- UI text is Russian and goes through `h()`, which translates via `tr()`. Add every new UI string to `public/js/admin/i18n-strings.js` in Task 17.

---

## File map

| File | New / changed | Responsibility |
|---|---|---|
| `server/db/migrations/114_usd_payments.sql` | new | payments $ columns, movement currency, `expected_usd`, `fx_rates`, `fx_settings` |
| `server/db/migrations/114.test.js` | new | migration test |
| `public/js/shared/fx.js` + `.test.js` | new | parse $ and rate, value, the dollar tender split, formatting |
| `server/services/fx/ofb.js` + `.test.js` | new | read and parse the OFB page, check a rate |
| `server/services/rpc/fx-rates.js` + `.test.js` | new | `rateFor`, save, fetch-and-store, the RPCs |
| `server/services/fx/rate-job.js` + `.test.js` | new | `shouldTry`, `runRateJobOnce`, `startRateJob` |
| `server/services/rpc/cashier-monthly.js` + `.test.js` | new | «Касса за месяц» |
| `public/js/admin/views/fx-settings.js` | new | Settings → «Курс доллара» window |
| `public/js/shared/payment-methods.js` | change | `usd: 'Доллары'` |
| `server/services/rpc/billing.js` | change | dollar tender, сум refunds of dollars |
| `server/services/rpc/deposits.js` | change | `bookDepositInvoice` helper, `receiveDollarDeposit`, сум refunds |
| `server/services/rpc/cashier.js` | change | `drawerFor` (сум + $), movement currency, `expected_usd` |
| `server/services/rpc/cashier-report.js` | change | «$» and «Курс» columns, $ KPIs |
| `public/js/admin/views/report-totals.js` | change | never total a «Курс» column |
| `server/services/telegram/daily-report.js` | change | «Доллары — … ($…)» |
| `server/services/rpc/index.js`, `server/index.js`, `server/db/schema-registry.js` | change | register RPCs, start the job, read new columns |
| `public/js/admin/views/cashier-desk.js` | change | pay window, tiles, X-report, movements, receipt line |
| `public/js/admin/views/reports-hub.js` | change | cashier report $ tiles/columns, the new report entry |
| `public/js/admin/views/settings-hub.js` | change | «Курс доллара» item |
| `public/js/admin/i18n-strings.js` | change | en/uz for new strings |
| `CLAUDE.md` | change | the network exception |

---

### Task 1: Migration 114

**Files:**
- Create: `server/db/migrations/114_usd_payments.sql`
- Test: `server/db/migrations/114.test.js`

- [ ] **Step 1: Write the failing test** `server/db/migrations/114.test.js`:

```js
// USD_PAY_V1 / FX_RATE_V1 — миграция 114: доллары в платежах, валюта движений
// кассы, курс по дням. Только добавления: старые строки обязаны остаться как были.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const col = (db, t, n) => db.prepare(`PRAGMA table_info(${t})`).all().find((c) => c.name === n);

function beforeMigration() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig114-'));
  try {
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && !x.startsWith('114'))) {
      fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
    }
    const db = openDb(':memory:');
    migrate(db, tmp);
    return db;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('114: новые колонки и таблицы на месте', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.ok(col(db, 'payments', 'usd_amount'));
  assert.ok(col(db, 'payments', 'fx_rate'));
  const ch = col(db, 'payments', 'change_uzs');
  assert.equal(ch.notnull, 1); assert.equal(ch.dflt_value, '0');
  const cur = col(db, 'cash_movements', 'currency');
  assert.equal(cur.notnull, 1); assert.equal(cur.dflt_value, "'UZS'");
  assert.ok(col(db, 'cash_shifts', 'expected_usd'));
  assert.deepEqual(db.prepare('SELECT auto_fetch, last_error FROM fx_settings WHERE id = 1').get(), { auto_fetch: 1, last_error: '' });
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-12-23', 12000, 'ofb')").run();
  assert.throws(() => db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-12-23', 12100, 'ofb')").run(), /UNIQUE|PRIMARY/);
  assert.throws(() => db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-12-24', 12100, 'guess')").run(), /CHECK/);
  db.close();
});

test('114: старые движения кассы становятся сумами, старые платежи без долларов', () => {
  const db = beforeMigration();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'k','x','К','cashier')").run();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article) VALUES (?, 'out', 5000, 'Инкассация')").run(sh);
  migrate(db, DIR);
  assert.equal(db.prepare('SELECT currency FROM cash_movements').get().currency, 'UZS');
  db.close();
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `node --experimental-vm-modules --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test server/db/migrations/114.test.js`
Expected: FAIL. `col(...)` is undefined, because `usd_amount` doesn't exist yet.

- [ ] **Step 3: Write the migration** `server/db/migrations/114_usd_payments.sql`:

```sql
-- USD_PAY_V1 / FX_RATE_V1 — оплата в долларах и курс доллара OFB.
--
-- payments.amount остаётся в СУМАХ: это сумма, зачтённая в счёт, поэтому все
-- отчёты, что складывают amount, продолжают сходиться. Доллары, курс и сдача
-- сумами лежат рядом и заполняются только у способа 'usd'.
ALTER TABLE payments ADD COLUMN usd_amount REAL;
ALTER TABLE payments ADD COLUMN fx_rate REAL;
ALTER TABLE payments ADD COLUMN change_uzs REAL NOT NULL DEFAULT 0;

-- Внести/изъять теперь бывает и в долларах. Для 'USD' amount — доллары.
ALTER TABLE cash_movements ADD COLUMN currency TEXT NOT NULL DEFAULT 'UZS';

-- Сколько долларов должно было лежать в ящике на закрытии смены.
ALTER TABLE cash_shifts ADD COLUMN expected_usd REAL;

-- Курс по дням. day — дата, которую называет страница банка, а не день чтения.
CREATE TABLE fx_rates (
  day      TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  buy      REAL NOT NULL,
  sell     REAL,
  source   TEXT NOT NULL CHECK (source IN ('ofb','manual')),
  saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  saved_by INTEGER REFERENCES users(id),
  PRIMARY KEY (day, currency)
);

CREATE TABLE fx_settings (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  auto_fetch  INTEGER NOT NULL DEFAULT 1,
  last_try_at TEXT,
  last_error  TEXT NOT NULL DEFAULT ''
);
INSERT INTO fx_settings (id) VALUES (1);
```

- [ ] **Step 4: Run the test and see it pass.** Same command as step 2. Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add server/db/migrations/114_usd_payments.sql server/db/migrations/114.test.js
git commit -m "Migration 114: dollar columns, movement currency, daily rates"
```

---

### Task 2: Shared dollar rules `public/js/shared/fx.js`

**Files:**
- Create: `public/js/shared/fx.js`
- Test: `public/js/shared/fx.test.js`

- [ ] **Step 1: Write the failing test** `public/js/shared/fx.test.js`:

```js
// USD_PAY_V1 — правила долларов: что принимаем, как считаем, как делим остаток.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRate, parseUsd, usdValue, splitDollarTender, formatUsd, formatRate } from './fx.js';

test('parseRate: пробелы, запятая, до двух знаков, границы', () => {
  assert.equal(parseRate('12 000'), 12000);
  assert.equal(parseRate('12065,5'), 12065.5);
  assert.equal(parseRate('12065.55'), 12065.55);
  assert.equal(parseRate(12000), 12000);
  assert.equal(parseRate('12065.555'), null);
  assert.equal(parseRate('999'), null);
  assert.equal(parseRate('100001'), null);
  assert.equal(parseRate(''), null);
  assert.equal(parseRate('abc'), null);
});

test('parseUsd: только целые доллары от 1 до 100 000', () => {
  assert.equal(parseUsd('100'), 100);
  assert.equal(parseUsd('1 500'), 1500);
  assert.equal(parseUsd(100), 100);
  assert.equal(parseUsd('0'), null);
  assert.equal(parseUsd('10.5'), null);
  assert.equal(parseUsd(10.5), null);
  assert.equal(parseUsd('100001'), null);
});

test('usdValue: целые сумы', () => {
  assert.equal(usdValue(100, 12000), 1200000);
  assert.equal(usdValue(3, 12065.55), 36197);
});

test('splitDollarTender: без остатка — все доллары в счёт', () => {
  assert.deepEqual(splitDollarTender({ usd: 100, rate: 12000, due: 1500000 }),
    { value: 1200000, credited: 1200000, excess: 0, usdToBill: 100, usdToDeposit: 0 });
});

test('splitDollarTender: лишнее — сдача или депозит, доллары делятся без потерь', () => {
  const r = splitDollarTender({ usd: 100, rate: 12000, due: 1100000 });
  assert.equal(r.credited, 1100000);
  assert.equal(r.excess, 100000);
  assert.equal(r.usdToBill, 91.67);
  assert.equal(r.usdToDeposit, 8.33);
  assert.equal(Math.round((r.usdToBill + r.usdToDeposit) * 100) / 100, 100);
});

test('splitDollarTender: счёт уже закрыт — всё лишнее', () => {
  const r = splitDollarTender({ usd: 10, rate: 12000, due: 0 });
  assert.equal(r.credited, 0); assert.equal(r.excess, 120000);
  assert.equal(r.usdToBill, 0); assert.equal(r.usdToDeposit, 10);
});

test('formatUsd и formatRate', () => {
  assert.equal(formatUsd(1925), '$1 925');
  assert.equal(formatUsd(91.67), '$91.67');
  assert.equal(formatUsd(-8.3), '−$8.30');
  assert.equal(formatRate(12000), '12 000');
  assert.equal(formatRate(12065.5), '12 065,50');
});
```

- [ ] **Step 2: Run it and see it fail.** `node ... --test public/js/shared/fx.test.js`. Expected: FAIL with "Cannot find module './fx.js'".

- [ ] **Step 3: Write `public/js/shared/fx.js`:**

```js
// USD_PAY_V1 / FX_RATE_V1 — доллары: чистые правила без сети и без DOM.
//
// Ими пользуются и сервер (billing.js — он один решает, сколько зачесть в счёт),
// и окно оплаты (показать кассиру то же самое ДО нажатия). Две копии арифметики
// однажды разошлись бы на копейку — и касса с сервером спорили бы о сдаче.

export const RATE_MIN = 1000;
export const RATE_MAX = 100000;
export const USD_MAX = 100000;

const round2 = (n) => Math.round(n * 100) / 100;
const squeeze = (v) => String(v ?? '').replace(/[\s\u00a0]/g, '');

/** Курс: '12 000', '12065,5', 12000 → число; до 2 знаков, RATE_MIN..RATE_MAX; иначе null. */
export function parseRate(v) {
  if (typeof v === 'number') {
    return Number.isFinite(v) && v >= RATE_MIN && v <= RATE_MAX && round2(v) === v ? v : null;
  }
  const s = squeeze(v).replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n >= RATE_MIN && n <= RATE_MAX ? n : null;
}

/** Доллары наличными — купюры: целое от 1 до USD_MAX, иначе null. */
export function parseUsd(v) {
  let n;
  if (typeof v === 'number') n = v;
  else { const s = squeeze(v); n = /^\d+$/.test(s) ? Number(s) : NaN; }
  return Number.isInteger(n) && n >= 1 && n <= USD_MAX ? n : null;
}

/** Сколько сумов стоят доллары по курсу — целыми сумами. */
export function usdValue(usd, rate) {
  return Math.round(usd * rate);
}

/**
 * Одна долларовая строка против того, что осталось оплатить (due, сумы, уже за
 * вычетом других способов). Лишнее (excess) уходит сдачей или на депозит; доллары
 * делятся между счётом и депозитом так, что в сумме дают ровно принятые.
 */
export function splitDollarTender({ usd, rate, due }) {
  const value = usdValue(usd, rate);
  const credited = Math.min(value, Math.max(0, round2(Number(due) || 0)));
  const excess = round2(value - credited);
  const usdToBill = excess > 0 ? Math.min(usd, round2(credited / rate)) : usd;
  const usdToDeposit = round2(usd - usdToBill);
  return { value, credited, excess, usdToBill, usdToDeposit };
}

const groups = (whole) => String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/** $1 925 · $91.67 · −$8.30 */
export function formatUsd(n) {
  const v = round2(Number(n) || 0);
  const a = Math.abs(v);
  const whole = Math.floor(a);
  const cents = Math.round((a - whole) * 100);
  return (v < 0 ? '−' : '') + '$' + groups(whole) + (cents ? '.' + String(cents).padStart(2, '0') : '');
}

/** 12 000 · 12 065,50 */
export function formatRate(n) {
  const v = round2(Number(n) || 0);
  const whole = Math.floor(v);
  const cents = Math.round((v - whole) * 100);
  return groups(whole) + (cents ? ',' + String(cents).padStart(2, '0') : '');
}
```

- [ ] **Step 4: Run the test and see it pass.** Expected: PASS (7 tests). If `formatUsd(-8.3)` fails, make sure `cents` comes from the absolute value, then fix the code (not the test).

- [ ] **Step 5: Commit**

```bash
git add public/js/shared/fx.js public/js/shared/fx.test.js
git commit -m "fx.js: dollar amounts, rates and the change/deposit split"
```

---

### Task 3: Reading the OFB page `server/services/fx/ofb.js`

**Files:**
- Create: `server/services/fx/ofb.js`
- Test: `server/services/fx/ofb.test.js`

- [ ] **Step 1: Write the failing test** `server/services/fx/ofb.test.js`. The HTML below is a hand-made cut of the page's structure (one heading, two currency rows). Tests never touch the network.

```js
// FX_RATE_V1 — страница курсов Orient Finans Bank: дата, строка USD, покупка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOfbPage, checkRate, fetchOfbPage, OFB_URL } from './ofb.js';

const row = (cur, buy, sell) => `<tr> <td data-label="Currency"><img alt="${cur} flag" src="/images/flag-${cur.toLowerCase()}.png" /><p>$1 ${cur}</p></td>
  <td data-label="Buy" class="x"> <div class="flex"> <p class="text-base-100">${buy}</p> </div> </td>
  <td data-label="Sell" class="x"> <div class="flex"> <p class="text-base-100">${sell}</p> </div> </td> </tr>`;
const page = (date, rows) => `<html><body><h3 class="text-h5"> Exchange rate <span class="text-primary-100">${date}</span> </h3>
  <table><tbody>${rows}</tbody></table><footer>Updated: 23.12.2026 20:34</footer></body></html>`;

test('parseOfbPage: дата со страницы и курс USD', () => {
  const html = page('23.12.2026', row('EUR', 12400, 13500) + row('USD', 12000, 12110));
  assert.deepEqual(parseOfbPage(html), { day: '2026-12-23', buy: 12000, sell: 12110 });
});

test('parseOfbPage: пробелы в числах', () => {
  assert.deepEqual(parseOfbPage(page('05.01.2027', row('USD', '12 065,50', '12 170'))),
    { day: '2027-01-05', buy: 12065.5, sell: 12170 });
});

test('parseOfbPage: нет даты, нет USD, мусор — причина, а не число', () => {
  assert.match(parseOfbPage(page('', row('USD', 12000, 12110))).error, /дат/);
  assert.match(parseOfbPage(page('23.12.2026', row('EUR', 12400, 13500))).error, /USD/);
  assert.match(parseOfbPage(page('23.12.2026', row('USD', 'нет', 12110))).error, /покупк/);
  assert.match(parseOfbPage('').error, /дат/);
});

test('checkRate: границы, дата, скачок', () => {
  const ok = { day: '2026-12-23', buy: 12000, sell: 12110 };
  assert.equal(checkRate(ok, { today: '2026-12-23', previousBuy: 11980 }), null);
  assert.equal(checkRate({ ...ok, sell: null }, { today: '2026-12-23', previousBuy: null }), null);
  assert.match(checkRate({ ...ok, buy: 500 }, { today: '2026-12-23' }), /1 000/);
  assert.match(checkRate({ ...ok, sell: 11000 }, { today: '2026-12-23' }), /продаж/);
  assert.match(checkRate({ ...ok, day: '2026-12-24' }, { today: '2026-12-23' }), /будущ/);
  assert.match(checkRate({ ...ok, day: '2026-12-01' }, { today: '2026-12-23' }), /старая/);
  assert.match(checkRate(ok, { today: '2026-12-23', previousBuy: 10000 }), /15/);
});

test('fetchOfbPage: только GET страницы банка, без данных клиники', async () => {
  let seen;
  const html = await fetchOfbPage({ fetchImpl: async (url, opts) => { seen = { url, opts }; return new Response('<p>ok</p>'); } });
  assert.equal(html, '<p>ok</p>');
  assert.equal(seen.url, OFB_URL);
  assert.equal(seen.opts.method, 'GET');
  assert.equal(seen.opts.body, undefined);
  assert.deepEqual(Object.keys(seen.opts.headers).sort(), ['Accept', 'User-Agent']);
});

test('fetchOfbPage: ошибка сайта, тишина, слишком большая страница', async () => {
  await assert.rejects(fetchOfbPage({ fetchImpl: async () => new Response('x', { status: 500 }) }), /500/);
  await assert.rejects(fetchOfbPage({ fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } }), /не ответил/);
  await assert.rejects(fetchOfbPage({ maxBytes: 10, fetchImpl: async () => new Response('x'.repeat(50)) }), /больше/);
});
```

- [ ] **Step 2: Run it and see it fail.** `node ... --test server/services/fx/ofb.test.js`. Expected: FAIL, module not found.

- [ ] **Step 3: Write `server/services/fx/ofb.js`:**

```js
// FX_RATE_V1 — курс доллара Orient Finans Bank (ofb.uz).
//
// Сетевой вызов, согласованный с владельцем 2026-12-23: ОДИН GET публичной
// страницы курсов. Ничего о клинике не уходит — ни данных, ни куки, ни адреса
// клиники: только «дайте страницу». Владелец сверяет кассу с курсом покупки OFB
// (его таблица «Курс OFB»), поэтому берём именно покупку.

export const OFB_URL = 'https://ofb.uz/en/foreign-exchange-operations';
export const MAX_PAGE_BYTES = 3 * 1024 * 1024;   // страница весит ~650 КБ
const TIMEOUT_MS = 15000;
const MAX_AGE_DAYS = 10;
const MAX_JUMP = 0.15;

const toNum = (s) => {
  const t = String(s).replace(/[\s\u00a0]/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
};

/** html → { day:'YYYY-MM-DD', buy, sell } или { error } — причина по-русски. */
export function parseOfbPage(html) {
  const text = String(html || '');
  const d = text.match(/Exchange rate\s*(?:<[^>]*>\s*)*(\d{2})\.(\d{2})\.(\d{4})/);
  if (!d) return { error: 'на странице банка нет даты курса («Exchange rate ДД.ММ.ГГГГ»)' };
  const day = `${d[3]}-${d[2]}-${d[1]}`;
  const rows = text.match(/<tr[\s>][\s\S]*?<\/tr>/g) || [];
  const usd = rows.find((r) => /alt="USD flag"/.test(r));
  if (!usd) return { error: 'на странице банка нет строки USD' };
  const cell = (label) => {
    const m = usd.match(new RegExp(`data-label="${label}"[\\s\\S]*?<p[^>]*>\\s*([^<]*?)\\s*</p>`));
    return m ? toNum(m[1]) : null;
  };
  const buy = cell('Buy');
  if (buy === null) return { error: 'в строке USD нет курса покупки' };
  return { day, buy, sell: cell('Sell') };
}

const dayMs = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10));

/** null — курс годится; иначе причина. previousBuy — последний известный курс ДО этого дня. */
export function checkRate({ day, buy, sell }, { today, previousBuy = null }) {
  if (!(buy >= 1000 && buy <= 100000)) return `курс покупки ${buy} вне 1 000–100 000`;
  if (sell != null && sell < buy) return `курс продажи ${sell} меньше покупки ${buy}`;
  if (day > today) return `дата курса ${day} в будущем`;
  if ((dayMs(today) - dayMs(day)) / 86400000 > MAX_AGE_DAYS) return `дата курса ${day} слишком старая`;
  if (previousBuy && Math.abs(buy - previousBuy) / previousBuy > MAX_JUMP) {
    return `курс ${buy} отличается от прежнего ${previousBuy} больше чем на 15 %`;
  }
  return null;
}

/** Страница целиком строкой. Ошибки — Error с короткой причиной по-русски. */
export async function fetchOfbPage({ fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, maxBytes = MAX_PAGE_BYTES } = {}) {
  let res;
  try {
    res = await fetchImpl(OFB_URL, {
      method: 'GET',
      headers: { 'User-Agent': 'EasyMed', Accept: 'text/html' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error('сайт банка не ответил' + (e && e.name === 'TimeoutError' ? ` за ${timeoutMs / 1000} с` : ''));
  }
  if (!res.ok) throw new Error('сайт банка ответил ' + res.status);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error(`страница банка больше ${Math.round(maxBytes / 1024)} КБ`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
```

- [ ] **Step 4: Run the test and see it pass.** Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add server/services/fx/ofb.js server/services/fx/ofb.test.js
git commit -m "Read the dollar buy rate from Orient Finans Bank's page"
```

---

### Task 4: Rates store and RPCs `server/services/rpc/fx-rates.js`

**Files:**
- Create: `server/services/rpc/fx-rates.js`
- Modify: `server/services/rpc/index.js` (imports near line 43, entries near `cashier_report`, line 203)
- Test: `server/services/rpc/fx-rates.test.js`

- [ ] **Step 1: Write the failing test** `server/services/rpc/fx-rates.test.js`:

```js
// FX_RATE_V1 — курс по дням: перенос на выходные, ручной курс главнее банка,
// ошибка банка видна в настройках.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { rateFor, fetchAndStore, fxRateFor, fxRateSet, fxRatesList, fxSettingsSave } from './fx-rates.js';
import { today } from '../domain/day.js';

const ADMIN = { id: 1, role: 'admin' };
const CASHIER = { id: 2, role: 'cashier' };
const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };
const put = (db, day, buy, source = 'ofb') => db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES (?, ?, ?)").run(day, buy, source);
const pageFor = (d, buy) => async () => `<h3>Exchange rate <span>${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}</span></h3>
  <table><tr><td><img alt="USD flag"></td><td data-label="Buy"><p>${buy}</p></td><td data-label="Sell"><p>${buy + 110}</p></td></tr></table>`;

test('rateFor: выходные берут последний известный день', () => {
  const db = fresh();
  put(db, '2026-12-18', 11980);
  put(db, '2026-12-21', 12000);
  assert.equal(rateFor(db, '2026-12-20').buy, 11980);
  assert.equal(rateFor(db, '2026-12-21').buy, 12000);
  assert.equal(rateFor(db, '2026-12-25').day, '2026-12-21');
  assert.equal(rateFor(db, '2026-12-01'), null);
});

test('fetchAndStore: сохраняет под датой страницы, ошибку пишет в настройки', async () => {
  const db = fresh();
  const t = today(db);
  const r = await fetchAndStore(db, { fetchPage: pageFor(t, 12000) });
  assert.equal(r.ok, true);
  assert.equal(rateFor(db, t).buy, 12000);
  assert.equal(db.prepare('SELECT last_error FROM fx_settings').get().last_error, '');
  const bad = await fetchAndStore(db, { fetchPage: async () => { throw new Error('сайт банка не ответил'); } });
  assert.equal(bad.ok, false);
  assert.match(db.prepare('SELECT last_error FROM fx_settings').get().last_error, /не ответил/);
  assert.ok(db.prepare('SELECT last_try_at FROM fx_settings').get().last_try_at);
});

test('fetchAndStore: ручной курс банк не перезаписывает', async () => {
  const db = fresh();
  const t = today(db);
  put(db, t, 12050, 'manual');
  await fetchAndStore(db, { fetchPage: pageFor(t, 12000) });
  assert.equal(rateFor(db, t).buy, 12050);
  assert.equal(rateFor(db, t).source, 'manual');
});

test('fetchAndStore: скачок больше 15 % не сохраняется', async () => {
  const db = fresh();
  const t = today(db);
  put(db, '2000-01-01', 12000);
  const r = await fetchAndStore(db, { fetchPage: pageFor(t, 20000) });
  assert.equal(r.ok, false);
  assert.match(r.error, /15/);
});

test('fx_rate_for: любой сотрудник, stale когда курс не сегодняшний', () => {
  const db = fresh();
  assert.deepEqual(fxRateFor(db, {}, CASHIER).rate, null);
  put(db, '2000-01-03', 12000);
  const r = fxRateFor(db, {}, CASHIER);
  assert.equal(r.rate.buy, 12000);
  assert.equal(r.stale, true);
  assert.throws(() => fxRateFor(db, {}, null), (e) => e.status === 401);
});

test('fx_rate_set: только админ, ручной курс, не в будущем', () => {
  const db = fresh();
  const t = today(db);
  assert.throws(() => fxRateSet(db, { day: t, buy: 12000 }, CASHIER), (e) => e.status === 403);
  fxRateSet(db, { day: t, buy: '12 010' }, ADMIN);
  assert.equal(rateFor(db, t).source, 'manual');
  assert.equal(rateFor(db, t).buy, 12010);
  assert.throws(() => fxRateSet(db, { day: '2999-01-01', buy: 12000 }, ADMIN), /будущ/);
  assert.throws(() => fxRateSet(db, { day: t, buy: 50 }, ADMIN), /Курс/);
});

test('fx_rates_list и fx_settings_save: только админ', () => {
  const db = fresh();
  put(db, '2000-01-03', 12000);
  assert.throws(() => fxRatesList(db, {}, CASHIER), (e) => e.status === 403);
  const l = fxRatesList(db, {}, ADMIN);
  assert.equal(l.settings.auto_fetch, 1);
  assert.equal(l.rows.length, 1);
  fxSettingsSave(db, { auto_fetch: false }, ADMIN);
  assert.equal(db.prepare('SELECT auto_fetch FROM fx_settings').get().auto_fetch, 0);
});
```

- [ ] **Step 2: Run it and see it fail.** Expected: FAIL, module not found.

- [ ] **Step 3: Write `server/services/rpc/fx-rates.js`:**

```js
// FX_RATE_V1 — курс доллара по дням: хранение, перенос на выходные, RPC.
//
// Курс дня D — строка с самой поздней датой не позже D: суббота и воскресенье
// берут пятничный, как в таблице владельца «Курс OFB». Ручной курс (source
// 'manual') главнее банковского: банк его никогда не перезаписывает.

import { hasAnyRole } from '../roles.js';
import { today } from '../domain/day.js';
import { fetchOfbPage, parseOfbPage, checkRate } from '../fx/ofb.js';
import { parseRate } from '../../../public/js/shared/fx.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function requireAdmin(user) {
  if (!user) throw new RpcError('Войдите в систему.', 401);
  if (!hasAnyRole(user, ['admin'])) throw new RpcError('Your role is not allowed to perform this action.', 403);
}

/** {day, buy, sell, source} последнего курса не позже day, или null. */
export function rateFor(db, day) {
  return db.prepare(`SELECT day, buy, sell, source FROM fx_rates
                      WHERE currency = 'USD' AND day <= ? ORDER BY day DESC LIMIT 1`).get(day) || null;
}

/** Банковский курс под датой страницы; ручной курс того же дня остаётся. */
export function saveOfbRate(db, { day, buy, sell }) {
  const ex = db.prepare("SELECT source FROM fx_rates WHERE day = ? AND currency = 'USD'").get(day);
  if (ex && ex.source === 'manual') return { saved: false };
  db.prepare(`INSERT INTO fx_rates (day, currency, buy, sell, source) VALUES (?, 'USD', ?, ?, 'ofb')
              ON CONFLICT(day, currency) DO UPDATE SET buy = excluded.buy, sell = excluded.sell,
                source = 'ofb', saved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), saved_by = NULL`)
    .run(day, buy, sell ?? null);
  return { saved: true };
}

/** Прочитать страницу банка и сохранить курс. Никогда не бросает: ошибка — в fx_settings.last_error. */
export async function fetchAndStore(db, deps = {}) {
  const todayStr = today(db);
  db.prepare("UPDATE fx_settings SET last_try_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = 1").run();
  try {
    const html = await (deps.fetchPage || fetchOfbPage)(deps);
    const r = parseOfbPage(html);
    if (r.error) throw new Error(r.error);
    const prev = db.prepare("SELECT buy FROM fx_rates WHERE currency = 'USD' AND day < ? ORDER BY day DESC LIMIT 1").get(r.day);
    const bad = checkRate(r, { today: todayStr, previousBuy: prev ? prev.buy : null });
    if (bad) throw new Error(bad);
    const s = saveOfbRate(db, r);
    db.prepare("UPDATE fx_settings SET last_error = '' WHERE id = 1").run();
    return { ok: true, day: r.day, buy: r.buy, sell: r.sell, saved: s.saved };
  } catch (e) {
    const why = String((e && e.message) || e).slice(0, 300);
    db.prepare('UPDATE fx_settings SET last_error = ? WHERE id = 1').run(why);
    return { ok: false, error: why };
  }
}

// ---- RPC --------------------------------------------------------------------

/** Курс на день (по умолчанию сегодня). Курс банка — не секрет: виден любому сотруднику. */
export function fxRateFor(db, args, user) {
  if (!user) throw new RpcError('Войдите в систему.', 401);
  const a = args || {};
  const day = typeof a.day === 'string' && YMD.test(a.day) ? a.day : today(db);
  const rate = rateFor(db, day);
  return { day, rate, stale: !!rate && rate.day < day };
}

export function fxRatesList(db, _args, user) {
  requireAdmin(user);
  const t = today(db);
  return {
    today: t,
    current: rateFor(db, t),
    settings: db.prepare('SELECT auto_fetch, last_try_at, last_error FROM fx_settings WHERE id = 1').get(),
    rows: db.prepare(`SELECT r.day, r.buy, r.sell, r.source, r.saved_at, u.full_name AS saved_by_name
                        FROM fx_rates r LEFT JOIN users u ON u.id = r.saved_by
                       WHERE r.currency = 'USD' ORDER BY r.day DESC LIMIT 31`).all(),
  };
}

export function fxRateSet(db, args, user) {
  requireAdmin(user);
  const a = args || {};
  const day = typeof a.day === 'string' ? a.day : '';
  if (!YMD.test(day)) throw new RpcError('Дата — в виде ГГГГ-ММ-ДД.', 400);
  if (day > today(db)) throw new RpcError('Курс на будущий день вписать нельзя.', 400);
  const buy = parseRate(a.buy);
  if (buy === null) throw new RpcError('Курс — число от 1 000 до 100 000, до двух знаков после запятой.', 400);
  db.prepare(`INSERT INTO fx_rates (day, currency, buy, sell, source, saved_by) VALUES (?, 'USD', ?, NULL, 'manual', ?)
              ON CONFLICT(day, currency) DO UPDATE SET buy = excluded.buy, sell = NULL, source = 'manual',
                saved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), saved_by = excluded.saved_by`)
    .run(day, buy, user.id);
  return { rate: rateFor(db, day) };
}

export async function fxFetchNow(db, _args, user, deps = {}) {
  requireAdmin(user);
  return fetchAndStore(db, deps);
}

export function fxSettingsSave(db, args, user) {
  requireAdmin(user);
  const on = !!(args && args.auto_fetch);
  db.prepare('UPDATE fx_settings SET auto_fetch = ? WHERE id = 1').run(on ? 1 : 0);
  return { settings: db.prepare('SELECT auto_fetch, last_try_at, last_error FROM fx_settings WHERE id = 1').get() };
}
```

- [ ] **Step 4: Register the RPCs.** In `server/services/rpc/index.js`, add after the `partner-bot.js` import (line 43):

```js
import { fxRateFor, fxRatesList, fxRateSet, fxFetchNow, fxSettingsSave } from './fx-rates.js';   // FX_RATE_V1
```

And right after the `cashier_report:` entry (line 203):

```js
  // FX_RATE_V1 — курс доллара OFB. fx_fetch_now асинхронный (ходит на ofb.uz),
  // routes/rpc.js ждёт промис так же, как telegram_test_connection.
  fx_rate_for:                    (db, args, user) => fxRateFor(db, args, user),
  fx_rates_list:                  (db, args, user) => fxRatesList(db, args, user),
  fx_rate_set:                    (db, args, user) => fxRateSet(db, args, user),
  fx_fetch_now:                   (db, args, user) => fxFetchNow(db, args, user),
  fx_settings_save:               (db, args, user) => fxSettingsSave(db, args, user),
```

- [ ] **Step 5: Run the test and see it pass.** Expected: PASS (7 tests). Also run `server/services/rpc/index.test.js`. If it pins a list of RPC names, add the five names there.

- [ ] **Step 6: Commit**

```bash
git add server/services/rpc/fx-rates.js server/services/rpc/fx-rates.test.js server/services/rpc/index.js server/services/rpc/index.test.js
git commit -m "Dollar rate by day: carry-forward, manual rate, RPCs"
```

---

### Task 5: The rate job

**Files:**
- Create: `server/services/fx/rate-job.js`
- Modify: `server/index.js` (import at the top next to `startDailyReportJob`; start right after `timers.push(startDailyReportJob(db));`)
- Test: `server/services/fx/rate-job.test.js`

- [ ] **Step 1: Write the failing test:**

```js
// FX_RATE_V1 — когда ходить на сайт банка: днём, раз в час, пока нет сегодняшнего курса.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldTry, runRateJobOnce } from './rate-job.js';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';

const NOW = Date.parse('2026-12-23T05:00:00Z');
const base = { autoFetch: true, nowHour: 10, hasToday: false, lastTryAt: null, nowMs: NOW };

test('shouldTry: да — днём, без сегодняшнего курса, давно не пробовали', () => {
  assert.equal(shouldTry(base), true);
  assert.equal(shouldTry({ ...base, lastTryAt: '2026-12-23T03:59:00Z' }), true);
});

test('shouldTry: нет — выключено, курс есть, ночь, час не прошёл', () => {
  assert.equal(shouldTry({ ...base, autoFetch: false }), false);
  assert.equal(shouldTry({ ...base, hasToday: true }), false);
  assert.equal(shouldTry({ ...base, nowHour: 7 }), false);
  assert.equal(shouldTry({ ...base, nowHour: 20 }), false);
  assert.equal(shouldTry({ ...base, lastTryAt: '2026-12-23T04:30:00Z' }), false);
});

test('runRateJobOnce: выключено — на сайт не ходит', async () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare('UPDATE fx_settings SET auto_fetch = 0').run();
  let called = false;
  const r = await runRateJobOnce(db, { fetchPage: async () => { called = true; return ''; }, nowHour: 10 });
  assert.equal(r.tried, false);
  assert.equal(called, false);
});
```

- [ ] **Step 2: Run it and see it fail.** Expected: FAIL, module not found.

- [ ] **Step 3: Write `server/services/fx/rate-job.js`:**

```js
// FX_RATE_V1 — фоновое чтение курса. Построено как telegram/daily-report-job.js:
// частая дешёвая проверка «пора ли» (чистая функция shouldTry), а отметки —
// в базе, поэтому перезапуск сервера ничего не дублирует.
//
// Днём (08:00–20:00) не чаще раза в час, пока за сегодня курса нет: максимум
// 12 запросов в день. В выходной банк показывает пятницу — сегодняшнего курса не
// будет, и задача так и будет пробовать раз в час; это дёшево и безвредно.

import { today } from '../domain/day.js';
import { fetchAndStore } from '../rpc/fx-rates.js';

const CHECK_MS = 30 * 60 * 1000;
const GAP_MS = 60 * 60 * 1000;

export function shouldTry({ autoFetch, nowHour, hasToday, lastTryAt, nowMs }) {
  if (!autoFetch || hasToday) return false;
  if (nowHour < 8 || nowHour >= 20) return false;
  const last = lastTryAt ? Date.parse(lastTryAt) : NaN;
  return !(Number.isFinite(last) && nowMs - last < GAP_MS);
}

function localHourNow(db) {
  const r = db.prepare("SELECT CAST(strftime('%H', 'now', 'localtime') AS INTEGER) h").get();
  return r ? r.h : new Date().getHours();
}

export async function runRateJobOnce(db, deps = {}) {
  const s = db.prepare('SELECT * FROM fx_settings WHERE id = 1').get();
  const todayStr = today(db);
  const ok = shouldTry({
    autoFetch: !!s && s.auto_fetch === 1,
    nowHour: deps.nowHour ?? localHourNow(db),
    hasToday: !!db.prepare("SELECT 1 FROM fx_rates WHERE currency = 'USD' AND day = ?").get(todayStr),
    lastTryAt: s && s.last_try_at,
    nowMs: deps.nowMs ?? Date.now(),
  });
  if (!ok) return { tried: false };
  return { tried: true, ...(await fetchAndStore(db, deps)) };
}

export function startRateJob(db) {
  const tick = () => {
    runRateJobOnce(db).then((r) => {
      if (r && r.tried) console.log('[fx-rate]', r.ok ? `курс ${r.buy} на ${r.day}` : `не получен: ${r.error}`);
    }).catch((e) => console.warn('[fx-rate]', (e && e.message) || e));
  };
  setTimeout(tick, 10 * 1000).unref?.();
  return setInterval(tick, CHECK_MS).unref?.();
}
```

- [ ] **Step 4: Start it from `server/index.js`.** Next to the `startDailyReportJob` import, add:

```js
import { startRateJob } from './services/fx/rate-job.js';   // FX_RATE_V1
```

After `timers.push(startDailyReportJob(db));`, add:

```js
  // FX_RATE_V1 — курс доллара OFB раз в час днём, пока нет сегодняшнего.
  // FX_FETCH=0 выключает (тестовые серверы, клиника без интернета);
  // владелец выключает и в «Настройки → Курс доллара».
  if (process.env.FX_FETCH !== '0') timers.push(startRateJob(db));
```

- [ ] **Step 5: Run the test and see it pass.** Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add server/services/fx/rate-job.js server/services/fx/rate-job.test.js server/index.js
git commit -m "Fetch the OFB rate hourly in the daytime until today's is saved"
```

---

### Task 6: Paying in dollars on the server (billing.js)

**Files:**
- Modify: `public/js/shared/payment-methods.js` (`METHOD_RU`, line 15)
- Modify: `server/services/rpc/billing.js` (imports; `PAYMENT_METHODS` line 27; `recordPayment` line 281; `recordPaymentSplit` lines 414–505)
- Test: `server/services/rpc/billing.usd.test.js`

**Depends on Task 7's `receiveDollarDeposit`.** Write Task 7 Step 3 (the deposits helper) first if you run Task 6's deposit test before Task 7. The order below has Task 6 call a function that Task 7 creates. Implement both before running the deposit test case. The other cases run without it.

- [ ] **Step 1: Write the failing test** `server/services/rpc/billing.usd.test.js`:

```js
// USD_PAY_V1 — оплата долларами: сервер сам считает сумы, сдачу и депозит.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPayment, recordPaymentSplit, refundPayment } from './billing.js';
import { depositBalance, refundDeposit } from './deposits.js';

const CASHIER = { id: 1, role: 'cashier', full_name: 'Кассир' };

function seed(total = 1100000) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
                          VALUES ('INV-26-00001', 10, ?, ?, 0, 'unpaid')`).run(total, total).lastInsertRowid;
  return { db, inv };
}
const pays = (db, inv) => db.prepare('SELECT amount, method, usd_amount, fx_rate, change_uzs FROM payments WHERE invoice_id = ? ORDER BY id').all(inv);

test('доллары со сдачей сумами: в счёт — остаток, сдача записана', () => {
  const { db, inv } = seed();
  const r = recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  assert.equal(r.invoice.status, 'paid');
  assert.equal(r.invoice.paid_amount, 1100000);
  assert.deepEqual(pays(db, inv), [{ amount: 1100000, method: 'usd', usd_amount: 100, fx_rate: 12000, change_uzs: 100000 }]);
});

test('доллары меньше счёта: частичная оплата, без сдачи', () => {
  const { db, inv } = seed(1500000);
  const r = recordPaymentSplit(db, { invoice_id: inv, tenders: [{ method: 'usd', usd: 100, rate: 12000 }] }, CASHIER);
  assert.equal(r.invoice.paid_amount, 1200000);
  assert.equal(pays(db, inv)[0].change_uzs, 0);
});

test('доллары + карта: лишнее только из долларов', () => {
  const { db, inv } = seed(1500000);
  recordPaymentSplit(db, { invoice_id: inv, tenders: [
    { method: 'card', amount: 500000 }, { method: 'usd', usd: 100, rate: 12000, leftover: 'change' }] }, CASHIER);
  const p = pays(db, inv);
  assert.equal(p[0].amount, 500000);
  assert.deepEqual(p[1], { amount: 1000000, method: 'usd', usd_amount: 100, fx_rate: 12000, change_uzs: 200000 });
});

test('лишнее на депозит: два платежа, доллары делятся ровно, баланс пополнен', () => {
  const { db, inv } = seed();
  recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  const bill = pays(db, inv);
  assert.deepEqual(bill, [{ amount: 1100000, method: 'usd', usd_amount: 91.67, fx_rate: 12000, change_uzs: 0 }]);
  const dep = db.prepare("SELECT * FROM patient_deposits WHERE patient_id = 10").get();
  assert.equal(dep.status, 'received'); assert.equal(dep.method, 'usd'); assert.equal(dep.amount, 100000);
  assert.match(dep.notes, /INV-26-00001/);
  const depPay = db.prepare('SELECT amount, method, usd_amount FROM payments WHERE invoice_id = ?').get(dep.invoice_id);
  assert.deepEqual(depPay, { amount: 100000, method: 'usd', usd_amount: 8.33 });
  assert.equal(depositBalance(db, { patient_id: 10 }, CASHIER).balance, 100000);
});

test('отказы: нет выбора при лишнем, плохие доллары и курс, две строки долларов', () => {
  const { db, inv } = seed();
  assert.throws(() => recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000 }, CASHIER), /Сдача сумами/);
  assert.throws(() => recordPayment(db, { invoice_id: inv, method: 'usd', usd: 10.5, rate: 12000 }, CASHIER), /доллар/);
  assert.throws(() => recordPayment(db, { invoice_id: inv, method: 'usd', usd: 10, rate: 50 }, CASHIER), /курс/);
  assert.throws(() => recordPaymentSplit(db, { invoice_id: inv, tenders: [
    { method: 'usd', usd: 10, rate: 12000 }, { method: 'usd', usd: 10, rate: 12000 }] }, CASHIER), /одной строки/);
  assert.equal(pays(db, inv).length, 0, 'ничего не записано');
});

test('сумма платежей = paid_amount при любом раскладе', () => {
  const { db, inv } = seed(1234567);
  recordPaymentSplit(db, { invoice_id: inv, tenders: [
    { method: 'cash', amount: 34567 }, { method: 'usd', usd: 100, rate: 12065.5, leftover: 'change' }] }, CASHIER);
  const sum = db.prepare('SELECT SUM(amount) s FROM payments WHERE invoice_id = ?').get(inv).s;
  assert.equal(sum, db.prepare('SELECT paid_amount FROM invoices WHERE id = ?').get(inv).paid_amount);
});

test('возврат долларового платежа — сумами из кассы', () => {
  const { db, inv } = seed();
  recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  const pid = db.prepare('SELECT id FROM payments WHERE invoice_id = ?').get(inv).id;
  refundPayment(db, { payment_id: pid, amount: 100000 }, CASHIER);
  const ref = db.prepare('SELECT amount, method, usd_amount FROM payments WHERE amount < 0').get();
  assert.deepEqual(ref, { amount: -100000, method: 'cash', usd_amount: null });
});

test('возврат депозита, принятого в долларах, — сумами', () => {
  const { db, inv } = seed();
  recordPayment(db, { invoice_id: inv, method: 'usd', usd: 100, rate: 12000, leftover: 'deposit' }, CASHIER);
  const dep = db.prepare('SELECT id FROM patient_deposits').get();
  refundDeposit(db, { deposit_id: dep.id }, CASHIER);
  assert.equal(db.prepare('SELECT method FROM payments WHERE amount < 0').get().method, 'cash');
});
```

- [ ] **Step 2: Run it and see it fail.** Expected: FAIL with `unknown method: usd`.

- [ ] **Step 3: Add the label.** In `public/js/shared/payment-methods.js`, add `usd` to `METHOD_RU`:

```js
export const METHOD_RU = {
    cash:      'Наличные',
    card:      'Карта',
    transfer:  'Перевод',
    acquiring: 'Эквайринг',
    wallet:    'Кошелёк',
    usd:       'Доллары',   // USD_PAY_V1 — приход денег, как наличные (в NON_CASH_INFLOW его нет)
};
```

- [ ] **Step 4: Change `billing.js`.**

At the imports, add:

```js
import { parseRate, parseUsd, usdValue, splitDollarTender } from '../../../public/js/shared/fx.js';   // USD_PAY_V1
import { receiveDollarDeposit } from './deposits.js';   // USD_PAY_V1
```

Line 27 becomes:

```js
const PAYMENT_METHODS = ['cash', 'card', 'transfer', 'acquiring', 'wallet', 'usd'];   // CASHIER_DESIGN_V2 — эквайринг; USD_PAY_V1 — доллары
```

In `recordPayment`, right after `requireRole(user, PAYMENT_ROLES);`:

```js
  // USD_PAY_V1 — у долларов своя арифметика (курс, сдача, депозит), и живёт она
  // в ОДНОМ месте — record_payment_split. Одиночная оплата долларами — та же
  // раздельная оплата из одной строки.
  if (args && args.method === 'usd') {
    return recordPaymentSplit(db, { invoice_id: args.invoice_id, tenders: [{
      method: 'usd', usd: args.usd, rate: args.rate, leftover: args.leftover, notes: args.notes }] }, user);
  }
```

In `recordPaymentSplit`, replace the `const tenders = raw.map(...)` block and `totalTendered` with:

```js
  const tenders = raw.map((t, i) => {
    const method = t && t.method !== undefined ? t.method : 'cash';
    if (!PAYMENT_METHODS.includes(method)) {
      throw new RpcError(`tender ${i + 1}: unknown method: ${method}`, 400);
    }
    const notes = typeof (t && t.notes) === 'string' ? t.notes.slice(0, 200) : '';
    // USD_PAY_V1 — у долларов сумма в сумах НЕ принимается от клиента: её
    // считает сервер из долларов и курса.
    if (method === 'usd') {
      const usd = parseUsd(t.usd);
      if (usd === null) throw new RpcError(`tender ${i + 1}: сумма в долларах — целое число от 1 до 100 000.`, 400);
      const rate = parseRate(t.rate);
      if (rate === null) throw new RpcError(`tender ${i + 1}: курс — число от 1 000 до 100 000.`, 400);
      const leftover = t.leftover === 'change' || t.leftover === 'deposit' ? t.leftover : null;
      return { method, usd, rate, leftover, amt: usdValue(usd, rate), notes };
    }
    const amount = t && t.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      throw new RpcError(`tender ${i + 1}: amount must be a positive number.`, 400);
    }
    return { amt: round2(amount), method, notes };
  });
  if (tenders.filter((t) => t.method === 'usd').length > 1) {
    throw new RpcError('Доллары — не больше одной строки в оплате.', 400);
  }
```

Inside the transaction, replace

```js
    if (totalTendered > balance) {
      throw new RpcError(`amount exceeds balance due (${balance})`, 400);
    }
```

with:

```js
    // USD_PAY_V1 — переплатить можно только долларами: лишнее уходит сдачей
    // сумами или на депозит. Остальные способы, как и раньше, — не больше остатка.
    const usdT = tenders.find((t) => t.method === 'usd') || null;
    const otherSum = round2(tenders.filter((t) => t !== usdT).reduce((s2, t) => s2 + t.amt, 0));
    if (otherSum > balance) {
      throw new RpcError(`amount exceeds balance due (${balance})`, 400);
    }
    let usdSplit = null;
    if (usdT) {
      usdSplit = splitDollarTender({ usd: usdT.usd, rate: usdT.rate, due: round2(balance - otherSum) });
      if (usdSplit.credited <= 0) {
        throw new RpcError('Счёт уже закрыт другими способами — доллары здесь не нужны.', 400);
      }
      if (usdSplit.excess > 0 && !usdT.leftover) {
        throw new RpcError('Доллары дают больше остатка: выберите «Сдача сумами» или «На депозит пациента».', 400);
      }
      if (usdSplit.excess > 0 && usdT.leftover === 'deposit' && !invoice.patient_id) {
        throw new RpcError('У счёта нет пациента — положить остаток на депозит нельзя.', 400);
      }
      usdT.amt = usdSplit.credited;
    }
    const credited = round2(otherSum + (usdT ? usdT.amt : 0));
```

Replace the payments insert loop with:

```js
    const shiftId = ensureOpenShift(db, user).id;
    const insertPay = db.prepare(`
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes, usd_amount, fx_rate, change_uzs)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const t of tenders) {
      if (t !== usdT) { insertPay.run(invoiceId, t.amt, t.method, user.id, shiftId, t.notes, null, null, 0); continue; }
      const toDeposit = usdSplit.excess > 0 && usdT.leftover === 'deposit';
      const change = usdSplit.excess > 0 && usdT.leftover === 'change' ? usdSplit.excess : 0;
      insertPay.run(invoiceId, t.amt, 'usd', user.id, shiftId, t.notes,
        toDeposit ? usdSplit.usdToBill : usdT.usd, usdT.rate, change);
    }
    if (usdT && usdSplit.excess > 0 && usdT.leftover === 'deposit') {
      receiveDollarDeposit(db, {
        patientId: invoice.patient_id, branchId: invoice.branch_id || null,
        amount: usdSplit.excess, usd: usdSplit.usdToDeposit, rate: usdT.rate,
        note: 'Остаток оплаты в $ по счёту ' + (invoice.invoice_number || ('#' + invoice.id)),
      }, user, shiftId);
    }
```

Change `const newPaid = round2(invoice.paid_amount + totalTendered);` to `const newPaid = round2(invoice.paid_amount + credited);`.

Remove the now-unused `const totalTendered = ...` line. Make sure nothing else in the function reads it.

The function's return becomes:

```js
    return {
      invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId),
      usd: usdT ? { ...usdSplit, leftover: usdSplit.excess > 0 ? usdT.leftover : null } : null,
    };
```

In `refundPayment`, change the insert's method argument from `p.method` to `refundMethodFor(p.method)`, and add this helper near `round2`:

```js
// USD_PAY_V1 — деньги, пришедшие долларами, возвращаются СУМАМИ из кассы:
// центов купюрами не отдать, а после сдачи сумами «вернуть доллары» неоднозначно.
// Строка возврата — наличные: она уменьшает сумовый ящик, доллары остаются.
function refundMethodFor(method) {
  return method === 'usd' ? 'cash' : method;
}
```

- [ ] **Step 5: Run Task 7 next, then run this test.** The deposit cases need `receiveDollarDeposit`. After Task 7 step 3, run `billing.usd.test.js`. Expected: PASS (8 tests). Then run every existing billing test (`billing.test.js`, `billing.split.test.js`, `billing.wallet-refund.test.js`, `wallet-pay.test.js`). They must pass unchanged.

- [ ] **Step 6: Commit** together with Task 7 (see Task 7 step 6).

---

### Task 7: Deposits: a shared booking helper, dollar deposits, сум refunds

**Files:**
- Modify: `server/services/rpc/deposits.js` (`acceptDeposit` lines 91–169, `refundDeposit` insert ~line 247)
- Test: `server/services/rpc/billing.usd.test.js` (Task 6), plus the existing `deposits*.test.js`

- [ ] **Step 1: The tests already exist.** They are Task 6's deposit cases. Run them now; they fail with `receiveDollarDeposit is not a function`, or as an import error.

- [ ] **Step 2: Extract the booking helper.** In `deposits.js`, add above `acceptDeposit`:

```js
// DEPOSIT_REVENUE_V1 / USD_PAY_V1 — принятый депозит — это выручка с документом:
// счёт DEP-…, позиция и платёж. Один помощник на оба пути (окно депозита и
// остаток долларовой оплаты), чтобы второй путь не завёл свою копию правил.
function bookDepositInvoice(db, dep, user, shiftId, { method, usd = null, rate = null }) {
  const amount = round2(dep.amount);
  const now = db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ','now') n").get().n;
  const invoiceId = db.prepare(`
    INSERT INTO invoices
      (invoice_number, visit_id, patient_id, branch_id, subtotal, discount_amount,
       total_amount, paid_amount, status, created_by, paid_at)
    VALUES (?, NULL, ?, ?, ?, 0, ?, ?, 'paid', ?, ?)`)
    .run(dep.deposit_number, dep.patient_id, dep.branch_id || null, amount, amount, amount, user.id, now)
    .lastInsertRowid;
  db.prepare(`
    INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total)
    VALUES (?, NULL, ?, 1, ?, ?)`)
    .run(invoiceId, 'Депозит (предоплата) ' + (dep.deposit_number || ''), amount, amount);
  db.prepare(`
    INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes, usd_amount, fx_rate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(invoiceId, amount, method, user.id, shiftId, 'Депозит ' + (dep.deposit_number || ''), usd, rate);
  db.prepare('UPDATE patient_deposits SET invoice_id = ? WHERE id = ?').run(invoiceId, dep.id);
  return invoiceId;
}

// USD_PAY_V1 — остаток долларовой оплаты сразу ложится на депозит пациента:
// принятый (received) депозит со своим номером и счётом, способ 'usd'.
// Вызывается ВНУТРИ транзакции оплаты (billing.js), поэтому своей не открывает.
export function receiveDollarDeposit(db, { patientId, branchId, amount, usd, rate, note }, user, shiftId) {
  const who = String(user.full_name || user.username || '');
  const depId = db.prepare(`
    INSERT INTO patient_deposits
      (deposit_number, patient_id, branch_id, amount, method, status, notes,
       created_by, created_by_name, received_by, received_by_name, received_at)
    VALUES (?, ?, ?, ?, 'usd', 'received', ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`)
    .run(nextDepositNumber(db), patientId, branchId || null, round2(amount), String(note || '').slice(0, 500),
         user.id, who, user.id, who).lastInsertRowid;
  const dep = db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(depId);
  bookDepositInvoice(db, dep, user, shiftId, { method: 'usd', usd, rate });
  return db.prepare('SELECT * FROM patient_deposits WHERE id = ?').get(depId);
}
```

- [ ] **Step 3: Use the helper in `acceptDeposit`.** Replace everything from `const amount = round2(dep.amount);` through `db.prepare('UPDATE patient_deposits SET invoice_id = ? WHERE id = ?').run(invoiceId, dep.id);` with:

```js
    const invoiceId = bookDepositInvoice(db, dep, user, shift.id, { method });
```

Keep the long `DEPOSIT_REVENUE_V1` comment above it. The `return { deposit, invoice }` stays as it is.

- [ ] **Step 4: Refund dollar deposits in сум.** In `refundDeposit`, the payments insert's method argument `(dep.method || 'cash')` becomes:

```js
(dep.method === 'usd' ? 'cash' : (dep.method || 'cash'))
```

Above it, add the comment: `// USD_PAY_V1 — депозит, принятый долларами, возвращается сумами (как и платёж).`

- [ ] **Step 5: Run the tests.**
  - `billing.usd.test.js`: PASS (8).
  - `deposits.test.js`, `deposits.refund.test.js`, `deposits.revenue.test.js`, `accommodation.prepaid.test.js`, `deposit-accept-modal.test.mjs`: all pass unchanged.

- [ ] **Step 6: Commit Tasks 6 and 7 together.**

```bash
git add public/js/shared/payment-methods.js server/services/rpc/billing.js server/services/rpc/deposits.js server/services/rpc/billing.usd.test.js
git commit -m "Pay in dollars: change in сум or the rest onto the deposit; refunds in сум"
```

---

### Task 8: The till in сум and in dollars (cashier.js)

**Files:**
- Modify: `server/services/rpc/cashier.js` (`autoCloseStaleShifts` ~51, `closeCashShift` ~126, `movementTotals` 179, `paymentTotals` 193, `cashShiftSummary` 207, `cashMove` 237, `shiftReport` 278)
- Test: `server/services/rpc/cashier.usd.test.js`

- [ ] **Step 1: Write the failing test:**

```js
// USD_PAY_V1 — ящик: сумы и доллары отдельно. Сдача сумами уменьшает сумы,
// доллары копятся отдельно, изъять больше долларов, чем лежит, нельзя.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { recordPayment } from './billing.js';
import { cashShiftSummary, cashMove, shiftReport, autoCloseStaleShifts } from './cashier.js';

const CASHIER = { id: 1, role: 'cashier', full_name: 'Кассир' };
function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','Кассир','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  const mk = (total) => db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
     VALUES (?, 10, ?, ?, 0, 'unpaid')`).run('INV-' + Math.random(), total, total).lastInsertRowid;
  return { db, mk };
}

test('сдача сумами уменьшает сумы, доллары — отдельно', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(500000), amount: 500000, method: 'cash' }, CASHIER);
  recordPayment(db, { invoice_id: mk(1100000), method: 'usd', usd: 100, rate: 12000, leftover: 'change' }, CASHIER);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.expected_drawer, 400000);   // 500 000 − 100 000 сдачи
  assert.equal(s.expected_usd, 100);
  assert.equal(s.totals.usd, 1100000);        // в итог оплат — зачтённые сумы
  assert.equal(s.totals.total, 1600000);
});

test('изъять доллары: не больше, чем лежит; сумовый ящик не трогает', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(1200000), method: 'usd', usd: 100, rate: 12000 }, CASHIER);
  assert.throws(() => cashMove(db, { kind: 'out', amount: 150, currency: 'USD', article: 'Инкассация' }, CASHIER), /\$100/);
  cashMove(db, { kind: 'out', amount: 60, currency: 'USD', article: 'Инкассация' }, CASHIER);
  const s = cashShiftSummary(db, {}, CASHIER);
  assert.equal(s.expected_usd, 40);
  assert.equal(s.expected_drawer, 0);
  assert.equal(s.usd_out, 60);
  assert.throws(() => cashMove(db, { kind: 'in', amount: 5, currency: 'EUR' }, CASHIER), /валют/);
});

test('X-отчёт видит доллары, закрытие смены пишет expected_usd', () => {
  const { db, mk } = seed();
  recordPayment(db, { invoice_id: mk(1200000), method: 'usd', usd: 100, rate: 12000 }, CASHIER);
  const r = shiftReport(db, {}, CASHIER);
  assert.equal(r.expected_usd, 100);
  assert.equal(r.payments[0].usd_amount, 100);
  db.prepare("UPDATE cash_shifts SET opened_at = '2000-01-01T08:00:00Z'").run();
  autoCloseStaleShifts(db);
  assert.equal(db.prepare('SELECT expected_usd FROM cash_shifts').get().expected_usd, 100);
});
```

- [ ] **Step 2: Run it and see it fail.** Expected: FAIL. `expected_usd` is undefined.

- [ ] **Step 3: Change `cashier.js`.** Replace `movementTotals` with:

```js
// USD_PAY_V1 — движения считаются по валюте: старые строки миграция 114 сделала
// сумовыми ('UZS'), долларовые (currency 'USD') хранят amount в долларах.
function movementTotals(db, shiftId) {
  const r = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN kind='in'  AND currency='UZS' THEN amount END), 0) AS cash_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='UZS' THEN amount END), 0) AS cash_out,
           COALESCE(SUM(CASE WHEN kind='in'  AND currency='USD' THEN amount END), 0) AS usd_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='USD' THEN amount END), 0) AS usd_out
      FROM cash_movements WHERE shift_id = ?
  `).get(shiftId);
  return { cash_in: round2(r.cash_in), cash_out: round2(r.cash_out), usd_in: round2(r.usd_in), usd_out: round2(r.usd_out) };
}

// USD_PAY_V1 — что ДОЛЖНО лежать в ящике, сумы и доллары отдельно. Одна формула
// на весь модуль: раньше «старт + наличные + внесения − изъятия» была переписана
// пять раз, а сдачу сумами с долларовой оплаты пришлось бы вычитать в каждом.
//   сумы    = старт + наличные платежи − сдача сумами + внесения − изъятия (UZS)
//   доллары = доллары принятых платежей + внесения − изъятия (USD)
// Возвраты долларовых платежей — строки 'cash' (billing.js), они уже в «наличных».
export function drawerFor(db, shift) {
  const p = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN method='cash' THEN amount END), 0)     AS cash,
           COALESCE(SUM(CASE WHEN method='usd'  THEN change_uzs END), 0) AS change_uzs,
           COALESCE(SUM(CASE WHEN method='usd'  THEN usd_amount END), 0) AS usd
      FROM payments WHERE shift_id = ?
  `).get(shift.id);
  const m = movementTotals(db, shift.id);
  return {
    uzs: round2(Number(shift.opening_float || 0) + p.cash - p.change_uzs + m.cash_in - m.cash_out),
    usd: round2(p.usd + m.usd_in - m.usd_out),
    change_uzs: round2(p.change_uzs),
    usd_received: round2(p.usd),
    moves: m,
  };
}
```

Then replace each of the five copies of the drawer formula:

- In `autoCloseStaleShifts`, replace the `cashSum`, `moves` and `expected` lines with `const d = drawerFor(db, shift); const expected = d.uzs;`. In the UPDATE, add `expected_usd = ?,` after `expected_amount = ?,`, and pass `d.usd` in the matching position of `.run(...)`.
- In `closeCashShift`, do the same: `const d = drawerFor(db, shift); const expected = d.uzs;`. Add `expected_usd = ?` to the UPDATE and pass `d.usd`.
- In `paymentTotals`, the `totals` object gets `usd: 0`:
  `const totals = { cash: 0, card: 0, transfer: 0, acquiring: 0, wallet: 0, usd: 0, total: 0, count: 0 };`
- In `cashShiftSummary`, replace the `moves`/`expectedDrawer` lines with `const d = drawerFor(db, shift);`. Return:

```js
  return {
    shift, totals,
    cash_in: d.moves.cash_in,
    cash_out: d.moves.cash_out,
    expected_drawer: d.uzs,
    // USD_PAY_V1 — доллары в ящике и откуда они
    expected_usd: d.usd, usd_received: d.usd_received, change_uzs: d.change_uzs,
    usd_in: d.moves.usd_in, usd_out: d.moves.usd_out,
    cashier_name: (db.prepare('SELECT full_name, username FROM users WHERE id = ?').get(shift.cashier_id) || {}).full_name || null,
    branch_name: branch ? branch.name : null,
  };
```

- In `cashMove`, read the currency after `note`:

```js
  // USD_PAY_V1 — валюта движения: сумы по умолчанию, 'USD' — доллары.
  const currency = args && args.currency !== undefined && args.currency !== null ? args.currency : 'UZS';
  if (currency !== 'UZS' && currency !== 'USD') throw new RpcError('Неизвестная валюта: ' + currency, 400);
```

  Replace the `if (kind === 'out') {...}` block with:

```js
    if (kind === 'out') {
      const d = drawerFor(db, shift);
      const have = currency === 'USD' ? d.usd : d.uzs;
      if (amount > have) {
        throw new RpcError(currency === 'USD'
          ? `В кассе только $${have} — изъять $${amount} нельзя.`
          : `В кассе только ${have} — изъять ${amount} нельзя.`, 400);
      }
    }
```

  The INSERT becomes `INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency) VALUES (?, ?, ?, ?, ?, ?, ?)`, with `currency` passed last.
- In `shiftReport`, the payments SELECT adds `p.usd_amount, p.fx_rate, p.change_uzs,` after `p.method,`. Replace the `moves`/expected lines with `const d = drawerFor(db, shift);`. Return:

```js
  return {
    shift, totals, payments, movements,
    cash_in: d.moves.cash_in,
    cash_out: d.moves.cash_out,
    expected_drawer: d.uzs,
    expected_usd: d.usd, usd_received: d.usd_received, change_uzs: d.change_uzs,   // USD_PAY_V1
    usd_in: d.moves.usd_in, usd_out: d.moves.usd_out,
    cashier_name: (db.prepare('SELECT full_name FROM users WHERE id = ?').get(shift.cashier_id) || {}).full_name || null,
  };
```

After the change, `grep -n "method='cash'" server/services/rpc/cashier.js` must show only the line inside `drawerFor`.

- [ ] **Step 4: Run the tests.**
  - `cashier.usd.test.js`: PASS (3).
  - All other `cashier*.test.js`: pass unchanged.

- [ ] **Step 5: Commit**

```bash
git add server/services/rpc/cashier.js server/services/rpc/cashier.usd.test.js
git commit -m "Till: one сум formula minus change, a separate dollar count, $ movements"
```

---

### Task 9: Cashier report: $ and Курс

**Files:**
- Modify: `server/services/rpc/cashier-report.js`
- Modify: `public/js/admin/views/report-totals.js` (`NOT_SUMMABLE`)
- Test: add to `server/services/rpc/cashier-report.test.js`; check `public/js/admin/views/report-totals.test.js` if present

- [ ] **Step 1: Write the failing tests.** Append to `cashier-report.test.js`:

```js
// USD_PAY_V1 — доллары в отчёте кассира.
test('доллары: колонки «$» и «Курс», плитки в т.ч. $', () => {
  const db = seed();
  const inv = invoiceWith(db, { amount: 1100000, method: 'usd' });
  db.prepare('UPDATE payments SET usd_amount = 100, fx_rate = 12000, change_uzs = 100000 WHERE invoice_id = ?').run(inv);
  invoiceWith(db, { amount: 50000, method: 'cash' });
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 50, 'Инкассация', 'USD')").run(sh);
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2000-01-01', 12000, 'ofb')").run();
  const r = cashierReport(db, RANGE, null);
  const c = r.income.columns;
  assert.deepEqual(c, ['Дата', 'Услуга', 'Врач', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Кассир']);
  const usdRow = r.income.rows.find((x) => x[4] === 'Доллары');
  assert.equal(usdRow[5], 1100000); assert.equal(usdRow[6], 100); assert.equal(usdRow[7], 12000);
  const cashRow = r.income.rows.find((x) => x[4] === 'Наличные');
  assert.equal(cashRow[6], ''); assert.equal(cashRow[7], '');
  assert.deepEqual(r.expense.columns, ['Дата', 'На что', 'Тип расхода', 'Сумма', '$', 'Курс', 'Провёл']);
  assert.deepEqual(r.expense.rows[0].slice(3, 6), [600000, 50, 12000]);
  assert.equal(r.kpi.income, 1150000);
  assert.equal(r.kpi.income_usd, 100);
  assert.equal(r.kpi.expense, 600000);
  assert.equal(r.kpi.expense_usd, 50);
  assert.equal(r.kpi.net, 550000);
});

test('долларовый расход без курса — 0 сумов и «нет курса»', () => {
  const db = seed();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, currency) VALUES (?, 'out', 50, 'Инкассация', 'USD')").run(sh);
  const r = cashierReport(db, RANGE, null);
  assert.deepEqual(r.expense.rows[0].slice(3, 6), [0, 50, 'нет курса']);
});
```

  Also look for any existing assertion on the old column lists (`['Дата', 'Услуга', ...]` without `'$'`) or on row indexes after «Сумма». Update them to the new shape: «$» and «Курс» go right after «Сумма» in the income, expense and flat lists.

- [ ] **Step 2: Run it and see it fail.** Expected: FAIL on the column list.

- [ ] **Step 3: Change `cashier-report.js`:**
  - Import `rateFor` from `./fx-rates.js` and `METHOD_RU as SHARED_METHOD_RU` is not needed. Instead, add `usd: 'Доллары'` to the local `METHOD_RU`.
  - The income SELECT adds `p.usd_amount, p.fx_rate,` after `p.method,`.
  - The expense SELECT adds `m.currency,` after `m.note,`.
  - After the two queries and BEFORE `const incomeTotal = ...` (the expense total must see the converted сум values):

```js
  // USD_PAY_V1 — долларовый расход оценивается по курсу OFB того дня; без
  // курса — 0 сумов и пометка, чтобы дыра была видна, а не спрятана.
  const rateMemo = new Map();
  const dayRate = (day) => {
    if (!rateMemo.has(day)) { const r = rateFor(db, day); rateMemo.set(day, r ? r.buy : null); }
    return rateMemo.get(day);
  };
  for (const r of expense) {
    if (r.currency === 'USD') {
      const rate = dayRate(r.day);
      r.usd = Number(r.amount) || 0;
      r.rate = rate;
      r.amount = rate ? Math.round(r.usd * rate) : 0;
    } else { r.usd = null; r.rate = null; }
  }
  const usdCell = (v) => (v == null ? '' : v);
  const round2 = (n) => Math.round(n * 100) / 100;
  const incomeUsd = round2(income.reduce((n, r) => n + (r.method === 'usd' ? Number(r.usd_amount) || 0 : 0), 0));
  const expenseUsd = round2(expense.reduce((n, r) => n + (r.usd || 0), 0));
```

  - `incomeColumns`: `['Дата', 'Услуга', 'Врач', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Кассир']`. Each income row: after `num(r.amount),` insert `r.method === 'usd' ? usdCell(r.usd_amount) : '', r.method === 'usd' ? usdCell(r.fx_rate) : '',`.
  - `expenseColumns`: `['Дата', 'На что', 'Тип расхода', 'Сумма', '$', 'Курс', 'Провёл']`. Each expense row: after `num(r.amount),` insert `usdCell(r.usd), r.currency === 'USD' ? (r.rate || 'нет курса') : '',`.
  - The flat `columns`: `['Тип', 'Дата', 'Назначение', 'Врач / тип', 'Пациент', 'Способ оплаты', 'Сумма', '$', 'Курс', 'Счёт', 'Провёл']`. Income flat rows get the same two cells after the amount. Expense flat rows get `-num(r.amount), r.usd == null ? '' : -r.usd, r.currency === 'USD' ? (r.rate || 'нет курса') : '',`.
  - `kpi`: `{ income: incomeTotal, expense: expenseTotal, net: incomeTotal - expenseTotal, income_usd: incomeUsd, expense_usd: expenseUsd }`.

- [ ] **Step 4: Never total a rate.** In `public/js/admin/views/report-totals.js`, add `'курс', edge('rate'),` to the `NOT_SUMMABLE` list. If `report-totals.test.js` exists, add `assert.equal(isSummableHeader('Курс'), false);`. Otherwise create it:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { isSummableHeader } from './report-totals.js';
test('курс не складывается, деньги складываются', () => {
  assert.equal(isSummableHeader('Курс'), false);
  assert.equal(isSummableHeader('Приход, сум'), true);
  assert.equal(isSummableHeader('$'), true);
});
```

- [ ] **Step 5: Run the tests.** `cashier-report.test.js` and `report-totals.test.js`: PASS. Also `report-access.test.js`.

- [ ] **Step 6: Commit**

```bash
git add server/services/rpc/cashier-report.js server/services/rpc/cashier-report.test.js public/js/admin/views/report-totals.js public/js/admin/views/report-totals.test.js
git commit -m "Cashier report: dollars and rate columns, $ totals"
```

---

### Task 10: «Касса за месяц» (server)

**Files:**
- Create: `server/services/rpc/cashier-monthly.js`
- Modify: `server/services/rpc/index.js` (import and `cashier_monthly: reportGuard(cashierMonthly)` next to `cashier_report`)
- Modify: `server/services/rpc/report-access.test.js` (add `cashier_monthly` to its list of report RPCs)
- Test: `server/services/rpc/cashier-monthly.test.js`

- [ ] **Step 1: Write the failing test:**

```js
// CASHIER_MONTHLY_V1 — касса по дням. Главное свойство: дни складываются ровно
// в «Отчёт кассира» за тот же период — это одни и те же запросы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { cashierMonthly } from './cashier-monthly.js';
import { cashierReport } from './cashier-report.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'k','x','К','cashier')").run();
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10,'Тестов Тест')").run();
  return db;
}
// Платёж в полдень по UTC: при UTC+5 это тот же местный день.
function pay(db, day, amount, method = 'cash', usd = null) {
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, total_amount, status) VALUES (?, 10, ?, 'paid')`)
    .run('INV-' + Math.random(), amount).lastInsertRowid;
  db.prepare(`INSERT INTO payments (invoice_id, amount, method, cashier_id, paid_at, usd_amount, fx_rate)
              VALUES (?, ?, ?, 1, ?, ?, ?)`).run(inv, amount, method, day + 'T07:00:00Z', usd, usd ? 12000 : null);
}

test('строка на каждый день, курс переносится на выходные', () => {
  const db = seed();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-11-27', 11990, 'ofb'), ('2026-11-30', 12010, 'manual')").run();
  pay(db, '2026-11-28', 1200000, 'usd', 100);
  const r = cashierMonthly(db, { from: '2026-11-28', to: '2026-11-30' }, null);
  assert.deepEqual(r.columns, ['Дата', 'Курс', 'Источник курса', 'Приход, сум', 'Приход: из них $',
    'Расход, сум', 'Расход: из них $', 'Итог, сум', 'Итог в $']);
  assert.equal(r.rows.length, 3);
  assert.deepEqual(r.rows[0], ['28.11.2026', 11990, 'OFB', 1200000, 100, 0, 0, 1200000, 100.08]);
  assert.equal(r.rows[1][1], 11990);
  assert.deepEqual(r.rows[2].slice(0, 3), ['30.11.2026', 12010, 'вручную']);
});

test('без курса — пусто в «Курс» и «Итог в $»', () => {
  const db = seed();
  pay(db, '2026-11-28', 50000);
  const r = cashierMonthly(db, { from: '2026-11-28', to: '2026-11-28' }, null);
  assert.deepEqual(r.rows[0], ['28.11.2026', '', '—', 50000, 0, 0, 0, 50000, '']);
});

test('дни складываются в «Отчёт кассира» за период', () => {
  const db = seed();
  db.prepare("INSERT INTO fx_rates (day, buy, source) VALUES ('2026-11-01', 12000, 'ofb')").run();
  pay(db, '2026-11-03', 300000); pay(db, '2026-11-03', 1200000, 'usd', 100); pay(db, '2026-11-15', 70000, 'card');
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  db.prepare("INSERT INTO cash_movements (shift_id, kind, amount, article, created_at) VALUES (?, 'out', 20000, 'Закупка', '2026-11-15T07:00:00Z')").run(sh);
  const m = cashierMonthly(db, { from: '2026-11-01', to: '2026-11-30' }, null);
  const k = cashierReport(db, { from: '2026-11-01', to: '2026-11-30' }, null).kpi;
  const col = (i) => m.rows.reduce((s, r) => s + (typeof r[i] === 'number' ? r[i] : 0), 0);
  assert.equal(col(3), k.income);
  assert.equal(col(4), k.income_usd);
  assert.equal(col(5), k.expense);
  assert.equal(col(7), k.net);
});

test('период ограничен: не больше 366 дней, конец не позже сегодня', () => {
  const db = seed();
  assert.throws(() => cashierMonthly(db, { from: '2020-01-01', to: '2026-01-01' }, null), /366/);
  assert.throws(() => cashierMonthly(db, { from: 'вчера', to: '2026-01-01' }, null), /ГГГГ/);
});
```

- [ ] **Step 2: Run it and see it fail.** Expected: FAIL, module not found.

- [ ] **Step 3: Write `server/services/rpc/cashier-monthly.js`:**

```js
// CASHIER_MONTHLY_V1 — «Касса за месяц»: по строке на день — курс OFB, приход и
// расход в сумах (из них в долларах), итог в сумах и в долларах по курсу дня.
//
// Каждый день считает САМ «Отчёт кассира» (cashierReport за этот один день):
// поэтому дни месяца складываются ровно в отчёт кассира за месяц и спорить
// двум отчётам не о чем. Месяц — это ~31 короткий запрос; для кассы клиники
// это доли секунды.

import { cashierReport } from './cashier-report.js';
import { rateFor } from './fx-rates.js';
import { today } from '../domain/day.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;
const round2 = (n) => Math.round(n * 100) / 100;

function nextDay(ymd) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10) + 1));
  return d.toISOString().slice(0, 10);
}
const ru = (ymd) => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}.${ymd.slice(0, 4)}`;
const SOURCE_RU = { ofb: 'OFB', manual: 'вручную' };

export function cashierMonthly(db, args, user) {
  const a = args || {};
  const from = String(a.from || '').slice(0, 10);
  let to = String(a.to || '').slice(0, 10);
  if (!YMD.test(from) || !YMD.test(to)) throw new RpcError('Период — даты в виде ГГГГ-ММ-ДД.', 400);
  const t = today(db);
  if (to > t) to = t;   // будущие дни — пустые строки, их не показываем
  const days = [];
  for (let d = from; d <= to; d = nextDay(d)) {
    days.push(d);
    if (days.length > MAX_DAYS) throw new RpcError('Период больше 366 дней — выберите короче.', 400);
  }
  const branch_ids = Array.isArray(a.branch_ids) ? a.branch_ids : [];

  const columns = ['Дата', 'Курс', 'Источник курса', 'Приход, сум', 'Приход: из них $',
    'Расход, сум', 'Расход: из них $', 'Итог, сум', 'Итог в $'];
  const rows = days.map((d) => {
    const k = cashierReport(db, { from: d, to: d, branch_ids }, user).kpi;
    const rate = rateFor(db, d);
    return [
      ru(d),
      rate ? rate.buy : '',
      rate ? (SOURCE_RU[rate.source] || rate.source) : '—',
      k.income, k.income_usd, k.expense, k.expense_usd, k.net,
      rate ? round2(k.net / rate.buy) : '',
    ];
  });
  return { columns, rows };
}
```

- [ ] **Step 4: Register.** In `rpc/index.js`, add the import `import { cashierMonthly } from './cashier-monthly.js';   // CASHIER_MONTHLY_V1`. After the `cashier_report:` line, add:

```js
  cashier_monthly:                reportGuard(cashierMonthly),   // CASHIER_MONTHLY_V1
```

In `report-access.test.js`, add `'cashier_monthly'` next to `'cashier_report'` in its list of report RPCs.

- [ ] **Step 5: Run the tests.** `cashier-monthly.test.js` PASS (4); `report-access.test.js` PASS; `index.test.js` PASS.

- [ ] **Step 6: Commit**

```bash
git add server/services/rpc/cashier-monthly.js server/services/rpc/cashier-monthly.test.js server/services/rpc/index.js server/services/rpc/report-access.test.js
git commit -m "Касса за месяц: one line per day with the OFB rate, in сум and in $"
```

---

### Task 11: Telegram daily report shows dollars

**Files:**
- Modify: `server/services/telegram/daily-report.js` (the `byMethod` query ~line 99, mapping ~135, the line printer ~191)
- Test: the existing `server/services/telegram/daily-report*.test.js`, plus one new case

- [ ] **Step 1: Write the failing test.** In the daily-report test file that tests `collectDailyReport` + `formatDailyReport`, add a case modelled on its existing seed. Insert one payment `method='usd', amount=1200000, usd_amount=100` today. Then assert:

```js
assert.match(formatDailyReport(collectDailyReport(db, today(db))), /Доллары — 1 200 000[^\n]*\(\$100\)/);
```

  Match the `money()` format the file already uses, and adjust the regex's number spacing to it.

- [ ] **Step 2: Run it and see it fail.**

- [ ] **Step 3: Change the code.**
  - The `byMethod` SELECT gets `, COALESCE(SUM(usd_amount),0) u` after the amount sum.
  - The mapping becomes `byMethod.map((r) => ({ method: r.method, total: round0(r.s), usd: Math.round((r.u || 0) * 100) / 100 }))`.
  - The printer line becomes:

```js
    L.push(`     ${METHOD_RU[m.method] || m.method} — ${money(m.total)}${m.usd ? ` (${formatUsd(m.usd)})` : ''}`);
```

  - Add `import { formatUsd } from '../../../public/js/shared/fx.js';   // USD_PAY_V1`.

- [ ] **Step 4: Run all `daily-report*.test.js`.** PASS.

- [ ] **Step 5: Commit** `git commit -m "Telegram daily report: dollars beside their сум value"`, after adding the two files.

---

### Task 12: Registry: the screens may read the new columns

**Files:**
- Modify: `server/db/schema-registry.js` (payments read columns line 203; cash_shifts line 212; cash_movements line 220)
- Test: `server/db/schema-registry.test.js`

- [ ] **Step 1: Write the failing test.** Add to `schema-registry.test.js`:

```js
test('USD_PAY_V1: долларовые колонки видны на чтение', () => {
  assert.ok(canRead('payments', 'cashier'));
  for (const c of ['usd_amount', 'fx_rate', 'change_uzs']) assert.ok(tableEntry('payments').read.columns.includes(c), c);
  assert.ok(tableEntry('cash_movements').read.columns.includes('currency'));
  assert.ok(tableEntry('cash_shifts').read.columns.includes('expected_usd'));
});
```

  Use the import names the test file already has for `tableEntry`/`canRead`. Add them to its import if missing.

- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Append the column names** to those three `read.columns` arrays. Write lists stay empty: money is still written only by RPCs.
- [ ] **Step 4: Run it and see it pass.** Also run `query-compiler.test.js`.
- [ ] **Step 5: Commit** `git commit -m "Registry: dollar columns readable"`.

---

### Task 13: The pay window: «Доллары»

**Files:**
- Modify: `public/js/admin/views/cashier-desk.js` (imports lines 1–30, `printFiscalCheck` line 58, `payModal` lines 1172–1660, test exports at the end)
- Modify: `public/js/shared/fx.js` (add `payPlan`)
- Test: `public/js/shared/fx.test.js` (`payPlan`), `public/js/admin/__tests__/pay-modal-usd.test.mjs`

- [ ] **Step 1: Write the failing pure-rule test.** Append to `public/js/shared/fx.test.js`:

```js
import { payPlan } from './fx.js';

test('payPlan: окно знает то же, что сервер', () => {
  const p = payPlan({ balance: 1100000, tenders: [{ method: 'usd', usd: 100, rate: 12000 }] });
  assert.deepEqual(p, { credited: 1100000, excess: 100000, needLeftover: true, overpaidOther: false,
    usd: { value: 1200000, credited: 1100000, excess: 100000, usdToBill: 91.67, usdToDeposit: 8.33 } });
  const q = payPlan({ balance: 1500000, tenders: [{ method: 'card', amount: 500000 }, { method: 'usd', usd: 100, rate: 12000 }] });
  assert.equal(q.excess, 200000);
  const n = payPlan({ balance: 100000, tenders: [{ method: 'cash', amount: 150000 }] });
  assert.equal(n.overpaidOther, true);
  const z = payPlan({ balance: 100000, tenders: [{ method: 'usd', usd: null, rate: 12000 }] });
  assert.equal(z.usd, null); assert.equal(z.credited, 0);
});
```

- [ ] **Step 2: Run it and see it fail.** Then add to `fx.js`:

```js
/**
 * Что получится из строк оплаты, — для окна кассы (сервер считает сам, тем же
 * splitDollarTender). tenders: [{method, amount}] и не больше одной
 * {method:'usd', usd, rate}. Доллары без суммы или курса не считаются.
 */
export function payPlan({ balance, tenders }) {
  const usdT = tenders.find((t) => t.method === 'usd') || null;
  const other = round2(tenders.filter((t) => t !== usdT).reduce((s, t) => s + (Number(t.amount) || 0), 0));
  const overpaidOther = other > round2(balance) + 0.001;
  const usd = usdT && usdT.usd && usdT.rate
    ? splitDollarTender({ usd: usdT.usd, rate: usdT.rate, due: round2(balance - other) }) : null;
  const credited = round2(Math.min(other, balance) + (usd ? usd.credited : 0));
  const excess = usd ? usd.excess : 0;
  return { credited, excess, needLeftover: excess > 0, overpaidOther, usd };
}
```

  Run it and see it pass.

- [ ] **Step 3: Write the failing view test** `public/js/admin/__tests__/pay-modal-usd.test.mjs`.
  - Copy the `FakeNode`/`FakeText`/`mkEl`/`document`/`window`/`fetch` stub block from `deposit-accept-modal.test.mjs` (lines 17–70) verbatim.
  - Add `value` and `selectionStart` support: `FakeNode` already accepts any property.
  - Make the `fetch` stub answer `fx_rate_for` with `{ data: { day: '2026-12-23', rate: { day: '2026-12-23', buy: 12000, source: 'ofb' }, stale: false } }`, and `record_payment_split` with `{ data: { invoice: { id: 7 } } }`. Every other call gets `{ data: { rows: [] } }`.
  - Then:

```js
const desk = await import('../views/cashier-desk.js');
const all = (n, out = []) => { out.push(n); for (const c of n.children || []) all(c, out); return out; };
const byText = (root, t) => all(root).find((n) => n.tagName === 'BUTTON' && all(n).some((x) => x._text === t));
const tick = () => new Promise((r) => setTimeout(r, 0));
const fire = (el, type) => { for (const fn of el._l[type] || []) fn({ currentTarget: el, target: el }); };

test('доллары: курс подставлен, лишнее требует выбора, на сервер уходят доллары и курс', async () => {
  const INV = { id: 7, invoice_number: 'INV-26-00007', patient_id: 10, patient_name: 'Тестов', total_amount: 1100000, paid_amount: 0 };
  desk.__test_payModal({}, INV, 1100000);
  await tick(); await tick();
  const root = document.body.children.at(-1);
  fire(byText(root, 'Доллары'), 'click');
  await tick();
  const usdInp = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-usd'] === '1');
  const rateInp = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-rate'] === '1');
  assert.equal(rateInp.value, '12 000');
  usdInp.value = '100'; fire(usdInp, 'input');
  assert.ok(all(root).some((n) => /Лишние/.test(n._text || '')));
  calls.length = 0;
  fire(byText(root, 'Принять оплату'), 'click'); await tick();
  assert.equal(calls.filter(([n]) => n === 'record_payment_split').length, 0, 'без выбора — не отправлять');
  fire(byText(root, 'Сдача сумами'), 'click');
  fire(byText(root, 'Принять оплату'), 'click'); await tick(); await tick();
  const sent = calls.find(([n]) => n === 'record_payment_split');
  assert.deepEqual(sent[1].tenders, [{ method: 'usd', usd: 100, rate: 12000, leftover: 'change', notes: '' }]);
});
```

- [ ] **Step 4: Run it and see it fail.** Expected: `__test_payModal is not a function`.

- [ ] **Step 5: Implement in `cashier-desk.js`.**

  1. Imports: add
     ```js
     import { parseRate, parseUsd, usdValue, payPlan, formatUsd, formatRate } from '../../shared/fx.js?v=fx1';   // USD_PAY_V1
     ```
  2. `printFiscalCheck(inv, paidAmt, method)` becomes `printFiscalCheck(inv, paidAmt, method, payNote = '')`. Inside `head`, set `payMethod: payNote || METHOD_RU[method] || method`. Keep `method:` as it is. Add `usd: 'Доллары'` to the local `METHOD_RU` (line 30).
  3. In `payModal`, after the wallet block, load the rate:
     ```js
     // USD_PAY_V1 — курс OFB на сегодня подставляется в строку «Доллары». Не
     // пришёл — кассир впишет курс сам; оплата долларами от этого не зависит.
     let fx = null;
     const fxReady = supabase.rpc('fx_rate_for', {})
         .then(({ data }) => { fx = data && data.rate ? data : null; })
         .catch(() => { fx = null; });
     ```
     and next to `walletReady.then(...)` add `fxReady.then(() => { try { render(); } catch (e) {} });`.
  4. A container for the leftover choice. Create it once, next to `statusEl`:
     ```js
     const leftoverEl = h('div', { style: { display: 'none', gap: '6px', marginTop: '8px' } });
     ```
     and append it right after `statusEl` inside the summary block (the `h('div', ..., statusEl)` that holds «Вносит пациент»).
  5. `methods` in `render()`: after the wallet push, add
     ```js
     // USD_PAY_V1 — доллары: одна строка на оплату (так считает и сервер).
     if (t.method === 'usd' || !tenders.some((x) => x.method === 'usd')) methods.push(['usd', 'Доллары']);
     ```
     In the button `onclick`, before `render()`, add:
     ```js
     if (v === 'usd') { t.usd = t.usd || null; t.rate = t.rate || (fx && fx.rate ? fx.rate.buy : null); t.leftover = null; t.amount = t.usd && t.rate ? usdValue(t.usd, t.rate) : 0; }
     ```
  6. For a `usd` row, replace the amount input with the dollar fields. Wrap the existing `amtInp` block (`const amtInp = ...` through `row.appendChild(h('div', { style: { display: 'flex', gap: '6px', marginTop: '7px' } }, amtInp, rmBtn));`) in `if (t.method !== 'usd') { ... } else { ...dollar fields... }`. The dollar branch:
     ```js
     const recalc = () => { t.amount = t.usd && t.rate ? usdValue(t.usd, t.rate) : 0; valueEl.textContent = t.amount ? '= ' + fmtPrice(t.amount) + ' сум' : ''; refreshHint(); };
     const usdInp = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', 'data-usd': '1',
         value: t.usd ? String(t.usd) : '', placeholder: 'Сумма, $',
         style: { flex: '1', padding: '9px 11px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '14px', textAlign: 'right' } });
     usdInp.addEventListener('input', () => { const d = String(usdInp.value).replace(/\D+/g, ''); usdInp.value = d; t.usd = parseUsd(d); recalc(); });
     const rateInp = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'data-rate': '1',
         value: t.rate ? formatRate(t.rate) : '', placeholder: 'Курс',
         style: { flex: '0 0 110px', padding: '9px 11px', border: '1px solid var(--ink-200)', borderRadius: '9px', fontFamily: 'inherit', fontSize: '14px', textAlign: 'right' } });
     rateInp.addEventListener('input', () => { t.rate = parseRate(rateInp.value); recalc(); });
     const valueEl = h('div', { class: 'num', style: { marginTop: '6px', fontSize: '12.5px', fontWeight: 700, color: 'var(--ink-800)' } });
     const rmBtnUsd = tenders.length > 1
         ? h('button', { type: 'button', title: 'Убрать', style: { flex: '0 0 34px', cursor: 'pointer', border: '1px solid var(--ink-200)', borderRadius: '9px', background: 'var(--white, #fff)', color: 'var(--crit-600, #dc2626)', fontWeight: 700 },
             onclick: () => { tenders.splice(i, 1); render(); } }, '×')
         : null;
     row.appendChild(h('div', { style: { display: 'flex', gap: '6px', marginTop: '7px', alignItems: 'center' } },
         h('span', { style: { fontWeight: 700, color: 'var(--ink-600)' } }, '$'), usdInp,
         h('span', { style: { fontSize: '12px', color: 'var(--ink-500)' } }, '×'), rateInp, rmBtnUsd));
     // Откуда курс — кассир видит дату ДО оплаты.
     const d = fx && fx.rate ? fx.rate.day.split('-').reverse().join('.') : '';
     row.appendChild(h('div', { style: { marginTop: '4px', fontSize: '11.5px', color: fx && !fx.stale ? 'var(--ink-500)' : 'var(--warn-700, #b45309)' } },
         !fx || !fx.rate ? 'Курс неизвестен — впишите курс'
         : fx.stale ? 'Курс от ' + d + ' — сегодняшнего ещё нет'
         : (fx.rate.source === 'manual' ? 'Курс на ' + d + ' (вручную)' : 'OFB на ' + d)));
     row.appendChild(valueEl);
     recalc();
     ```
     `recalc()` runs on build, before `refreshHint` has been defined in time order. Both are inside `payModal` and `refreshHint` is defined before `render`, so the order is fine.
  7. `refreshHint()`: at the top compute `const plan = payPlan({ balance, tenders });`. The status branch for `left < 0` becomes:
     ```js
     } else if (left < 0 && plan.usd && plan.excess > 0) {
         ico = 'Warning'; fg = 'var(--warn-700, #b45309)'; bg = 'var(--warn-50, #fffbeb)';
         text = 'Лишние — выберите ниже'; amount = fmtPrice(plan.excess) + ' сум';
     } else if (left < 0) {
     ```
     The original branch stays. At the end of `refreshHint`, paint the choice:
     ```js
     const usdT = tenders.find((x) => x.method === 'usd');
     clear(leftoverEl);
     if (usdT && plan.excess > 0) {
         leftoverEl.style.display = 'flex';
         leftoverEl.appendChild(h('span', { style: { flex: '1 1 100%', fontSize: '12px', fontWeight: 600 } }, 'Лишние ' + fmtPrice(plan.excess) + ' сум:'));
         for (const [v, l] of [['change', 'Сдача сумами'], ['deposit', 'На депозит пациента']]) {
             const b = h('button', { type: 'button', style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '9px 4px', borderRadius: '9px' },
                 onclick: () => { usdT.leftover = v; refreshHint(); } }, l);
             styleBtn(b, usdT.leftover === v);
             leftoverEl.appendChild(b);
         }
         leftoverEl.style.flexWrap = 'wrap';
     } else {
         leftoverEl.style.display = 'none';
         if (usdT) usdT.leftover = usdT.leftover && plan.excess > 0 ? usdT.leftover : null;
     }
     ```
  8. Sending. Add one helper above `modal('Оплата · ' ...)`:
     ```js
     // USD_PAY_V1 — строки оплаты → то, что уходит на сервер. Доллары идут
     // долларами и курсом: сумы за них сервер считает сам.
     const collectParts = () => {
         const parts = [];
         for (const t of tenders) {
             if (t.method === 'usd') {
                 if (!t.usd && !t.rate) continue;
                 if (!t.usd) return { error: 'Укажите сумму в долларах.' };
                 if (!t.rate) return { error: 'Укажите курс доллара.' };
                 parts.push({ method: 'usd', usd: t.usd, rate: t.rate, leftover: t.leftover || undefined, amount: t.amount, notes: '' });
                 continue;
             }
             const a = Number(t.amount) || 0;
             if (a <= 0) continue;
             let notes = '';
             if (t.method === 'acquiring') {
                 const pr = providers.find(x => String(x.id) === String(t.providerId));
                 if (!pr) return { error: 'Выберите провайдера эквайринга для строки «Эквайринг».' };
                 notes = 'Эквайринг: ' + pr.name;
             }
             parts.push({ method: t.method, amount: a, notes });
         }
         return { parts };
     };
     const wire = (parts) => parts.map((x) => x.method === 'usd'
         ? { method: 'usd', usd: x.usd, rate: x.rate, leftover: x.leftover, notes: '' }
         : { method: x.method, amount: x.amount, notes: x.notes });
     const usdNoteFor = (plan, part) => {
         if (!part || !plan.usd) return '';
         return 'Доллары: ' + formatUsd(part.usd) + ' × ' + formatRate(part.rate) + ' = ' + fmtPrice(plan.usd.value) + ' сум'
             + (plan.excess > 0 ? (part.leftover === 'deposit' ? ', на депозит ' : ', сдача ') + fmtPrice(plan.excess) + ' сум' : '');
     };
     ```
     In the submit handler, replace the loop that builds `parts` with:
     ```js
     const got = collectParts();
     if (got.error) { toast(got.error, 'fail'); return false; }
     const parts = got.parts;
     ```
     Keep the wallet check. Replace `const sum = ...; if (sum > balance ...)` with:
     ```js
     const plan = payPlan({ balance, tenders: parts });
     if (plan.overpaidOther) { toast('Сумма частей больше остатка (' + fmtPrice(balance) + ' сум).', 'fail'); return false; }
     const usdPart = parts.find((x) => x.method === 'usd');
     if (usdPart && plan.needLeftover && !usdPart.leftover) { toast('Выберите: сдача сумами или на депозит пациента.', 'fail'); return false; }
     if (!usdPart && plan.credited < parts.reduce((s2, x) => s2 + x.amount, 0) - 0.001) { toast('Сумма частей больше остатка (' + fmtPrice(balance) + ' сум).', 'fail'); return false; }
     const sum = plan.credited;
     ```
     The RPC call becomes:
     ```js
     const { error } = parts.length === 1 && !usdPart
         ? await supabase.rpc('record_payment', { invoice_id: inv.id, amount: parts[0].amount, method: parts[0].method, notes: parts[0].notes })
         : await supabase.rpc('record_payment_split', { invoice_id: inv.id, tenders: wire(parts) });
     ```
     The receipt becomes `printFiscalCheck(inv, sum, main.method, usdNoteFor(plan, usdPart));`. Here `main` is chosen by credited amount: give the usd part `amount: plan.usd.credited` before the sort.
  9. In the «Оставить как долг» handler, apply the same `collectParts()`/`wire()`. Replace its `sum` with `payPlan({ balance, tenders: parts }).credited`. If `usdPart` is present and the plan has an excess, `toast('Доллары покрывают счёт — нажмите «Принять оплату».', 'info'); return;`. The send uses the same `parts.length === 1 && !usdPart` rule.
  10. Test export at the end of the file:
      ```js
      export const __test_payModal = payModal;   // USD_PAY_V1
      ```
  11. Bump the cache tag of `cashier-desk.js` wherever it is imported, so browsers load the new file. Run `grep -rn "cashier-desk.js?v=" public/js` and raise the `?v=` value (for example `cdusd1`). If there is no tag, leave it.

- [ ] **Step 6: Run the tests.**
  - `pay-modal-usd.test.mjs`: PASS. If `h()` doesn't keep `data-usd` as an attribute, check how `h` sets unknown props and use whatever ends up in `attrs`.
  - `deposit-accept-modal`, `wallet-cap`, `payment-methods`, `fiscal-receipt`, `receipt-print` tests: pass unchanged.

- [ ] **Step 7: Commit**

```bash
git add public/js/shared/fx.js public/js/shared/fx.test.js public/js/admin/views/cashier-desk.js public/js/admin/__tests__/pay-modal-usd.test.mjs
git commit -m "Pay window: «Доллары» with the OFB rate, change or deposit choice, receipt line"
```

---

### Task 14: The till on screen: tiles, X-report, movements in $

**Files:**
- Modify: `public/js/admin/views/cashier-desk.js` (`kpiTiles` 406, `moveModal` 448, `xReportModal` 485, `printReportDoc` ~643)
- Test: `public/js/admin/__tests__/till-usd.test.mjs`

- [ ] **Step 1: Write the failing test.** Use the same DOM stub block as Task 13.

```js
const desk = await import('../views/cashier-desk.js');
test('плитка «Доллары в кассе» и окно «Изъять» с выбором валюты', async () => {
  const el = desk.__test_kpiTiles({ shift: { opening_float: 0 }, totals: { cash: 0, card: 0, acquiring: 0, total: 1100000, count: 1 },
    cash_in: 0, cash_out: 0, expected_drawer: 0, expected_usd: 100 });
  assert.ok(all(el).some((n) => n._text === '$100'));
  desk.__test_moveModal({}, 'out');
  const root = document.body.children.at(-1);
  fire(byText(root, '$'), 'click');
  const amt = all(root).find((n) => n.tagName === 'INPUT');
  amt.value = '60';
  calls.length = 0;
  fire(byText(root, 'Изъять'), 'click'); await tick();
  const sent = calls.find(([n]) => n === 'cash_move');
  assert.equal(sent[1].currency, 'USD');
  assert.equal(sent[1].amount, 60);
});
```

- [ ] **Step 2: Run it and see it fail.**

- [ ] **Step 3: Implement.**
  1. `kpiTiles`: the `tile` helper gets an optional unit: change its signature to `(icon, iconColor, tint, label, value, sub, unit = 'UZS')` and render `unit` (or nothing when `unit === ''`) instead of the fixed `'UZS'`. Append one tile:
     ```js
     tile('Coins', '#047857', 'var(--ok-50, #ecfdf5)', 'Доллары в кассе', formatUsd(summary.expected_usd || 0), null, ''),
     ```
  2. `moveModal`: add a сум | $ switch above «Сумма»:
     ```js
     let currency = 'UZS';
     const curBtns = [['UZS', 'сум'], ['USD', '$']].map(([v, l]) => {
         const b = h('button', { type: 'button', style: { flex: '1', cursor: 'pointer', fontFamily: 'inherit', fontWeight: '700', fontSize: '12.5px', padding: '8px 4px', borderRadius: '9px' },
             onclick: () => { currency = v; curBtns.forEach(([vv, bb]) => paintCur(bb, vv === currency)); } }, l);
         return [v, b];
     });
     const paintCur = (b, on) => { b.style.border = on ? '2px solid var(--primary-500)' : '1px solid var(--ink-200)'; b.style.background = on ? 'var(--primary-50, #f2faf8)' : 'var(--white, #fff)'; };
     curBtns.forEach(([v, b]) => paintCur(b, v === currency));
     ```
     Put `field('Валюта', h('div', { style: { display: 'flex', gap: '6px' } }, ...curBtns.map(([, b]) => b)))` first in the body. The RPC call sends `currency`. The modal title stays «Внести наличные»/«Изъять наличные». Toast: `currency === 'USD' ? (isIn ? 'Доллары внесены' : 'Доллары изъяты') : (...existing...)`. Dollars can't be fractional cash, so for `USD` refuse a non-integer `v` with `toast('Доллары — целым числом.', 'fail')`.
  3. `xReportModal`: after the `Эквайринг` line, add `line('Доллары (в сумах)', fmtPrice(r.totals.usd || 0))`. After «Остаток наличных», add:
     ```js
     line('Долларов получено', formatUsd(r.usd_received || 0)),
     line('Сдача сумами с долларов', fmtPrice(r.change_uzs || 0)),
     line('Долларов изъято / внесено', formatUsd(r.usd_out || 0) + ' / ' + formatUsd(r.usd_in || 0)),
     line('Долларов в кассе', formatUsd(r.expected_usd || 0), true),
     ```
  4. `printReportDoc(r, ...)`: add the same «Долларов в кассе» row next to where it prints «Остаток наличных». Follow the file's existing row markup there.
  5. Test exports: `export const __test_kpiTiles = kpiTiles; export const __test_moveModal = moveModal;`.
  6. Head-cashier view (`renderCashierHead`, ~1761): where it lists closed shifts' `expected_amount`, add a «$» cell with `s.expected_usd == null ? '—' : formatUsd(s.expected_usd)`. Also add `expected_usd` to the `/api/db` select there if it names columns.

- [ ] **Step 4: Run the tests.** `till-usd.test.mjs` PASS, and every `__tests__/*cashier*`/`*deposit*` test.

- [ ] **Step 5: Commit**

```bash
git add public/js/admin/views/cashier-desk.js public/js/admin/__tests__/till-usd.test.mjs
git commit -m "Till on screen: dollars in the till, X-report lines, $ in/out"
```

---

### Task 15: Reports screen: cashier tiles and the new report

**Files:**
- Modify: `public/js/admin/views/reports-hub.js` (`REPORT_DEFS` after the `cashier` entry, ~line 103; `ccrTile` ~1021; `ccrTable` numeric columns ~1045; `renderCashierReport` ~1150)
- Test: `public/js/admin/__tests__/reports-hub-cashier-usd.test.mjs`

- [ ] **Step 1: Write the failing test** (source-level, like `reports-hub-callcenter`):

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../views/reports-hub.js', import.meta.url), 'utf8');
const { REPORT_DEFS } = await import('../views/reports-hub.js').catch(() => ({ REPORT_DEFS: null }));

test('«Касса за месяц» — табличный отчёт со своим RPC', () => {
  const defs = REPORT_DEFS || [];
  const m = defs.find((d) => d.kind === 'cashier_monthly');
  assert.ok(m, 'нет отчёта cashier_monthly');
  assert.equal(m.rpc, 'cashier_monthly');
  assert.equal(m.mode, undefined, 'табличный: итоги и Excel даёт общая таблица');
  assert.equal(m.title, 'Касса за месяц');
});

test('отчёт кассира показывает доллары в плитках', () => {
  assert.match(src, /в т\.ч\. \$/);
  assert.match(src, /income_usd/);
  assert.match(src, /expense_usd/);
});
```

  If importing `reports-hub.js` in Node needs the DOM stub, copy the stub block from Task 13 above the import, as `reports-hub-callcenter.test.mjs` does.

- [ ] **Step 2: Run it and see it fail.**

- [ ] **Step 3: Implement.**
  1. After the `cashier` entry in `REPORT_DEFS`:
     ```js
     // CASHIER_MONTHLY_V1 — касса по дням: курс OFB, приход и расход в сумах (из них
     // в долларах), итог в сумах и в долларах по курсу дня. Табличный отчёт: строку
     // «Итого» и Excel даёт общая таблица; «Курс» в итог не складывается.
     {
         kind:  'cashier_monthly',
         icon:  'Calendar',
         title: 'Касса за месяц',
         desc:  'По дням: курс доллара OFB, приход и расход в сумах (из них в долларах), итог в сумах и в долларах по курсу дня.',
         rpc:   'cashier_monthly',
     },
     ```
  2. In `renderCashierReport`, next to the existing income/expense/net tiles built with `ccrTile`, add two tiles. The label is «Приход: в т.ч. $» with value `formatUsd(data.kpi.income_usd || 0)`, and «Расход: в т.ч. $» with `formatUsd(data.kpi.expense_usd || 0)`. Import `formatUsd` from `'../../shared/fx.js?v=fx1'`. If `ccrTile` appends «сум»/'UZS' after the value, give it an optional unit parameter and pass `''` for these two.
  3. In `ccrTable`, the numeric column index is hard-coded: 5 for income and 3 for expense. Make the «$» and «Курс» columns numeric and right-aligned too: income indexes 5, 6, 7 and expense indexes 3, 4, 5. Turn the single index into a set: `const NUM = new Set([...])`. Use it wherever the code checks `ci === numericCol`.

- [ ] **Step 4: Run the tests.** The new test PASSES. `reports-hub-callcenter.test.mjs` and the other reports tests pass.

- [ ] **Step 5: Commit**

```bash
git add public/js/admin/views/reports-hub.js public/js/admin/__tests__/reports-hub-cashier-usd.test.mjs
git commit -m "Reports: $ tiles in the cashier report, the new «Касса за месяц»"
```

---

### Task 16: Settings → «Курс доллара»

**Files:**
- Create: `public/js/admin/views/fx-settings.js`
- Modify: `public/js/admin/views/settings-hub.js` (group `payers`, items ~line 165)
- Test: `public/js/admin/__tests__/fx-settings.test.mjs`

- [ ] **Step 1: Write the failing test.** Use the DOM stub from Task 13.
  - The `fetch` stub answers `fx_rates_list` with `{ data: { today: '2026-12-23', current: { day: '2026-12-23', buy: 12000, source: 'ofb' }, settings: { auto_fetch: 1, last_try_at: null, last_error: '' }, rows: [{ day: '2026-12-23', buy: 12000, sell: 12110, source: 'ofb' }] } }`.
  - Every other call gets `{ data: {} }`.

```js
const { openFxSettings } = await import('../views/fx-settings.js');
test('окно курса: сегодняшний курс, ручной ввод уходит fx_rate_set', async () => {
  await openFxSettings();
  const root = document.body.children.at(-1);
  assert.ok(all(root).some((n) => /12 000/.test(n._text || '')));
  const day = all(root).find((n) => n.tagName === 'INPUT' && n.attrs.type === 'date');
  const buy = all(root).find((n) => n.tagName === 'INPUT' && n.attrs['data-buy'] === '1');
  day.value = '2026-12-22'; buy.value = '11 990';
  calls.length = 0;
  fire(byText(root, 'Сохранить курс'), 'click'); await tick();
  const sent = calls.find(([n]) => n === 'fx_rate_set');
  assert.deepEqual(sent[1], { day: '2026-12-22', buy: '11 990' });
});
test('пункт в Настройках', () => {
  const src = fs.readFileSync(new URL('../views/settings-hub.js', import.meta.url), 'utf8');
  assert.match(src, /Курс доллара[\s\S]{0,300}fx-settings\.js/);
});
```

- [ ] **Step 2: Run it and see it fail.**

- [ ] **Step 3: Write `public/js/admin/views/fx-settings.js`:**

```js
// FX_RATE_V1 — «Настройки → Курс доллара»: курс OFB на сегодня, последние 31 день,
// ручной курс и выключатель автоматического чтения сайта банка. Только админ
// (сервер проверяет сам: fx_rates_list / fx_rate_set / fx_fetch_now / fx_settings_save).
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, field } from '../ui.js';
import { formatRate } from '../../shared/fx.js?v=fx1';

const SOURCE = { ofb: 'OFB', manual: 'вручную' };
const ru = (ymd) => String(ymd || '').split('-').reverse().join('.');

export async function openFxSettings() {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    const body = h('div', { class: 'modal-body' });
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '520px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' },
            h('h2', null, Icon('Coins', { size: 16 }), ' ', 'Курс доллара'),
            h('button', { class: 'modal-close', onclick: close }, '×')),
        body,
        h('footer', { class: 'modal-foot' }, h('span', { class: 'grow' }), h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'))));
    document.body.appendChild(overlay);

    const paint = async () => {
        const { data, error } = await supabase.rpc('fx_rates_list', {});
        clear(body);
        if (error || !data) { body.appendChild(h('div', { class: 'muted' }, (error && error.message) || 'Не удалось загрузить курс.')); return; }
        const cur = data.current;
        body.appendChild(h('div', { style: { fontSize: '13px', marginBottom: '10px' } },
            cur ? h('span', null, 'Сегодня: ', h('strong', { class: 'num' }, formatRate(cur.buy) + ' сум за $1'),
                ' · ' + (SOURCE[cur.source] || cur.source) + (cur.day !== data.today ? ' · курс от ' + ru(cur.day) : ''))
                : h('span', { style: { color: 'var(--warn-700, #b45309)' } }, 'Курса ещё нет — впишите вручную или обновите.')));
        if (data.settings && data.settings.last_error) {
            body.appendChild(h('div', { style: { fontSize: '12px', color: 'var(--crit-700, #b91c1c)', marginBottom: '10px' } },
                'Последняя попытка: ' + data.settings.last_error));
        }
        const auto = h('input', { type: 'checkbox' });
        auto.checked = !!(data.settings && data.settings.auto_fetch);
        auto.addEventListener('change', async () => {
            const { error: e } = await supabase.rpc('fx_settings_save', { auto_fetch: auto.checked });
            if (e) toast(e.message || 'Не сохранилось.', 'fail'); else toast('Сохранено', 'ok');
        });
        body.appendChild(h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px', marginBottom: '10px' } },
            auto, 'Получать курс с ofb.uz автоматически'));
        body.appendChild(h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async (ev) => {
            ev.currentTarget.disabled = true;
            const { data: r, error: e } = await supabase.rpc('fx_fetch_now', {});
            if (e) toast(e.message || 'Не получилось.', 'fail');
            else if (r && r.ok) toast('Курс OFB: ' + formatRate(r.buy) + ' на ' + ru(r.day), 'ok');
            else toast('Курс не получен: ' + ((r && r.error) || ''), 'fail');
            await paint();
        } }, Icon('Refresh', { size: 14 }), ' Обновить сейчас'));

        const dayInp = h('input', { type: 'date', value: data.today });
        const buyInp = h('input', { type: 'text', inputmode: 'decimal', placeholder: '12 000', 'data-buy': '1' });
        body.appendChild(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', marginTop: '14px' } },
            field('Дата', dayInp), field('Курс покупки', buyInp),
            h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: async () => {
                const { error: e } = await supabase.rpc('fx_rate_set', { day: dayInp.value, buy: buyInp.value });
                if (e) { toast(e.message || 'Не сохранилось.', 'fail'); return; }
                toast('Курс сохранён', 'ok');
                await paint();
            } }, 'Сохранить курс')));

        body.appendChild(h('table', { style: { width: '100%', marginTop: '14px', fontSize: '12.5px', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, ...['Дата', 'Покупка', 'Продажа', 'Источник'].map((c) => h('th', { style: { textAlign: 'left', padding: '6px', borderBottom: '1px solid var(--ink-100)' } }, c)))),
            h('tbody', null, ...(data.rows || []).map((r) => h('tr', null,
                h('td', { style: { padding: '6px' } }, ru(r.day)),
                h('td', { class: 'num', style: { padding: '6px' } }, formatRate(r.buy)),
                h('td', { class: 'num', style: { padding: '6px' } }, r.sell ? formatRate(r.sell) : '—'),
                h('td', { style: { padding: '6px' } }, (SOURCE[r.source] || r.source) + (r.saved_by_name ? ' · ' + r.saved_by_name : '')))))));
    };
    await paint();
}
```

- [ ] **Step 4: Add the Settings item.** In `settings-hub.js`, add to the `payers` group's `items`, after «Провайдеры онлайн-платежей»:

```js
            // FX_RATE_V1 — курс доллара OFB для оплаты в долларах и отчётов кассы.
            { label: 'Курс доллара', desc: 'Курс OFB для оплаты в долларах и отчётов кассы', icon: 'Coins', live: true,
              action: () => import('./fx-settings.js?v=fx1').then((m) => m.openFxSettings()) },
```

- [ ] **Step 5: Run the tests.** `fx-settings.test.mjs` PASS. Any settings-hub test still passes.

- [ ] **Step 6: Commit**

```bash
git add public/js/admin/views/fx-settings.js public/js/admin/views/settings-hub.js public/js/admin/__tests__/fx-settings.test.mjs
git commit -m "Settings → Курс доллара: today's rate, manual rate, auto switch"
```

---

### Task 17: English and Uzbek for the new strings

**Files:**
- Modify: `public/js/admin/i18n-strings.js` (append at the end of `STRINGS`)
- Test: `public/js/admin/__tests__/usd-strings.test.mjs`

- [ ] **Step 1: Write the failing test:**

```js
// USD_PAY_V1 — у каждой новой надписи есть en и uz: владелец смотрит программу по-английски.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS } from '../i18n-strings.js';
const NEW = ['Доллары', 'Сдача сумами', 'На депозит пациента', 'Лишние — выберите ниже', 'Курс неизвестен — впишите курс',
  'Доллары в кассе', 'Долларов в кассе', 'Долларов получено', 'Сдача сумами с долларов', 'Долларов изъято / внесено',
  'Доллары (в сумах)', 'Валюта', 'Курс доллара', 'Касса за месяц', 'Получать курс с ofb.uz автоматически',
  'Обновить сейчас', 'Сохранить курс', 'Курс покупки', 'Приход: в т.ч. $', 'Расход: в т.ч. $', 'Сумма, $', 'Курс'];
test('новые надписи переведены', () => {
  for (const s of NEW) {
    assert.ok(STRINGS[s], 'нет строки: ' + s);
    assert.ok(STRINGS[s].en && STRINGS[s].uz, 'нет en/uz: ' + s);
  }
});
```

- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Append the entries.** Follow the file's format, e.g. `"Сдача": {"en":"Change","ru":"Сдача","uz":"Qaytim"},`. Proposed translations:

| ru | en | uz |
|---|---|---|
| Доллары | Dollars | Dollar |
| Сдача сумами | Change in sum | Soʻmda qaytim |
| На депозит пациента | To patient's deposit | Bemor depozitiga |
| Лишние — выберите ниже | Extra — choose below | Ortiqcha — pastdan tanlang |
| Курс неизвестен — впишите курс | Rate unknown — enter the rate | Kurs nomaʼlum — kursni kiriting |
| Доллары в кассе / Долларов в кассе | Dollars in the till | Kassadagi dollar |
| Долларов получено | Dollars received | Qabul qilingan dollar |
| Сдача сумами с долларов | Change in sum for dollars | Dollar uchun soʻmda qaytim |
| Долларов изъято / внесено | Dollars out / in | Dollar olindi / kiritildi |
| Доллары (в сумах) | Dollars (in sum) | Dollar (soʻmda) |
| Валюта | Currency | Valyuta |
| Курс доллара | Dollar rate | Dollar kursi |
| Касса за месяц | Cash desk by month | Oylik kassa |
| Получать курс с ofb.uz автоматически | Get the rate from ofb.uz automatically | Kursni ofb.uz dan avtomatik olish |
| Обновить сейчас | Update now | Hozir yangilash |
| Сохранить курс | Save rate | Kursni saqlash |
| Курс покупки | Buy rate | Sotib olish kursi |
| Приход: в т.ч. $ | Income: of which $ | Kirim: shundan $ |
| Расход: в т.ч. $ | Expense: of which $ | Chiqim: shundan $ |
| Сумма, $ | Amount, $ | Summa, $ |
| Курс | Rate | Kurs |

  Before adding a key, check that it isn't already in the file (`Курс` may exist). Don't create duplicate keys.
- [ ] **Step 4: Run it and see it pass.**
- [ ] **Step 5: Commit** `git commit -m "en/uz for the dollar screens"`.

---

### Task 18: CLAUDE.md, the full suite, and a look in the browser

**Files:**
- Modify: `CLAUDE.md` (Overview paragraph and the Conventions network bullet)

- [ ] **Step 1: Document the network exception.**
  - In `CLAUDE.md` Overview, after the updater sentence, add: «Since 2026-12-23 (owner's decision) `server/services/fx/` also reads one public page, Orient Finans Bank's exchange rates (`ofb.uz`), for the dollar rate. It sends nothing about the clinic. It can be switched off in Settings → Курс доллара or with `FX_FETCH=0`.»
  - In Conventions, change the exception to «(exceptions: `server/updater/`, `server/services/fx/`; see Overview)».
- [ ] **Step 2: Run the whole suite.** `npm test` → `ℹ fail 0`.
- [ ] **Step 3: Run it the way GitHub does.** Run with UTC and an English OS locale preloaded, as in the session's CI-like run, and expect `ℹ fail 0`:

  `TZ=UTC node --experimental-vm-modules --import <scratch en-locale.mjs> --import ./scripts/test-safe-ports.mjs --import ./scripts/test-locale.mjs --test`
- [ ] **Step 4: Check it in the browser.** Start a scratch server:
  - environment: `EASYMED_DATA_DIR=<scratch dir>`, `PORT=9187`, `LIS_ENABLED=0`, `SITE_PORT=0`, `FX_FETCH=0`;
  - set `EASYMED_ROOT` unset.

  Log in as an admin and check:
  1. Settings → Курс доллара: enter today's rate 12 000 by hand.
  2. Create a patient and a bill of 1 100 000.
  3. Pay it with Доллары $100, then «Сдача сумами»; the toast says «Оплата принята».
  4. The shift bar tiles show «Доллары в кассе $100» and the сум till lowered by 100 000.
  5. The X-report shows the dollar lines.
  6. «Изъять» $60 leaves $40.
  7. Reports → Отчёт кассира shows «$» and «Курс».
  8. Reports → Касса за месяц shows today's line with Курс 12 000 and «Итог в $».

  Stop the server you started.
- [ ] **Step 5: Commit**

```bash
git add CLAUDE.md
git commit -m "CLAUDE.md: the OFB rate is the second outbound network use"
```

---

## Self-review notes

- **Spec coverage:**

  | Spec part | Tasks |
  |---|---|
  | rate | 1, 3, 4, 5, 16 |
  | paying | 2, 6, 7, 13 |
  | till | 8, 14 |
  | refunds | 6, 7 |
  | cashier report | 9, 15 |
  | monthly report | 10, 15 |
  | Telegram | 11 |
  | network rule | 18 |
  | i18n | 17 |
  | registry | 12 |

  The receipt line is in 13. `expected_usd` is in 8.
- **Deliberate differences from the spec:**
  - The monthly report takes any period (default «Этот месяц»), because the reports builder already has a period picker. «Касса за месяц» is its title.
  - The Итого row comes from the common table, not from the server.
  - The rate source is its own column, «Источник курса».
  - The Settings page is a window opened from the Settings item, not a new route.
- **Names used across tasks:**
  - `rateFor`, `fetchAndStore` (Tasks 4, 5, 9, 10)
  - `splitDollarTender`, `payPlan`, `usdValue`, `parseUsd`, `parseRate`, `formatUsd`, `formatRate` (Tasks 2, 6, 13, 14, 16)
  - `receiveDollarDeposit`, `bookDepositInvoice` (Task 7)
  - `drawerFor` (Task 8)
  - `kpi.income_usd`, `kpi.expense_usd` (Tasks 9, 10, 15)
