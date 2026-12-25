// EASYMED_REVIEW client-shell-9 — на экране входа нет «Create an account».
//
// Кнопка вела в регистрацию облачной версии (showSignup -> showCreateClinicOnly):
// «Open your clinic … <your-clinic>.easymed.uz … 7-day free trial», а её кнопки
// уводили компьютер клиники на https://easymed.uz/. В местной установке учётные
// записи заводит администратор клиники — это экран теперь и говорит.
// showLogin() в node не выполнить (нужен DOM, см. clinic-after-login.test.mjs):
// проверяем его текст и словарь.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');

globalThis.document = { documentElement: {}, addEventListener() {}, removeEventListener() {} };
globalThis.window = {
  location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
  dispatchEvent() {}, addEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };

const { STRINGS } = await import('../i18n-strings.js?v=fin2');
const { tr, setLang } = await import('../i18n.js');

const admin = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
const start = admin.indexOf('function showLogin(');
const login = admin.slice(start, admin.indexOf('\n}\n', start));
const ASK_ADMIN = 'Нет учётной записи? Обратитесь к администратору клиники.';

test('экран входа не ведёт в регистрацию облачной версии', () => {
  assert.ok(start > -1, 'showLogin() есть');
  assert.ok(!login.includes('showSignup('), 'кнопки «Create an account» больше нет');
  assert.ok(!login.includes('Create an account'));
  assert.ok(!login.includes("Don't have an account?"));
  assert.ok(!/easymed\.uz/.test(login), 'и ссылок наружу');
});

test('вместо неё — строка «обратитесь к администратору» на языке экрана', () => {
  assert.ok(login.includes("'" + ASK_ADMIN + "'"), 'строка стоит в showLogin буква в букву');
  const e = STRINGS[ASK_ADMIN];
  assert.ok(e, 'перевод есть');
  assert.equal(e.ru, ASK_ADMIN);
  assert.equal(e.en, 'No account? Ask the clinic administrator.');
  assert.ok(e.uz && !/[А-Яа-яЁё]/.test(e.uz) && !/['`’‘]/.test(e.uz), 'uz: ' + e.uz);
  assert.ok(e.uz.includes('\u02BB') || e.uz.includes('\u02BC'), 'uz пишет ʻ/ʼ: ' + e.uz);
  const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
  assert.equal(source.split(JSON.stringify(ASK_ADMIN) + ':').length - 1, 1, 'ключ один раз');
  setLang('uz');
  try { assert.equal(tr(ASK_ADMIN), e.uz); } finally { setLang('en'); }
});

test('карточка входа по-прежнему собирает форму', () => {
  assert.match(login, /\n\s+form,\n/, 'форма входа в карточке');
  assert.ok(!/\n\s+signupRow,\n/.test(login), 'ряда регистрации в карточке нет');
});
