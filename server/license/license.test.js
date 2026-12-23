// server/license/license.test.js
// LICENSE_V1 — коды активации: выдача, проверка, состояние, принятие.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { generateVendorKeys, hasPrivateKey, readPrivateKey, readVendor, writeVendor, vendorDir } from './vendor-files.js';
import { issueCode, verifyCode, licenseStatus, activate, isLocked, requireLicense, readPublicKey, todayYmd, LicenseError } from './license.js';
import { normalizeCode, formatInstallationId } from '../../public/js/shared/license-code.js';

// Ключи — во временные файлы: тест не должен ни читать ключ поставщика с этой
// машины, ни писать в его папку.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'em-license-'));
const vendorA = path.join(tmp, 'vendor-a');
const vendorB = path.join(tmp, 'vendor-b');
const pubA = path.join(tmp, 'public-a.json');
const pubB = path.join(tmp, 'public-b.json');
process.env.EASYMED_VENDOR_DIR = vendorA;
process.env.EASYMED_PUBLIC_KEY_FILE = pubA;
generateVendorKeys({ dir: vendorA, publicKeyFile: pubA });
generateVendorKeys({ dir: vendorB, publicKeyFile: pubB });
const keyA = readPrivateKey(vendorA);
const keyB = readPrivateKey(vendorB);
// Машина клиента: ключа поставщика нет.
const asClient = () => { process.env.EASYMED_VENDOR_DIR = path.join(tmp, 'nowhere'); };
const asVendor = () => { process.env.EASYMED_VENDOR_DIR = vendorA; };

const NOW = new Date(2026, 10, 7, 12, 0);   // 07.11.2026, местное время
const fresh = () => { const db = openDb(':memory:'); migrate(db); return db; };
const instOf = (db) => db.prepare('SELECT installation_id FROM license').get().installation_id;

test('ключи поставщика: закрытый — в папке поставщика, открытый — файлом для клиентов', () => {
  assert.ok(fs.existsSync(path.join(vendorA, 'private.key')));
  assert.ok(fs.existsSync(pubA));
  assert.equal(readVendor(vendorA).password_hash, null);
  assert.deepEqual(readVendor(vendorA).issued, []);
  assert.throws(() => generateVendorKeys({ dir: vendorA, publicKeyFile: pubA }), /exists/i, 'повторная генерация без force отказана');
  assert.equal(vendorDir(), vendorA);
  assert.ok(hasPrivateKey());
});

test('код выдаётся под установку и срок, проверяется открытым ключом и читается обратно', () => {
  const code = issueCode({ installation_id: 'A1B2C3D4', valid_until: '2026-12-31', issued_at: '2026-11-07', privateKey: keyA });
  assert.match(code, /^[A-Z2-7]{6}(-[A-Z2-7]{1,6})+$/, code);
  assert.equal(normalizeCode(code).length, 117, 'девять байт нагрузки и подпись в 64 байта');
  const p = verifyCode(code, readPublicKey(pubA));
  assert.deepEqual(p, { version: 1, installation_id: 'A1B2C3D4', valid_until: '2026-12-31', issued_at: '2026-11-07' });
  // Набранный как попало — тот же код.
  assert.deepEqual(verifyCode(code.toLowerCase().replace(/-/g, ' '), readPublicKey(pubA)), p);
});

test('подделка не проходит: другой ключ, один изменённый знак, обрывок', () => {
  const code = issueCode({ installation_id: 'A1B2C3D4', valid_until: '2026-12-31', issued_at: '2026-11-07', privateKey: keyA });
  assert.equal(verifyCode(code, readPublicKey(pubB)), null, 'подписано не тем ключом');
  const raw = normalizeCode(code);
  const flipped = raw.slice(0, 20) + (raw[20] === 'A' ? 'B' : 'A') + raw.slice(21);
  assert.equal(verifyCode(flipped, readPublicKey(pubA)), null, 'один знак — и подпись не сходится');
  assert.equal(verifyCode('', readPublicKey(pubA)), null);
  assert.equal(verifyCode('ABC', readPublicKey(pubA)), null);
  assert.equal(verifyCode(code, null), null, 'без открытого ключа проверить нечем');
});

