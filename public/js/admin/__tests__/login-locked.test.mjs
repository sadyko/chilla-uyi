// LOGIN_LOCKED_V1 — after 5 wrong passwords the server locks the login for 5 minutes
// and answers 429 {code:'locked'}. The sign-in form used to turn every refusal into
// «Wrong username or password.», in English and untranslated: a user who then typed the
// right password kept reading "wrong password" for 5 minutes and thought it had been
// changed. Now the lockout says so, and the form shows the message through tr().
// The client goes through the real bridge (supabase.js → db-auth.js); the server's
// answer is stubbed at fetch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');

// i18n.js reads the stored language and sets <html lang> at load.
globalThis.document = { documentElement: {}, addEventListener() {}, removeEventListener() {} };
globalThis.window = {
  location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
  dispatchEvent() {}, addEventListener() {},
};
globalThis.localStorage = window.localStorage;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };

const LOCKED = { status: 429, body: { error: { code: 'locked', message: 'Too many attempts. Try again in a few minutes.' } } };
const WRONG = { status: 401, body: { error: { code: 'invalid_credentials', message: 'Wrong username or password.' } } };
let reply = WRONG;
const calls = [];
globalThis.fetch = async (url, opts) => {
  calls.push({ url: String(url), body: opts && opts.body });
  return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
};

const { verifyLogin } = await import('../auth.js?v=fin2');
const { STRINGS } = await import('../i18n-strings.js?v=fin2');
const { tr, setLang } = await import('../i18n.js?v=fin2');

const LOCK_MSG = 'Too many attempts. Try again in a few minutes.';

test('a locked login says so instead of «wrong password»', async () => {
  reply = LOCKED;
  const res = await verifyLogin('aziza', 'the-right-password');
  assert.equal(res.error, LOCK_MSG);
  assert.ok(calls.some((c) => c.url.endsWith('/api/auth/login')), 'goes through the real auth bridge');
});

test('a wrong password still says «Wrong username or password.»', async () => {
  reply = WRONG;
  const res = await verifyLogin('aziza', 'typo');
  assert.equal(res.error, 'Wrong username or password.');
});

test('the lockout message is translated (ru, uz), keyed once', () => {
  const e = STRINGS[LOCK_MSG];
  assert.ok(e, 'no dictionary entry for ' + LOCK_MSG);
  assert.equal(e.en, LOCK_MSG);
  assert.equal(e.ru, 'Слишком много попыток. Попробуйте через несколько минут.');
  assert.ok(e.uz && e.uz.includes('\u02BB'), 'uz uses ʻ: ' + e.uz);
  assert.ok(!/['`’‘]/.test(e.uz), 'straight apostrophe in uz: ' + e.uz);
  assert.ok(!/[А-Яа-яЁё]/.test(e.uz), 'Cyrillic in uz: ' + e.uz);
  const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
  assert.equal(source.split(JSON.stringify(LOCK_MSG) + ':').length - 1, 1, 'key defined once');
});

test('in Russian the form reads Russian for both refusals', () => {
  setLang('ru');
  try {
    assert.equal(tr(LOCK_MSG), 'Слишком много попыток. Попробуйте через несколько минут.');
    assert.equal(tr('Wrong username or password.'), 'Неверное имя пользователя или пароль.');
  } finally { setLang('en'); }
});

// showLogin() cannot run without a DOM (see clinic-after-login.test.mjs): check its source.
test('the sign-in form writes the refusal through tr()', () => {
  const admin = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
  const start = admin.indexOf('function showLogin(');
  assert.ok(start > -1, 'showLogin() must exist');
  const body = admin.slice(start, start + admin.slice(start).indexOf('\n}\n'));
  assert.match(body, /await verifyLogin\(/);
  assert.match(body, /if \(res\.error\) \{ errEl\.textContent = tr\(res\.error\);/);
  assert.doesNotMatch(body, /errEl\.textContent = res\.error/);
});
