// TELEGRAM_PUSH_LINK_V1 — кнопка со ссылкой под сообщением рассылки.
//
// Ссылку внутри текста Telegram тоже сделает кликабельной, но кнопка заметнее:
// она одна, крупная и подписана действием, а не теряется в абзаце.
//
// Главная ловушка — кривой URL. Telegram отвергает кнопку ответом на ВЕСЬ
// запрос, то есть рассылка не уходит НИКОМУ, а в интерфейсе это выглядит как
// «ничего не произошло».

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { runBroadcast, normalizeLink } from './broadcast.js';

function seed(chats = ['100']) {
  const db = openDb(':memory:'); migrate(db);
  const bc = db.prepare(
    "INSERT INTO telegram_broadcasts (text_ru, audience_count) VALUES ('Тест', 1) RETURNING id").get();
  for (const c of chats) db.prepare('INSERT INTO telegram_broadcast_targets (broadcast_id, chat_id) VALUES (?,?)').run(bc.id, c);
  return { db, bcId: bc.id };
}

function harness() {
  const calls = [];
  return {
    calls,
    of: (m) => calls.filter((c) => c.method === m),
    deps: {
      fetchImpl: async (url, opts) => {
        const method = String(url).split('/').pop();
        let body = {};
        try { body = JSON.parse(opts && opts.body); } catch { body = { multipart: true }; }
        calls.push({ method, body });
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
      },
    },
  };
}

