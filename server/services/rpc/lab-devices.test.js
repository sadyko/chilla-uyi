// LIS_DEVICES_V1 — «Анализаторы».
//
// Главное, что проверяется: МОЛЧАНИЕ видно. Прибор, переставший слать, ничем
// себя не проявляет — результатов просто нет, и это неотличимо от «сегодня не
// назначали анализы». Признак тишины считается на сервере, чтобы два экрана
// однажды не разошлись в том, что ею считать.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { ingestMessage } from '../../lis/ingest.js';
import { labDevicesList, labDeviceMapList, labDeviceMapSave, labDeviceMapDelete } from './lab-devices.js';

const lab = { id: 5, role: 'lab' };

const oru = (device, code = 'WBC') => [
  `MSH|^~\\&|${device}|LAB|EASYMED|CLINIC|20261024100000||ORU^R01|M1|P|2.3.1`,
  'PID|1||P-1||Иванов^Иван',
  'OBR|1||1530|00001^Automated Count^99MRC',
  `OBX|1|NM|${code}^${code}^99MRC||6.2|10*9/L|||||F`,
].join('\r') + '\r';

const seed = () => { const db = openDb(':memory:'); migrate(db); return db; };

test('прибор заводится сам при первом сообщении', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20'), peer: '192.168.1.50' });
  const out = labDevicesList(db, {}, lab);
  assert.equal(out.devices.length, 1);
  assert.equal(out.devices[0].name, 'BC-20');
  assert.equal(out.devices[0].peer, '192.168.1.50');
  assert.equal(out.devices[0].quiet, false, 'только что прислал — не молчит');
  db.close();
});

// Ради этого экран и существует.
test('прибор, молчащий больше суток, помечен', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BS-200') });
  db.prepare(`UPDATE lab_devices SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-3 days')`).run();
  const d = labDevicesList(db, {}, lab).devices[0];
  assert.equal(d.quiet, true);
  assert.ok(d.hours_silent >= 70, 'часы тишины посчитаны: ' + d.hours_silent);
  db.close();
});

test('прибор, присылавший час назад, молчащим не считается', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20') });
  db.prepare(`UPDATE lab_devices SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 hours')`).run();
  assert.equal(labDevicesList(db, {}, lab).devices[0].quiet, false);
  db.close();
});

// «Работает» и «работает правильно» — разные вопросы. Прибор может исправно
// слать и всё класть мимо заказов, если на пробирках не те этикетки.
test('видно, чем кончались сообщения за сутки', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20') });          // короткий номер → без заказа
  ingestMessage(db, { raw: 'мусор', peer: '1.2.3.4' });
  const byName = Object.fromEntries(labDevicesList(db, {}, lab).devices.map((d) => [d.name, d]));
  assert.equal(byName['BC-20'].today.unmatched, 1);
  assert.equal(byName['BC-20'].today.applied, 0);
  assert.equal(byName['Анализатор 1.2.3.4'].today.rejected, 1);
  db.close();
});

test('видно, сколько сообщений прибора ждёт в лотке', () => {
  const db = seed();
  ingestMessage(db, { raw: oru('BC-20') });
  ingestMessage(db, { raw: oru('BC-20') });
  assert.equal(labDevicesList(db, {}, lab).devices[0].open, 2);
  db.close();
});

// --- переименование кодов ----------------------------------------------------

test('правило переименования заводится и удаляется', () => {
  const db = seed();
  const { id } = labDeviceMapSave(db, { device: 'BC-5300', device_code: 'hgb_b', analyte_code: 'hgb' }, lab);
  const row = labDeviceMapList(db, {}, lab).rows[0];
  assert.equal(row.device_code, 'HGB_B', 'код приводится к верхнему регистру');
  assert.equal(row.analyte_code, 'HGB');
  labDeviceMapDelete(db, { id }, lab);
  assert.equal(labDeviceMapList(db, {}, lab).rows.length, 0);
  db.close();
});

// Два правила на один код прибора — это результат, который ляжет неизвестно
// куда. Отказываем на заведении, а не разбираемся потом.
test('второе правило на тот же код прибора отклоняется', () => {
  const db = seed();
  labDeviceMapSave(db, { device: 'BC-20', device_code: 'WBC_X', analyte_code: 'WBC' }, lab);
  assert.throws(() => labDeviceMapSave(db, { device: 'BC-20', device_code: 'wbc_x', analyte_code: 'RBC' }, lab), /уже есть/);
  db.close();
});

test('правило без кода не заводится', () => {
  const db = seed();
  assert.throws(() => labDeviceMapSave(db, { device_code: '', analyte_code: 'WBC' }, lab), /код прибора/i);
  assert.throws(() => labDeviceMapSave(db, { device_code: 'X', analyte_code: '' }, lab), /панели/i);
  db.close();
});

// Правило «для любого прибора» заводится пустым именем — так оно пишется один
// раз, когда одинаково ошибаются все модели одного производителя.
test('правило без имени прибора действует для любого', () => {
  const db = seed();
  labDeviceMapSave(db, { device: '', device_code: 'GLU_S', analyte_code: 'GLU' }, lab);
  assert.equal(labDeviceMapList(db, {}, lab).rows[0].device, '');
  db.close();
});

test('врачу «Анализаторы» не открываются', () => {
  const db = seed();
  assert.throws(() => labDevicesList(db, {}, { id: 9, role: 'doctor' }), /Доступ/);
  assert.throws(() => labDeviceMapSave(db, { device_code: 'A', analyte_code: 'B' }, { id: 9, role: 'doctor' }), /Доступ/);
  db.close();
});

// LAB_ACCESS_V1 — «Анализаторы»: дополнительная роль «Лаборатория» считается.
test('приборы открыты сотруднику с дополнительной ролью лаборатории', () => {
  const db = openDb(':memory:'); migrate(db);
  assert.throws(() => labDevicesList(db, {}, { id: 7, role: 'nurse' }), /Доступ/);
  assert.ok(labDevicesList(db, {}, { id: 7, role: 'nurse', extra_roles: ['lab'] }));
});
