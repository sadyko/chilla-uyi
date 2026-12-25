// FIN2 upgrade — база 1.2.0 (последняя миграция 115) с данными доводится до
// 118 одним запуском, как при обновлении клиники: 116 (деньги клиники), 117
// (сверка смен), 118 (журнал зарплаты) вместе.
//
// Тесты 116/117/118 проверяют каждую миграцию на своей базе. Здесь — всё сразу,
// на данных, которые оставила 1.2.0: её смены (вчерашняя закрыта в полночь,
// сегодняшняя открыта), оплаты наличными, картой и долларами, движения кассы
// одной строкой article, сотрудники без валюты оклада. После миграции:
//   — старые данные не тронуты (только добавленные колонки заполнены);
//   — 1.2.0 работает как работала — её же SQL (bc7634c cashier.js, billing.js,
//     users.js), а не сегодняшние RPC: иначе проверялась бы новая программа;
//   — новая программа читает старые данные: дата начала, «Остатки денег»,
//     «Сверка смен», «Зарплата», «Отчёты».
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { finStartSet, finBalances } from '../../services/rpc/finance.js';
import { finShiftsList, finShiftGet, finShiftReconcile } from '../../services/rpc/finance-shifts.js';
import { payrollFill, payrollMonthGet, payrollPayoutCreate, payrollTermsSet } from '../../services/rpc/payroll.js';
import { finReport } from '../../services/rpc/finance-reports.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);

// Прогнать только миграции, имя которых пропускает keep (приём 115.test.js).
function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig-fin2-'));
  try {
    for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.sql') && keep(x))) {
      fs.copyFileSync(path.join(DIR, f), path.join(tmp, f));
    }
    migrate(db, tmp);
    return db;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 1.2.0's own SQL (bc7634c), the previous version on this DB
