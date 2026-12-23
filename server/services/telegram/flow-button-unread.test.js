// TELEGRAM_BUTTON_UNREAD_V1 — действия пациента видны в переписке.
//
// «Чат с пациентами» существует затем, чтобы клиника видела, что человек
// делает. Два действия из него выпадали: подключение к клинике (карточка
// контакта — у неё нет поля text) и нажатие inline-кнопки (приходит не
// сообщением, а callback_query). В обоих случаях оператор видел ответ бота на
// действие, которого будто не было, и непрочитанного не появлялось.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { handleUpdate } from './flow.js';
import { unreadTotal, chatMessages, listChats } from './chat.js';

const TOKEN = 'x';
const PHONE = '+998 90 000 00 21';
const CHAT = 777;

function harness() {
  const sent = [];
  const deps = {
    fetchImpl: async (url, opts) => {
      let params = {};
      try { params = JSON.parse(opts.body); } catch { params = {}; }
      sent.push({ method: String(url).split('/').pop(), params });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    },
  };
  return { sent, deps };
}

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO patients (full_name, phone, mrn) VALUES (?,?,?)').run('Алиев Алишер', PHONE, 'P-1');
  return db;
}

const share = (chatId = CHAT, id = 500) => ({
  message: {
    chat: { id: chatId }, from: { id, first_name: 'Алишер' },
    contact: { phone_number: PHONE, user_id: id, first_name: 'Алишер' },
  },
});
const incoming = (db, chatId = CHAT) =>
  chatMessages(db, String(chatId)).messages.filter((m) => m.direction === 'in');

test('подключение к клинике видно в переписке и считается непрочитанным', async () => {
  const db = seed();
  const { deps } = harness();
  assert.equal(unreadTotal(db), 0);

  await handleUpdate(db, TOKEN, share(), deps);

  const rows = incoming(db);
  assert.equal(rows.length, 1, 'нажали «поделиться номером» — в чате должна быть строка');
  assert.match(rows[0].text, /Подключился к клинике/);
  assert.match(rows[0].text, /998900000021/, 'видно, каким номером подключились');
  assert.equal(rows[0].read_at, null);
  assert.equal(unreadTotal(db), 1, 'оператор обязан это увидеть');
  db.close();
});

test('подключение чужой карточкой контакта тоже остаётся следом', async () => {
  const db = seed();
  const { deps } = harness();
  // Пересланный контакт: отправитель 500, владелец номера 999. Доступ бот не
  // даст (это проверяет flow.test.js), но попытка должна быть видна клинике.
  await handleUpdate(db, TOKEN, {
    message: {
      chat: { id: CHAT }, from: { id: 500, first_name: 'Чужой' },
      contact: { phone_number: PHONE, user_id: 999 },
    },
  }, deps);

  assert.equal(incoming(db).length, 1);
  assert.equal(unreadTotal(db), 1);
  db.close();
});

test('нажатие inline-кнопки записывается словами, с именем пациента', async () => {
  const db = seed();
  const { deps } = harness();
  await handleUpdate(db, TOKEN, share(), deps);          // подключились
  const before = unreadTotal(db);

  const patientId = db.prepare("SELECT id FROM patients WHERE mrn='P-1'").get().id;
  await handleUpdate(db, TOKEN, {
    callback_query: { id: 'cb1', data: 'p:' + patientId, message: { chat: { id: CHAT } } },
  }, deps);

  const rows = incoming(db);
  assert.match(rows[rows.length - 1].text, /Выбрал пациента: Алиев Алишер/);
  assert.equal(unreadTotal(db), before + 1, 'нажатие — тоже непрочитанное');
  db.close();
});

test('кнопка с ЧУЖИМ идентификатором не выдаёт чужое имя', async () => {
  const db = seed();
  const { deps } = harness();
  db.prepare('INSERT INTO patients (full_name, phone, mrn) VALUES (?,?,?)')
    .run('Каримов Пулат', '+998 91 444 55 66', 'P-9');
  await handleUpdate(db, TOKEN, share(), deps);

  const foreign = db.prepare("SELECT id FROM patients WHERE mrn='P-9'").get().id;
  await handleUpdate(db, TOKEN, {
    callback_query: { id: 'cb2', data: 'p:' + foreign, message: { chat: { id: CHAT } } },
  }, deps);

  const last = incoming(db).pop();
  assert.match(last.text, /карта недоступна/);
  assert.doesNotMatch(last.text, /Каримов/, 'чужое имя не подставляется даже в журнал');
  db.close();
});

test('запрос документа кнопкой тоже виден', async () => {
  const db = seed();
  const { deps } = harness();
  await handleUpdate(db, TOKEN, share(), deps);
  const patientId = db.prepare("SELECT id FROM patients WHERE mrn='P-1'").get().id;

  await handleUpdate(db, TOKEN, {
    callback_query: { id: 'cb3', data: 'g:' + patientId + ':lab:42', message: { chat: { id: CHAT } } },
  }, deps);

  assert.match(incoming(db).pop().text, /Запросил документ: lab:42/);
  db.close();
});

test('чат с нажатиями поднимается наверх списка как непрочитанный', async () => {
  const db = seed();
  const { deps } = harness();
  // Более свежий чат, где всё прочитано.
  db.prepare("INSERT INTO telegram_links (chat_id, phone, tg_name) VALUES ('900','998900000000','Прочитанный')").run();
  db.prepare(`INSERT INTO telegram_messages (chat_id, direction, kind, text, created_at, read_at)
              VALUES ('900','in','text','привет','2099-01-01T10:00:00Z','2099-01-01T10:00:00Z')`).run();

  await handleUpdate(db, TOKEN, share(), deps);

  // TELEGRAM_UNREAD_FIRST_V1 — непрочитанное вперёд даты.
  assert.equal(listChats(db, {})[0].chat_id, String(CHAT));
  db.close();
});
