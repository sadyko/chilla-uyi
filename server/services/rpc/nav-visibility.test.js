// NAV_VISIBILITY_V1 — видимость разделов меню.
//
// Главное, что здесь проверяется, — «Настройки» нельзя скрыть НИ ОДНИМ путём.
// Галочку в форме обойти легко: другой клиент, прямой вызов RPC, старая
// вкладка с кэшированным скриптом. А администратор, выключивший сам себе
// «Настройки», теряет единственную дверь обратно, и чинится это правкой базы
// руками — то есть вызовом того, кто умеет открывать SQLite.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { navVisibilityGet, navVisibilitySave } from './nav-visibility.js';

const ADMIN = { id: 1, role: 'admin' };
const REGISTRAR = { id: 2, role: 'registrar' };

// Пользователей заводим по-настоящему: updated_by ссылается на users(id), и
// внешний ключ поймал первую версию этого теста, которая писала несуществующий
// id. Ключ правильный — «кто выключил раздел» должно указывать на живого
// человека, иначе через месяц этот вопрос не к кому адресовать.
const fresh = () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1,'adm','x','admin'),(2,'reg','x','registrar')").run();
  return db;
};

test('по умолчанию не скрыто ничего', () => {
  const db = fresh();
  const r = navVisibilityGet(db, {}, ADMIN);
  assert.deepEqual(r.hidden, []);
  assert.deepEqual(r.always_visible, ['settings']);
});

test('админ прячет разделы, список возвращается отсортированным', () => {
  const db = fresh();
  navVisibilitySave(db, { hidden: ['labs', 'beds', 'labs'] }, ADMIN);
  assert.deepEqual(navVisibilityGet(db, {}, ADMIN).hidden, ['beds', 'labs'],
    'дубликаты схлопнуты, порядок устойчив');
});

// Ключевое правило. Молча вычищаем, а не отклоняем ошибкой: отказ заставил бы
// разбираться, что не так, ради заведомо бессмысленного действия.
test('«Настройки» скрыть нельзя — ключ вычищается из списка', () => {
  const db = fresh();
  const r = navVisibilitySave(db, { hidden: ['settings', 'labs'] }, ADMIN);
  assert.deepEqual(r.hidden, ['labs'], 'settings отброшен, остальное сохранено');
  assert.deepEqual(navVisibilityGet(db, {}, ADMIN).hidden, ['labs']);
});

test('даже если прислать ТОЛЬКО «Настройки», скрытым не станет ничего', () => {
  const db = fresh();
  navVisibilitySave(db, { hidden: ['settings'] }, ADMIN);
  assert.deepEqual(navVisibilityGet(db, {}, ADMIN).hidden, []);
});

// Это решение про всю клинику, а не про себя: регистратор, спрятавший
// «Кассу», спрятал бы её кассиру.
test('не администратор менять видимость не может', () => {
  const db = fresh();
  assert.throws(() => navVisibilitySave(db, { hidden: ['labs'] }, REGISTRAR), /администратор|403/i);
});

// Читают все вошедшие: сайдбар рисуется у каждого, и без списка он показал бы
// разделы, которые клиника выключила.
test('читать список может любой сотрудник', () => {
  const db = fresh();
  navVisibilitySave(db, { hidden: ['labs'] }, ADMIN);
  assert.deepEqual(navVisibilityGet(db, {}, REGISTRAR).hidden, ['labs']);
});

test('мусор во входных данных отклоняется, а не пишется в базу', () => {
  const db = fresh();
  assert.throws(() => navVisibilitySave(db, { hidden: 'labs' }, ADMIN), /массив/i);
  assert.throws(() => navVisibilitySave(db, { hidden: [1, 2] }, ADMIN), /строк/i);
  assert.throws(() => navVisibilitySave(db, { hidden: new Array(201).fill('x') }, ADMIN), /длинный/i);
  assert.deepEqual(navVisibilityGet(db, {}, ADMIN).hidden, [], 'база осталась нетронутой');
});

// Пустой список — это «показать всё». Отдельная кнопка «сбросить» не нужна,
// снятие всех галочек обязано работать как сброс.
test('пустой список возвращает всё обратно', () => {
  const db = fresh();
  navVisibilitySave(db, { hidden: ['labs', 'beds'] }, ADMIN);
  navVisibilitySave(db, { hidden: [] }, ADMIN);
  assert.deepEqual(navVisibilityGet(db, {}, ADMIN).hidden, []);
});
