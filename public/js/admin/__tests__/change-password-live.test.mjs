// EASYMED_REVIEW client-shell-3 — «Сменить пароль» в меню пользователя.
//
// Окно звало supabase.auth.updateUser, а местная заглушка всегда отвечала
// «updateUser not supported locally yet»; маршрута на сервере не было. Ветка
// успеха к тому же звала toast(), которого admin.js не подключал: после смены
// пароля окно упало бы с ReferenceError.
//
// Теперь окно спрашивает текущий пароль и зовёт changeOwnPassword() из
// admin/auth.js, а тот — POST /api/auth/password. admin.js в node не
// импортируется (boot стартует сразу), поэтому проводка окна проверяется по
// тексту, а сам вызов — настоящим auth.js против настоящего сервера.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../../../server/db/connection.js';
import { migrate } from '../../../../server/db/migrate.js';
import { hashPassword } from '../../../../server/services/auth.js';
import { createApp } from '../../../../server/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..', '..');

globalThis.document = globalThis.document || { documentElement: {}, addEventListener() {}, removeEventListener() {} };
globalThis.window = globalThis.window || {
    location: { hostname: 'localhost' }, localStorage: { getItem: () => null, setItem() {} },
    dispatchEvent() {}, addEventListener() {},
};
globalThis.localStorage = globalThis.localStorage || window.localStorage;
globalThis.CustomEvent = globalThis.CustomEvent || class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };

const db = openDb(':memory:');
migrate(db);
db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)').run('kassa', hashPassword('temporary1'), 'Кассир Тестов', 'cashier');
const server = await new Promise((resolve) => { const s = createApp(db).listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const login = (password) => realFetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'kassa', password }) });
const first = await login('temporary1');
const cookie = first.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
globalThis.fetch = (url, opts = {}) => realFetch(base + url, { ...opts, headers: { ...(opts.headers || {}), Cookie: cookie } });
after(() => { server.close(); server.closeAllConnections(); });

const auth = await import('../auth.js?v=fin2');
const { STRINGS } = await import('../i18n-strings.js?v=fin2');

test('кассир меняет временный пароль на свой', async () => {
    assert.equal(typeof auth.changeOwnPassword, 'function');
    const wrong = await auth.changeOwnPassword('not-it', 'my-own-pass1');
    assert.equal(wrong.error && wrong.error.code, 'wrong_password');
    const res = await auth.changeOwnPassword('temporary1', 'my-own-pass1');
    assert.deepEqual(res, { ok: true });
    assert.equal((await login('temporary1')).status, 401, 'временный пароль больше не подходит');
    assert.equal((await login('my-own-pass1')).status, 200, 'новый подходит');
});

const admin = fs.readFileSync(path.join(ROOT, 'public', 'js', 'admin.js'), 'utf8');
const start = admin.indexOf('function openChangePasswordModal(');
const modal = admin.slice(start, admin.indexOf('\nfunction ', start + 10));

test('admin.js подключает toast (раньше ветка успеха падала с ReferenceError)', () => {
    const ui = /import\s*\{([^}]*)\}\s*from\s*'\.\/admin\/ui\.js'/.exec(admin);
    assert.ok(ui, 'подключение ./admin/ui.js');
    assert.ok(ui[1].split(',').map((s) => s.trim()).includes('toast'), 'toast в подключении ui.js');
    const authImport = /import\s*\{([^}]*)\}\s*from\s*'\.\/admin\/auth\.js\?v=fin2'/.exec(admin);
    assert.ok(authImport && /\bchangeOwnPassword\b/.test(authImport[1]), 'changeOwnPassword из admin/auth.js');
});

test('окно спрашивает текущий пароль и зовёт сервер, а не заглушку updateUser', () => {
    assert.ok(start > 0, 'окно на месте');
    assert.match(modal, /autocomplete:\s*'current-password'/);
    assert.match(modal, /changeOwnPassword\(/);
    assert.doesNotMatch(modal, /updateUser/);
    // Тексты ошибок ставятся через textContent, мимо h(): без tr() они остались бы русскими.
    assert.doesNotMatch(modal, /errEl\.textContent\s*=\s*'[^']/, 'текст ошибки — через tr()');
    assert.doesNotMatch(modal, /toast\('/, 'toast не переводит сам — через tr()');
});

test('каждый русский текст окна есть в словаре на en и uz', () => {
    // Все строки в кавычках по порядку (комментарии убраны), из них — русские.
    const code = modal.replace(/\/\/[^\n]*/g, '');
    const lits = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((m) => m[1]).filter((x) => /[А-Яа-яЁё]/.test(x));
    assert.ok(lits.length >= 8, 'тексты найдены');
    for (const s of lits) {
        const key = s.trim();
        const e = STRINGS[key];
        assert.ok(e && e.en && e.uz, 'нет перевода: ' + key);
        assert.doesNotMatch(e.uz, /'/, 'узбекский — с ʻ и ʼ: ' + key);
        assert.doesNotMatch(e.uz, /[А-Яа-яЁё]/, 'узбекский — латиницей: ' + key);
    }
});
