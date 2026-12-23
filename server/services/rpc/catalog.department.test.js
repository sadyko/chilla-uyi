// DEPARTMENT_CRUD_V1 — правило «удалить отделение можно, только если оно пустое».
//
// Отделения заводят по ходу дела и ошибаются в них так же, как в услугах, но
// удалить их было нечем: schema-registry не даёт глагол delete ни одной роли.
// Открыть его напрямую нельзя — на отделение ссылаются четыре таблицы, и любая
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
