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
