// LIS_DEVICE_CODES_V1 — «что этот прибор уже присылал».
//
// Смысл подсказки — убрать угадывание. Лаборант, набирающий «HGB» по памяти
// там, где BC-5300 шлёт «HGB_B», узнаёт об ошибке только на следующей
// пробирке — по результату, застрявшему в лотке. Шестьдесят шесть панелей так
// не настроить.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { ingestMessage } from '../../lis/ingest.js';
import { labDeviceCodes } from './lab-device-codes.js';

const lab = { id: 5, role: 'lab' };

function oru(device, obx, sample = '1530') {
  return [
    `MSH|^~\\&|${device}|LAB|EASYMED|CLINIC|20261024100000||ORU^R01|M1|P|2.3.1`,
    'PID|1||P-1||Иванов^Иван',
    `OBR|1||${sample}|00001^Automated Count^99MRC`,
    ...obx.map((o, i) => `OBX|${i + 1}|NM|${o.code}^${o.name || o.code}^99MRC||${o.value}|${o.unit || ''}|||||F`),
  ].join('\r') + '\r';
}

function seed() {
  const db = openDb(':memory:'); migrate(db);
  return db;
}

test('коды берутся из того, что приборы действительно прислали', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20', [{ code: 'WBC', value: '6.2', unit: '10*9/L' }, { code: 'HGB', value: '140' }]) });
  ingestMessage(db, { raw: oru('BS-200', [{ code: 'GLU', value: '5.1' }]) });

  const out = labDeviceCodes(db, {}, lab);
  const codes = out.codes.map((c) => c.code).sort();
  assert.deepEqual(codes, ['GLU', 'HGB', 'WBC']);
  db.close();
});

// Пример значения — не украшение: «WBC 0.350» вместо «6.2» означает, что прибор
// шлёт доли, а не проценты, и это видно до первой настройки.
test('у кода показан пример значения и единица', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20', [{ code: 'LYM', value: '0.350', unit: '' }]) });
  const c = labDeviceCodes(db, {}, lab).codes.find((x) => x.code === 'LYM');
  assert.equal(c.sample, '0.350');
  db.close();
});

test('видно, какой прибор прислал код', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20', [{ code: 'WBC', value: '6.2' }]) });
  ingestMessage(db, { raw: oru('BC-5300', [{ code: 'WBC', value: '7.0' }]) });
  const c = labDeviceCodes(db, {}, lab).codes.find((x) => x.code === 'WBC');
  assert.deepEqual(c.devices.sort(), ['BC-20', 'BC-5300']);
  assert.equal(c.seen, 2);
  db.close();
});

// Один канал, назначенный двум показателям, — это результат, который ляжет
// неизвестно в который из них. Помечаем занятые, чтобы этого не делали.
test('уже назначенный код помечен и уходит в конец списка', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20', [{ code: 'WBC', value: '6.2' }, { code: 'HGB', value: '140' }]) });
  const sid = db.prepare("INSERT INTO services (name, price, is_lab) VALUES ('ОАК',1,1) RETURNING id").get().id;
  const pan = db.prepare('INSERT INTO lab_panels (name, service_id) VALUES (?,?) RETURNING id').get('ОАК', sid).id;
  db.prepare("INSERT INTO lab_panel_analytes (panel_id, code, name) VALUES (?,'WBC','Лейкоциты')").run(pan);

  const out = labDeviceCodes(db, {}, lab);
  assert.equal(out.codes.find((c) => c.code === 'WBC').assigned, true);
  assert.equal(out.codes.find((c) => c.code === 'HGB').assigned, false);
  assert.equal(out.codes[0].code, 'HGB', 'свободные показываются первыми');
  db.close();
});

test('код, перекрытый ручной настройкой, тоже считается занятым', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20', [{ code: 'WBC_X', value: '6.2' }]) });
  db.prepare("INSERT INTO lab_device_map (device, device_code, analyte_code) VALUES ('BC-20','WBC_X','WBC')").run();
  assert.equal(labDeviceCodes(db, {}, lab).codes[0].assigned, true);
  db.close();
});

test('можно спросить коды одного прибора', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20', [{ code: 'WBC', value: '6.2' }]) });
  ingestMessage(db, { raw: oru('BS-200', [{ code: 'GLU', value: '5.1' }]) });
  assert.deepEqual(labDeviceCodes(db, { device: 'BS-200' }, lab).codes.map((c) => c.code), ['GLU']);
  db.close();
});

// Нечитаемое сообщение не должно подсунуть мусорный код в подсказку.
test('неразобранные сообщения кодов не дают', () => {
  const db = seed();
  ingestMessage(db, { raw: 'это не HL7' });
  assert.deepEqual(labDeviceCodes(db, {}, lab).codes, []);
  db.close();
});

test('без единого сообщения подсказка просто пуста, а не ломается', () => {
  const db = seed();
  const out = labDeviceCodes(db, {}, lab);
  assert.equal(out.scanned, 0);
  assert.deepEqual(out.codes, []);
  db.close();
});

test('врачу список кодов не отдаётся', () => {
  const db = seed();
  assert.throws(() => labDeviceCodes(db, {}, { id: 9, role: 'doctor' }), /Доступ/);
  db.close();
});

// LAB_ACCESS_V1: роль считается вместе с дополнительными, как у lab_devices_list
// и у панелей. Медсестра-совместитель с доп. ролью «lab» правит панели — и
// подсказка «Код прибора» не должна молча оставаться у неё пустой (403,
// проглоченный экраном настроек).
test('медсестре с дополнительной ролью лаборанта коды отдаются', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20', [{ code: 'WBC', value: '6.2' }]) });
  const nurseLab = { id: 11, role: 'nurse', extra_roles: ['lab'] };
  const out = labDeviceCodes(db, {}, nurseLab);
  assert.deepEqual(out.codes.map((c) => c.code), ['WBC']);
  db.close();
});

test('дополнительная роль не из лаборатории доступа не даёт', () => {
  const db = seed();
  assert.throws(() => labDeviceCodes(db, {}, { id: 12, role: 'nurse', extra_roles: ['cashier'] }), /Доступ/);
  db.close();
});
