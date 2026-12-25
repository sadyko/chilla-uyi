// server/routes/license.test.js
// LICENSE_V1 — активация по HTTP: состояние, ввод кода, заслон, выдача кодов поставщиком.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';
import { generateVendorKeys, readPrivateKey, readVendor } from '../license/vendor-files.js';
import { issueCode, todayYmd } from '../license/license.js';
import { normalizeInstallationId } from '../../public/js/shared/license-code.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'em-license-http-'));
const vendorA = path.join(tmp, 'vendor');
const pubA = path.join(tmp, 'public.json');
process.env.EASYMED_PUBLIC_KEY_FILE = pubA;
generateVendorKeys({ dir: vendorA, publicKeyFile: pubA });
const keyA = readPrivateKey(vendorA);
const asClient = () => { process.env.EASYMED_VENDOR_DIR = path.join(tmp, 'nowhere'); };
const asVendor = () => { process.env.EASYMED_VENDOR_DIR = vendorA; };
asClient();

async function startServer(opts = { license: true }) {
  const db = openDb(':memory:');
  migrate(db);
  const add = db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)');
  add.run('boss', hashPassword('password1'), 'Boss', 'admin');
  add.run('nurse', hashPassword('password1'), 'Nurse', 'nurse');
  const server = await new Promise((resolve) => { const s = createApp(db, opts).listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (username) => {
    const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'password1' }) });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  };
  const api = async (method, p, body, cookie) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const instOf = () => db.prepare('SELECT installation_id FROM license').get().installation_id;
  const stop = () => { server.close(); server.closeAllConnections(); };
  return { db, base, login, api, instOf, stop };
}
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

test('состояние видит любой вошедший; без входа — 401', async () => {
  const s = await startServer();
  try {
    assert.equal((await s.api('GET', '/api/license')).status, 401);
    const nurse = await s.login('nurse');
    const r = await s.api('GET', '/api/license', null, nurse);
    assert.equal(r.status, 200);
    assert.equal(r.json.state, 'none');
    assert.equal(normalizeInstallationId(r.json.installation_id), s.instOf());
    assert.equal(r.json.vendor_machine, false);
    assert.equal(r.json.code, undefined, 'сам код наружу не отдаётся');
  } finally { s.stop(); }
});

test('заслон: пока не активирована, данные не отдаются, а вход и активация работают', async () => {
  const s = await startServer();
  try {
    const boss = await s.login('boss');
    const blocked = await s.api('GET', '/api/users', null, boss);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.error.code, 'license_expired');
    assert.equal(blocked.json.error.state, 'none');
    assert.match(blocked.json.error.message, /не активирована/);
    assert.equal((await s.api('POST', '/api/rpc/admission_health', { admission_id: 1 }, boss)).json.error.code, 'license_expired');
    assert.equal((await s.api('GET', '/api/db/patients?select=id', null, boss)).json.error.code, 'license_expired');
    assert.equal((await s.api('GET', '/api/auth/me', null, boss)).status, 200);
    assert.equal((await s.api('GET', '/api/health')).status, 200);
    // Ввели код — всё открылось.
    const code = issueCode({ installation_id: s.instOf(), valid_until: addDays(todayYmd(), 30), privateKey: keyA });
    const act = await s.api('POST', '/api/license/activate', { code }, boss);
    assert.equal(act.status, 200);
    assert.equal(act.json.state, 'active');
    assert.equal(act.json.days_left, 30);
    assert.equal((await s.api('GET', '/api/users', null, boss)).status, 200);
    assert.equal(s.db.prepare('SELECT activated_by FROM license').get().activated_by, 1, 'кто ввёл — записано');
  } finally { s.stop(); }
});