test('состояние: без кода — не активирована; машина поставщика — без ограничений', () => {
  const db = fresh();
  asClient();
  const st = licenseStatus(db, { now: NOW });
  assert.equal(st.state, 'none');
  assert.equal(st.installation_id, formatInstallationId(instOf(db)));
  assert.equal(st.vendor_machine, false);
  assert.equal(st.public_key, true);
  assert.ok(isLocked(st));
  asVendor();
  const v = licenseStatus(db, { now: NOW });
  assert.equal(v.state, 'vendor');
  assert.equal(v.vendor_machine, true);
  assert.ok(!isLocked(v));
  asClient();
  db.close();
});

test('активация: код под эту установку принимается и даёт срок', () => {
  const db = fresh();
  asClient();
  const code = issueCode({ installation_id: instOf(db), valid_until: '2026-12-31', issued_at: '2026-11-07', privateKey: keyA });
  const st = activate(db, { code: code.toLowerCase(), user_id: null, now: NOW });
  assert.equal(st.state, 'active');
  assert.equal(st.valid_until, '2026-12-31');
  assert.equal(st.days_left, 54);
  assert.ok(!isLocked(st));
  const row = db.prepare('SELECT code, valid_until, activated_at FROM license').get();
  assert.equal(row.code, normalizeCode(code));
  assert.equal(row.valid_until, '2026-12-31');
  assert.match(row.activated_at, /^\d{4}-\d{2}-\d{2}T/);
  db.close();
});

test('активация: отказы — не код, чужая установка, просроченный код, код старее введённого', () => {
  const db = fresh();
  asClient();
  const refused = (fn, re) => assert.throws(fn, (e) => { assert.ok(e instanceof LicenseError); assert.match(e.message, re); return true; });
  refused(() => activate(db, { code: 'ABCDEF-GHIJKL', now: NOW }), /не распознан/);
  refused(() => activate(db, { code: '', now: NOW }), /не распознан/);
  const foreign = issueCode({ installation_id: 'A1B2C3D4', valid_until: '2026-12-31', issued_at: '2026-11-07', privateKey: keyA });
  refused(() => activate(db, { code: foreign, now: NOW }), /другой установки \(A1B2-C3D4\)/);
  const stale = issueCode({ installation_id: instOf(db), valid_until: '2026-11-06', issued_at: '2026-10-01', privateKey: keyA });
  refused(() => activate(db, { code: stale, now: NOW }), /уже истёк/);
  const otherVendor = issueCode({ installation_id: instOf(db), valid_until: '2026-12-31', issued_at: '2026-11-07', privateKey: keyB });
  refused(() => activate(db, { code: otherVendor, now: NOW }), /не распознан/);
  // Введённый позже код не может быть выдан раньше уже принятого: иначе клиент
  // вернул бы старый длинный код поверх нового короткого.
  const longOld = issueCode({ installation_id: instOf(db), valid_until: '2027-12-31', issued_at: '2026-11-01', privateKey: keyA });
  const shortNew = issueCode({ installation_id: instOf(db), valid_until: '2026-11-30', issued_at: '2026-11-07', privateKey: keyA });
  activate(db, { code: shortNew, now: NOW });
  refused(() => activate(db, { code: longOld, now: NOW }), /старее/);
  assert.equal(licenseStatus(db, { now: NOW }).valid_until, '2026-11-30');
  // Тот же день выдачи — можно (поставщик перевыдал код).
  const sameDay = issueCode({ installation_id: instOf(db), valid_until: '2027-01-31', issued_at: '2026-11-07', privateKey: keyA });
  activate(db, { code: sameDay, now: NOW });
  assert.equal(licenseStatus(db, { now: NOW }).valid_until, '2027-01-31');
  db.close();
});

