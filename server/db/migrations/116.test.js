// FIN_LEDGER_V1 (mig 116) — деньги клиники: места, статьи, операции, зарплата.
//
// Только добавления: новые таблицы, cash_movements.category_id (заполняется по
// старому тексту статьи) и users.salary_currency. Предыдущая версия (1.2.0)
// обязана работать на базе после 116: двигать кассу одной строкой article и
// сохранять сотрудника, ничего не зная о новых колонках.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { compile } from '../query-compiler.js';
import { tableEntry } from '../schema-registry.js';
import { userRoutes, staffDeleteGuard } from '../../routes/users.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const col = (db, t, n) => db.prepare(`PRAGMA table_info(${t})`).all().find((c) => c.name === n);
const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);

// Прогнать только миграции, имя которых пропускает keep (приём 115.test.js).
function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig116-'));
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

const beforeMigration = () => migrateOnly(openDb(':memory:'), (x) => x < '116');
const apply116 = (db) => migrateOnly(db, (x) => x <= '116_finance_ledger.sql');
const fresh116 = () => apply116(openDb(':memory:'));

const NEW_TABLES = ['fin_settings', 'fin_categories', 'fin_entries', 'payroll_months', 'payroll_lines'];

test('116: тесты доводят базу ровно до 116', () => {
  const db = fresh116();
  assert.deepEqual(db.prepare("SELECT name FROM schema_migrations WHERE name >= '116' ORDER BY name").all().map((r) => r.name),
    ['116_finance_ledger.sql']);
  db.close();
});

test('116: новые таблицы и колонки на месте', () => {
  const db = fresh116();
  for (const t of NEW_TABLES) assert.ok(cols(db, t).length, t);
  assert.deepEqual(db.prepare('SELECT id, start_day FROM fin_settings').all(), [{ id: 1, start_day: null }]);
  assert.throws(() => db.prepare('INSERT INTO fin_settings (id) VALUES (2)').run(), /CHECK/);

  assert.deepEqual(cols(db, 'fin_categories'),
    ['id', 'name', 'report_line', 'active', 'till_in', 'till_out', 'system_code', 'internal', 'note', 'created_at']);
  assert.deepEqual(cols(db, 'fin_entries'),
    ['id', 'day', 'account', 'currency', 'direction', 'amount', 'rate', 'kind', 'category_id',
     'employee_id', 'supplier_id', 'counterparty', 'note', 'transfer_id', 'shift_id', 'payroll_month',
     'created_by', 'created_at', 'voided_at', 'voided_by', 'void_reason']);
  assert.deepEqual(cols(db, 'payroll_months'), ['month', 'status', 'rate', 'filled_at', 'confirmed_by', 'confirmed_at']);
  assert.deepEqual(cols(db, 'payroll_lines'),
    ['id', 'month', 'employee_id', 'currency', 'fixed_amount', 'service_fees_uzs', 'sales_kpi_uzs',
     'bonus', 'deduction', 'owed', 'note']);

  const cat = col(db, 'cash_movements', 'category_id');
  assert.ok(cat, 'cash_movements.category_id');
  assert.equal(cat.notnull, 0, 'NULL — строка, записанная предыдущей версией');
  const sc = col(db, 'users', 'salary_currency');
  assert.equal(sc.notnull, 1);
  assert.equal(sc.dflt_value, "'UZS'");
  db.close();
});

test('116: индексы fin_entries', () => {
  const db = fresh116();
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='fin_entries' AND sql IS NOT NULL").all()
    .map((r) => db.prepare(`PRAGMA index_info(${r.name})`).all().map((c) => c.name).join(','));
  for (const want of ['day', 'account,currency,day', 'shift_id', 'employee_id,payroll_month', 'transfer_id']) {
    assert.ok(idx.includes(want), 'индекс ' + want + ' (есть: ' + idx.join(' | ') + ')');
  }
  db.close();
});

