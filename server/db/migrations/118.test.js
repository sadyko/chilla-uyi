// PAYROLL_LOG_V1 — миграция 118: журнал зарплаты (payroll_log). Только
// добавления: 1.2.0 о таблице не знает и работает как работал; /api/db её не
// отдаёт (как остальные финансовые таблицы); сотрудник с записями журнала не
// удаляется — отказ 409, а не ошибка внешнего ключа. Отмена выплаты пишется в
// журнал триггером: сам отказ живёт в ветке кассы денег (fin_entry_void), её не трогаем.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';
import { compile } from '../query-compiler.js';
import { tableEntry } from '../schema-registry.js';
import { cashMove, ensureOpenShift } from '../../services/rpc/cashier.js';
import { userRoutes, staffDeleteGuard } from '../../routes/users.js';
import { voidEntries } from '../../services/finance/ledger.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);

// Прогнать только миграции, имя которых пропускает keep (приём 116.test.js).
function migrateOnly(db, keep) {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'mig118-'));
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
const fresh118 = () => migrateOnly(openDb(':memory:'), (x) => x <= '118_payroll_log.sql');

test('118: журнал зарплаты — колонки, индекс по сотруднику и времени, триггер отмены выплаты', () => {
  const db = fresh118();
  assert.ok(db.prepare("SELECT 1 FROM schema_migrations WHERE name = '118_payroll_log.sql'").get());
  assert.deepEqual(cols(db, 'payroll_log'), ['id', 'at', 'user_id', 'employee_id', 'month', 'action', 'before_json', 'after_json']);
  const idx = db.prepare("SELECT name FROM pragma_index_list('payroll_log')").all().map((r) => r.name);
  assert.ok(idx.includes('idx_payroll_log_employee'), idx.join(','));
  assert.deepEqual(db.prepare("SELECT name FROM pragma_index_info('idx_payroll_log_employee')").all().map((r) => r.name), ['employee_id', 'at']);
  const fks = db.prepare("SELECT \"from\", \"table\" FROM pragma_foreign_key_list('payroll_log')").all().map((r) => r.from + '→' + r.table).sort();
  assert.deepEqual(fks, ['employee_id→users', 'user_id→users']);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'payroll_log_payout_void'").get());
  db.prepare("INSERT INTO payroll_log (action) VALUES ('fill')").run();
  assert.match(db.prepare('SELECT at FROM payroll_log').get().at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, 'время — как у fin_entries.created_at');
  assert.throws(() => db.prepare("INSERT INTO payroll_log (action) VALUES ('nonsense')").run(), /CHECK/);
  db.close();
});

