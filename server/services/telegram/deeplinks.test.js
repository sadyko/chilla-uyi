// TELEGRAM_DEEPLINK_V1 — реклама ведёт в конкретный разговор, а не «в бот».
//
// Главное, что здесь закрепляется: человек по объявлению получает то, за чем
// пришёл, НЕ подтверждая номер телефона. До этой правки `/start price` вообще
// не опознавался как /start (сравнивалась вся строка), и даже опознайся он —
// гейт «поделитесь номером» стоял выше и отвечал бы первым. Реклама вела на
// требование, не имеющее отношения к вопросу о цене.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { handleUpdate } from './flow.js';
import { findDeeplink, createLead, rememberLead, takeLead, parseCallback } from './deeplinks.js';
import { parseButtons, STEP_MAX_DEPTH } from '../../../public/js/shared/deeplink.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Файл ответа ищется в папке данных — ровно как в deeplinks.js (EASYMED_DATA_DIR читается при вызове).
// Настоящую data/ клиники тест не трогает.
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'em-deeplinks-'));
process.env.EASYMED_DATA_DIR = DATA;
fs.mkdirSync(path.join(DATA, 'storage'), { recursive: true });

const TOKEN = 'x';

function harness() {
  const sent = [];
  const deps = {
    fetchImpl: async (url, opts) => {
      const method = String(url).split('/').pop();
      let params = {};
      try { params = JSON.parse(opts.body); } catch { params = { multipart: true }; }
      sent.push({ method, params });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    },
  };
  return {
    sent, deps,
    texts: () => sent.filter((s) => s.method === 'sendMessage').map((s) => s.params.text),
    last: () => sent.filter((s) => s.method === 'sendMessage').slice(-1)[0],
  };
}

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  return db;
}

