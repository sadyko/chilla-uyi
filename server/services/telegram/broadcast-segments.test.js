// TELEGRAM_PUSH_SEGMENTS_V1 — сегменты push-рассылки: пол, возраст, давность
// визита.
//
// Самая дорогая ошибка здесь не «кому-то не дошло», а «дошло всем»: если
// выбранный фильтр не учтён в проверке «фильтров нет», рассылка молча уходит
// всей базе вместо узкой группы. Поэтому первый же тест — именно про это.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { previewAudience, LAST_VISIT_PERIODS } from './broadcast.js';

// Пациент + привязка к боту по телефону. Рассылка видит только тех, у кого
// есть и то и другое.
function add(db, { id, name, phone, gender, age, lastVisitDaysAgo }) {
  // Дата рождения — ровно N календарных лет назад и ещё сто дней.
  // Сто дней не для красоты: возраст считается делением на 365.25, а
  // календарный год в среднем 365.2425 — на семидесяти годах расхождение
  // съедает полдня и «семидесятилетний» вычисляется как 69. Запас убирает
  // зависимость теста от того, в какой день года его запустили.
  db.prepare(`INSERT INTO patients (id, full_name, phone, gender, date_of_birth)
              VALUES (?,?,?,?, date('now', ?, '-100 days'))`)
    .run(id, name, phone, gender, '-' + age + ' years');
  db.prepare('INSERT INTO telegram_links (chat_id, phone) VALUES (?,?)').run('c' + id, phone);
  if (lastVisitDaysAgo != null) {
    db.prepare(`INSERT INTO visits (patient_id, visit_date, status) VALUES (?, date('now', ?), 'arrived')`)
      .run(id, '-' + lastVisitDaysAgo + ' days');
  }
}

function seed() {
  const db = openDb(':memory:'); migrate(db);
  add(db, { id: 1, name: 'Мужчина 30, был вчера',    phone: '901110001', gender: 'male',   age: 30, lastVisitDaysAgo: 1 });
  add(db, { id: 2, name: 'Женщина 40, 100 дней',     phone: '901110002', gender: 'female', age: 40, lastVisitDaysAgo: 100 });
  add(db, { id: 3, name: 'Женщина 8, 400 дней',      phone: '901110003', gender: 'female', age: 8,  lastVisitDaysAgo: 400 });
  add(db, { id: 4, name: 'Мужчина 70, не был',       phone: '901110004', gender: 'male',   age: 70, lastVisitDaysAgo: null });
  return db;
}
const names = (db, f) => previewAudience(db, f, 50).sample.map((s) => s.name).sort();

test('без фильтров — все подключённые', () => {
  const db = seed();
  assert.equal(previewAudience(db, {}).count, 4);
});

// Если бы gender не был учтён в проверке «фильтров нет», здесь вернулись бы
// все четверо — и рассылка ушла бы всей базе.
test('фильтр в одиночку сужает выборку, а не отключается', () => {
  const db = seed();
  const p = previewAudience(db, { gender: 'female' });
  assert.equal(p.count, 2, 'только женщины');
  assert.deepEqual(names(db, { gender: 'female' }), ['Женщина 40, 100 дней', 'Женщина 8, 400 дней']);
});

test('возраст: границы включительно', () => {
  const db = seed();
  assert.deepEqual(names(db, { age_min: 18, age_max: 65 }), ['Женщина 40, 100 дней', 'Мужчина 30, был вчера']);
  assert.deepEqual(names(db, { age_max: 17 }), ['Женщина 8, 400 дней']);
  assert.deepEqual(names(db, { age_min: 70 }), ['Мужчина 70, не был']);
});

// age_min: 0 — настоящий фильтр, а не «пусто». Проверка на истинность
// отбросила бы ноль и вернула всех.
test('нулевой возраст — это фильтр, а не отсутствие фильтра', () => {
  const db = seed();
  assert.equal(previewAudience(db, { age_min: 0, age_max: 17 }).count, 1);
});

test('пять периодов давности визита', () => {
  const db = seed();
  assert.equal(LAST_VISIT_PERIODS.length, 5);
  assert.deepEqual(names(db, { last_visit: 'm1' }),  ['Мужчина 30, был вчера']);
  assert.deepEqual(names(db, { last_visit: 'm6' }),  ['Женщина 40, 100 дней', 'Мужчина 30, был вчера']);
  assert.deepEqual(names(db, { last_visit: 'y1' }),  ['Женщина 40, 100 дней', 'Мужчина 30, был вчера']);
  assert.deepEqual(names(db, { last_visit: 'over1y' }), ['Женщина 8, 400 дней']);
});

// «Не был больше года» — про того, кто когда-то был. Тот, кто не приходил
// никогда, в группу возврата не входит: возвращать его неоткуда.
test('пациент без визитов не попадает ни в один период', () => {
  const db = seed();
  for (const p of LAST_VISIT_PERIODS) {
    assert.ok(!names(db, { last_visit: p.id }).includes('Мужчина 70, не был'), p.id);
  }
});

test('фильтры складываются, а не заменяют друг друга', () => {
  const db = seed();
  assert.deepEqual(names(db, { gender: 'female', age_min: 18 }), ['Женщина 40, 100 дней']);
  assert.equal(previewAudience(db, { gender: 'male', last_visit: 'over1y' }).count, 0);
});

// Без даты рождения пациент в возрастную группу не попадает: включить его
// «на всякий случай» значит отправить детскую акцию кому угодно.
test('пациент без даты рождения не попадает в возрастную группу', () => {
  const db = seed();
  db.prepare("INSERT INTO patients (id, full_name, phone, gender, date_of_birth) VALUES (9,'Без даты','901110009','male','')").run();
  db.prepare("INSERT INTO telegram_links (chat_id, phone) VALUES ('c9','901110009')").run();
  assert.equal(previewAudience(db, {}).count, 5, 'без фильтров он в выборке');
  assert.ok(!names(db, { age_min: 0, age_max: 200 }).includes('Без даты'), 'в возрастной — нет');
});

test('неизвестный период не превращается в «всем»', () => {
  const db = seed();
  assert.equal(previewAudience(db, { last_visit: 'нет-такого' }).count, 0);
});
