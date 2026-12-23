// WEBSITE_DOCTOR_CARD_V1 — галочка «Показывать на сайте» из карточки сотрудника.
//
// Проверяется РЕЗУЛЬТАТ, а не способ: видимость, выставленная в карточке
// сотрудника, доходит до сайта. Способ сейчас меняется — website_content_save
// учится принимать явный published, чтобы массовое включение услуг стоило один
// вызов на строку вместо двух, — и тест, приколоченный к способу, упал бы на
// этой смене, не сообщив ни о какой настоящей поломке.
//
// Карточка зовёт save с явным published — одной записью. Раньше вызовов было
// два (save не умел публиковать), и тест, приколоченный к способу, упал бы на
// этой смене, не сообщив ни о какой настоящей поломке. Проверяется итог, и
// поэтому смену контракта он пережил без правок.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { websiteContentSave, websiteContentPublish, websiteContentList } from './website-content.js';

const ADMIN = { id: 1, role: 'admin' };

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, is_active) VALUES (1,'a','x','Админ','admin',0,1)").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_doctor, is_active) VALUES (31,'d','x','Врач УЗИ','doctor',1,1)").run();
  return db;
}
const save = (db, row) => websiteContentSave(db, { kind: 'doctors', row }, ADMIN);
const rowOf = (db) => websiteContentList(db, { kind: 'doctors' }, ADMIN).rows[0];

// Ровно то, что делает карточка сотрудника: ОДИН вызов с явным published.
const saveFromStaffCard = (db, { published, ...row }) =>
  save(db, { user_id: 31, published: published ? 1 : 0, content: { ru: { name: 'Врач УЗИ' } }, ...row }).id;

test('галочка в карточке сотрудника выводит врача на сайт', () => {
  const db = seed();
  saveFromStaffCard(db, { published: true });
  assert.equal(rowOf(db).published, 1);
  db.close();
});

test('без галочки врач заводится, но на сайте не показывается', () => {
  const db = seed();
  saveFromStaffCard(db, { published: false });
  const r = rowOf(db);
  assert.equal(r.published, 0, 'черновик заведён, но публике не виден');
  assert.ok(r.id, 'карточка при этом существует — её можно заполнить и включить позже');
  db.close();
});

test('снятие галочки убирает врача с сайта', () => {
  const db = seed();
  saveFromStaffCard(db, { published: true });
  saveFromStaffCard(db, { published: false });
  assert.equal(rowOf(db).published, 0);
  db.close();
});

test('переключатель на экране «Сайт» и галочка в карточке — про одно и то же', () => {
  const db = seed();
  const id = saveFromStaffCard(db, { published: true });
  // Тот же оверлей снимает с публикации экран сайта своим RPC: два места
  // управляют одной строкой, и разойтись они не должны.
  websiteContentPublish(db, { kind: 'doctors', id, published: 0 }, ADMIN);
  assert.equal(rowOf(db).published, 0);
  saveFromStaffCard(db, { published: true });
  assert.equal(rowOf(db).published, 1);
  db.close();
});

test('повторное сохранение карточки не сбрасывает видимость', () => {
  const db = seed();
  const { id } = save(db, { user_id: 31, content: { ru: { name: 'Врач УЗИ' } } });
  websiteContentPublish(db, { kind: 'doctors', id, published: 1 }, ADMIN);

  // Кадровик поправил стаж и сохранил сотрудника ещё раз.
  save(db, { user_id: 31, experience_years: 12, content: { ru: { name: 'Врач УЗИ' } } });
  const r = rowOf(db);
  assert.equal(r.published, 1, 'иначе правка стажа молча снимала бы врача с сайта');
  assert.equal(r.experience_years, 12);
  db.close();
});

test('оверлей один на врача — второе сохранение правит ту же строку', () => {
  const db = seed();
  const a = save(db, { user_id: 31, content: { ru: { name: 'Врач УЗИ' } } });
  const b = save(db, { user_id: 31, content: { ru: { name: 'Врач УЗИ' } } });
  assert.equal(a.id, b.id);
  assert.equal(websiteContentList(db, { kind: 'doctors' }, ADMIN).rows.length, 1);
  db.close();
});

test('имя из карточки даёт человеческий slug, а не user_id-31', () => {
  const db = seed();
  save(db, { user_id: 31, content: { ru: { name: 'Эрегитов Умиджон' } } });
  assert.notEqual(rowOf(db).slug, 'user_id-31');
  assert.ok(rowOf(db).slug.length > 0);
  db.close();
});

test('неактивного сотрудника на сайт не заводят', () => {
  const db = seed();
  db.prepare('UPDATE users SET is_active = 0 WHERE id = 31').run();
  assert.throws(() => save(db, { user_id: 31, content: { ru: { name: 'Врач' } } }),
    (e) => /неактивна/i.test(e.message));
  db.close();
});