test('ссылка без схемы отвергается до отправки', () => {
  assert.throws(() => normalizeLink('novomedics.uz', 'Записаться'), /https:\/\//);
  assert.throws(() => normalizeLink('javascript:alert(1)', 'Жми'), /https:\/\//);
});

test('пустая ссылка — это отсутствие кнопки, а не ошибка', () => {
  assert.equal(normalizeLink('', 'Записаться'), null);
  assert.equal(normalizeLink(null, ''), null);
});

// Кнопка без подписи в Telegram невозможна, поэтому подпись по умолчанию.
test('без подписи кнопка получает «Подробнее»', () => {
  assert.deepEqual(normalizeLink('https://novomedics.uz', ''), { url: 'https://novomedics.uz', text: 'Подробнее' });
});

test('слишком длинная подпись отвергается', () => {
  assert.throws(() => normalizeLink('https://a.uz', 'я'.repeat(65)), /64/);
});

test('кнопка уходит под текстовым сообщением', async () => {
  const { db, bcId } = seed();
  const h = harness();
  await runBroadcast(db, 'T', bcId, 'Акция', h.deps, null, { url: 'https://novomedics.uz', text: 'Записаться' });
  const m = h.of('sendMessage')[0];
  assert.deepEqual(m.body.reply_markup.inline_keyboard, [[{ text: 'Записаться', url: 'https://novomedics.uz' }]]);
});

test('без ссылки разметки нет вовсе', async () => {
  const { db, bcId } = seed();
  const h = harness();
  await runBroadcast(db, 'T', bcId, 'Акция', h.deps, null, null);
  assert.ok(!h.of('sendMessage')[0].body.reply_markup, 'пустая reply_markup не отправляется');
});

// Если текст не влез в подпись, он уходит ВТОРЫМ сообщением — и кнопка должна
// быть под ним. Под картинкой выше её бы пролистнули вместе с картинкой.
test('при длинном тексте кнопка под текстом, а не под картинкой', async () => {
  const { db, bcId } = seed();
  const h = harness();
  const long = 'я'.repeat(1500);
  const image = { buffer: Buffer.from('x'), filename: 'a.jpg', kind: 'photo' };
  await runBroadcast(db, 'T', bcId, long, h.deps, image, { url: 'https://novomedics.uz', text: 'Записаться' });

  assert.equal(h.of('sendPhoto').length, 1);
  const textMsg = h.of('sendMessage')[0];
  assert.ok(textMsg, 'текст ушёл отдельным сообщением');
  assert.ok(textMsg.body.reply_markup, 'кнопка под текстом');
});

// EASYMED_REVIEW telegram-7 — короткий текст уходит ПОДПИСЬЮ к фото или файлу,
// и кнопка обязана быть под ней. sendPhoto/sendDocument принимали только
// подпись и имя файла, а reply_markup, который передавала рассылка, молча
// терялся: предпросмотр показывал кнопку, пациенты получали фото без неё.
// Фото проверяется на обоих путях: первая отправка — multipart с байтами,
// следующие — JSON с file_id.
function filesHarness() {
  const calls = [];
  return {
    calls,
    deps: {
      fetchImpl: async (url, opts) => {
        const method = String(url).split('/').pop();
        let markup = null;
        if (opts.body instanceof FormData) {
          const raw = opts.body.get('reply_markup');
          markup = raw == null ? null : JSON.parse(raw);
        } else {
          markup = JSON.parse(opts.body).reply_markup || null;
        }
        calls.push({ method, multipart: opts.body instanceof FormData, markup });
        return { ok: true, status: 200, json: async () => ({ ok: true, result: {
          message_id: calls.length, photo: [{ file_id: 'PHOTO-1', width: 1280 }] } }) };
      },
    },
  };
}
const BUTTON = { url: 'https://novomedics.uz', text: 'Записаться' };
const KEYBOARD = [[{ text: 'Записаться', url: 'https://novomedics.uz' }]];

test('короткий текст с фото: кнопка под подписью у каждого получателя', async () => {
  const { db, bcId } = seed(['100', '200']);
  const h = filesHarness();
  const image = { buffer: Buffer.from('x'), filename: 'a.jpg', kind: 'photo' };
  await runBroadcast(db, 'T', bcId, 'Скидка на УЗИ', h.deps, image, BUTTON);

  assert.deepEqual(h.calls.map((c) => [c.method, c.multipart]), [['sendPhoto', true], ['sendPhoto', false]],
    'первому — байты, второму — file_id; отдельного текста нет');
  for (const c of h.calls) assert.deepEqual(c.markup && c.markup.inline_keyboard, KEYBOARD, 'кнопка под фото');
});

test('короткий текст с PDF: кнопка под подписью к файлу', async () => {
  const { db, bcId } = seed(['100']);
  const h = filesHarness();
  const file = { buffer: Buffer.from('%PDF'), filename: 'price.pdf', kind: 'document' };
  await runBroadcast(db, 'T', bcId, 'Прайс', h.deps, file, BUTTON);

  assert.deepEqual(h.calls.map((c) => c.method), ['sendDocument']);
  assert.deepEqual(h.calls[0].markup && h.calls[0].markup.inline_keyboard, KEYBOARD, 'кнопка под файлом');
});

test('без ссылки у фото и файла разметки нет', async () => {
  const h = filesHarness();
  const photo = seed(['100', '200']);
  await runBroadcast(photo.db, 'T', photo.bcId, 'Акция', h.deps,
    { buffer: Buffer.from('x'), filename: 'a.jpg', kind: 'photo' }, null);
  const doc = seed(['100']);
  await runBroadcast(doc.db, 'T', doc.bcId, 'Акция', h.deps,
    { buffer: Buffer.from('%PDF'), filename: 'p.pdf', kind: 'document' }, null);
  assert.deepEqual(h.calls.map((c) => [c.method, c.multipart]),
    [['sendPhoto', true], ['sendPhoto', false], ['sendDocument', true]]);
  for (const c of h.calls) assert.equal(c.markup, null, `${c.method}: пустая reply_markup не отправляется`);
});

// Предпросмотр подписывает кнопку без надписи так же, как её отправит сервер:
// иначе администратор видит «Открыть», а пациент получает «Подробнее».
test('предпросмотр подписывает кнопку без надписи так же, как сервер', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../../../public/js/admin/views/telegram-settings.js', import.meta.url), 'utf8');
  const m = src.match(/const label = String\(linkText\.value \|\| ''\)\.trim\(\) \|\| '([^']*)'/);
  assert.ok(m, 'надпись кнопки в предпросмотре читается из поля linkText');
  assert.equal(m[1], normalizeLink('https://novomedics.uz', '').text);
});
