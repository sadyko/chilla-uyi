// TELEGRAM_PARTNER_BOT_V1 — настройки второго бота.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { openDb } from '../../../db/connection.js';
import { migrate } from '../../../db/migrate.js';
import {
  savePartnerSettings, getPartnerToken, publicPartnerSettings,
  recordPartnerCheck, PartnerSettingsError,
} from './settings.js';

const TOKEN = '123456789:TESTONLYAAAA_fake_not_a_real_token';
function ctx() {
  const db = openDb(':memory:'); migrate(db);
  const keyPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pbot-')), 'key');
  return { db, keyPath };
}

test('токен сохраняется зашифрованным и читается обратно', () => {
  const { db, keyPath } = ctx();
  savePartnerSettings(db, { enabled: 1, bot_token: TOKEN }, 1, { keyPath });
  assert.equal(getPartnerToken(db, { keyPath }), TOKEN);

  const raw = db.prepare('SELECT bot_token_enc FROM telegram_partner_settings WHERE id = 1').get();
  assert.ok(raw.bot_token_enc && !raw.bot_token_enc.includes(TOKEN), 'в базе не лежит открытый токен');
});

// Токен — секрет. Экран настроек не должен иметь возможности его показать
// даже случайно, поэтому наружу уходит только подсказка.
test('наружу отдаётся подсказка, а не токен', () => {
  const { db, keyPath } = ctx();
  savePartnerSettings(db, { enabled: 1, bot_token: TOKEN }, 1, { keyPath });
  const pub = publicPartnerSettings(db);
  assert.ok(!JSON.stringify(pub).includes(TOKEN));
  assert.ok(pub.bot_token_hint);
});

test('мусор вместо токена отвергается', () => {
  const { db, keyPath } = ctx();
  assert.throws(() => savePartnerSettings(db, { enabled: 1, bot_token: 'не токен' }, 1, { keyPath }),
    (e) => e instanceof PartnerSettingsError && e.status === 400);
});

// Сохранение одного лишь флага не должно стирать уже сохранённый токен:
// иначе «выключить и включить обратно» молча разлогинивает бота.
test('пустой токен при сохранении не затирает существующий', () => {
  const { db, keyPath } = ctx();
  savePartnerSettings(db, { enabled: 1, bot_token: TOKEN }, 1, { keyPath });
  savePartnerSettings(db, { enabled: 0 }, 1, { keyPath });
  assert.equal(getPartnerToken(db, { keyPath }), TOKEN);
  assert.equal(publicPartnerSettings(db).enabled, 0);
});

test('результат проверки связи запоминается', () => {
  const { db } = ctx();
  recordPartnerCheck(db, { ok: true, username: 'nm_partner_bot', id: '42' });
  const pub = publicPartnerSettings(db);
  assert.equal(pub.last_check_status, 'ok');
  assert.equal(pub.bot_username, 'nm_partner_bot');
});

test('без сохранённого токена getPartnerToken возвращает пустую строку', () => {
  const { db, keyPath } = ctx();
  assert.equal(getPartnerToken(db, { keyPath }), '');
});