test('116: CHECK-и fin_entries', () => {
  const db = fresh116();
  const ins = (o) => db.prepare(`INSERT INTO fin_entries (day, account, currency, direction, amount, kind)
                                 VALUES (@day, @account, @currency, @direction, @amount, @kind)`)
    .run({ day: '2026-12-01', account: 'cash', currency: 'UZS', direction: 'in', amount: 1000, kind: 'income', ...o });
  ins({});
  ins({ currency: 'USD' });                       // доллары — только в кассе
  ins({ account: 'bank', direction: 'out', kind: 'expense' });
  for (const kind of ['opening', 'income', 'expense', 'transfer', 'payout', 'shift']) ins({ kind });
  assert.throws(() => ins({ account: 'safe' }), /CHECK/);
  assert.throws(() => ins({ currency: 'EUR' }), /CHECK/);
  assert.throws(() => ins({ account: 'card', currency: 'USD' }), /CHECK/);
  assert.throws(() => ins({ account: 'bank', currency: 'USD' }), /CHECK/);
  assert.throws(() => ins({ direction: 'both' }), /CHECK/);
  assert.throws(() => ins({ amount: 0 }), /CHECK/);
  assert.throws(() => ins({ amount: -5 }), /CHECK/);
  assert.throws(() => ins({ kind: 'gift' }), /CHECK/);
  db.close();
});

test('116: payroll — месяц и строки, одна строка на сотрудника в месяце', () => {
  const db = fresh116();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (7,'d','x','Доктор Тестов','doctor')").run();
  db.prepare("INSERT INTO payroll_months (month) VALUES ('2026-12')").run();
  assert.equal(db.prepare("SELECT status FROM payroll_months").get().status, 'draft');
  assert.throws(() => db.prepare("INSERT INTO payroll_months (month, status) VALUES ('2026-11', 'done')").run(), /CHECK/);
  db.prepare("INSERT INTO payroll_lines (month, employee_id) VALUES ('2026-12', 7)").run();
  const line = db.prepare('SELECT * FROM payroll_lines').get();
  assert.equal(line.currency, 'UZS');
  assert.equal(line.bonus, 0);
  assert.equal(line.owed, null);
  assert.throws(() => db.prepare("INSERT INTO payroll_lines (month, employee_id) VALUES ('2026-12', 7)").run(), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO payroll_lines (month, employee_id, currency) VALUES ('2026-11', 7, 'RUB')").run(), /CHECK|FOREIGN/);
  db.close();
});

// ---- статьи ----------------------------------------------------------------------

const SEED = {
  none: ['Пополнение уставного фонда', 'Дивиденды к выплате'],
  other_income: ['Аренда помещения (фотограф)', 'Аренда помещения (косметолог)', 'Спонсорская помощь',
    'Продажа ТМЦ / имущества', 'Поступление от партнёра', 'Прочие поступления', 'Торговая выручка', 'Перечисление (приход)'],
  vat: ['НДС'],
  cost: ['Расходные материалы (специалисты)'],
  admin: ['НДФЛ', 'ЕСП', 'ИНПС', 'Коммунальные услуги', 'Аренда', 'Услуги связи', 'Питание', 'Благоустройство здания',
    'Хозяйственные товары', 'Услуги кассовых аппаратов', 'Отдел продаж', 'Канцтовары', 'Реклама', 'Прочие расходы',
    'Медицинские расходники', 'Ремонт техники', 'Услуги косметолога', 'Анализ лабораторный', 'Бухгалтерские услуги', 'Транспорт'],
  finance: ['Услуги банка', 'Услуги Click', 'Налог на дивиденды'],
};
const TILL_IN = ['Аренда помещения (фотограф)', 'Аренда помещения (косметолог)', 'Спонсорская помощь',
  'Продажа ТМЦ / имущества', 'Поступление от партнёра', 'Прочие поступления'];
const TILL_OUT = ['Хозяйственные товары', 'Медицинские расходники', 'Коммунальные услуги', 'Аренда', 'Транспорт',
  'Канцтовары', 'Прочие расходы'];
const SYSTEM = [
  ['patient_payments', 'Оплаты пациентов', 'none', 0, 0, 0],
  ['patient_deposits', 'Депозиты пациентов', 'none', 0, 0, 0],
  ['cash_over_short', 'Недостача / излишек кассы', 'admin', 0, 0, 0],
  ['noncash_diff', 'Расхождение по безналу', 'finance', 0, 0, 0],
  ['payout_advance', 'Аванс', 'admin', 0, 0, 0],
  ['payout_salary', 'Заработная плата', 'admin', 0, 0, 0],
  ['payout_bonus', 'Поощрение', 'admin', 0, 0, 0],
  // code, name, line, internal, till_in, till_out
  ['till_collection', 'Инкассация', 'none', 1, 0, 1],
  ['till_treasury', 'Трансфер в казначейство', 'none', 1, 0, 1],
  ['till_change', 'Размен из казначейства', 'none', 1, 1, 0],
  ['till_return', 'Возврат подотчётных средств', 'none', 0, 1, 0],
];
const NOTE = 'Оплаты пациентов EasyMed записывает сам — не вводите их здесь';

test('116: статьи из таблицы владельца — строки отчёта, отметки кассы, две неактивные', () => {
  const db = fresh116();
  const rows = db.prepare('SELECT * FROM fin_categories WHERE system_code IS NULL ORDER BY id').all();
  const byName = new Map(rows.map((r) => [r.name, r]));
  const all = Object.values(SEED).flat();
  assert.equal(rows.length, all.length);
  for (const [line, names] of Object.entries(SEED)) {
    for (const n of names) {
      const r = byName.get(n);
      assert.ok(r, n);
      assert.equal(r.report_line, line, n);
      assert.equal(r.internal, 0, n);
      assert.equal(r.till_in, TILL_IN.includes(n) ? 1 : 0, n + ' till_in');
      assert.equal(r.till_out, TILL_OUT.includes(n) ? 1 : 0, n + ' till_out');
      const inactive = n === 'Торговая выручка' || n === 'Перечисление (приход)';
      assert.equal(r.active, inactive ? 0 : 1, n + ' active');
      assert.equal(r.note, inactive ? NOTE : '', n + ' note');
    }
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_categories WHERE name = 'Возврат аванса пациента'").get().n, 0,
    'возврат депозита — в «Депозитах», не статьёй');
  db.close();
});

test('116: системные статьи — код, строка, internal у трёх кассовых', () => {
  const db = fresh116();
  const rows = db.prepare('SELECT system_code, name, report_line, internal, till_in, till_out, active FROM fin_categories WHERE system_code IS NOT NULL ORDER BY id').all();
  assert.deepEqual(rows.map((r) => [r.system_code, r.name, r.report_line, r.internal, r.till_in, r.till_out]), SYSTEM);
  assert.ok(rows.every((r) => r.active === 1));
  assert.throws(() => db.prepare("INSERT INTO fin_categories (name, report_line, system_code) VALUES ('Ещё', 'none', 'till_change')").run(), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO fin_categories (name, report_line) VALUES ('Аренда', 'admin')").run(), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO fin_categories (name, report_line) VALUES ('Новая', 'other')").run(), /CHECK/);
  db.close();
});

