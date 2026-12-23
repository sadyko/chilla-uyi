// TEST_LOCALE_V1 — the tests see the screens in Russian on every machine.
//
// With nothing stored, the screens take their language from navigator.language
// (public/js/admin/i18n.js detect()), and Node fills that from the operating
// system. On the owner's Russian Windows the screens render in Russian; on
// GitHub's English Windows runner they rendered in English, and 30 screen tests
// that read Russian labels failed there. The clinic works in Russian.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('npm test loads the Russian-language preload for every test file', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.test, /--import \.\/scripts\/test-locale\.mjs /);
});

test('under npm test the operating system language reads as Russian', () => {
  assert.equal(navigator.language, 'ru-RU');
  assert.deepEqual([...navigator.languages], ['ru-RU', 'ru']);
});
