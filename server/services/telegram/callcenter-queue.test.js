// TELEGRAM_CALLCENTER_TAB_V1 — очередь колл-центра.
//
// Вкладка отвечает на один вопрос: кто просил живого человека и до сих пор его
// не получил. Поэтому проверяется не «фильтр отработал», а границы: бот сам
// себя в очередь не ставит, а ответ оператора её очищает.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { listChats } from './chat.js';
import { BTN_ASK, BTN_DOCS, logMessage } from './flow.js';

const CHAT = '500';

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,'op','x','Оператор','callcenter')").run();
  db.prepare("INSERT INTO patients (full_name, phone, mrn) VALUES ('Алиев А.','+998900000021','P-1')").run();
  db.prepare("INSERT INTO telegram_links (chat_id, phone, tg_name) VALUES (?,'998900000021','Алишер')").run(CHAT);
  return db;
}
const queue = (db) => listChats(db, {}).filter((c) => c.needs_reply).map((c) => c.chat_id);

test('нажал «Написать в клинику» — попал в очередь оператора', () => {
  const db = seed();
  logMessage(db, CHAT, 'in', BTN_ASK);
  assert.deepEqual(queue(db), [CHAT]);
  db.close();
});

test('написал СЛОВАМИ, не нажимая кнопок, — тоже в очереди', () => {
  const db = seed();
  // Так пишет большинство: человек не ищет кнопку, он просто спрашивает.
  logMessage(db, CHAT, 'in', 'Kecha 27-avgustdagi UZI natijasini yuboring');
  assert.deepEqual(queue(db), [CHAT]);
  db.close();
});

test('набранные вручную фамилия и номер — это тоже обращение', () => {
  const db = seed();
  logMessage(db, '901', 'in', 'Testova Namuna');
  logMessage(db, '902', 'in', '+998910000037');
  assert.deepEqual(queue(db).sort(), ['901', '902'], 'боту это ни о чём — значит нужен человек');
  db.close();
});

test('/start и «Мои документы» в очередь НЕ идут — это работа бота', () => {
  const db = seed();
  logMessage(db, CHAT, 'in', '/start');
  logMessage(db, CHAT, 'in', BTN_DOCS);
  logMessage(db, CHAT, 'in', '/help');
  assert.deepEqual(queue(db), [], 'открыл бота — это ещё не обращение');
  db.close();
});

test('служебные отметки о нажатиях кнопок очередь не наполняют', () => {
  const db = seed();
  // TELEGRAM_BUTTON_UNREAD_V1 пишет действия пациента входящими строками. Они
  // нужны в переписке, но живого ответа не требуют.
  logMessage(db, CHAT, 'in', '📱 Подключился к клинике · +998900000021');
  logMessage(db, CHAT, 'in', '▶️ Выбрал пациента: Алиев А.');
  logMessage(db, CHAT, 'in', '▶️ Запросил документ: lab:1');
  assert.deepEqual(queue(db), []);
  db.close();
});

test('ответ ОПЕРАТОРА убирает чат из очереди, ответ бота — нет', () => {
  const db = seed();
  logMessage(db, CHAT, 'in', BTN_ASK);
  // Автоответ бота: sent_by пустой. Очередь он очищать не должен, иначе она
  // опустошалась бы сама через секунду после обращения.
  logMessage(db, CHAT, 'out', 'Напишите ваш вопрос', { kind: 'system' });
  assert.deepEqual(queue(db), [CHAT], 'автоответчик — не ответ');

  logMessage(db, CHAT, 'out', 'Здравствуйте, слушаю вас', { sentBy: 1 });
  assert.deepEqual(queue(db), [], 'оператор ответил — вопрос закрыт');
  db.close();
});

test('написал ПОВТОРНО после ответа — снова в очереди', () => {
  const db = seed();
  logMessage(db, CHAT, 'in', BTN_ASK);
  logMessage(db, CHAT, 'out', 'Здравствуйте', { sentBy: 1 });
  assert.deepEqual(queue(db), []);

  logMessage(db, CHAT, 'in', BTN_ASK);
  assert.deepEqual(queue(db), [CHAT], 'старый ответ не закрывает новое обращение');
  db.close();
});

test('чат без связки тоже попадает в очередь, если просил оператора', () => {
  const db = seed();
  // TELEGRAM_ORPHAN_CHAT_V1 — писать боту можно и не поделившись номером.
  logMessage(db, '900', 'in', BTN_ASK);
  const row = listChats(db, {}).find((c) => c.chat_id === '900');
  assert.ok(row, 'ничей чат виден в списке');
  assert.equal(row.needs_reply, true);
  assert.equal(row.unlinked, true);
  db.close();
});

test('чат без карты, который только нажал /start, в очередь не идёт', () => {
  const db = seed();
  logMessage(db, '901', 'in', '/start');
  const row = listChats(db, {}).find((c) => c.chat_id === '901');
  assert.equal(row.unlinked, true, 'карты у него нет…');
  assert.equal(row.needs_reply, false, '…но и оператора он не просил');
  db.close();
});