// ---- перенос старых строк кассы ---------------------------------------------------

// Текст статьи из 1.2.0 → статья (§3 «Old article»). kind: 'in' | 'out' | '*' (обе).
const LEGACY = [
  ['Хозяйственные расходы', '*', 'Хозяйственные товары'],
  ['Закуп медикаментов', '*', 'Медицинские расходники'],
  ['Коммунальные платежи', '*', 'Коммунальные услуги'],
  ['Канцелярия', '*', 'Канцтовары'],
  ['Зарплата / аванс', '*', 'Заработная плата'],
  ['Аренда помещений', 'in', 'Прочие поступления'],
  ['Аренда помещений', 'out', 'Прочие расходы'],
  ['Возврат депозита DEP-000123', '*', 'Депозиты пациентов'],
  ['Возврат депозита #7', '*', 'Депозиты пациентов'],
  ['Депозит DEP-000045', '*', 'Депозиты пациентов'],
  ['Депозит', '*', 'Депозиты пациентов'],
  ['Аренда', '*', 'Аренда'],
  ['Транспорт', '*', 'Транспорт'],
  ['Инкассация', '*', 'Инкассация'],
  ['Трансфер в казначейство', '*', 'Трансфер в казначейство'],
  ['Спонсорская помощь', '*', 'Спонсорская помощь'],
  ['Продажа ТМЦ / имущества', '*', 'Продажа ТМЦ / имущества'],
  ['Поступление от партнёра', '*', 'Поступление от партнёра'],
  ['Возврат подотчётных средств', '*', 'Возврат подотчётных средств'],
  ['Прочее', 'in', 'Прочие поступления'],
  ['Прочее', 'out', 'Прочие расходы'],
  ['', 'in', 'Прочие поступления'],
  ['', 'out', 'Прочие расходы'],
  ['Что-то своё', 'in', 'Прочие поступления'],
  ['Что-то своё', 'out', 'Прочие расходы'],
  ['  Инкассация  ', '*', 'Инкассация'],
];

