import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './testkit.js';
import { makeLogger } from './log.js';

test('appends one ISO-timestamped line per message', () => {
  const f = path.join(tmpDir(), 'sub', 'update.log');
  const log = makeLogger(f, { echo: false });
  log('first');
  log('second');
  const lines = fs.readFileSync(f, 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z first$/);
  assert.match(lines[1], / second$/);
});

test('rotates to .1 past the size cap, replacing an older .1', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'update.log');
  fs.writeFileSync(f + '.1', 'ancient');
  fs.writeFileSync(f, 'x'.repeat(200));
  makeLogger(f, { echo: false, maxBytes: 100 })('fresh');
  assert.equal(fs.readFileSync(f + '.1', 'utf8'), 'x'.repeat(200));
  assert.match(fs.readFileSync(f, 'utf8'), / fresh\n$/);
});

test('never throws when the log path is a directory', () => {
  const f = path.join(tmpDir(), 'update.log');
  fs.mkdirSync(f);
  assert.doesNotThrow(() => makeLogger(f, { echo: false })('x'));
});