test('срок действует по последний день включительно; за неделю — «истекает»; после — «истёк»', () => {
  const db = fresh();
  asClient();
  activate(db, { code: issueCode({ installation_id: instOf(db), valid_until: '2026-11-20', issued_at: '2026-11-07', privateKey: keyA }), now: NOW });
  const at = (d, h = 12) => licenseStatus(db, { now: new Date(2026, 10, d, h) });
  assert.equal(at(7).state, 'active');
  assert.equal(at(7).days_left, 13);
  assert.equal(at(13).state, 'expiring');
  assert.equal(at(13).days_left, 7);
  assert.equal(at(20, 23).state, 'expiring', 'последний день — ещё работает');
  assert.equal(at(20).days_left, 0);
  assert.equal(at(21, 0).state, 'expired');
  assert.equal(at(21).days_left, -1);
  assert.ok(isLocked(at(21)));
  assert.ok(!isLocked(at(20)));
  db.close();
});

test('правка срока прямо в базе ничего не даёт: код сверяется заново', () => {
  const db = fresh();
  asClient();
  activate(db, { code: issueCode({ installation_id: instOf(db), valid_until: '2026-11-20', issued_at: '2026-11-07', privateKey: keyA }), now: NOW });
  db.prepare("UPDATE license SET valid_until = '2099-12-31'").run();
  assert.equal(licenseStatus(db, { now: NOW }).valid_until, '2026-11-20');
  db.prepare("UPDATE license SET code = 'AAAAAAAAAAAAAAAA'").run();
  assert.equal(licenseStatus(db, { now: NOW }).state, 'invalid');
  assert.ok(isLocked(licenseStatus(db, { now: NOW })));
  // Код, выданный под другую установку, подставленный в базу, — тоже не годится.
  db.prepare('UPDATE license SET code = ?').run(normalizeCode(issueCode({ installation_id: 'A1B2C3D4', valid_until: '2099-12-31', issued_at: '2026-11-07', privateKey: keyA })));
  assert.equal(licenseStatus(db, { now: NOW }).state, 'invalid');
  db.close();
});

test('без файла открытого ключа активировать нечем — состояние «unverified»', () => {
  const db = fresh();
  asClient();
  const saved = process.env.EASYMED_PUBLIC_KEY_FILE;
  process.env.EASYMED_PUBLIC_KEY_FILE = path.join(tmp, 'missing.json');
  try {
    const st = licenseStatus(db, { now: NOW });
    assert.equal(st.state, 'unverified');
    assert.equal(st.public_key, false);
    assert.ok(isLocked(st));
    assert.throws(() => activate(db, { code: 'ABCDEF', now: NOW }), /ключ/);
  } finally { process.env.EASYMED_PUBLIC_KEY_FILE = saved; }
  db.close();
});

test('заслон: пока программа не активирована, запросы отвечают license_expired', async () => {
  const db = fresh();
  asClient();
  const mw = requireLicense(db);
  const call = () => new Promise((resolve) => {
    const res = { status(c) { this.code = c; return this; }, json(b) { resolve({ status: this.code, body: b }); } };
    mw({}, res, () => resolve({ status: 200, body: null }));
  });
  const r = await call();
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'license_expired');
  assert.equal(r.body.error.state, 'none');
  activate(db, { code: issueCode({ installation_id: instOf(db), valid_until: '2099-12-31', issued_at: todayYmd(), privateKey: keyA }), now: new Date() });
  assert.equal((await call()).status, 200);
  db.close();
});

test('журнал поставщика: пароль и выданные коды — в его папке', () => {
  asVendor();
  writeVendor({ password_hash: 'h', issued: [{ installation_id: 'A1B2C3D4', valid_until: '2026-12-31', issued_at: '2026-11-07', note: 'Chilla Uyi', code: 'X' }] }, vendorA);
  const v = readVendor(vendorA);
  assert.equal(v.password_hash, 'h');
  assert.equal(v.issued.length, 1);
  asClient();
});
