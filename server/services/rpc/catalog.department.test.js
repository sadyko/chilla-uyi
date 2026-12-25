// DEPARTMENT_CRUD_V1 — правило «удалить отделение можно, только если оно пустое».
//
// Отделения заводят по ходу дела и ошибаются в них так же, как в услугах, но
// удалить их было нечем: schema-registry не даёт глагол delete ни одной роли.
// Открыть его напрямую нельзя — на отделение ссылаются шесть таблиц, и любая
// из них превратила бы удаление либо в невнятную ошибку внешнего ключа, либо
// (если ссылки обнулять) в тихую потерю расстановки: 25 услуг вдруг без
// отделения, и никто не знает, когда это случилось.
//
// Каждая ссылающаяся таблица закреплена отдельным тестом: потеряй мы одну —
// дыра открывается молча.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { deleteDepartment, departmentDeleteCheck } from './catalog.js';

const admin     = { id: 1, role: 'admin' };
const registrar = { id: 2, role: 'registrar' };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  const dep = db.prepare("INSERT INTO departments (name, kind) VALUES ('ЛОР', 'clinical')").run().lastInsertRowid;
  return { db, dep };
}

test('пустое отделение удаляется', () => {
  const { db, dep } = seed();
  assert.equal(departmentDeleteCheck(db, { p_department_id: dep }, admin).deletable, true);

  const res = deleteDepartment(db, { p_department_id: dep }, admin);
  assert.equal(res.deleted, true);
  assert.equal(res.name, 'ЛОР');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM departments WHERE id = ?').get(dep).n, 0);
});

test('отделение с услугами удалить нельзя — и услуги остаются при нём', () => {
  const { db, dep } = seed();
  // Своя услуга — по id: миграции уже завели каталог, и «первая услуга в
  // таблице» здесь не наша.
  const svc = db.prepare('INSERT INTO services (name, price, department_id) VALUES (?,?,?)').run('Приём ЛОР', 90000, dep).lastInsertRowid;

  const chk = departmentDeleteCheck(db, { p_department_id: dep }, admin);
  assert.equal(chk.deletable, false);
  assert.deepEqual(chk.blocking.map((b) => [b.table, b.count]), [['services', 1]]);

  assert.throws(() => deleteDepartment(db, { p_department_id: dep }, admin), /услуги: 1/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM departments WHERE id = ?').get(dep).n, 1);
  assert.equal(db.prepare('SELECT department_id FROM services WHERE id = ?').get(svc).department_id, dep,
    'услуга НЕ должна остаться без отделения — обнулять чужую расстановку эта ручка права не имеет');
});

test('отделение с сотрудником удалить нельзя', () => {
  const { db, dep } = seed();
  db.prepare("INSERT INTO users (username, password_hash, full_name, role, department_id) VALUES ('doc','x','Врач','doctor',?)").run(dep);
  const chk = departmentDeleteCheck(db, { p_department_id: dep }, admin);
  assert.equal(chk.deletable, false);
  assert.deepEqual(chk.blocking.map((b) => b.table), ['users']);
});

test('отделение с должностью удалить нельзя', () => {
  const { db, dep } = seed();
  db.prepare('INSERT INTO positions (name, department_id) VALUES (?,?)').run('Медсестра', dep);
  assert.equal(departmentDeleteCheck(db, { p_department_id: dep }, admin).deletable, false);
});

test('отделение с заявкой на закупку удалить нельзя', () => {
  const { db, dep } = seed();
  db.prepare('INSERT INTO purchase_requisitions (req_number, department_id) VALUES (?,?)').run('REQ-1', dep);
  assert.equal(departmentDeleteCheck(db, { p_department_id: dep }, admin).deletable, false);
});

// EASYMED_REVIEW settings-catalog-7 — карточка отделения на сайте и заявка с сайта
// тоже ссылаются на отделение. Проверка их не видела: говорила «можно удалить», а
// DELETE падал на внешнем ключе — 500 «RPC failed.» вместо понятного отказа.
test('отделение с карточкой на сайте удалить нельзя — 409, карточка цела', () => {
  const { db, dep } = seed();
  db.prepare("INSERT INTO website_departments (department_id, slug) VALUES (?, 'lor-test')").run(dep);

  const chk = departmentDeleteCheck(db, { p_department_id: dep }, admin);
  assert.equal(chk.deletable, false, 'проверка не должна обещать удаление');
  assert.deepEqual(chk.blocking.map((b) => [b.table, b.count]), [['website_departments', 1]]);
  assert.throws(() => deleteDepartment(db, { p_department_id: dep }, admin),
    (e) => e.status === 409 && /карточка на сайте: 1/.test(e.message));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM departments WHERE id = ?').get(dep).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM website_departments WHERE department_id = ?').get(dep).n, 1);
});

test('отделение из заявки с сайта удалить нельзя — 409, а не ошибка внешнего ключа', () => {
  const { db, dep } = seed();
  db.prepare("INSERT INTO website_requests (type, full_name, phone, department_id) VALUES ('appointment','Тестов Сайт','+998900000001',?)").run(dep);

  const chk = departmentDeleteCheck(db, { p_department_id: dep }, admin);
  assert.equal(chk.deletable, false, 'проверка не должна обещать удаление');
  assert.deepEqual(chk.blocking.map((b) => [b.table, b.count]), [['website_requests', 1]]);
  assert.throws(() => deleteDepartment(db, { p_department_id: dep }, admin),
    (e) => e.status === 409 && /заявки с сайта: 1/.test(e.message));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM departments WHERE id = ?').get(dep).n, 1);
});

