// public/js/shared/license-code.js
// LICENSE_V1 — код активации: разбор и сборка без криптографии.
//
// Код активации — это подписанная поставщиком запись «установка такая-то
// действует до такой-то даты». Здесь — всё, что в нём не требует ключей:
// байты полезной нагрузки, base32-запись (только A–Z и 2–7: нет 0/O и 1/I,
// которые путают при наборе), группировка дефисами и нормализация набранного.
// Подпись ставит и проверяет сервер (server/license/license.js).
//
// Чистые функции без DOM и сети: их зовут сервер, экран и тесты под Node.

export const CODE_VERSION = 1;
export const PAYLOAD_BYTES = 9;   // версия 1 + установка 4 + срок 2 + дата выдачи 2
export const EPOCH_YMD = '2000-01-01';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const LOOKUP = new Map([...ALPHABET].map((ch, i) => [ch, i]));

export function base32Encode(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

// null — чужой знак или длина, которой не бывает у base32 без «=».
export function base32Decode(str) {
  const s = String(str == null ? '' : str);
  if (s.length % 8 === 1 || s.length % 8 === 3 || s.length % 8 === 6) return null;
  const out = [];
  let bits = 0, value = 0;
  for (const ch of s) {
    const v = LOOKUP.get(ch);
    if (v === undefined) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

// Набранное человеком: регистр, пробелы, дефисы и точки не важны.
export function normalizeCode(str) {
  return String(str == null ? '' : str).toUpperCase().replace(/[\s\-.·_]/g, '');
}

export function groupCode(code, size = 6) {
  const s = String(code || '');
  const parts = [];
  for (let i = 0; i < s.length; i += size) parts.push(s.slice(i, i + size));
  return parts.join('-');
}

const HEX8 = /^[0-9A-F]{8}$/;

export function normalizeInstallationId(str) {
  const s = String(str == null ? '' : str).toUpperCase().replace(/[\s\-]/g, '');
  return HEX8.test(s) ? s : null;
}

export function formatInstallationId(hex) {
  const s = String(hex || '');
  return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4) : s;
}

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const EPOCH_MS = Date.UTC(2000, 0, 1);

export function isYmd(value) { return daysSinceEpoch(value) != null; }

// 'YYYY-MM-DD' → дней от 2000-01-01; null для не-даты (в том числе 31 февраля).
export function daysSinceEpoch(ymd) {
  const m = YMD_RE.exec(String(ymd == null ? '' : ymd));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return Math.round((ms - EPOCH_MS) / 86400000);
}

export function ymdFromDays(n) {
  return new Date(EPOCH_MS + n * 86400000).toISOString().slice(0, 10);
}

/**
 * Байты полезной нагрузки кода: [версия][установка ×4][срок ×2][дата выдачи ×2].
 * Срок и дата выдачи — дни от 2000-01-01 (uint16, до 2179 года).
 */
export function packPayload({ installation_id, valid_until, issued_at }) {
  const inst = normalizeInstallationId(installation_id);
  if (!inst) throw new Error('installation_id must be 8 hex characters.');
  const until = daysSinceEpoch(valid_until);
  if (until == null || until < 0 || until > 65535) throw new Error('valid_until must be YYYY-MM-DD.');
  const issued = daysSinceEpoch(issued_at);
  if (issued == null || issued < 0 || issued > 65535) throw new Error('issued_at must be YYYY-MM-DD.');
  const out = new Uint8Array(PAYLOAD_BYTES);
  out[0] = CODE_VERSION;
  for (let i = 0; i < 4; i++) out[1 + i] = parseInt(inst.slice(i * 2, i * 2 + 2), 16);
  out[5] = until >>> 8; out[6] = until & 255;
  out[7] = issued >>> 8; out[8] = issued & 255;
  return out;
}

// null — не та версия или длина.
export function unpackPayload(bytes) {
  if (!bytes || bytes.length !== PAYLOAD_BYTES || bytes[0] !== CODE_VERSION) return null;
  let inst = '';
  for (let i = 0; i < 4; i++) inst += bytes[1 + i].toString(16).padStart(2, '0').toUpperCase();
  return {
    version: bytes[0],
    installation_id: inst,
    valid_until: ymdFromDays((bytes[5] << 8) | bytes[6]),
    issued_at: ymdFromDays((bytes[7] << 8) | bytes[8]),
  };
}