test('118: 1.2.0 работает как работал — сотрудники, касса, удаление сотрудника без записей', async () => {
  const db = fresh118();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin')").run();
  // Ровно то, что пишут POST и PATCH /api/users 1.2.0: без salary_currency и без журнала.
  const c = ['username', 'password_hash', 'full_name', 'role', 'salary_type', 'salary_fixed', 'salary_percent', 'staff_type', 'is_doctor'];
  db.prepare(`INSERT INTO users (${c.join(',')}) VALUES (${c.map(() => '?').join(',')})`).run('old.user', 'h', 'Тестов Тест', 'doctor', 'fixed', 500, 0, 'doctor', 1);
  db.prepare(`UPDATE users SET full_name = COALESCE(?, full_name), salary_fixed = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
              WHERE username = ?`).run(null, 600, 'old.user');
  assert.deepEqual(db.prepare("SELECT salary_fixed, salary_currency FROM users WHERE username = 'old.user'").get(), { salary_fixed: 600, salary_currency: 'UZS' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_log').get().n, 0, 'старый код журнал не пишет и не ломается о него');
  // Касса 1.2.0 — одной строкой article.
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (3,'k','x','Кассир Тестов','cashier')").run();
  const cashier = { id: 3, role: 'cashier', extra_roles: [] };
  ensureOpenShift(db, cashier);
  assert.equal(cashMove(db, { kind: 'in', amount: 20000, article: 'Прочее' }, cashier).movement.article, 'Прочее');
  // Удаление сотрудника без записей — как было.
  const id = db.prepare("SELECT id FROM users WHERE username = 'old.user'").get().id;
  assert.equal(staffDeleteGuard(db, db.prepare('SELECT * FROM users WHERE id = ?').get(id), { id: 1, role: 'admin' }).ok, true);
  db.close();
});

test('118: /api/db журнал зарплаты не отдаёт — ни админу, ни финансисту', () => {
  assert.equal(tableEntry('payroll_log'), null, 'payroll_log не в schema-registry');
  for (const user of [{ id: 1, role: 'admin' }, { id: 2, role: 'finance' }]) {
    for (const desc of [
      { table: 'payroll_log', op: 'select', columns: '*' },
      { table: 'payroll_log', op: 'insert', values: { action: 'fill' } },
      { table: 'payroll_log', op: 'update', values: { action: 'fill' }, filters: [{ col: 'id', op: 'eq', val: 1 }] },
      { table: 'payroll_log', op: 'delete', filters: [{ col: 'id', op: 'eq', val: 1 }] },
    ]) {
      assert.throws(() => compile(desc, user), (e) => e.status === 403, `${desc.op} ${user.role}`);
    }
  }
});

test('118: сотрудник с записями журнала — кто менял и о ком — не удаляется: отказ 409', async () => {
  const db = fresh118();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'boss','x','Админ Тестов','admin')").run();
  const ins = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, 'nurse')");
  const who = ins.run('a.log', 'Сотрудник А').lastInsertRowid;
  const about = ins.run('b.log', 'Сотрудник Б').lastInsertRowid;
  db.prepare("INSERT INTO payroll_log (user_id, employee_id, action) VALUES (?, ?, 'terms')").run(who, about);
  const actor = { id: 1, role: 'admin', extra_roles: [] };
  const guard = (id) => staffDeleteGuard(db, db.prepare('SELECT * FROM users WHERE id = ?').get(id), actor);
  assert.deepEqual(guard(who).blocking.map((x) => x.table), ['payroll_log']);
  assert.deepEqual(guard(about).blocking.map((x) => x.table), ['payroll_log']);
  const res = await new Promise((resolve, reject) => {
    const r = { statusCode: 200, set() { return this; }, status(c) { this.statusCode = c; return this; }, json(o) { resolve({ status: this.statusCode, json: o }); return this; } };
    userRoutes(db)({ method: 'DELETE', url: '/' + about, originalUrl: '/' + about, body: {}, user: actor, headers: {}, sessionId: 't' }, r, reject);
  });
  assert.equal(res.status, 409);
  assert.match(res.json.error.message, /журнал зарплаты: 1/);
  assert.ok(db.prepare('SELECT 1 FROM users WHERE id = ?').get(about), 'не удалён');
  db.close();
});

test('118: отмена выплаты пишет одну строку журнала — кто отменил и почему; другое не пишет', () => {
  const db = fresh118();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (2,'fin','x','Финансист Тестов','finance'), (10,'n','x','Окладов Тест','nurse')").run();
  const cat = (code) => db.prepare('SELECT id FROM fin_categories WHERE system_code = ?').get(code).id;
  const add = db.prepare(`INSERT INTO fin_entries (day, account, currency, direction, amount, kind, category_id, employee_id, payroll_month)
                           VALUES ('2026-11-30', 'cash', 'UZS', 'out', ?, ?, ?, ?, ?) RETURNING id`);
  const payout = add.get(250000, 'payout', cat('payout_advance'), 10, '2026-11').id;
  const other = add.get(1000, 'expense', 16, null, null).id;
  const fin = { id: 2, role: 'finance', extra_roles: [] };
  assert.equal(voidEntries(db, { id: payout }, fin, 'ошибка суммы'), 1);
  assert.equal(voidEntries(db, { id: other }, fin, 'не та статья'), 1);
  assert.equal(voidEntries(db, { id: payout }, fin, 'ещё раз'), 0, 'уже отменённую второй раз не отменить');
  const rows = db.prepare('SELECT user_id, employee_id, month, action, before_json, after_json FROM payroll_log').all();
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], before_json: JSON.parse(rows[0].before_json), after_json: JSON.parse(rows[0].after_json) }, {
    user_id: 2, employee_id: 10, month: '2026-11', action: 'void',
    before_json: { id: payout, type: 'advance', amount: 250000, currency: 'UZS', account: 'cash' },
    after_json: { reason: 'ошибка суммы' },
  });
  db.close();
});
