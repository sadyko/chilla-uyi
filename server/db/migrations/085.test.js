// REFERRAL_SOURCE_CODE_V1 — четырёхзначный номер источника направления.
//
// Номер называют по телефону и записывают на бумаге, поэтому от него требуются
// две вещи: он не должен повторяться и не должен меняться у уже заведённого
// партнёра. Обе обеспечивает база (триггер + уникальный индекс), а не форма:
// вставок в referral_sources несколько — карточка, импорт из Excel — и считать
// «MAX + 1» на клиенте значит однажды выдать двоим один номер.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../connection.js';
import { migrate } from '../migrate.js';

const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };
const add = (db, name, code) => db.prepare(
  'INSERT INTO referral_sources (name, category' + (code !== undefined ? ', code' : '') + ') VALUES (?,?' + (code !== undefined ? ',?' : '') + ')')
  .run(...(code !== undefined ? [name, 'К', code] : [name, 'К'])).lastInsertRowid;
const codeOf = (db, id) => db.prepare('SELECT code FROM referral_sources WHERE id = ?').get(id).code;

test('нумерация начинается с 0001 и идёт подряд', () => {
  const db = fresh();
  assert.equal(codeOf(db, add(db, 'Первый')), '0001');
  assert.equal(codeOf(db, add(db, 'Второй')), '0002');
  assert.equal(codeOf(db, add(db, 'Третий')), '0003');
  db.close();
});

test('код — четыре цифры с ведущими нулями, а не «1»', () => {
  // Ведущие нули здесь не украшение: код диктуют по телефону, и «один» вместо
  // «ноль-ноль-ноль-один» — уже другая длина и другая ошибка при записи.
  const db = fresh();
  assert.match(codeOf(db, add(db, 'Первый')), /^\d{4}$/);
  db.close();
});

test('принесённый код сохраняется, а следующий продолжает от него', () => {
  // Импорт из Excel переносит прежнюю нумерацию клиники.
  const db = fresh();
  assert.equal(codeOf(db, add(db, 'Свой', '0777')), '0777');
  assert.equal(codeOf(db, add(db, 'Следующий')), '0778');
  db.close();
});

test('пустая строка вместо кода — это отсутствие кода, его добирает триггер', () => {
  const db = fresh();
  assert.equal(codeOf(db, add(db, 'Пустой', '')), '0001');
  db.close();
});

test('два источника не могут получить один номер', () => {
  const db = fresh();
  add(db, 'Первый', '0005');
  assert.throws(() => add(db, 'Второй', '0005'), /UNIQUE/i);
  db.close();
});

test('удаление источника не приводит к повторной выдаче его номера', () => {
  // Иначе номер удалённого партнёра достался бы новому, а на бумаге у
  // регистратуры он остался прежним.
  const db = fresh();
  const a = add(db, 'Первый');
  add(db, 'Второй');
  db.prepare('DELETE FROM referral_sources WHERE id = ?').run(a);
  assert.equal(codeOf(db, add(db, 'Третий')), '0003', 'счёт идёт от максимума, а не от количества');
  db.close();
});

test('нечисловой код в базе не ломает выдачу следующего', () => {
  // GLOB '[0-9][0-9][0-9][0-9]' отсекает такие строки: CAST от них даёт 0, и
  // без фильтра следующий номер выдался бы повторно.
  const db = fresh();
  add(db, 'Первый');
  db.prepare("UPDATE referral_sources SET code = 'ABCD' WHERE name = 'Первый'").run();
  add(db, 'Второй');
  assert.equal(codeOf(db, add(db, 'Третий')), '0002');
  db.close();
});

test('существующие источники пронумерованы по порядку заведения', () => {
  // Миграция считает по id: у кого карточка старше, у того номер меньше.
  const db = openDb(':memory:');
  migrate(db);
  const rows = db.prepare('SELECT id, code FROM referral_sources ORDER BY id').all();
  for (let i = 0; i < rows.length; i++) {
    assert.equal(rows[i].code, String(i + 1).padStart(4, '0'));
  }
  db.close();
});