test('116: старые движения кассы получают статью по тексту (§3)', () => {
  const db = beforeMigration();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'k','x','Кассир Тестов','cashier')").run();
  const sh = db.prepare("INSERT INTO cash_shifts (cashier_id, opening_float, status) VALUES (1, 0, 'open')").run().lastInsertRowid;
  const ins = db.prepare('INSERT INTO cash_movements (shift_id, kind, amount, article) VALUES (?, ?, 1000, ?)');
  const want = new Map();
  for (const [article, kind, name] of LEGACY) {
    for (const k of kind === '*' ? ['in', 'out'] : [kind]) want.set(ins.run(sh, k, article).lastInsertRowid, name);
  }
  apply116(db);

  const nameOf = db.prepare('SELECT c.name FROM cash_movements m JOIN fin_categories c ON c.id = m.category_id WHERE m.id = ?');
  for (const [id, name] of want) {
    const m = db.prepare('SELECT article, kind FROM cash_movements WHERE id = ?').get(id);
    assert.equal(nameOf.get(id)?.name, name, `«${m.article}» (${m.kind})`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cash_movements WHERE category_id IS NULL').get().n, 0);
  assert.equal(db.prepare("SELECT article FROM cash_movements WHERE id = 1").get().article, 'Хозяйственные расходы', 'article не тронут');
  db.close();
});

// ---- предыдущая версия на базе после 116 -----------------------------------------

test('116: 1.2.0 двигает кассу одной строкой article — работает, category_id пуст', () => {
  const db = fresh116();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'k','x','Кассир Тестов','cashier')").run();
  // 1.2.0's own SQL (bc7634c cashier.js), the previous version on this DB
  // (FIN_SHIFT_V1: сегодняшние RPC пишут колонки 117 и статью — 1.2.0 этого не делает).
  let shift = db.prepare("SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(1);
  if (!shift) {
    const info = db.prepare(`
      INSERT INTO cash_shifts (cashier_id, opening_float, status, notes)
      VALUES (?, 0, 'open', 'Открыта автоматически (начало дня)')
    `).run(1);
    shift = db.prepare('SELECT * FROM cash_shifts WHERE id = ?').get(info.lastInsertRowid);
  }
  // Ровно та строка, что пишет cash_move 1.2.0 (cashier.js), и та, что пишет его
  // возврат старого депозита (deposits.js, без currency).
  db.prepare(`INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(shift.id, 'in', 50000, 'Прочее', '', 1, 'UZS');
  db.prepare(`INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by)
              VALUES (?, 'out', ?, ?, ?, ?)`).run(shift.id, 1000, 'Возврат депозита DEP-000001', 'Возврат предоплаты', 1);
  // cash_move 1.2.0: открытая смена, остаток ящика, строка с одним article.
  const open = db.prepare("SELECT * FROM cash_shifts WHERE cashier_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(1);
  db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN method='cash' THEN amount END), 0)     AS cash,
           COALESCE(SUM(CASE WHEN method='usd'  THEN change_uzs END), 0) AS change_uzs,
           COALESCE(SUM(CASE WHEN method='usd'  THEN usd_amount END), 0) AS usd
      FROM payments WHERE shift_id = ?
  `).get(open.id);
  db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN kind='in'  AND currency='UZS' THEN amount END), 0) AS cash_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='UZS' THEN amount END), 0) AS cash_out,
           COALESCE(SUM(CASE WHEN kind='in'  AND currency='USD' THEN amount END), 0) AS usd_in,
           COALESCE(SUM(CASE WHEN kind='out' AND currency='USD' THEN amount END), 0) AS usd_out
      FROM cash_movements WHERE shift_id = ?
  `).get(open.id);
  const info = db.prepare(`
      INSERT INTO cash_movements (shift_id, kind, amount, article, note, created_by, currency)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(open.id, 'out', 20000, 'Инкассация', '', 1, 'UZS');
  const movement = db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(info.lastInsertRowid);
  assert.equal(movement.article, 'Инкассация');
  assert.equal(movement.category_id, null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM cash_movements WHERE category_id IS NULL').get().n, 3);
  // shift_report 1.2.0: платежи, движения и имя кассира смены.
  db.prepare('SELECT method, COALESCE(SUM(amount),0) s, COUNT(*) n FROM payments WHERE shift_id=? GROUP BY method').all(open.id);
  db.prepare(`
    SELECT p.paid_at, p.amount, p.method, p.usd_amount, p.fx_rate, p.change_uzs,
           i.invoice_number AS invoice, pt.full_name AS patient
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      JOIN patients pt ON pt.id = i.patient_id
     WHERE p.shift_id = ?
     ORDER BY p.paid_at DESC
  `).all(open.id);
  const movements = db.prepare('SELECT * FROM cash_movements WHERE shift_id = ? ORDER BY id DESC').all(open.id);
  assert.equal(movements.length, 3);
  assert.equal((db.prepare('SELECT full_name FROM users WHERE id = ?').get(open.cashier_id) || {}).full_name, 'Кассир Тестов');
  db.close();
});