// Любая таблица с внешним ключом на departments.id должна держать отделение —
// иначе DELETE кончается 500. Новая такая таблица без строки здесь валит тест.
const ONE_ROW = {
  services: (db, dep) => db.prepare('INSERT INTO services (name, price, department_id) VALUES (?,?,?)').run('Проба', 1, dep),
  users: (db, dep) => db.prepare("INSERT INTO users (username, password_hash, full_name, role, department_id) VALUES ('probe','x','Пробов','doctor',?)").run(dep),
  positions: (db, dep) => db.prepare('INSERT INTO positions (name, department_id) VALUES (?,?)').run('Проба', dep),
  purchase_requisitions: (db, dep) => db.prepare('INSERT INTO purchase_requisitions (req_number, department_id) VALUES (?,?)').run('REQ-P', dep),
  website_departments: (db, dep) => db.prepare("INSERT INTO website_departments (department_id, slug) VALUES (?, 'probe')").run(dep),
  website_requests: (db, dep) => db.prepare("INSERT INTO website_requests (type, full_name, department_id) VALUES ('contact','Тестов',?)").run(dep),
};

test('каждый внешний ключ на departments.id держит отделение: 409, не FK 500', () => {
  const { db } = seed();
  const referencing = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
    .map((r) => r.name)
    .filter((t) => db.prepare(`PRAGMA foreign_key_list("${t}")`).all().some((fk) => fk.table === 'departments'))
    .sort();
  assert.deepEqual(referencing, Object.keys(ONE_ROW).sort(),
    'на departments.id ссылается таблица без строки здесь — добавьте её в DEPARTMENT_REFS и сюда');
  for (const table of Object.keys(ONE_ROW)) {
    const f = seed();
    ONE_ROW[table](f.db, f.dep);
    const chk = departmentDeleteCheck(f.db, { p_department_id: f.dep }, admin);
    assert.equal(chk.deletable, false, table + ': проверка не должна говорить «можно удалить»');
    assert.deepEqual(chk.blocking.map((b) => b.table), [table]);
    assert.throws(() => deleteDepartment(f.db, { p_department_id: f.dep }, admin), (e) => e.status === 409, table + ': 409, не FK 500');
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM departments WHERE id = ?').get(f.dep).n, 1, table + ': отделение на месте');
  }
});

test('в ответе перечислены ВСЕ держатели, а не первый попавшийся', () => {
  // Диалог показывает пользователю, что именно переносить. Один блокировщик из
  // трёх означал бы три захода: перенёс услуги — «теперь мешают сотрудники».
  const { db, dep } = seed();
  db.prepare('INSERT INTO services (name, price, department_id) VALUES (?,?,?)').run('Приём ЛОР', 90000, dep);
  db.prepare('INSERT INTO services (name, price, department_id) VALUES (?,?,?)').run('Промывание', 30000, dep);
  db.prepare("INSERT INTO users (username, password_hash, full_name, role, department_id) VALUES ('doc','x','Врач','doctor',?)").run(dep);

  const chk = departmentDeleteCheck(db, { p_department_id: dep }, admin);
  assert.deepEqual(chk.blocking.map((b) => [b.label, b.count]), [['услуги', 2], ['сотрудники', 1]]);
});

test('освободившееся отделение удаляется', () => {
  const { db, dep } = seed();
  const svc = db.prepare('INSERT INTO services (name, price, department_id) VALUES (?,?,?)').run('Приём ЛОР', 90000, dep).lastInsertRowid;
  assert.equal(departmentDeleteCheck(db, { p_department_id: dep }, admin).deletable, false);

  db.prepare('UPDATE services SET department_id = NULL WHERE id = ?').run(svc);
  assert.equal(departmentDeleteCheck(db, { p_department_id: dep }, admin).deletable, true);
  assert.equal(deleteDepartment(db, { p_department_id: dep }, admin).deleted, true);
});

test('удалять и проверять может только администратор', () => {
  const { db, dep } = seed();
  assert.throws(() => deleteDepartment(db, { p_department_id: dep }, registrar), /администратор/);
  assert.throws(() => departmentDeleteCheck(db, { p_department_id: dep }, registrar), /администратор/);
  assert.throws(() => deleteDepartment(db, { p_department_id: dep }, null), /администратор/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM departments WHERE id = ?').get(dep).n, 1);
});

test('несуществующее и кривое отделение отвечают понятно, а не падают', () => {
  const { db } = seed();
  assert.throws(() => deleteDepartment(db, { p_department_id: 9999 }, admin), /не найдено/);
  for (const bad of [{}, { p_department_id: 0 }, { p_department_id: -1 }, { p_department_id: 'ЛОР' }]) {
    assert.throws(() => deleteDepartment(db, bad, admin), /positive integer/);
  }
});

test('удаление одного отделения не задевает соседние', () => {
  const { db, dep } = seed();
  const other = db.prepare("INSERT INTO departments (name, kind) VALUES ('Гинекология','clinical')").run().lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (name, price, department_id) VALUES (?,?,?)').run('УЗИ', 70000, other).lastInsertRowid;

  assert.equal(deleteDepartment(db, { p_department_id: dep }, admin).deleted, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM departments WHERE id = ?').get(other).n, 1);
  assert.equal(db.prepare('SELECT department_id FROM services WHERE id = ?').get(svc).department_id, other);
});
