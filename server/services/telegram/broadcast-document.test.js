// TELEGRAM_PUSH_FILES_V1 — вложением рассылки может быть не только картинка.
//
// Владелец хочет рассылать пациентам новости, а иногда прайс или памятку в
// PDF. Telegram отказывается показывать не-картинку как фото, поэтому тип
// выбирается по расширению, и «не угадали» означает не кривой вид, а рассылку,
// которая не ушла вовсе.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { runBroadcast, kindForFile } from './broadcast.js';

function seed(chats = ['100', '200']) {
  const db = openDb(':memory:');
  migrate(db);
  const bc = db.prepare(
    "INSERT INTO telegram_broadcasts (text_ru, audience_count) VALUES ('Тест', 2) RETURNING id").get();
  for (const chat of chats) {
    db.prepare('INSERT INTO telegram_broadcast_targets (broadcast_id, chat_id) VALUES (?,?)').run(bc.id, chat);
  }
  return { db, bcId: bc.id };
}

// Ловушка сети: нас интересует только КАКОЙ метод Telegram был вызван.
function harness() {
  const calls = [];
  return {
    calls,
    of: (m) => calls.filter((c) => c.method === m),
    deps: {
      fetchImpl: async (url) => {
        const method = String(url).split('/').pop();
        calls.push({ method });
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
      },
    },
  };
}

test('расширение решает, чем уйдёт вложение', () => {
  assert.equal(kindForFile(null), 'text');
  assert.equal(kindForFile('a/b.jpg'), 'photo');
  assert.equal(kindForFile('a/b.PNG'), 'photo');
  assert.equal(kindForFile('a/prays.pdf'), 'document');
  // Неизвестное — документом: это работает всегда, а sendPhoto отказал бы.
  assert.equal(kindForFile('a/b.docx'), 'document');
  assert.equal(kindForFile('a/noext'), 'document');
});

test('PDF уходит документом, а не фотографией', async () => {
  const { db, bcId } = seed();
  const h = harness();
  const file = { buffer: Buffer.from('%PDF-1.4'), filename: 'prays.pdf', kind: 'document' };
  await runBroadcast(db, 'T', bcId, 'Новый прайс', h.deps, file);

  assert.equal(h.of('sendDocument').length, 2, 'по документу каждому получателю');
  assert.equal(h.of('sendPhoto').length, 0, 'фотографией PDF не уходит');
  const done = db.prepare('SELECT sent_count, failed_count FROM telegram_broadcasts WHERE id = ?').get(bcId);
  assert.equal(done.sent_count, 2);
  assert.equal(done.failed_count, 0);
});

// Подпись к медиа ограничена 1024 символами против 4096 у сообщения. Обрезать
// текст клиники нельзя — значит файл уходит первым, текст следом целиком.
test('длинный текст с файлом уходит вторым сообщением, а не обрезается', async () => {
  const { db, bcId } = seed(['100']);
  const h = harness();
  const long = 'я'.repeat(1500);
  const file = { buffer: Buffer.from('%PDF'), filename: 'p.pdf', kind: 'document' };
  await runBroadcast(db, 'T', bcId, long, h.deps, file);

  assert.equal(h.of('sendDocument').length, 1);
  assert.equal(h.of('sendMessage').length, 1, 'текст ушёл отдельным сообщением');
});

test('короткий текст с файлом уходит подписью, одним сообщением', async () => {
  const { db, bcId } = seed(['100']);
  const h = harness();
  const file = { buffer: Buffer.from('%PDF'), filename: 'p.pdf', kind: 'document' };
  await runBroadcast(db, 'T', bcId, 'Прайс на ноябрь', h.deps, file);

  assert.equal(h.of('sendDocument').length, 1);
  assert.equal(h.of('sendMessage').length, 0, 'второго сообщения быть не должно');
});
