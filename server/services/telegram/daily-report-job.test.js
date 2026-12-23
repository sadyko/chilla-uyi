// DAILY_REPORT_V1 — расписание ежедневного отчёта.
//
// «Раз в сутки в 20:00» ломается не на арифметике, а на перезапусках: тут
// проверяется именно это — что день не дублируется и не теряется.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { shouldSend, validChatId, runDailyReportOnce } from './daily-report-job.js';
import { encryptToken, loadOrCreateKey } from './crypto.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.EASYMED_TELEGRAM_KEY_PATH =
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'em-dr-')), '.telegram-key');
const ENC = encryptToken('5125777202:TESTONLYBBBB_fake_not_a_real_toBBB4', loadOrCreateKey());

const base = { enabled: true, chatId: '-1001234567890', hour: 20, lastDay: '', nowHour: 20, todayStr: '2026-09-19' };

test('в назначенный час отправляем', () => {
  assert.equal(shouldSend(base), true);
});

// Тик мог не прийти ровно в 20:00 — машина спала, сервер перезапускался.
// Условие «>=» означает, что день не теряется, а уходит позже.
test('пропущенный тик не теряет день — уходит позже', () => {
  assert.equal(shouldSend({ ...base, nowHour: 23 }), true);
});

test('до назначенного часа не отправляем', () => {
  assert.equal(shouldSend({ ...base, nowHour: 19 }), false);
});

// Главная ловушка: перезапуск сервера в 20:05 не должен слать второй отчёт.
test('за один день отправляем ровно один раз', () => {
  assert.equal(shouldSend({ ...base, lastDay: '2026-09-19' }), false, 'сегодня уже слали');
  assert.equal(shouldSend({ ...base, lastDay: '2026-09-18' }), true, 'вчерашняя отметка не мешает');
});

test('выключенный отчёт не отправляется никогда', () => {
  assert.equal(shouldSend({ ...base, enabled: false }), false);
});

// Пустой или кривой адрес группы — это «не настроено», а не повод слать в никуда.
test('без корректного адреса группы не отправляем', () => {
  for (const bad of ['', '   ', '@mygroup', 'https://t.me/x', 'abc', null]) {
    assert.equal(shouldSend({ ...base, chatId: bad }), false, JSON.stringify(bad));
    assert.equal(validChatId(bad), '');
  }
  assert.equal(validChatId('-1001234567890'), '-1001234567890', 'у групп адрес с минусом');
  assert.equal(validChatId('12345'), '12345');
});

function seed({ enabled = 1, hour = 0, lastDay = '' } = {}) {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`UPDATE telegram_settings SET enabled = 1, bot_token_enc = ?,
                daily_report_enabled = ?, daily_report_chat_id = '-100500',
                daily_report_hour = ?, daily_report_last_day = ? WHERE id = 1`)
    .run(ENC, enabled, hour, lastDay);
  return db;
}

test('отправка помечает день, и повтор уже не уходит', async () => {
  const db = seed();
  const sent = [];
  const send = async (token, chat, text) => { sent.push({ chat, text }); };

  const first = await runDailyReportOnce(db, { send });
  assert.equal(first.sent, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Итог дня/);
  assert.equal(sent[0].chat, '-100500');

  const second = await runDailyReportOnce(db, { send });
  assert.equal(second.sent, false, 'второй раз за тот же день — нет');
  assert.equal(sent.length, 1);
  db.close();
});

// Сбой связи не должен «съедать» день: отметка ставится только после успеха.
test('упавшая отправка не помечает день — попробуем снова', async () => {
  const db = seed();
  const boom = async () => { throw new Error('сеть недоступна'); };
  await assert.rejects(() => runDailyReportOnce(db, { send: boom }), /сеть/);

  const row = db.prepare('SELECT daily_report_last_day d FROM telegram_settings WHERE id = 1').get();
  assert.equal(row.d, '', 'день не помечен — отчёт не потерян');

  const sent = [];
  const ok = await runDailyReportOnce(db, { send: async (t, c, x) => { sent.push(x); } });
  assert.equal(ok.sent, true, 'следующая проверка отправляет');
  db.close();
});

test('выключенный бот молчит, даже если отчёт включён', async () => {
  const db = seed();
  db.prepare('UPDATE telegram_settings SET enabled = 0 WHERE id = 1').run();
  const r = await runDailyReportOnce(db, { send: async () => { throw new Error('слать не должны'); } });
  assert.equal(r.sent, false);
  db.close();
});
