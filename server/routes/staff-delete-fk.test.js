// STAFF_DELETE_FK_V1 — проверка «можно ли удалить сотрудника» знает КАЖДУЮ таблицу,
// которая ссылается на users.
//
// Список STAFF_HISTORY_REFS вели руками, и 27 ссылок 1.3.0 в него не попали
// (направления медпредставителя, фонды, Telegram, сайт, формы госпитализации, …).
// Окно говорило «можно удалить», а удаление падало на внешнем ключе с «Server error.».
// Теперь: (1) у каждой ссылки на users есть строка в одном из двух списков (тест ниже
// ловит новую таблицу без неё); (2) ссылку, которой в списках нет, проверка всё равно
// находит по PRAGMA foreign_key_list; (3) если база всё же отказала по внешнему ключу,
// ответ — 409 с причиной по-русски, а не 500.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';
import * as users from './users.js';
import { STRINGS } from '../../public/js/admin/i18n-strings.js';

function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
    .run('boss', hashPassword('password1'), 'Boss', 'admin');
  return new Promise((resolve) => {
    const server = createApp(db).listen(0, '127.0.0.1', () => {
      resolve({ db, server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function loginAdmin(base) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'boss', password: 'password1' }),
  });
  assert.equal(res.status, 200);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function call(base, cookie, path, method = 'GET') {
  const res = await fetch(base + '/api/users' + path, { method, headers: { Cookie: cookie } });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const addUser = (db, username, role) =>
  db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, ?)")
    .run(username, 'Тестов ' + username, role).lastInsertRowid;

test('медпредставитель с закреплёнными врачами: проверка говорит «нельзя», удаление — 409, не 500', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await loginAdmin(base);
  const rep = addUser(db, 'rep.one', 'medrep');
  db.prepare("INSERT INTO referral_sources (name, medrep_user_id, created_by_user_id) VALUES ('Др. Выдуманов', ?, ?)").run(rep, rep);

  const chk = await call(base, cookie, `/${rep}/delete-check`);
  assert.equal(chk.status, 200);
  assert.equal(chk.json.deletable, false, JSON.stringify(chk.json));
  assert.deepEqual(chk.json.blocking.map((b) => [b.table, b.count]), [['referral_sources', 1]]);
  assert.ok(chk.json.blocking[0].label && /[а-я]/.test(chk.json.blocking[0].label), 'подпись по-русски');

  const del = await call(base, cookie, `/${rep}`, 'DELETE');
  assert.equal(del.status, 409, JSON.stringify(del.json));
  assert.match(del.json.error.message, /Отключите/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(rep).n, 1);
});

test('менеджер фондов, открывший случай, тоже не удаляется', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await loginAdmin(base);
  const fm = addUser(db, 'fund.one', 'fund_manager');
  const pid = db.prepare("INSERT INTO patients (full_name) VALUES ('Выдуманов Пациент')").run().lastInsertRowid;
  db.prepare("INSERT INTO fund_cases (patient_id, fund, created_by) VALUES (?, 'vaqf', ?)").run(pid, fm);

  const chk = await call(base, cookie, `/${fm}/delete-check`);
  assert.equal(chk.json.deletable, false, JSON.stringify(chk.json));
  assert.deepEqual(chk.json.blocking.map((b) => b.table), ['fund_cases']);
  const del = await call(base, cookie, `/${fm}`, 'DELETE');
  assert.equal(del.status, 409, JSON.stringify(del.json));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(fm).n, 1);
});

test('каждая ссылка на users в базе 1.3.0 есть в одном из списков', () => {
  assert.ok(Array.isArray(users.STAFF_HISTORY_REFS) && Array.isArray(users.STAFF_CONFIG_REFS), 'списки экспортированы');
  const db = openDb(':memory:');
  migrate(db);
  const listed = new Set([...users.STAFF_HISTORY_REFS, ...users.STAFF_CONFIG_REFS]
    .flatMap((r) => r.columns.map((c) => `${r.table}.${c}`)));
  const missing = [];
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list("${name}")`).all()) {
      if (fk.table !== 'users' || fk.on_delete === 'CASCADE' || fk.on_delete === 'SET NULL') continue;
      if (!listed.has(`${name}.${fk.from}`)) missing.push(`${name}.${fk.from}`);
    }
  }
  db.close();
  assert.deepEqual(missing, []);
  for (const r of users.STAFF_HISTORY_REFS) assert.ok(/[а-яё]/i.test(r.label), `${r.table}: подпись по-русски`);
});

test('ссылку, которой нет в списках, проверка находит сама', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await loginAdmin(base);
  const emp = addUser(db, 'n.extra', 'nurse');
  db.exec('CREATE TABLE extra_journal (id INTEGER PRIMARY KEY, author INTEGER REFERENCES users(id))');
  db.prepare('INSERT INTO extra_journal (author) VALUES (?)').run(emp);

  const chk = await call(base, cookie, `/${emp}/delete-check`);
  assert.equal(chk.json.deletable, false, JSON.stringify(chk.json));
  assert.deepEqual(chk.json.blocking.map((b) => [b.table, b.count]), [['extra_journal', 1]]);
  const del = await call(base, cookie, `/${emp}`, 'DELETE');
  assert.equal(del.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(emp).n, 1);
});

test('отказ базы по внешнему ключу при удалении — 409 с причиной по-русски, сотрудник цел', async (t) => {
  const { db, server, base } = await startServer();
  t.after(() => { server.close(); db.close(); });
  const cookie = await loginAdmin(base);
  const emp = addUser(db, 'n.race', 'nurse');
  // Строка, ссылающаяся на сотрудника, появляется уже внутри удаления (как если бы её
  // записали между проверкой и удалением): проверка её не видела, база откажет.
  db.exec(`CREATE TABLE late_ref (id INTEGER PRIMARY KEY, who INTEGER REFERENCES users(id));
           CREATE TRIGGER late_ref_on_delete BEFORE DELETE ON users BEGIN
             INSERT INTO late_ref (who) VALUES (999999);
           END;`);

  const del = await call(base, cookie, `/${emp}`, 'DELETE');
  assert.equal(del.status, 409, JSON.stringify(del.json));
  assert.equal(del.json.error.code, 'conflict');
  assert.match(del.json.error.message, /Отключите/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(emp).n, 1);
  const e = STRINGS[del.json.error.message];
  assert.ok(e && e.en && e.uz && e.ru === del.json.error.message, 'причина есть в словаре (en, uz)');
  assert.ok(!/['\u0400-\u04ff]/.test(e.uz), 'uz: без прямого апострофа и кириллицы');
});
