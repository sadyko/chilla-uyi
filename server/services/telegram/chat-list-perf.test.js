// TELEGRAM_CHAT_LIST_BATCH_V1 — список чатов перестал сканировать картотеку
// по разу на чат.
//
// Замерено на боевой копии: telegram_chats_list шёл 2313 мс. Раздел опрашивает
// его раз в 10 секунд, better-sqlite3 синхронный — значит каждые 10 секунд
// сервер на 2,3 секунды переставал отвечать ВСЕМ, а не только чату. Причина:
// findPatientsByPhone вызывался на каждый чат (83 раза) и каждый раз проходил
// все 70 732 карточки, потому что телефоны хранятся в разных форматах и
// сравниваются шаблоном '%9%0%1%…' — такой индексом не обслужить.
//
// Здесь закрепляются ДВА свойства, и второе важнее первого: результат обязан
// совпадать с прежним посимвольно (иначе «быстрее» означало бы «неправильно»),
// а проход по patients обязан быть один независимо от числа чатов.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { findPatientsByPhone, findPatientsByPhones } from './documents.js';
import { listChats } from './chat.js';
import { repairPhoneKeys, pendingPhoneKeys } from '../../db/phone-key.js';

// Форматы, которые реально лежат в базе клиники: часть импортирована как
// сплошные цифры, часть введена руками с плюсом и пробелами.
const PATIENTS = [
  ['Алиев Азиз',      '998910000034'],
  ['Алиева Зухра',    '+998 91 000 00 34'],   // тот же номер, другой формат
  ['Каримов Ботир',   '998 90 000 00 21'],
  ['Юсупова Демия', '+998900000021'],       // тот же, что у Каримова
  ['Тошев Жасур',     '93-444-55-66'],        // без кода страны
  ['Норов Комил',     '0977778899'],          // бытовой ведущий ноль
  ['Садыков Лутфи',   '998990001122'],
  ['Без телефона',    ''],
];

function seed(chatCount) {
  const db = openDb(':memory:');
  migrate(db);
  const ins = db.prepare('INSERT INTO patients (full_name, phone, mrn, active) VALUES (?,?,?,1)');
  PATIENTS.forEach(([name, phone], i) => ins.run(name, phone, 'P-' + i));

  // Чатов заводим много и на РАЗНЫЕ номера: цена старого варианта росла
  // именно от их количества.
  const link = db.prepare(
    'INSERT INTO telegram_links (chat_id, phone, tg_name) VALUES (?,?,?)');
  const phones = ['998910000034', '998900000021', '998934445566', '998977778899', '998990001122'];
  for (let i = 0; i < chatCount; i++) {
    link.run('c' + i, phones[i % phones.length], 'Чат ' + i);
  }
  // Карточки заведены сырым INSERT (в обход db/query-compiler.js, который
  // считает ключ сам), поэтому ключи досчитываем ровно так же, как это делает
  // старт сервера. Иначе тест шёл бы по запасному пути и индекс оставался бы
  // непроверенным.
  repairPhoneKeys(db);
  return db;
}

const ids = (rows) => rows.map((r) => r.id).join(',');

test('пакетный поиск отвечает ровно то же, что и поштучный', () => {
  const db = seed(5);
  const probes = [
    '998910000034', '+998 91 000 00 34', '910000034',      // один номер в трёх видах
    '998900000021', '900000021',
    '934445566', '998934445566',
    '977778899', '0977778899',
    '998990001122',
    '', '12', null, undefined,                              // мусор и слишком короткое
    '998000000000',                                         // никого нет
  ];
  const batch = findPatientsByPhones(db, probes);
  for (const p of probes) {
    assert.equal(ids(batch.get(p) || []), ids(findPatientsByPhone(db, p)),
      'разошлось на ' + JSON.stringify(p));
  }
  db.close();
});