const V120 = {
  // routes/users.js POST / PATCH: колонки, которые знает 1.2.0 (без salary_currency)
  userCols: ['username', 'password_hash', 'full_name', 'role', 'salary_type', 'salary_fixed', 'salary_percent', 'staff_type', 'is_doctor'],
  userUpdate: `UPDATE users SET full_name = COALESCE(?, full_name), salary_fixed = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
               WHERE id = ?`,
  // cashier.js
  openShiftOf: "SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1",
  ensureOpen: `
      INSERT INTO cash_shifts (cashier_id, opening_float, status, notes)
      VALUES (?, 0, 'open', 'Открыта автоматически (начало дня)')
    `,
  stale: `
    SELECT * FROM cash_shifts
    WHERE status = 'open'
      AND date(opened_at, 'localtime') < date('now', 'localtime')
  `,
  autoClose: `
        UPDATE cash_shifts
        SET status = 'closed',
            closed_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime(date(opened_at, 'localtime'), '+1 day', 'utc')),
            counted_amount = ?,
            expected_amount = ?,
            expected_usd = ?,
            over_short = 0,
            notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || ' · ' || ? END
        WHERE id = ? AND status = 'open'
      `,
  close: `
      UPDATE cash_shifts
      SET status = 'closed',
          closed_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
          counted_amount = ?,
          expected_amount = ?,
          expected_usd = ?,
          over_short = ?,
          notes = ?
      WHERE id = ?
    `,
  drawerPayments: `
    SELECT COALESCE(SUM(CASE WHEN method='cash' THEN amount END), 0)     AS cash,
           COALESCE(SUM(CASE WHEN method='usd'  THEN change_uzs END), 0) AS change_uzs,
           COALESCE(SUM(CASE WHEN method='usd'  THEN usd_amount END), 0) AS usd
      FROM payments WHERE shift_id = ?
  `,
  drawerMoves: `
    SELECT COALESCE(SUM(CASE WHEN kind='in'  AND currency='UZS' THEN amount END), 0) AS cash_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='UZS' THEN amount END), 0) AS cash_out,
           COALESCE(SUM(CASE WHEN kind='in'  AND currency='USD' THEN amount END), 0) AS usd_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='USD' THEN amount END), 0) AS usd_out
      FROM cash_movements WHERE shift_id = ?
  `,
  cashMove: `
      INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
  totals: 'SELECT method, COALESCE(SUM(amount),0) s, COUNT(*) n FROM payments WHERE shift_id=? GROUP BY method',
  reportPayments: `
    SELECT p.paid_at, p.amount, p.method, p.usd_amount, p.fx_rate, p.change_uzs,
           i.invoice_number AS invoice, pt.full_name AS patient
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      JOIN patients pt ON pt.id = i.patient_id
     WHERE p.shift_id = ?
     ORDER BY p.paid_at DESC
  `,
  reportMovements: 'SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY id DESC',
  // billing.js: оплата одним способом и оплата долларами со сдачей в сумах
  pay: `
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
  payUsd: `
      INSERT INTO payments (invoice_id, amount, method, cashier_id, shift_id, notes, usd_amount, fx_rate, change_uzs)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
};

function drawer120(db, shift) {
  const p = db.prepare(V120.drawerPayments).get(shift.id);
  const m = db.prepare(V120.drawerMoves).get(shift.id);
  return { uzs: Number(shift.opening_float || 0) + p.cash - p.change_uzs + m.cash_in - m.cash_out, usd: p.usd + m.usd_in - m.usd_out };
}
function ensureOpen120(db, uid) {
  let s = db.prepare(V120.openShiftOf).get(uid);
  if (!s) s = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(db.prepare(V120.ensureOpen).run(uid).lastInsertRowid);
  return s;
}
function addUser120(db, values) {
  const c = V120.userCols;
  return db.prepare(`INSERT INTO users (${c.join(',')}) VALUES (${c.map(() => '?').join(',')})`).run(...c.map((k) => values[k])).lastInsertRowid;
}

const FIN = { id: 2, role: 'finance', extra_roles: [] };
const CASHIER = 3;
const NURSE = 4;
const OLD_TABLES = ['users', 'cash_shifts', 'payments', 'cash_movements', 'invoices'];

test('115 → 118 одним запуском: данные 1.2.0 не тронуты, 1.2.0 работает после, новая программа читает её данные', () => {
  const db = migrateOnly(openDb(':memory:'), (x) => x < '116');
  assert.equal(db.prepare('SELECT MAX(name) n FROM schema_migrations').get().n, '115_finance_role.sql');
  const day = (shift) => db.prepare("SELECT date('now', 'localtime', ?) d").get(shift).d;
  const today = day('+0 day');
  const month = today.slice(0, 7);

  // ---- 1.2.0 на своей базе ------------------------------------------------------
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin'), (2,'fin','x','Финансист Тестов','finance'), (3,'k','x','Кассир Тестов','cashier')").run();
  const nurse = addUser120(db, { username: 'n.old', password_hash: 'h', full_name: 'Окладов Тест', role: 'nurse',
    salary_type: 'fixed', salary_fixed: 400000, salary_percent: 0, staff_type: 'nurse', is_doctor: 0 });
  assert.equal(nurse, NURSE);
  db.prepare(V120.userUpdate).run(null, 500000, NURSE);
  db.prepare("INSERT INTO patients (id, full_name) VALUES (10, 'Тестов Тест')").run();
  const invoice = db.prepare("INSERT INTO invoices (invoice_number, patient_id, total_amount, paid_amount, status) VALUES (?, 10, ?, ?, 'paid')");
  const inv = (no, amount) => invoice.run(no, amount, amount).lastInsertRowid;

  // Вчерашняя смена: наличные, карта, расход из кассы старым текстом статьи.
  const y = db.prepare(`INSERT INTO cash_shifts (cashier_id, opening_float, status, notes, opened_at)
                        VALUES (?, 0, 'open', 'Открыта автоматически (начало дня)', strftime('%Y-%m-%dT%H:%M:%SZ', datetime('now', '-1 day')))`)
    .run(CASHIER).lastInsertRowid;
  db.prepare(V120.pay).run(inv('INV-1', 100000), 100000, 'cash', CASHIER, y, '');
  db.prepare(V120.pay).run(inv('INV-2', 50000), 50000, 'card', CASHIER, y, '');
  db.prepare(V120.cashMove).run(y, 'out', 20000, 'Хозяйственные расходы', 'мыло', CASHIER, 'UZS');
  // В полночь 1.2.0 закрыла её сама.
  const stale = db.prepare(V120.stale).all();
  assert.deepEqual(stale.map((s) => s.id), [y]);
  const dy = drawer120(db, stale[0]);
  assert.deepEqual(dy, { uzs: 80000, usd: 0 });
  db.prepare(V120.autoClose).run(dy.uzs, dy.uzs, dy.usd, 'Закрыта автоматически (конец дня 00:00)', 'Закрыта автоматически (конец дня 00:00)', y);

  // Сегодняшняя смена — открыта: наличные и доллары со сдачей в сумах.
  const t = ensureOpen120(db, CASHIER).id;
  db.prepare(V120.pay).run(inv('INV-3', 70000), 70000, 'cash', CASHIER, t, '');
  db.prepare(V120.payUsd).run(inv('INV-4', 120000), 120000, 'usd', CASHIER, t, '', 10, 12800, 8000);

  // Колонки 1.2.0 (PRAGMA table_info: без вычисляемой users.active) — до и после.
  const wasCols = Object.fromEntries(OLD_TABLES.map((tb) => [tb, cols(db, tb)]));
  const snap = () => Object.fromEntries(OLD_TABLES.map((tb) =>
    [tb, db.prepare(`SELECT ${wasCols[tb].join(', ')} FROM ${tb} ORDER BY id`).all()]));
  const was = snap();

  // ---- обновление: 116, 117, 118 одним запуском ---------------------------------
  migrateOnly(db, (x) => x <= '118_payroll_log.sql');
  assert.deepEqual(db.prepare("SELECT name FROM schema_migrations WHERE name >= '116' ORDER BY name").all().map((r) => r.name),
    ['116_finance_ledger.sql', '117_shift_recon.sql', '118_payroll_log.sql']);

  // Старые колонки старых таблиц — те же значения; новые — умолчания.
  const now = snap();
  for (const tb of OLD_TABLES) assert.deepEqual(now[tb], was[tb], tb + ': данные 1.2.0 не тронуты');
  assert.deepEqual(db.prepare('SELECT id, salary_currency FROM users ORDER BY id').all().map((u) => u.salary_currency),
    ['UZS', 'UZS', 'UZS', 'UZS']);
  for (const s of db.prepare('SELECT * FROM cash_shifts').all()) {
    assert.equal(s.recon_status, null, 'смена 1.2.0 — ждёт сверки');
    assert.equal(s.carry_uzs, 0);
    assert.equal(s.reconciled_by, null);
  }
  const household = db.prepare("SELECT id FROM fin_categories WHERE name = 'Хозяйственные товары'").get().id;
  assert.deepEqual(db.prepare('SELECT article, category_id FROM cash_movements').all(),
    [{ article: 'Хозяйственные расходы', category_id: household }], 'статья — по старому тексту');
  assert.equal(db.prepare('SELECT start_day FROM fin_settings').get().start_day, null);
  for (const tb of ['fin_entries', 'payroll_months', 'payroll_lines', 'payroll_log']) {
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${tb}`).get().n, 0, tb + ' пуста');
  }

  // ---- 1.2.0 после обновления — её же SQL -----------------------------------------
  assert.equal(db.prepare(V120.stale).all().length, 0);
  const open = ensureOpen120(db, CASHIER);
  assert.equal(open.id, t, 'та же открытая смена, новой не открыто');
  const mv = db.prepare(V120.cashMove).run(t, 'in', 15000, 'Прочее', '', CASHIER, 'UZS').lastInsertRowid;
  assert.equal(db.prepare('SELECT category_id FROM cash_movements WHERE id = ?').get(mv).category_id, null, '1.2.0 статьи не знает');
  assert.deepEqual(drawer120(db, open), { uzs: 70000 - 8000 + 15000, usd: 10 });
  assert.deepEqual(db.prepare(V120.totals).all(t).map((r) => [r.method, r.s, r.n]), [['cash', 70000, 1], ['usd', 120000, 1]]);
  assert.equal(db.prepare(V120.reportPayments).all(y).length, 2);
  assert.equal(db.prepare(V120.reportMovements).all(y).length, 1);
  const later = addUser120(db, { username: 'n.new', password_hash: 'h', full_name: 'Новый Тест', role: 'nurse',
    salary_type: '', salary_fixed: 0, salary_percent: 0, staff_type: 'nurse', is_doctor: 0 });
  db.prepare(V120.userUpdate).run('Новый Тестов', 0, later);
  assert.deepEqual(db.prepare('SELECT full_name, salary_currency FROM users WHERE id = ?').get(later), { full_name: 'Новый Тестов', salary_currency: 'UZS' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_log').get().n, 0, 'старый код журнал не пишет');

  // ---- новая программа на данных 1.2.0 --------------------------------------------
  // Дата начала: ни одной смены, сверенной человеком, — ставится.
  assert.deepEqual(finStartSet(db, { day: day('-2 day') }, FIN), { start_day: day('-2 day') });

  // «Остатки денег»: обе смены 1.2.0 — несверенные, со своими деньгами.
  const un = finBalances(db, {}, FIN).unreconciled;
  assert.deepEqual({ count: un.count, open: un.open, cash_uzs: un.cash_uzs, cash_usd: un.cash_usd, card: un.card, bank: un.bank },
    { count: 2, open: 1, cash_uzs: 80000 + 77000, cash_usd: 10, card: 50000, bank: 0 });

  // «Сверка смен»: вчерашняя ждёт сверки с тем, что насчитала 1.2.0; сегодняшняя открыта.
  const list = finShiftsList(db, { from: day('-2 day') }, FIN);
  assert.deepEqual(list.summary, { open: 1, pending: 1, confirmed: 0, empty: 0 });
  const g = finShiftGet(db, { shift_id: y }, FIN);
  assert.equal(g.shift.status, 'pending');
  assert.equal(g.expected.uzs, 80000, 'ожидалось — как у 1.2.0 (counted_amount при закрытии в полночь)');
  assert.equal(g.expected.card, 50000);
  assert.equal(g.movements[0].category_id, household);
  finShiftReconcile(db, { shift_id: y, counted_uzs: 80000, counted_usd: 0, expected: g.expected }, FIN);
  const posted = db.prepare(`SELECT e.account, e.direction, e.amount, c.name FROM fin_entries e JOIN fin_categories c ON c.id = e.category_id
                              WHERE e.shift_id = ? AND e.voided_at IS NULL ORDER BY e.id`).all(y);
  assert.deepEqual(posted.map((e) => [e.account, e.direction, e.amount, e.name]), [
    ['cash', 'in', 100000, 'Оплаты пациентов'],
    ['card', 'in', 50000, 'Оплаты пациентов'],
    ['cash', 'out', 20000, 'Хозяйственные товары'],
  ]);
  assert.deepEqual(db.prepare('SELECT recon_status, reconciled_by FROM cash_shifts WHERE id = ?').get(y), { recon_status: 'confirmed', reconciled_by: FIN.id });
  assert.throws(() => finStartSet(db, { day: day('-1 day') }, FIN), /Дату начала менять нельзя/, 'после сверки дата начала держится');

  // 1.2.0 закрывает сегодняшнюю смену кнопкой после сверки новой программой.
  const d = drawer120(db, db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(t));
  db.prepare(V120.close).run(d.uzs, d.uzs, d.usd, 0, '', t);
  assert.equal(db.prepare('SELECT recon_status FROM cash_shifts WHERE id = ?').get(t).recon_status, null);
  assert.deepEqual(finShiftsList(db, { from: day('-2 day') }, FIN).summary, { open: 0, pending: 1, confirmed: 1, empty: 0 });

  // «Зарплата»: сотрудник, сохранённый 1.2.0, — с окладом в сумах.
  payrollFill(db, { month }, FIN);
  payrollPayoutCreate(db, { employee_id: NURSE, month, type: 'advance', account: 'cash', currency: 'UZS', amount: 200000, day: today }, FIN);
  const view = payrollMonthGet(db, { month }, FIN);
  const line = view.lines.find((l) => l.employee_id === NURSE);
  assert.deepEqual([line.currency, line.fixed_amount, line.owed, line.paid, line.left], ['UZS', 500000, 500000, 200000, 300000]);
  assert.deepEqual(view.lines.map((l) => l.employee_id), [NURSE], 'без условий оплаты — не в месяце');

  // «Отчёты»: строки зарплаты — те же; смены 1.2.0 — в сверке смен.
  assert.deepEqual(finReport(db, { kind: 'payroll', month }, FIN).rows, [['Окладов Тест', 'сум', 500000, 200000, 300000]]);
  const sr = finReport(db, { kind: 'shifts', from: day('-2 day'), to: today }, FIN);
  assert.deepEqual(sr.rows.map((r) => r[0]).sort(), ['№ ' + y, '№ ' + t].sort());
  db.close();
});