test('ввести код может только администратор; плохой код — понятный отказ', async () => {
  const s = await startServer();
  try {
    const nurse = await s.login('nurse');
    const code = issueCode({ installation_id: s.instOf(), valid_until: addDays(todayYmd(), 30), privateKey: keyA });
    assert.equal((await s.api('POST', '/api/license/activate', { code }, nurse)).status, 403);
    assert.equal((await s.api('POST', '/api/license/activate', { code })).status, 401);
    const boss = await s.login('boss');
    const bad = await s.api('POST', '/api/license/activate', { code: 'ABCDEF-GHIJKL' }, boss);
    assert.equal(bad.status, 400);
    assert.match(bad.json.error.message, /не распознан/);
    const foreign = issueCode({ installation_id: 'A1B2C3D4', valid_until: addDays(todayYmd(), 30), privateKey: keyA });
    assert.match((await s.api('POST', '/api/license/activate', { code: foreign }, boss)).json.error.message, /другой установки/);
    assert.equal((await s.api('POST', '/api/license/activate', {}, boss)).status, 400);
  } finally { s.stop(); }
});

test('без флага license заслона нет (так работают остальные тесты), а состояние доступно', async () => {
  const s = await startServer({});
  try {
    const boss = await s.login('boss');
    assert.equal((await s.api('GET', '/api/users', null, boss)).status, 200);
    assert.equal((await s.api('GET', '/api/license', null, boss)).json.state, 'none');
  } finally { s.stop(); }
});