// Маршрут /api/users без сети: роутер вызывается напрямую с req/res-заглушками.
function callRouter(router, method, url, body, user) {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, body, user, headers: {}, sessionId: 'test' };
    const res = {
      statusCode: 200,
      set() { return this; },
      status(c) { this.statusCode = c; return this; },
      json(o) { resolve({ status: this.statusCode, json: o }); return this; },
    };
    router(req, res, (err) => reject(err || new Error('маршрут не найден: ' + method + ' ' + url)));
  });
}

test('116: 1.2.0 сохраняет сотрудника — валюта оклада по умолчанию сумы', async () => {
  const db = fresh116();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin')").run();
  const admin = { id: 1, role: 'admin', extra_roles: [] };
  const router = userRoutes(db);
  const created = await callRouter(router, 'POST', '/', {
    username: 'dr.test', password: 'password2', role: 'doctor', last_name: 'Тестов', first_name: 'Тест',
    salary_type: 'fixed', salary_fixed: 5000000,
  }, admin);
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = created.json.user.id;
  assert.equal(db.prepare('SELECT salary_currency FROM users WHERE id = ?').get(id).salary_currency, 'UZS');
  const patched = await callRouter(router, 'PATCH', '/' + id, { salary_fixed: 6000000, phone: '+998900000000' }, admin);
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  assert.deepEqual(db.prepare('SELECT salary_fixed, salary_currency FROM users WHERE id = ?').get(id),
    { salary_fixed: 6000000, salary_currency: 'UZS' });
  db.close();
});

// ---- новые таблицы — только через RPC ---------------------------------------------

test('116: /api/db не достаёт новые таблицы — ни админу, ни финансисту', () => {
  for (const t of NEW_TABLES) {
    assert.equal(tableEntry(t), null, t + ' не в schema-registry');
    for (const user of [{ id: 1, role: 'admin' }, { id: 2, role: 'finance' }]) {
      for (const desc of [
        { table: t, op: 'select', columns: '*' },
        { table: t, op: 'insert', values: { note: 'x' } },
        { table: t, op: 'update', values: { note: 'x' }, filters: [{ col: 'id', op: 'eq', val: 1 }] },
        { table: t, op: 'delete', filters: [{ col: 'id', op: 'eq', val: 1 }] },
      ]) {
        assert.throws(() => compile(desc, user), (e) => e.status === 403, `${t} ${desc.op} ${user.role}`);
      }
    }
  }
});

// ---- сотрудник с финансовыми записями не удаляется --------------------------------

test('116: сотрудник с операциями или зарплатой не удаляется — отказ, а не ошибка внешнего ключа', () => {
  const db = fresh116();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin')").run();
  const ins = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, 'nurse')");
  const a = ins.run('a.fin', 'Сотрудник А').lastInsertRowid;
  const b = ins.run('b.fin', 'Сотрудник Б').lastInsertRowid;
  const c = ins.run('c.fin', 'Сотрудник В').lastInsertRowid;
  db.prepare("INSERT INTO fin_entries (day, account, direction, amount, kind, employee_id) VALUES ('2026-12-01','cash','out',100,'payout',?)").run(a);
  db.prepare("INSERT INTO payroll_months (month, confirmed_by) VALUES ('2026-12', ?)").run(b);
  db.prepare("INSERT INTO payroll_lines (month, employee_id) VALUES ('2026-12', ?)").run(c);
  const actor = { id: 1, role: 'admin' };
  const guard = (id) => staffDeleteGuard(db, db.prepare('SELECT * FROM users WHERE id = ?').get(id), actor);
  assert.deepEqual(guard(a).blocking.map((x) => x.table), ['fin_entries']);
  assert.deepEqual(guard(b).blocking.map((x) => x.table), ['payroll_months']);
  assert.deepEqual(guard(c).blocking.map((x) => x.table), ['payroll_lines']);
  db.close();
});
