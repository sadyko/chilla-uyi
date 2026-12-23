// LIS_INGEST_V1 — лоток «Необработанные».
//
// Лоток — это обещание: результат, который не нашёл заказ, НЕ ПОТЕРЯН, и цена
// смазанной этикетки — щелчок, а не повторный забор крови. Тесты закрепляют
// обе половины обещания: сообщение видно, и привязка действительно пишет
// результат в бланк.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { ingestMessage } from '../../lis/ingest.js';
import { labInboxList, labInboxAttach, labInboxDismiss, labInboxCount } from './lab-inbox.js';

const lab = { id: 5, role: 'lab' };
const doctor = { id: 6, role: 'doctor' };

function oru(sample, code = 'WBC', value = '6.2') {
  return [
    'MSH|^~\\&|BC-20|LAB|EASYMED|CLINIC|20261024100000||ORU^R01|M1|P|2.3.1',
    'PID|1||P-1||Иванов^Иван',
    `OBR|1||${sample}|00001^Automated Count^99MRC`,
    `OBX|1|NM|${code}^${code}^99MRC||${value}|10*9/L|4-9|N|||F`,
  ].join('\r') + '\r';
}

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (5,'l','x','lab','Лаборант')").run();
  const pid = db.prepare("INSERT INTO patients (full_name, mrn) VALUES ('Иванов И.','P-1')").run().lastInsertRowid;
  const sid = db.prepare("INSERT INTO services (name, price, is_lab) VALUES ('ОАК',50000,1)").run().lastInsertRowid;
  const nonLab = db.prepare("INSERT INTO services (name, price, is_lab) VALUES ('Консультация',100000,0)").run().lastInsertRowid;
  const vid = db.prepare("INSERT INTO visits (patient_id, visit_date) VALUES (?, date('now'))").run(pid).lastInsertRowid;
  const panel = db.prepare("INSERT INTO lab_panels (name, service_id) VALUES ('ОАК', ?)").run(sid).lastInsertRowid;
  db.prepare("INSERT INTO lab_panel_analytes (panel_id, code, name, unit, ref_low, ref_high) VALUES (?,'WBC','Лейкоциты (WBC)','10^9/л',4,9)").run(panel);
  const vs = db.prepare(`INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status)
                         VALUES (?,?,1,50000,50000,'collected') RETURNING id`).get(vid, sid).id;
  const vsOther = db.prepare(`INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status)
                              VALUES (?,?,1,100000,100000,'queued') RETURNING id`).get(vid, nonLab).id;
  return { db, vs, vsOther };
}

test('результат со счётчиком прибора виден в лотке с причиной', () => {
  const { db } = seed();
  ingestMessage(db, { raw: oru('1530'), peer: '10.0.0.5' });

  const out = labInboxList(db, {}, lab);
  assert.equal(out.open, 1);
  assert.equal(out.rows[0].status, 'unmatched');
  assert.match(out.rows[0].detail, /счётчик прибора/);
  assert.ok(out.rows[0].raw.includes('WBC'), 'сырое сообщение доступно — по нему и опознают пробу');
  db.close();
});

test('привязка пишет результат в бланк и закрывает строку лотка', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru('1530') });
  const id = labInboxList(db, {}, lab).rows[0].id;

  const res = labInboxAttach(db, { id, order: `LAB-${String(vs).padStart(6, '0')}` }, lab);
  assert.equal(res.status, 'applied');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM lab_results WHERE visit_service_id=?').get(vs).n, 1);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'resulted');
  assert.equal(labInboxCount(db, {}, lab).open, 0, 'лоток опустел');
  db.close();
});

test('привязать можно и голым номером заказа — лаборант смотрит на пробирку', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru('1530') });
  const id = labInboxList(db, {}, lab).rows[0].id;
  assert.equal(labInboxAttach(db, { id, order: String(vs) }, lab).status, 'applied');
  db.close();
});

// Привязать результат крови к консультации — это неверный результат в карте.
test('привязка к нелабораторному заказу отклоняется', () => {
  const { db, vsOther } = seed();
  ingestMessage(db, { raw: oru('1530') });
  const id = labInboxList(db, {}, lab).rows[0].id;
  assert.throws(() => labInboxAttach(db, { id, order: String(vsOther) }, lab), /не лабораторная/);
  db.close();
});

test('привязка к несуществующему заказу отклоняется', () => {
  const { db } = seed();
  ingestMessage(db, { raw: oru('1530') });
  const id = labInboxList(db, {}, lab).rows[0].id;
  assert.throws(() => labInboxAttach(db, { id, order: 'LAB-999999' }, lab), /не найден/);
  assert.equal(labInboxCount(db, {}, lab).open, 1, 'строка осталась в лотке');
  db.close();
});

test('дважды одно сообщение не привязать', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru('1530') });
  const id = labInboxList(db, {}, lab).rows[0].id;
  labInboxAttach(db, { id, order: String(vs) }, lab);
  assert.throws(() => labInboxAttach(db, { id, order: String(vs) }, lab), /уже разобрано/);
  db.close();
});

// Присланное прибором — единственное свидетельство того, что результат
// приходил. Убирать из лотка можно, удалять — нет.
test('«Убрать» не удаляет сообщение, а записывает кто и почему', () => {
  const { db } = seed();
  ingestMessage(db, { raw: oru('1530') });
  const id = labInboxList(db, {}, lab).rows[0].id;
  labInboxDismiss(db, { id, reason: 'контроль качества' }, lab);

  const row = db.prepare('SELECT * FROM lab_device_messages WHERE id=?').get(id);
  assert.ok(row, 'строка на месте');
  assert.equal(row.resolved_by, 5);
  assert.match(row.detail, /контроль качества/);
  assert.equal(labInboxCount(db, {}, lab).open, 0);
  db.close();
});

test('разобранные сообщения в лотке не висят', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru(`LAB-${String(vs).padStart(6, '0')}`) });
  assert.equal(labInboxCount(db, {}, lab).open, 0, 'успешный приём закрывается сам');
  db.close();
});

test('врачу лоток не открывается — это работа лаборатории', () => {
  const { db } = seed();
  assert.throws(() => labInboxList(db, {}, doctor), /Доступ/);
  assert.throws(() => labInboxAttach(db, { id: 1, order: '1' }, doctor), /Доступ/);
  db.close();
});

test('нераспознанные коды анализов тоже попадают в лоток', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru(`LAB-${String(vs).padStart(6, '0')}`, 'ZZZ') });
  const out = labInboxList(db, {}, lab);
  assert.equal(out.open, 1);
  assert.equal(out.rows[0].status, 'unmapped');
  assert.match(out.rows[0].detail, /ZZZ/);
  assert.equal(out.rows[0].patient, 'Иванов И.', 'видно, чей это заказ');
  db.close();
});

// LAB_ACCESS_V1 — дополнительная роль «Лаборатория» открывает лоток, как и основная.
test('лоток открыт сотруднику с дополнительной ролью лаборатории', () => {
  const { db } = seed();
  const nurse = { id: 7, role: 'nurse' };
  assert.throws(() => labInboxCount(db, {}, nurse), /Доступ/);
  assert.equal(labInboxCount(db, {}, { ...nurse, extra_roles: ['lab'] }).open, 0);
});
