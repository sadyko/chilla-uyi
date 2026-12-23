import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './testkit.js';
import { readUpdateConfig, writeUpdateConfig } from './config.js';

test('update.json with a token and chat id gives a telegram config', () => {
  const f = path.join(tmpDir(), 'update.json');
  writeUpdateConfig(f, { token: '123:abc', chatId: 456 });
  assert.deepEqual(readUpdateConfig(f), { telegram: { token: '123:abc', chatId: '456' } });
});

test('missing, broken or incomplete update.json means no telegram', () => {
  const f = path.join(tmpDir(), 'update.json');
  assert.deepEqual(readUpdateConfig(f), { telegram: null });
  fs.writeFileSync(f, 'nope');
  assert.deepEqual(readUpdateConfig(f), { telegram: null });
  fs.writeFileSync(f, JSON.stringify({ telegram: { token: '123:abc' } }));
  assert.deepEqual(readUpdateConfig(f), { telegram: null });
});

test('a negative numeric group chat id works', () => {
  const f = path.join(tmpDir(), 'update.json');
  writeUpdateConfig(f, { token: '123:abc', chatId: -1001234567890 });
  assert.equal(readUpdateConfig(f).telegram.chatId, '-1001234567890');
  fs.writeFileSync(f, JSON.stringify({ telegram: { token: '123:abc', chat_id: -1001234567890 } }));
  assert.equal(readUpdateConfig(f).telegram.chatId, '-1001234567890');
});
