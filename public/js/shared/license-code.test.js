// LICENSE_V1 — код активации: разбор и сборка без криптографии.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base32Encode, base32Decode, normalizeCode, groupCode, normalizeInstallationId, formatInstallationId,
  daysSinceEpoch, ymdFromDays, packPayload, unpackPayload, PAYLOAD_BYTES,
} from './license-code.js';

test('base32: туда и обратно, без «=» на конце, только A–Z и 2–7', () => {
  for (const len of [0, 1, 4, 5, 9, 73]) {
    const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) % 256);
    const s = base32Encode(bytes);
    assert.match(s, /^[A-Z2-7]*$/, s);
    assert.ok(!s.includes('='));
    assert.deepEqual(Array.from(base32Decode(s)), Array.from(bytes), 'len ' + len);
  }
  assert.equal(base32Encode(Uint8Array.from([0x66, 0x6f, 0x6f])), 'MZXW6');   // «foo» по RFC 4648
});

test('base32: чужой знак или неверная длина — null, а не мусор', () => {
  assert.equal(base32Decode('MZXW6!'), null);
  assert.equal(base32Decode('mzxw6'), null, 'строчные не принимаются — их приводит normalizeCode');
  assert.equal(base32Decode('M'), null, 'один знак — меньше байта');
});

test('набранный код: регистр, пробелы и дефисы не важны', () => {
  assert.equal(normalizeCode(' mzxw-6ytb oi\n'), 'MZXW6YTBOI');
  assert.equal(normalizeCode(null), '');
  assert.equal(groupCode('ABCDEFGHIJKLMN'), 'ABCDEF-GHIJKL-MN');
  assert.equal(groupCode(''), '');
});

test('код установки: восемь шестнадцатеричных знаков, показывается парами', () => {
  assert.equal(normalizeInstallationId('a1b2-c3d4'), 'A1B2C3D4');
  assert.equal(normalizeInstallationId(' A1B2 C3D4 '), 'A1B2C3D4');
  assert.equal(normalizeInstallationId('A1B2C3'), null);
  assert.equal(normalizeInstallationId('G1B2C3D4'), null);
  assert.equal(formatInstallationId('A1B2C3D4'), 'A1B2-C3D4');
});

test('дни от 2000-01-01 — туда и обратно', () => {
  assert.equal(daysSinceEpoch('2000-01-01'), 0);
  assert.equal(daysSinceEpoch('2000-01-02'), 1);
  assert.equal(daysSinceEpoch('2026-11-07'), 9807);
  assert.equal(ymdFromDays(9807), '2026-11-07');
  assert.equal(ymdFromDays(0), '2000-01-01');
  assert.equal(daysSinceEpoch('2026-02-31'), null);
  assert.equal(daysSinceEpoch('07.11.2026'), null);
});

test('полезная нагрузка кода: версия, установка, срок, дата выдачи — девять байт', () => {
  const p = { installation_id: 'A1B2C3D4', valid_until: '2026-12-31', issued_at: '2026-11-07' };
  const bytes = packPayload(p);
  assert.equal(bytes.length, PAYLOAD_BYTES);
  assert.equal(bytes[0], 1, 'версия');
  assert.deepEqual(unpackPayload(bytes), { version: 1, ...p });
  // Чужая версия или не та длина — null.
  const other = Uint8Array.from(bytes); other[0] = 2;
  assert.equal(unpackPayload(other), null);
  assert.equal(unpackPayload(bytes.slice(0, 8)), null);
  assert.throws(() => packPayload({ ...p, installation_id: 'XYZ' }), /installation/);
  assert.throws(() => packPayload({ ...p, valid_until: 'вчера' }), /valid_until/);
});
