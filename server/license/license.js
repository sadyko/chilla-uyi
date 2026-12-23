// server/license/license.js
// LICENSE_V1 — активация программы на срок.
//
// Поставщик ставит программу клинике на срок — на столько-то дней или до даты.
// Срок несёт код активации: подписанная закрытым ключом поставщика запись
// «установка такая-то действует до такой-то даты». Клиника вводит код у себя;
// программа проверяет подпись открытым ключом (server/license/public-key.json)
// и с этого дня работает до указанной даты включительно. Когда срок вышел,
// сервер отвечает на запросы license_expired, а экран показывает заслон с
// кодом установки и полем для нового кода.
//
// Что это даёт и чего не даёт. Подделать код без закрытого ключа нельзя;
// поправить дату в базе — тоже: при каждой проверке код сверяется заново.
// Перевод часов на компьютере клиники назад здесь не ловится — это защита от
// честного клиента, а не от взлома.
//
// Код установки (8 шестнадцатеричных знаков) создаёт миграция 110 — у каждой
// базы свой. Код активации привязан к нему: один код — одна клиника.
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  base32Encode, base32Decode, normalizeCode, groupCode, normalizeInstallationId, formatInstallationId,
  packPayload, unpackPayload, daysSinceEpoch, PAYLOAD_BYTES,
} from '../../public/js/shared/license-code.js';
import { hasPrivateKey, publicKeyFile } from './vendor-files.js';

export class LicenseError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const SIGNATURE_BYTES = 64;
export const EXPIRING_DAYS = 7;   // за столько дней до конца срока — предупреждение
const LOCKED_STATES = new Set(['none', 'invalid', 'expired', 'unverified']);

const pad2 = (n) => String(n).padStart(2, '0');
// Календарный день клиники: срок считают по местным часам, как и люди.
export function todayYmd(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

// Открытый ключ поставщика — из файла программы; null, если файла нет.
let pubCache = { file: null, mtime: 0, key: null };
export function readPublicKey(file) {
  const f = file || publicKeyFile();
  let st;
  try { st = fs.statSync(f); } catch { return null; }
  if (pubCache.file === f && pubCache.mtime === st.mtimeMs) return pubCache.key;
  let key = null;
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    key = crypto.createPublicKey({ key: Buffer.from(j.public_key, 'base64'), format: 'der', type: 'spki' });
  } catch { key = null; }
  pubCache = { file: f, mtime: st.mtimeMs, key };
  return key;
}

/** Выдать код: нагрузка + подпись Ed25519, в base32, группами по шесть. */
export function issueCode({ installation_id, valid_until, issued_at, privateKey }) {
  if (!privateKey) throw new LicenseError('Нет закрытого ключа поставщика.', 500);
  const payload = packPayload({ installation_id, valid_until, issued_at: issued_at || todayYmd() });
  const sig = crypto.sign(null, payload, privateKey);
  const bytes = new Uint8Array(PAYLOAD_BYTES + SIGNATURE_BYTES);
  bytes.set(payload, 0);
  bytes.set(sig, PAYLOAD_BYTES);
  return groupCode(base32Encode(bytes));
}

/** Проверить код открытым ключом. Нагрузка кода или null — подпись не сходится. */
export function verifyCode(code, publicKey) {
  if (!publicKey) return null;
  const bytes = base32Decode(normalizeCode(code));
  if (!bytes || bytes.length !== PAYLOAD_BYTES + SIGNATURE_BYTES) return null;
  const payload = bytes.slice(0, PAYLOAD_BYTES);
  const sig = bytes.slice(PAYLOAD_BYTES);
  let ok = false;
  try { ok = crypto.verify(null, payload, publicKey, sig); } catch { ok = false; }
  return ok ? unpackPayload(payload) : null;
}

function licenseRow(db) {
  return db.prepare('SELECT installation_id, code, valid_until, activated_at FROM license WHERE id = 1').get();
}

/**
 * Состояние активации этой установки.
 *   vendor     — машина поставщика (есть закрытый ключ): без ограничений;
 *   unverified — в программе нет открытого ключа, проверять коды нечем;
 *   none       — код ещё не вводили;
 *   invalid    — сохранённый код не проходит проверку (подменили базу);
 *   expired    — срок вышел;
 *   expiring   — работает, но осталось не больше недели;
 *   active     — работает.
 */
export function licenseStatus(db, { now = new Date() } = {}) {
  const row = licenseRow(db) || { installation_id: '' };
  const base = {
    installation_id: formatInstallationId(row.installation_id),
    vendor_machine: hasPrivateKey(),
    public_key: !!readPublicKey(),
    valid_until: null, days_left: null, activated_at: row.activated_at || null,
  };
  if (base.vendor_machine) return { ...base, state: 'vendor' };
  if (!base.public_key) return { ...base, state: 'unverified' };
  if (!row.code) return { ...base, state: 'none' };
  const p = verifyCode(row.code, readPublicKey());
  if (!p || p.installation_id !== row.installation_id) return { ...base, state: 'invalid' };
  const left = daysSinceEpoch(p.valid_until) - daysSinceEpoch(todayYmd(now));
  const state = left < 0 ? 'expired' : left <= EXPIRING_DAYS ? 'expiring' : 'active';
  return { ...base, state, valid_until: p.valid_until, days_left: left };
}

export function isLocked(status) { return LOCKED_STATES.has(status.state); }

export function lockMessage(status) {
  switch (status.state) {
    case 'expired':    return 'Срок действия программы истёк. Введите новый код активации.';
    case 'unverified': return 'В программе нет ключа поставщика — активация невозможна. Обратитесь к поставщику.';
    case 'invalid':    return 'Код активации не проходит проверку. Введите код заново.';
    default:           return 'Программа не активирована. Введите код активации.';
  }
}

/** Принять код активации для этой установки. */
export function activate(db, { code, user_id = null, now = new Date() }) {
  if (hasPrivateKey()) return licenseStatus(db, { now });   // машине поставщика код не нужен, но и не вредит
  const pub = readPublicKey();
  if (!pub) throw new LicenseError('В программе нет открытого ключа поставщика — активация невозможна.', 500);
  const row = licenseRow(db);
  const p = verifyCode(code, pub);
  if (!p) throw new LicenseError('Код активации не распознан. Проверьте, что он скопирован целиком.', 400);
  if (p.installation_id !== row.installation_id) {
    throw new LicenseError(`Код выдан для другой установки (${formatInstallationId(p.installation_id)}). Код этой установки: ${formatInstallationId(row.installation_id)}.`, 400);
  }
  const today = todayYmd(now);
  if (p.valid_until < today) throw new LicenseError(`Срок действия этого кода уже истёк (${p.valid_until}).`, 400);
  if (row.code) {
    const cur = verifyCode(row.code, pub);
    if (cur && cur.installation_id === row.installation_id && p.issued_at < cur.issued_at) {
      throw new LicenseError('Этот код старее уже введённого. Запросите у поставщика новый код.', 400);
    }
  }
  db.prepare(`UPDATE license SET code = ?, valid_until = ?, activated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), activated_by = ? WHERE id = 1`)
    .run(normalizeCode(code), p.valid_until, user_id);
  return licenseStatus(db, { now });
}

/** Заслон для API: пока программа не активирована, запросы не выполняются. */
export function requireLicense(db) {
  return (req, res, next) => {
    const st = licenseStatus(db);
    if (!isLocked(st)) return next();
    res.status(403).json({ error: { code: 'license_expired', state: st.state, message: lockMessage(st) } });
  };
}

export { normalizeInstallationId, formatInstallationId };