// Один номер — вся семья: это правило раздела, и оно не должно потеряться
// при переходе на пакетный поиск.
test('на один номер по-прежнему находится вся семья', () => {
  const db = seed(1);
  const found = findPatientsByPhones(db, ['998910000034']).get('998910000034');
  assert.deepEqual(found.map((r) => r.full_name).sort(), ['Алиев Азиз', 'Алиева Зухра']);
  db.close();
});

test('список чатов отдаёт те же карточки, что и поштучный поиск', () => {
  const db = seed(12);
  for (const chat of listChats(db, {})) {
    if (!chat.phone) continue;
    assert.equal(
      chat.patients.map((p) => p.id).join(','),
      findPatientsByPhone(db, chat.phone).map((p) => p.id).join(','),
      'чат ' + chat.chat_id);
  }
  db.close();
});

// Собственно то, ради чего всё: цена не должна расти вместе с числом чатов.
// Считаем проходы по patients, а не миллисекунды: время на слабой машине
// плавает, а «сколько раз мы прочли картотеку» — свойство кода.
function countingDb(db) {
  const scans = { patients: 0 };
  const realPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = realPrepare(sql);
    if (!/FROM patients/i.test(sql)) return st;
    const realAll = st.all.bind(st);
    st.all = (...a) => { scans.patients++; return realAll(...a); };
    return st;
  };
  return scans;
}

test('цена списка не растёт вместе с числом чатов', () => {
  const counts = [];
  for (const chatCount of [1, 10, 60]) {
    const db = seed(chatCount);
    const scans = countingDb(db);
    listChats(db, {});
    counts.push(scans.patients);
    db.close();
  }
  // Именно это свойство и чинилось: раньше было по чтению НА ЧАТ (1, 10, 60).
  assert.deepEqual(counts, [counts[0], counts[0], counts[0]],
    'число обращений к картотеке: ' + counts.join(', ') + ' — а должно не зависеть от числа чатов');
  assert.ok(counts[0] <= 2, 'и их должно быть единицы, а не десятки: ' + counts[0]);
});

// Обращение по ключу обязано ИДТИ ПО ИНДЕКСУ. Без этой проверки «быстро»
// держится на честном слове: запрос остался бы прежним по смыслу и полным по
// стоимости, а тест выше всё равно был бы зелёным.
test('поиск по номеру обслуживается индексом, а не проходом по таблице', () => {
  const db = seed(1);
  assert.equal(pendingPhoneKeys(db), 0, 'после досчёта несосчитанных ключей не остаётся');

  const plan = db.prepare(
    'EXPLAIN QUERY PLAN SELECT id FROM patients WHERE phone_local IN (?)').all('900000021')
    .map((r) => r.detail).join(' | ');
  assert.match(plan, /idx_patients_phone_local/, 'план: ' + plan);
  assert.doesNotMatch(plan, /SCAN patients/, 'план: ' + plan);
  db.close();
});

// Чат без связки тоже показывает найденных по набранному номеру кандидатов —
// и тоже не должен добавлять прохода по картотеке.
test('«ничьи» чаты не добавляют проходов по картотеке', () => {
  const db = seed(3);
  const msg = db.prepare(
    "INSERT INTO telegram_messages (chat_id, direction, text, kind) VALUES (?, 'in', ?, 'text')");
  for (let i = 0; i < 8; i++) msg.run('orphan' + i, 'Мой номер 998910000034');

  const scans = countingDb(db);
  const rows = listChats(db, {});
  assert.ok(scans.patients <= 2, '«ничьи» чаты не должны добавлять обращений: ' + scans.patients);

  const orphan = rows.find((r) => r.unlinked);
  assert.ok(orphan, '«ничьи» чаты должны быть в списке');
  assert.deepEqual(orphan.candidates.map((p) => p.name).sort(), ['Алиев Азиз', 'Алиева Зухра'],
    'подсказка по набранному номеру не должна пропасть');
  db.close();
});
