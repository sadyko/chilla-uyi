// USERS_ROUTE_I18N_V1 — «Сотрудники» shows the /api/users refusals as a toast. The route
// answers in English (it also serves the English /users page), and employees.js showed
// e.message raw: an admin in the Russian screen read «Username already exists.». Each
// refusal the editor can reach is now a dictionary key (en = the server text, ru, uz),
// and every employees.js toast of a server message goes through tr().
// The messages are produced by the real route (called directly, as in users-salary.test.js),
// so a reworded server message fails here instead of silently going English again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { userRoutes } from '../../../../server/routes/users.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');

// i18n.js reads the stored language and sets <html lang> at load.
globalThis.document = globalThis.document || { documentElement: {}, addEventListener() {}, removeEventListener() {} };
globalThis.window = globalThis.window || {
  location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
  dispatchEvent() {}, addEventListener() {},
};
globalThis.localStorage = globalThis.localStorage || window.localStorage;
globalThis.CustomEvent = globalThis.CustomEvent || class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };

const { STRINGS } = await import('../i18n-strings.js?v=fin2');
const { tr, setLang } = await import('../i18n.js?v=fin2');

function callRouter(router, method, url, body, user) {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, body, user, headers: {}, sessionId: 'test' };
    const res = {
      statusCode: 200,
      set() { return this; },
      setHeader() { return this; },
      status(c) { this.statusCode = c; return this; },
      json(o) { resolve({ status: this.statusCode, json: o }); return this; },
    };
    router(req, res, (err) => reject(err || new Error('no route: ' + method + ' ' + url)));
  });
}

function fresh() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active) VALUES (1,'boss','x','Админ Тестов','admin',1)").run();
  // An admin whose own account is already switched off: the only way to reach
  // «last active admin» without first hitting «your own account».
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active) VALUES (2,'old.boss','x','Админ Архивов','admin',0)").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active) VALUES (3,'nurse','x','Сестра Тестова','nurse',1)").run();
  return db;
}

const BOSS = { id: 1, role: 'admin', extra_roles: [] };
const OLD_BOSS = { id: 2, role: 'admin', extra_roles: [] };
const NURSE = { id: 3, role: 'nurse', extra_roles: [] };

// What the editor can send → the refusal the route gives.
const CASES = [
  ['POST', '/', { username: 'ab', password: 'long-enough-1', role: 'doctor' }, BOSS, 400],
  ['POST', '/', { username: 'new.doc', password: 'short', role: 'doctor' }, BOSS, 400],
  ['POST', '/', { username: 'boss', password: 'long-enough-1', role: 'doctor' }, BOSS, 400],
  ['PATCH', '/3', { password: 'short' }, BOSS, 400],
  ['PATCH', '/1', { is_active: false }, BOSS, 400],
  ['PATCH', '/1', { role: 'doctor' }, OLD_BOSS, 400],
  ['GET', '/', undefined, NURSE, 403],
];

async function refusals() {
  const db = fresh();
  try {
    const router = userRoutes(db);
    const out = [];
    for (const [method, url, body, user, status] of CASES) {
      const r = await callRouter(router, method, url, body, user);
      assert.equal(r.status, status, method + ' ' + url + ': ' + JSON.stringify(r.json));
      out.push(r.json.error.message);
    }
    return [...new Set(out)];
  } finally { db.close(); }
}

test('the route gives the refusals this test expects', async () => {
  assert.deepEqual((await refusals()).sort(), [
    'At least one active admin must remain.',
    'Not allowed for your role.',
    'Password must be 8 characters or more (max 72 bytes).',
    'Username already exists.',
    'Username must be 3-30 characters: letters, digits, . _ -',
    'You cannot deactivate or demote your own account.',
  ]);
});

test('every refusal of the users route is in the dictionary (en = server text, ru, uz)', async () => {
  for (const s of await refusals()) {
    const e = STRINGS[s];
    assert.ok(e, 'no dictionary entry: ' + s);
    assert.equal(e.en, s, 'en must be the server text: ' + s);
    assert.ok(e.ru && e.uz, 'no ru/uz: ' + s);
    assert.notEqual(e.ru, s, 'ru not translated: ' + s);
    assert.notEqual(e.uz, s, 'uz not translated: ' + s);
    assert.ok(/[А-Яа-яЁё]/.test(e.ru), 'ru is not Russian: ' + e.ru);
  }
});

test('each new key is defined once', async () => {
  const source = fs.readFileSync(path.join(HERE, '..', 'i18n-strings.js'), 'utf8');
  for (const s of await refusals()) {
    const n = source.split(JSON.stringify(s) + ':').length - 1;
    assert.equal(n, 1, 'key appears ' + n + ' times: ' + s);
  }
});

test('Uzbek is Latin with ʻ and ʼ, no straight apostrophe', async () => {
  for (const s of await refusals()) {
    const uz = STRINGS[s].uz;
    assert.ok(!/['`’‘]/.test(uz), 'straight apostrophe in uz: ' + uz);
    assert.ok(!/[А-Яа-яЁё]/.test(uz), 'Cyrillic in uz: ' + uz);
  }
});

test('in Russian the refusal reads Russian', async () => {
  setLang('ru');
  try {
    for (const s of await refusals()) assert.equal(tr(s), STRINGS[s].ru, s);
    assert.equal(tr('Username already exists.'), 'Такой логин уже есть.');
  } finally { setLang('en'); }
});

test('employees.js shows every server refusal through tr()', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin', 'views', 'employees.js'), 'utf8');
  const raw = src.split('\n').filter((l) => /toast\(\s*e\.message/.test(l)).map((l) => l.trim());
  assert.deepEqual(raw, [], 'a toast shows e.message without tr()');
  assert.equal((src.match(/toast\(tr\(e\.message \|\| '[^']+'\), 'fail'\)/g) || []).length, 3,
    'reactivate, delete and save toasts go through tr()');
});