// Откат на 1.2.0 и оклад в долларах. users.salary_currency (116) 1.2.0 не знает: она
// показывает $500 как «Оклад (сум) 500» и правит только salary_fixed, а валюта остаётся
// USD — по возвращении правленое число платится в долларах. 1.2.0 уже выпущена, кодом
// это не закрыть, поэтому правило для людей — в docs/RELEASING.md §3, рядом с заметкой
// о переносе денег смены (M2). Тест держит и сам факт, и это правило.
test('откат на 1.2.0 с окладом в $: 1.2.0 правит только сумму, валюта остаётся USD — RELEASING.md об этом предупреждает', () => {
  const db = migrateOnly(openDb(':memory:'), (x) => x <= '118_payroll_log.sql');
  const month = db.prepare("SELECT strftime('%Y-%m', 'now', 'localtime') m").get().m;
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin'), (2,'fin','x','Финансист Тестов','finance')").run();
  const emp = addUser120(db, { username: 'n.usd', password_hash: 'h', full_name: 'Долларов Тест', role: 'nurse',
    salary_type: 'fixed', salary_fixed: 0, salary_percent: 0, staff_type: 'nurse', is_doctor: 0 });

  // 1.3.0: финансы ставят оклад $500.
  payrollTermsSet(db, { employee_id: emp, salary_currency: 'USD', salary_fixed: 500 }, FIN);
  // Откат на 1.2.0: администратор «исправляет» «Оклад (сум) 500» на 6 300 000 — её же UPDATE.
  db.prepare(V120.userUpdate).run(null, 6300000, emp);
  assert.deepEqual(db.prepare('SELECT salary_fixed, salary_currency FROM users WHERE id = ?').get(emp),
    { salary_fixed: 6300000, salary_currency: 'USD' }, '1.2.0 валюту оклада не трогает');
  // Снова 1.3.x: «Заполнить» начисляет правленое число в долларах.
  payrollFill(db, { month }, FIN);
  const line = payrollMonthGet(db, { month }, FIN).lines.find((l) => l.employee_id === emp);
  assert.deepEqual([line.currency, line.fixed_amount, line.owed], ['USD', 6300000, 6300000]);
  db.close();

  // Правило — в заметках об откате 1.3.0 (RELEASING.md §3, рядом с M2).
  const doc = fs.readFileSync(path.join(DIR, '..', '..', '..', 'docs', 'RELEASING.md'), 'utf8');
  const from = doc.indexOf('**Back from 1.2.0 to 1.3.0');
  const to = doc.indexOf('So every migration must leave the database usable', from);
  assert.ok(from >= 0 && to > from, 'RELEASING.md §3: заметки об откате 1.3.0 на месте');
  const notes = doc.slice(from, to).replace(/\s+/g, ' ');
  assert.match(notes, /Сверка смен/, 'заметка о переносе (M2) — там же');
  for (const must of ['«Оклад (сум)', 'UZS / month', 'stays in dollars', 'do not change оклады',
    '«Финансы → Зарплата → Условия»', '«Валюта оклада»', '«Подтвердить месяц»']) {
    assert.ok(notes.includes(must), 'RELEASING.md, откат 1.3.0, оклад в $: нет «' + must + '»');
  }
});
