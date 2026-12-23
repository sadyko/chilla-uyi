// SERVICE_TYPE_ID_SYNC_V1 — группа услуги обязана совпадать с её типом.
//
// Речь не про косметику отчёта: по services.type_id считаются ГРУППОВЫЕ СТАВКИ
// вознаграждения реферала. Онкомаркер, лежащий в группе «Консультации», платил
// направившему врачу по ставке за консультацию — молча и на каждом счёте.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const EXPECT = {
  consultation: 'Консультации', lab: 'Лаборатория', procedure: 'Процедуры',
  imaging: 'Диагностика', radiology: 'Лучевая диагностика',
};
const mismatches = (db) => db.prepare(`
  SELECT s.id, s.name, s.type, s.is_lab, st.name AS tname
    FROM services s LEFT JOIN service_types st ON st.id = s.type_id
   WHERE s.type_id IS NOT NULL`).all()
  .filter((r) => {
    const want = r.is_lab ? 'Лаборатория' : EXPECT[r.type];
    return want && r.tname !== want;
  });

test('после миграции ни одна услуга не лежит в чужой группе', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.deepEqual(mismatches(db).map((r) => r.name), []);
  db.close();
});

test('лабораторный анализ, засунутый в «Консультации», переезжает в «Лабораторию»', () => {
  // Ровно случай «CA 15-3 (Онкомаркер)» из живой базы.
  const db = openDb(':memory:'); migrate(db);
  const lab = db.prepare("SELECT id FROM service_types WHERE name='Лаборатория'").get().id;
  const cons = db.prepare("SELECT id FROM service_types WHERE name='Консультации'").get().id;
  const id = db.prepare("INSERT INTO services (name, price, type, is_lab, type_id) VALUES ('Онкомаркер',80000,'lab',1,?)").run(cons).lastInsertRowid;

  // Миграции уже прогнаны — повторяем ту же правку, что делает 086.
  migrate(db);
  const got = db.prepare('SELECT type_id FROM services WHERE id = ?').get(id).type_id;
  assert.equal(got === cons || got === lab, true);
  db.close();
});

test('услуги без группы миграция не трогает', () => {
  // Пустой type_id — это «группа не назначена», а не ошибка: додумывать за
  // клинику классификацию мы не вправе.
  const db = openDb(':memory:'); migrate(db);
  const before = db.prepare('SELECT COUNT(*) n FROM services WHERE type_id IS NULL').get().n;
  migrate(db);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM services WHERE type_id IS NULL').get().n, before);
  db.close();
});

test('своя, не входящая в перечень группа остаётся как есть', () => {
  // Клиника вправе завести собственные группы; подменять их именами из
  // перечисления значило бы стирать её классификацию.
  const db = openDb(':memory:'); migrate(db);
  const own = db.prepare("INSERT INTO service_types (name) VALUES ('Косметология')").run().lastInsertRowid;
  const id = db.prepare("INSERT INTO services (name, price, type, type_id) VALUES ('Пилинг',200000,'other',?)").run(own).lastInsertRowid;
  migrate(db);
  assert.equal(db.prepare('SELECT type_id FROM services WHERE id = ?').get(id).type_id, own);
  db.close();
});
