// EASYMED_REVIEW website-admin-2 — карточку на сайте можно снять и поправить,
// даже когда её запись в ЕРП уже неактивна.
//
// website_content_save проверял «запись ЕРП активна» при КАЖДОМ сохранении. Отделение,
// врача или услугу, которых выключили в ЕРП после публикации, нельзя было скрыть:
// галочка «На сайте» и «Скрыть все найденные» идут через website_content_save
// (website-settings.js bulkSaveVisibility) и получали «Связанная запись ЕРП неактивна.».
// Правка карточки падала так же. Оставалось только «Удалить» — вместе с текстом.
//
// Теперь неактивная запись ЕРП отказывает только там, где карточка ВЫХОДИТ на сайт:
// новая карточка и явное published:1. Снятие и правка существующей проходят.
// Запись, которой в ЕРП нет вовсе, отказывает всегда. Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const save = (db, kind, row) => getRpc('website_content_save')(db, { kind, row }, ADMIN);
const overlay = (db, table, fkCol, fk) => db.prepare(`SELECT * FROM ${table} WHERE ${fkCol} = ?`).get(fk);

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

// Три вида с записью ЕРП: таблица оверлея, колонка ссылки, как завести запись и как её выключить.
const KINDS = {
  departments: {
    table: 'website_departments', fk: 'department_id',
    seed: (db) => db.prepare("INSERT INTO departments (name, active) VALUES ('Тестовое отделение', 1)").run().lastInsertRowid,
    deactivate: (db, id) => db.prepare('UPDATE departments SET active = 0 WHERE id = ?').run(id),
  },
  doctors: {
    table: 'website_doctors', fk: 'user_id',
    seed: (db) => db.prepare(`INSERT INTO users (username, password_hash, full_name, role, is_active, staff_type)
                              VALUES ('doc.inactive', 'x', 'Выдуманов Врач', 'doctor', 1, 'doctor')`).run().lastInsertRowid,
    deactivate: (db, id) => db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(id),
  },
  services: {
    table: 'website_services', fk: 'service_id',
    seed: (db) => db.prepare("INSERT INTO services (name, price, active) VALUES ('Тестовая услуга', 1000, 1)").run().lastInsertRowid,
    deactivate: (db, id) => db.prepare('UPDATE services SET active = 0 WHERE id = ?').run(id),
  },
};

// Опубликованная карточка, чью запись ЕРП потом выключили.
function publishedThenDeactivated(kind) {
  const k = KINDS[kind];
  const db = freshDb();
  const fk = k.seed(db);
  save(db, kind, { [k.fk]: fk, published: 1, content: { ru: { name: 'Карточка' } } });
  assert.equal(overlay(db, k.table, k.fk, fk).published, 1, 'карточка на сайте');
  k.deactivate(db, fk);
  return { db, k, fk };
}

for (const kind of Object.keys(KINDS)) {
  test(`${kind}: запись ЕРП выключена — галочка «На сайте» снимает карточку`, () => {
    const { db, k, fk } = publishedThenDeactivated(kind);
    // Ровно то, что шлёт bulkSaveVisibility для существующего оверлея: published без content.
    save(db, kind, { [k.fk]: fk, published: 0 });
    assert.equal(overlay(db, k.table, k.fk, fk).published, 0, 'карточка снята с сайта');
    db.close();
  });

  test(`${kind}: запись ЕРП выключена — карточку можно поправить`, () => {
    const { db, k, fk } = publishedThenDeactivated(kind);
    save(db, kind, { [k.fk]: fk, content: { ru: { name: 'Карточка, исправлено' } } });
    const row = overlay(db, k.table, k.fk, fk);
    assert.equal(JSON.parse(row.content).ru.name, 'Карточка, исправлено');
    db.close();
  });

  test(`${kind}: запись ЕРП выключена — снова выпустить на сайт нельзя`, () => {
    const { db, k, fk } = publishedThenDeactivated(kind);
    save(db, kind, { [k.fk]: fk, published: 0 });
    assert.throws(() => save(db, kind, { [k.fk]: fk, published: 1 }), /неактивна/);
    assert.equal(overlay(db, k.table, k.fk, fk).published, 0, 'осталась снятой');
    db.close();
  });

  test(`${kind}: на неактивную запись ЕРП новую карточку не заводят, на несуществующую — тоже`, () => {
    const k = KINDS[kind];
    const db = freshDb();
    const fk = k.seed(db);
    k.deactivate(db, fk);
    assert.throws(() => save(db, kind, { [k.fk]: fk, published: 0, content: { ru: { name: 'Новая' } } }), /неактивна/);
    assert.equal(overlay(db, k.table, k.fk, fk), undefined, 'строка не создана');
    assert.throws(() => save(db, kind, { [k.fk]: 999999, published: 0 }), /не найдена/);
    db.close();
  });
}