test('на машине клиента выдачи кодов нет', async () => {
  const s = await startServer();
  try {
    const boss = await s.login('boss');
    assert.equal((await s.api('GET', '/api/license/vendor', null, boss)).status, 404);
    assert.equal((await s.api('POST', '/api/license/vendor/unlock', { password: 'x' }, boss)).status, 404);
    assert.equal((await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4', days: 30 }, boss)).status, 404);
  } finally { s.stop(); }
});

test('машина поставщика: пароль, открытие панели, выдача кода, журнал, закрытие', async () => {
  asVendor();
  const s = await startServer();
  try {
    const boss = await s.login('boss');
    assert.equal((await s.api('GET', '/api/license', null, boss)).json.state, 'vendor');
    let v = await s.api('GET', '/api/license/vendor', null, boss);
    assert.equal(v.status, 200);
    assert.deepEqual(v.json, { password_set: false, unlocked: false, issued: [] });
    // Пока пароля нет, выдача закрыта.
    assert.equal((await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4', days: 30 }, boss)).status, 403);
    // Первый пароль — без текущего; короткий — отказ.
    assert.equal((await s.api('POST', '/api/license/vendor/password', { password: '123' }, boss)).status, 400);
    assert.equal((await s.api('POST', '/api/license/vendor/password', { password: 'vendor-secret-1' }, boss)).status, 200);
    assert.ok(readVendor(vendorA).password_hash);
    // Открыть панель: не тот пароль — 401, тот — открыта.
    assert.equal((await s.api('POST', '/api/license/vendor/unlock', { password: 'nope' }, boss)).status, 401);
    assert.equal((await s.api('GET', '/api/license/vendor', null, boss)).json.unlocked, false);
    const un = await s.api('POST', '/api/license/vendor/unlock', { password: 'vendor-secret-1' }, boss);
    assert.equal(un.status, 200);
    assert.equal(un.json.unlocked, true);
    // Выдать код на 30 дней.
    const issued = await s.api('POST', '/api/license/vendor/issue', { installation_id: 'a1b2-c3d4', days: 30, note: 'Chilla Uyi' }, boss);
    assert.equal(issued.status, 200);
    assert.match(issued.json.code, /^[A-Z2-7]{6}(-[A-Z2-7]{1,6})+$/);
    assert.equal(issued.json.installation_id, 'A1B2-C3D4');
    assert.equal(issued.json.valid_until, addDays(todayYmd(), 30));
    // И до даты.
    const until = await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4', valid_until: '2027-03-31' }, boss);
    assert.equal(until.status, 200);
    assert.equal(until.json.valid_until, '2027-03-31');
    // Отказы: чужой формат установки, дата в прошлом, ни дней, ни даты.
    assert.equal((await s.api('POST', '/api/license/vendor/issue', { installation_id: 'XYZ', days: 30 }, boss)).status, 400);
    assert.equal((await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4', valid_until: '2020-01-01' }, boss)).status, 400);
    assert.equal((await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4' }, boss)).status, 400);
    assert.equal((await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4', days: 0 }, boss)).status, 400);
    // Журнал: оба кода, новые сверху.
    v = await s.api('GET', '/api/license/vendor', null, boss);
    assert.equal(v.json.issued.length, 2);
    assert.equal(v.json.issued[0].valid_until, '2027-03-31');
    assert.equal(v.json.issued[1].note, 'Chilla Uyi');
    assert.equal(v.json.issued[1].code, issued.json.code);
    // Выданный код действительно активирует установку A1B2C3D4 на машине клиента.
    asClient();
    const c = await startServer();
    try {
      c.db.prepare("UPDATE license SET installation_id = 'A1B2C3D4'").run();
      const cb = await c.login('boss');
      assert.equal((await c.api('POST', '/api/license/activate', { code: issued.json.code }, cb)).json.state, 'active');
    } finally { c.stop(); asVendor(); }
    // Смена пароля требует текущий.
    assert.equal((await s.api('POST', '/api/license/vendor/password', { password: 'vendor-secret-2' }, boss)).status, 401);
    assert.equal((await s.api('POST', '/api/license/vendor/password', { current: 'vendor-secret-1', password: 'vendor-secret-2' }, boss)).status, 200);
    // Закрыть панель — выдача снова закрыта.
    assert.equal((await s.api('POST', '/api/license/vendor/lock', {}, boss)).status, 200);
    assert.equal((await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4', days: 30 }, boss)).status, 403);
    // Не администратор панели не видит вовсе.
    const nurse = await s.login('nurse');
    assert.equal((await s.api('GET', '/api/license/vendor', null, nurse)).status, 403);
  } finally { s.stop(); asClient(); }
});

test('подбор пароля поставщика ограничен', async () => {
  asVendor();
  fs.writeFileSync(path.join(vendorA, 'vendor.json'), JSON.stringify({ password_hash: hashPassword('vendor-secret-9'), issued: [] }));
  const s = await startServer();
  try {
    const boss = await s.login('boss');
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await s.api('POST', '/api/license/vendor/unlock', { password: 'wrong' + i }, boss)).status;
    assert.equal(last, 429);
    assert.equal((await s.api('POST', '/api/license/vendor/unlock', { password: 'vendor-secret-9' }, boss)).status, 429, 'и верный пароль ждёт окончания паузы');
  } finally { s.stop(); asClient(); }
});

test('дата окончания дальше 06.06.2179 в код не помещается — понятный отказ 400, а не 500', async () => {
  asVendor();
  fs.writeFileSync(path.join(vendorA, 'vendor.json'), JSON.stringify({ password_hash: hashPassword('vendor-secret-8'), issued: [] }));
  const s = await startServer();
  try {
    const boss = await s.login('boss');
    assert.equal((await s.api('POST', '/api/license/vendor/unlock', { password: 'vendor-secret-8' }, boss)).status, 200);
    // Последний день, который помещается в код (65535 дней от 2000-01-01), выдаётся как раньше.
    const last = await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4', valid_until: '2179-06-06' }, boss);
    assert.equal(last.status, 200);
    assert.equal(last.json.valid_until, '2179-06-06');
    for (const far of ['2179-06-07', '2200-01-01', '9999-12-31']) {
      const r = await s.api('POST', '/api/license/vendor/issue', { installation_id: 'A1B2C3D4', valid_until: far }, boss);
      assert.equal(r.status, 400, far);
      assert.equal(r.json.error.code, 'bad_request', far);
      assert.match(r.json.error.message, /не позже 06\.06\.2179/, far);
    }
    // Отказы в журнал выданных кодов не попали.
    const v = await s.api('GET', '/api/license/vendor', null, boss);
    assert.deepEqual(v.json.issued.map((e) => e.valid_until), ['2179-06-06']);
  } finally { s.stop(); asClient(); }
});

test('index.js: заслон активации отключён', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.js'), 'utf8');
  assert.match(src, /createApp\(db, \{ license: false \}\)\.listen\(/);
});