function link(db, { key = 'price', title = 'Цена пакетов', ru = 'Роды — от 19 999 000 сум',
                    uz = '', en = '', buttons = '', type = 'callback', active = 1,
                    file = '', fileName = '' } = {}) {
  db.prepare(`INSERT INTO telegram_deeplinks (key, title, request_type, answer_ru, answer_uz, answer_en, buttons, active, file_path, file_name)
              VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(key, title, type, ru, uz, en, buttons, active, file, fileName);
}

const startMsg = (chatId, text, languageCode = 'ru') => ({
  message: { chat: { id: chatId }, from: { id: chatId, first_name: 'Гость', language_code: languageCode },
             message_id: 1, text },
});

const tap = (chatId, data, languageCode = 'ru') => ({
  callback_query: { id: 'cb1', data, from: { id: chatId, language_code: languageCode },
                    message: { chat: { id: chatId } } },
});

const contact = (chatId, phone) => ({
  message: {
    chat: { id: chatId }, from: { id: chatId, first_name: 'Гость', last_name: 'Телеграмов' }, message_id: 2,
    contact: { user_id: chatId, phone_number: phone },
  },
});

// --- сам ответ --------------------------------------------------------------

test('новый человек по рекламной ссылке получает ответ, а не просьбу о номере', async () => {
  const db = seed(); link(db);
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(500, '/start price'), h.deps);

  const texts = h.texts();
  assert.equal(texts.length, 1, 'ровно одно сообщение');
  assert.match(texts[0], /19 999 000/, 'прайс, а за ним пришли');
  assert.ok(!/номер|raqam/i.test(texts[0]), 'номер телефона у него не просят: ' + texts[0]);
  db.close();
});

test('обычный /start без ключа по-прежнему здоровается и просит номер', async () => {
  const db = seed(); link(db);
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(501, '/start'), h.deps);
  assert.match(h.texts()[0], /raqam|номер/i, 'прежнее поведение не тронуто');
  db.close();
});

test('выключенная ссылка отвечает приветствием, а не молчанием', async () => {
  const db = seed(); link(db, { active: 0 });
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(502, '/start price'), h.deps);
  assert.equal(h.texts().length, 1);
  assert.match(h.texts()[0], /raqam|номер/i);
  db.close();
});

test('опечатка в ключе не оставляет человека без ответа', async () => {
  const db = seed(); link(db);
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(503, '/start prise'), h.deps);
  assert.equal(h.texts().length, 1, 'пришёл по рекламе — должен что-то увидеть');
  db.close();
});

test('узбекский интерфейс получает узбекский ответ, а немецкий — русский', async () => {
  const db = seed(); link(db, { uz: 'Tug‘ruq — 19 999 000 so‘mdan' });
  const h1 = harness();
  await handleUpdate(db, TOKEN, startMsg(504, '/start price', 'uz'), h1.deps);
  assert.match(h1.texts()[0], /so‘mdan/);

  const h2 = harness();
  await handleUpdate(db, TOKEN, startMsg(505, '/start price', 'de'), h2.deps);
  assert.match(h2.texts()[0], /19 999 000 сум/);
  db.close();
});

// --- кнопки -----------------------------------------------------------------

test('без своих кнопок под ответом стоит «Оставить заявку»', async () => {
  const db = seed(); link(db);
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(506, '/start price'), h.deps);
  const kb = h.last().params.reply_markup.inline_keyboard;
  assert.equal(kb.length, 1);
  assert.equal(kb[0][0].text, 'Оставить заявку');
  db.close();
});

test('кнопка «другой ответ» показывает его, тоже без связки', async () => {
  const db = seed();
  link(db, { key: 'price', buttons: JSON.stringify([{ text: 'Экскурсия', kind: 'answer', value: 'tour' }]) });
  link(db, { key: 'tour', title: 'Экскурсия', ru: 'Экскурсия по клинике — каждый четверг' });

  const h = harness();
  await handleUpdate(db, TOKEN, tap(507, 'dl:a:tour'), h.deps);
  assert.match(h.texts()[0], /каждый четверг/);
  db.close();
});

test('кнопка-ссылка уходит URL-кнопкой, а не callback', async () => {
  const db = seed();
  link(db, { buttons: JSON.stringify([{ text: 'Сайт', kind: 'link', value: 'https://novomedics.uz' }]) });
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(508, '/start price'), h.deps);
  const btn = h.last().params.reply_markup.inline_keyboard[0][0];
  assert.equal(btn.url, 'https://novomedics.uz');
  assert.equal(btn.callback_data, undefined, 'нажатие по ней боту не приходит');
  db.close();
});

// --- заявка -----------------------------------------------------------------

test('заявка: нажал кнопку → прислал номер → заявка в «Заявках с сайта»', async () => {
  const db = seed(); link(db, { type: 'appointment' });

  const h1 = harness();
  await handleUpdate(db, TOKEN, tap(600, 'dl:l:price'), h1.deps);
  assert.match(h1.texts()[0], /Оставьте номер/, 'сначала просим номер');
  assert.ok(h1.last().params.reply_markup.keyboard, 'кнопкой Telegram, а не словами');

  const h2 = harness();
  await handleUpdate(db, TOKEN, contact(600, '+998 90 000 00 21'), h2.deps);
  assert.match(h2.texts()[0], /Заявка принята/);

  const req = db.prepare('SELECT * FROM website_requests ORDER BY id DESC').get();
  assert.equal(req.deeplink_key, 'price', 'видно, по какому объявлению пришёл');
  assert.equal(req.type, 'appointment', 'тип заявки взят из ссылки');
  assert.equal(req.phone, '998900000021');
  assert.equal(req.full_name, 'Гость Телеграмов');
  db.close();
});

test('счётчики: переход считается всегда, заявка — только состоявшаяся', async () => {
  const db = seed(); link(db);
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(601, '/start price'), h.deps);
  await handleUpdate(db, TOKEN, startMsg(602, '/start price'), h.deps);
  await handleUpdate(db, TOKEN, tap(601, 'dl:l:price'), h.deps);   // нажал, но номер не прислал

  let row = db.prepare("SELECT starts, requests FROM telegram_deeplinks WHERE key='price'").get();
  assert.equal(row.starts, 2);
  assert.equal(row.requests, 0, 'нажатие кнопки ещё не заявка');

  await handleUpdate(db, TOKEN, contact(601, '+998 90 000 00 21'), h.deps);
  row = db.prepare("SELECT starts, requests FROM telegram_deeplinks WHERE key='price'").get();
  assert.equal(row.requests, 1);
  db.close();
});

// Переход по выключенной/несуществующей ссылке тоже считается: иначе вопрос
// «почему с объявления ноль» остаётся без ответа — непонятно, не кликают или
// ключ не совпал.
test('переход считается даже по ссылке, которой нет', async () => {
  const db = seed(); link(db);
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(603, '/start price'), h.deps);
  assert.equal(db.prepare("SELECT starts FROM telegram_deeplinks WHERE key='price'").get().starts, 1);
  db.close();
});

test('передумал: вторая кнопка перебивает первую, заявка одна', async () => {
  const db = seed(); link(db, { key: 'price' }); link(db, { key: 'tour', title: 'Экскурсия' });
  const h = harness();
  await handleUpdate(db, TOKEN, tap(604, 'dl:l:price'), h.deps);
  await handleUpdate(db, TOKEN, tap(604, 'dl:l:tour'), h.deps);
  await handleUpdate(db, TOKEN, contact(604, '+998 90 000 00 21'), h.deps);

  const reqs = db.prepare('SELECT deeplink_key FROM website_requests').all();
  assert.deepEqual(reqs.map((r) => r.deeplink_key), ['tour'], 'засчитана последняя');
  db.close();
});

// Привязка карты пациента — отдельный сценарий, и заявка его не ломает:
// контакт без ожидающей заявки работает как раньше.
test('контакт без начатой заявки по-прежнему привязывает карту пациента', async () => {
  const db = seed();
  db.prepare("INSERT INTO patients (full_name, phone, mrn) VALUES ('Алиев А.','+998900000021','P-1')").run();
  const h = harness();
  await handleUpdate(db, TOKEN, contact(605, '+998 90 000 00 21'), h.deps);
  assert.ok(db.prepare('SELECT 1 FROM telegram_links WHERE chat_id = ?').get('605'), 'связка создана');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM website_requests').get().n, 0);
  db.close();
});

// --- мелочи, на которых легко ошибиться -------------------------------------

test('разбор callback_data', () => {
  assert.deepEqual(parseCallback('dl:l:price'), { kind: 'lead', key: 'price' });
  assert.deepEqual(parseCallback('dl:a:tour'), { kind: 'answer', key: 'tour' });
  assert.equal(parseCallback('p:17'), null, 'чужие кнопки не трогаем');
  assert.equal(parseCallback(''), null);
});

test('findDeeplink не отдаёт выключенную ссылку', () => {
  const db = seed(); link(db, { key: 'off', active: 0 });
  assert.equal(findDeeplink(db, 'off'), null);
  assert.equal(findDeeplink(db, ''), null);
  db.close();
});

test('намерение оставить заявку забирается ровно один раз', () => {
  const db = seed();
  rememberLead(db, 700, 'price');
  assert.equal(takeLead(db, 700), 'price');
  assert.equal(takeLead(db, 700), null, 'второй контакт не создаёт вторую заявку');
  db.close();
});

test('заявка поднимает счётчик той ссылки, по которой пришла', () => {
  const db = seed(); link(db, { key: 'price' }); link(db, { key: 'tour' });
  createLead(db, { key: 'tour', fullName: 'А', phone: '998', type: 'contact' });
  assert.equal(db.prepare("SELECT requests FROM telegram_deeplinks WHERE key='tour'").get().requests, 1);
  assert.equal(db.prepare("SELECT requests FROM telegram_deeplinks WHERE key='price'").get().requests, 0);
  db.close();
});

// TELEGRAM_DEEPLINK_CB_BYTES_V1 — кнопка не имеет права убить весь ответ.
//
// Боевой случай 25.10.2026: по ссылке «Endokrin» бот МОЛЧАЛ — шесть нажатий
// /start подряд, ни одного ответа, при этом счётчик переходов исправно рос до
// восьми. Причина: у кнопки «Показать другой ответ» в значении оказался
// длинный русский текст, callback_data собиралась из него и обрезалась до 64
// СИМВОЛОВ, тогда как у Telegram лимит 64 БАЙТА. Кириллица — два байта на
// символ, вышло 116 байт, и Telegram отверг СООБЩЕНИЕ ЦЕЛИКОМ: ни текста, ни
// кнопок, без всякой ошибки у пациента.
//
// Правило: кнопка, которая не помещается в лимит, выбрасывается, а ответ
// уходит. Текст объявления важнее кнопки — это же сказано в комментарии к
// keyboardFor, но делалось не так.
const LONG_RU = 'Врачев Доктор Докторович врач Эндокринолог, Терапевт в Тестовая область. '
  + 'Квалификация врача — Врач высшей категории';

// Стенд ведёт себя как настоящий Telegram: сообщение с callback_data длиннее
// 64 БАЙТ он не принимает целиком. Обычная заглушка принимает что угодно и
// поэтому молчание в проде не воспроизводит — а именно оно и было симптомом.
function strictHarness() {
  const sent = [];
  const deps = {
    fetchImpl: async (url, opts) => {
      const method = String(url).split('/').pop();
      let params = {};
      try { params = JSON.parse(opts.body); } catch { params = { multipart: true }; }
      const kb = params.reply_markup && params.reply_markup.inline_keyboard;
      for (const row of (kb || [])) {
        for (const b of row) {
          if (b.callback_data && Buffer.byteLength(b.callback_data, 'utf8') > 64) {
            // Ровно так отвечает Telegram: BUTTON_DATA_INVALID, сообщение не доставлено.
            return { ok: true, status: 400,
                     json: async () => ({ ok: false, description: 'BUTTON_DATA_INVALID' }) };
          }
        }
      }
      sent.push({ method, params });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    },
  };
  return { sent, deps, last: () => sent.filter((s) => s.method === 'sendMessage').slice(-1)[0] };
}

test('длинная кириллица в кнопке не отменяет ответ', async () => {
  const db = seed();
  const h = strictHarness();
  link(db, { key: 'endo', ru: 'Текст объявления',
             buttons: JSON.stringify([
               { text: 'Запись', kind: 'lead', value: '' },
               { text: 'Подробно', kind: 'answer', value: LONG_RU },
             ]) });

  await handleUpdate(db, TOKEN, startMsg(500, '/start endo'), h.deps).catch(() => {});

  const msg = h.last();
  assert.ok(msg, 'ответ обязан уйти: Telegram отвергал его целиком из-за одной кнопки');
  assert.equal(msg.params.text, 'Текст объявления');
  db.close();
});

test('каждая кнопка укладывается в 64 БАЙТА, а не символа', async () => {
  const db = seed();
  const h = harness();
  link(db, { key: 'endo', ru: 'Текст',
             buttons: JSON.stringify([
               { text: 'Запись', kind: 'lead', value: '' },
               { text: 'Подробно', kind: 'answer', value: LONG_RU },
             ]) });

  await handleUpdate(db, TOKEN, startMsg(501, '/start endo'), h.deps);

  const kb = h.last().params.reply_markup.inline_keyboard;
  for (const row of kb) {
    for (const b of row) {
      if (!b.callback_data) continue;
      assert.ok(Buffer.byteLength(b.callback_data, 'utf8') <= 64,
        'Telegram режет по байтам: ' + b.callback_data + ' = '
        + Buffer.byteLength(b.callback_data, 'utf8') + ' байт');
    }
  }
  // Обе кнопки на месте. Раньше здесь стояло «одна»: длинное значение ехало в
  // callback_data целиком, не помещалось, и кнопку приходилось выбрасывать,
  // чтобы спасти сообщение. Теперь в callback_data едет номер кнопки, длина
  // значения ни на что не влияет — выбрасывать больше нечего.
  assert.equal(kb.flat().length, 2, 'ни одну кнопку не потеряли');
  db.close();
});

// Защита от переполнения всё же нужна: у кнопки ЗАЯВКИ в callback_data едет
// ключ ссылки, и ключ ему задаёт человек в редакторе. Сообщение важнее кнопки.
test('неподъёмный ключ ссылки убирает кнопку, но не сообщение', async () => {
  const db = seed();
  const h = strictHarness();
  // Схема допускает ключ до 64 символов — вместе с префиксом 'dl:l:' это 69
  // байт, то есть переполнение достижимо без всякой экзотики.
  const longKey = 'o'.repeat(64);
  link(db, { key: longKey, ru: 'Текст объявления',
             buttons: JSON.stringify([{ text: 'Запись', kind: 'lead', value: '' }]) });

  await handleUpdate(db, TOKEN, startMsg(502, '/start ' + longKey), h.deps).catch(() => {});

  const msg = h.last();
  assert.ok(msg, 'ответ ушёл');
  assert.equal(msg.params.text, 'Текст объявления');
  assert.equal((msg.params.reply_markup.inline_keyboard || []).flat().length, 0,
    'неподъёмная кнопка убрана');
  db.close();
});

// TELEGRAM_DEEPLINK_ANSWER_TEXT_V1 — вторая кнопка показывает свой текст.
//
// Маркетолог завёл кнопку «Подробно о врача» и вписал в неё описание врача,
// ожидая, что по нажатию оно и покажется. Код же трактовал значение как КЛЮЧ
// другой ссылки (findDeeplink), поэтому кнопка вела в никуда — а из-за длины
// текста ещё и убивала всё сообщение (см. CB_BYTES выше).
//
// Теперь callback_data несёт НОМЕР кнопки, а не её содержимое: 'dl:a:<id>:<i>'
// — это восемь байт при любой длине текста. Что показать, сервер берёт из
// своей же строки: совпало значение с ключом существующей ссылки — показываем
// ту ссылку (прежнее «показать другой ответ» живо), не совпало — показываем
// сам текст.
test('кнопка с длинным текстом показывает этот текст по нажатию', async () => {
  const db = seed();
  const h = harness();
  link(db, { key: 'endo', ru: 'Текст объявления',
             buttons: JSON.stringify([
               { text: 'Запись', kind: 'lead', value: '' },
               { text: 'Подробно', kind: 'answer', value: LONG_RU },
             ]) });

  await handleUpdate(db, TOKEN, startMsg(600, '/start endo'), h.deps);
  const kb = h.last().params.reply_markup.inline_keyboard;
  const btn = kb.flat().find((b) => b.text === 'Подробно');
  assert.ok(btn, 'кнопка обязана быть в клавиатуре, а не выброшена за длину');
  assert.ok(Buffer.byteLength(btn.callback_data, 'utf8') <= 64, 'в callback_data — номер, а не текст');

  await handleUpdate(db, TOKEN, tap(600, btn.callback_data), h.deps);
  assert.equal(h.last().params.text, LONG_RU, 'по нажатию приходит то, что вписал маркетолог');
  db.close();
});

test('значение-ключ по-прежнему открывает другую ссылку', async () => {
  const db = seed();
  const h = harness();
  link(db, { key: 'price', ru: 'Цены такие-то' });
  link(db, { key: 'endo', ru: 'Про эндокринолога',
             buttons: JSON.stringify([{ text: 'Цены', kind: 'answer', value: 'price' }]) });

  await handleUpdate(db, TOKEN, startMsg(601, '/start endo'), h.deps);
  const btn = h.last().params.reply_markup.inline_keyboard.flat()[0];
  await handleUpdate(db, TOKEN, tap(601, btn.callback_data), h.deps);
  assert.equal(h.last().params.text, 'Цены такие-то', 'цепочка ответов не сломана');
  db.close();
});

// В чатах у людей остались сообщения со СТАРЫМИ кнопками: их callback_data
// нести номер не может. Старый формат обязан продолжать работать, иначе
// вчерашняя реклама сегодня отвечает молчанием.
test('кнопки старого формата продолжают работать', async () => {
  const db = seed();
  const h = harness();
  link(db, { key: 'price', ru: 'Цены такие-то' });
  await handleUpdate(db, TOKEN, tap(602, 'dl:a:price'), h.deps);
  assert.equal(h.last().params.text, 'Цены такие-то');

  await handleUpdate(db, TOKEN, tap(603, 'dl:l:price'), h.deps);
  assert.match(h.last().params.text, /Raqamingizni qoldiring|Оставьте номер/,
    'старая кнопка заявки просит номер, как и раньше');
  db.close();
});

// TELEGRAM_DEEPLINK_ANSWER_TARGET_V1 — «подробнее о враче» с фото и кнопками.
//
// Владелец хотел под кнопкой «Подробно о враче» показать фотографию, описание
// и ещё одну кнопку — «обратный звонок» или «открыть сайт». Всё это уже умеет
// КАРТОЧКА ССЫЛКИ, поэтому кнопка просто открывает другую ссылку, а не заводит
// внутри себя вторую такую же форму. Здесь закрепляется, что при переходе
// приходит именно ВСЁ содержимое той ссылки, а не один текст.
test('связанный ответ приносит своё фото и свои кнопки', async () => {
  const db = seed();
  const h = harness();
  const rel = '__test-deeplink-photo.txt';
  const abs = path.join(DATA, 'storage', rel);
  fs.writeFileSync(abs, 'фото');
  try {
    link(db, { key: 'doctor', ru: 'Врачев Д. Д., эндокринолог, стаж 10 лет',
               file: rel, fileName: 'doctor.jpg',
               buttons: JSON.stringify([
                 { text: 'Обратный звонок', kind: 'lead', value: '' },
                 { text: 'Открыть сайт', kind: 'link', value: 'https://novomedics.uz/doctors' },
               ]) });
    link(db, { key: 'endo', ru: 'Приём эндокринолога',
               buttons: JSON.stringify([{ text: 'Подробно о враче', kind: 'answer', value: 'doctor' }]) });

    await handleUpdate(db, TOKEN, startMsg(700, '/start endo'), h.deps);
    const btn = h.last().params.reply_markup.inline_keyboard.flat()[0];
    await handleUpdate(db, TOKEN, tap(700, btn.callback_data), h.deps);

    const msg = h.last();
    assert.equal(msg.params.text, 'Врачев Д. Д., эндокринолог, стаж 10 лет');
    const kb = msg.params.reply_markup.inline_keyboard.flat();
    assert.equal(kb.length, 2, 'обе кнопки связанной ссылки');
    assert.equal(kb.find((b) => b.text === 'Открыть сайт').url, 'https://novomedics.uz/doctors');
    assert.ok(kb.find((b) => b.text === 'Обратный звонок').callback_data, 'заявка — кнопкой, а не ссылкой');
    assert.equal(h.sent.filter((x) => x.method === 'sendDocument').length, 1, 'фото ушло');
  } finally {
    fs.unlinkSync(abs);
    db.close();
  }
});

// У текста-ответа своих кнопок нет, и без них он тупик: человек дочитал про
// врача и не нашёл, чем записаться.
test('под текстом-ответом бот сам ставит кнопку заявки', async () => {
  const db = seed();
  const h = harness();
  link(db, { key: 'endo', ru: 'Приём эндокринолога',
             buttons: JSON.stringify([
               { text: 'Записаться', kind: 'lead', value: '' },
               { text: 'Подробно', kind: 'answer', value: LONG_RU },
             ]) });

  await handleUpdate(db, TOKEN, startMsg(701, '/start endo'), h.deps);
  const btn = h.last().params.reply_markup.inline_keyboard.flat().find((b) => b.text === 'Подробно');
  await handleUpdate(db, TOKEN, tap(701, btn.callback_data), h.deps);

  const kb = h.last().params.reply_markup.inline_keyboard.flat();
  assert.equal(kb.length, 1, 'ровно одна — продолжить разговор');
  assert.equal(kb[0].text, 'Записаться', 'подпись берём у самой ссылки, а не общую');

  await handleUpdate(db, TOKEN, tap(701, kb[0].callback_data), h.deps);
  assert.match(h.last().params.text, /Raqamingizni qoldiring|Оставьте номер/,
    'кнопка под текстом действительно начинает заявку');
  db.close();
});

// TELEGRAM_DEEPLINK_FUNNEL_V1 — воронка внутри одной рекламной ссылки.
//
// Владелец просил: у кнопки «подробнее» должно быть место под фото, свои
// кнопки и возможность вести дальше. Шаг хранится прямо в кнопке и устроен
// как мини-ссылка, поэтому здесь проверяется всё сразу: текст, фото, кнопки
// шага и переход на следующий уровень.
const step = (o) => ({ answer_ru: '', answer_uz: '', answer_en: '',
                       file_path: '', file_name: '', buttons: [], ...o });

test('шаг воронки приходит с фото и своими кнопками', async () => {
  const db = seed();
  const h = harness();
  const rel = '__test-funnel-photo.txt';
  const abs = path.join(DATA, 'storage', rel);
  fs.writeFileSync(abs, 'фото');
  try {
    link(db, { key: 'endo', ru: 'Приём эндокринолога',
               buttons: JSON.stringify([
                 { text: 'Записаться', kind: 'lead', value: '' },
                 { text: 'Подробно о враче', kind: 'answer', value: '', step: step({
                     answer_ru: 'Врачев Д. Д., стаж 10 лет',
                     file_path: rel, file_name: 'doctor.jpg',
                     buttons: [
                       { text: 'Цены', kind: 'answer', value: '', step: step({ answer_ru: 'Приём — 150 000 сум' }) },
                       { text: 'Открыть сайт', kind: 'link', value: 'https://novomedics.uz/doctors' },
                       { text: 'Обратный звонок', kind: 'lead', value: '' },
                     ] }) },
               ]) });

    await handleUpdate(db, TOKEN, startMsg(800, '/start endo'), h.deps);
    const more = h.last().params.reply_markup.inline_keyboard.flat()
      .find((b) => b.text === 'Подробно о враче');

    await handleUpdate(db, TOKEN, tap(800, more.callback_data), h.deps);
    const msg = h.last();
    assert.equal(msg.params.text, 'Врачев Д. Д., стаж 10 лет');
    assert.equal(h.sent.filter((x) => x.method === 'sendDocument').length, 1, 'фото шага ушло');

    const kb = msg.params.reply_markup.inline_keyboard.flat();
    assert.deepEqual(kb.map((b) => b.text), ['Цены', 'Открыть сайт', 'Обратный звонок']);
    assert.equal(kb[1].url, 'https://novomedics.uz/doctors');

    // Второй уровень: воронка продолжается.
    await handleUpdate(db, TOKEN, tap(800, kb[0].callback_data), h.deps);
    assert.equal(h.last().params.text, 'Приём — 150 000 сум');

    // Заявка с любого шага засчитывается ТОЙ ЖЕ ссылке — иначе воронку не
    // посчитать: переходы у «endo», а заявки у безымянного шага.
    await handleUpdate(db, TOKEN, tap(800, kb[2].callback_data), h.deps);
    await handleUpdate(db, TOKEN, contact(800, '+998900000021'), h.deps);
    assert.equal(db.prepare('SELECT requests FROM telegram_deeplinks WHERE key = ?').get('endo').requests, 1);
  } finally {
    fs.unlinkSync(abs);
    db.close();
  }
});

test('кнопка третьего уровня укладывается в лимит callback_data', async () => {
  const db = seed();
  const h = harness();
  link(db, { key: 'endo', ru: 'Приём',
             buttons: JSON.stringify([
               { text: 'Шаг 1', kind: 'answer', value: '', step: step({ answer_ru: 'Первый',
                 buttons: [{ text: 'Шаг 2', kind: 'answer', value: '', step: step({ answer_ru: 'Второй',
                   buttons: [{ text: 'Шаг 3', kind: 'answer', value: '', step: step({ answer_ru: 'Третий' }) }] }) }] }) },
             ]) });

  await handleUpdate(db, TOKEN, startMsg(801, '/start endo'), h.deps);
  let btn = h.last().params.reply_markup.inline_keyboard.flat()[0];
  for (const expected of ['Первый', 'Второй', 'Третий']) {
    await handleUpdate(db, TOKEN, tap(801, btn.callback_data), h.deps);
    assert.equal(h.last().params.text, expected);
    assert.ok(Buffer.byteLength(btn.callback_data, 'utf8') <= 64, btn.callback_data);
    const kb = h.last().params.reply_markup.inline_keyboard.flat();
    btn = kb[0];
  }
  db.close();
});

// Глубже STEP_MAX_DEPTH кнопки отбрасываются: JSON правится и руками, а
// бесконечная вложенность увела бы бота в рекурсию на каждом сообщении.
test('вложенность ограничена', async () => {
  const deep = (d) => (d === 0 ? [] :
    [{ text: 'дальше', kind: 'answer', value: '',
       step: { answer_ru: 'уровень ' + d, buttons: deep(d - 1) } }]);
  const list = parseButtons(JSON.stringify(deep(6)));
  let node = list[0], depth = 0;
  while (node && node.step) { depth += 1; node = (node.step.buttons || [])[0]; }
  assert.ok(depth <= STEP_MAX_DEPTH + 1, 'глубина обрезана, получили ' + depth);
  assert.equal(node, undefined, 'за пределом кнопок не остаётся');
});

// EASYMED_REVIEW telegram-10 — намерение «Оставить заявку» живёт сутки.
// Человек нажал кнопку под объявлением и номер не прислал. Через месяц он
// делится номером, чтобы получить анализы, — а бессрочное намерение съедало
// этот контакт: устаревший лид в CRM, «Заявка принята» вместо привязки, и
// номер приходилось присылать второй раз.
test('устаревшее намерение оставить заявку не забирается и стирается', () => {
  const db = seed();
  db.prepare("INSERT INTO telegram_deeplink_pending (chat_id, key, created_at) VALUES ('701', 'price', '2026-10-01T09:00:00Z')").run();
  assert.equal(takeLead(db, 701), null, 'месячной давности нажатие — уже не заявка');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM telegram_deeplink_pending WHERE chat_id = '701'").get().c, 0,
    'строка стирается, чтобы не ждать следующего контакта');
  db.close();
});

test('контакт через месяц после «Оставить заявку» привязывает карту, а не заводит лид', async () => {
  const db = seed(); link(db, { key: 'price' });
  db.prepare("INSERT INTO patients (full_name, phone, mrn) VALUES ('Алиев А.','+998900000021','P-1')").run();
  db.prepare("INSERT INTO telegram_deeplink_pending (chat_id, key, created_at) VALUES ('606', 'price', '2026-10-01T09:00:00Z')").run();
  const h = harness();
  await handleUpdate(db, TOKEN, startMsg(606, '/start'), h.deps);
  await handleUpdate(db, TOKEN, contact(606, '+998 90 000 00 21'), h.deps);

  assert.ok(db.prepare("SELECT 1 FROM telegram_links WHERE chat_id = '606' AND revoked_at IS NULL").get(), 'связка создана');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM website_requests').get().n, 0, 'устаревшей заявки нет');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM crm_requests').get().n, 0, 'устаревшего лида нет');
  db.close();
});

test('свежее намерение по-прежнему превращает контакт в заявку', async () => {
  const db = seed(); link(db, { key: 'price' });
  const h = harness();
  await handleUpdate(db, TOKEN, tap(607, 'dl:l:price'), h.deps);
  await handleUpdate(db, TOKEN, contact(607, '+998 90 000 00 21'), h.deps);
  assert.deepEqual(db.prepare('SELECT deeplink_key FROM website_requests').all().map((r) => r.deeplink_key), ['price']);
  db.close();
});
