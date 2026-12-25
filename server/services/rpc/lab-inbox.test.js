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

// EASYMED_REVIEW lab-diagnostics-1 — «Привязать» к выданному заказу переписал бы
// подписанный результат, оставив подпись на месте.
test('привязка к выданному заказу отклоняется, подписанный результат не тронут', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru(`LAB-${String(vs).padStart(6, '0')}`, 'WBC', '6.2') });
  db.prepare("UPDATE lab_results SET verified_by=5, verified_at='2026-12-24T08:00:00Z' WHERE visit_service_id=?").run(vs);
  db.prepare("UPDATE visit_services SET status='completed' WHERE id=?").run(vs);
  ingestMessage(db, { raw: oru('1530', 'WBC', '19.4') });
  const id = labInboxList(db, {}, lab).rows[0].id;

  assert.throws(() => labInboxAttach(db, { id, order: String(vs) }, lab),
    (e) => e.status === 400 && /уже выдан/.test(e.message));
  const row = db.prepare('SELECT value, verified_at FROM lab_results WHERE visit_service_id=?').get(vs);
  assert.deepEqual({ ...row }, { value: '6.2', verified_at: '2026-12-24T08:00:00Z' });
  assert.equal(labInboxCount(db, {}, lab).open, 1, 'сообщение осталось в лотке');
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

// EASYMED_REVIEW lab-diagnostics-8 — действия в лотке не переписывают историю.
//
// 1. «Привязать» заново прогоняет приём, а приём отмечал прибор «на связи»: счётчик
//    сообщений +1 и last_seen_at = сейчас. Анализатор, молчавший четыре дня, после
//    привязки старого результата показывался «на связи».
// 2. «Привязать» предлагался и для неразобранного ('rejected') сообщения: в бланк не
//    писалось ничего, ответ был «ок», исходное закрывалось как «привязано вручную…», а
//    в лотке появлялась новая открытая копия.
// 3. «Убрать» не проверял, разобрано ли сообщение: со второго, устаревшего экрана оно
//    переписывало запись о привязке на «убрано из лотка», хотя результат уже в бланке.
test('lab-diagnostics-8: привязка не отмечает прибор «на связи» и не считает сообщение заново', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru('1530'), peer: '10.0.0.5' });
  // Прибор замолчал четыре дня назад.
  db.prepare("UPDATE lab_devices SET last_seen_at = '2026-12-20T08:00:00Z'").run();
  const before = { ...db.prepare('SELECT name, messages, last_seen_at FROM lab_devices').get() };
  assert.equal(before.messages, 1);

  const id = labInboxList(db, {}, lab).rows[0].id;
  assert.equal(labInboxAttach(db, { id, order: String(vs) }, lab).status, 'applied');

  const after = { ...db.prepare('SELECT name, messages, last_seen_at FROM lab_devices').get() };
  assert.deepEqual(after, before, 'привязка — работа лаборанта, а не новое сообщение прибора');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM lab_results WHERE visit_service_id=?').get(vs).n, 1, 'результат записан');
  db.close();
});

test('lab-diagnostics-8: неразобранное сообщение не привязывается и не плодит копию', () => {
  const { db, vs } = seed();
  const qry = 'MSH|^~\\&|BC-20|LAB|EASYMED|CLINIC|20261024100000||QRY^Q02|M2|P|2.3.1\r';
  assert.equal(ingestMessage(db, { raw: qry }).status, 'rejected');
  const msg = labInboxList(db, {}, lab).rows[0];
  assert.equal(msg.status, 'rejected');
  const rowsBefore = db.prepare('SELECT COUNT(*) n FROM lab_device_messages').get().n;

  assert.throws(() => labInboxAttach(db, { id: msg.id, order: String(vs) }, lab),
    (e) => e.status === 400 && /не разобрано/.test(e.message));

  const row = db.prepare('SELECT resolved_at, detail, visit_service_id FROM lab_device_messages WHERE id=?').get(msg.id);
  assert.equal(row.resolved_at, null, 'сообщение осталось в лотке открытым');
  assert.equal(row.visit_service_id, null);
  assert.doesNotMatch(row.detail, /привязано вручную/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM lab_device_messages').get().n, rowsBefore, 'копии в лотке нет');
  assert.equal(labInboxCount(db, {}, lab).open, 1);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'collected', 'заказ не тронут');
  db.close();
});

test('lab-diagnostics-8: «Убрать» уже привязанное сообщение отказывает и не переписывает историю', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru('1530') });
  const id = labInboxList(db, {}, lab).rows[0].id;
  labInboxAttach(db, { id, order: String(vs) }, lab);
  const attached = { ...db.prepare('SELECT resolved_at, resolved_by, detail FROM lab_device_messages WHERE id=?').get(id) };
  assert.match(attached.detail, /привязано вручную к заказу/);

  // Второй экран, открытый до привязки, жмёт «Убрать».
  assert.throws(() => labInboxDismiss(db, { id, reason: 'stale' }, lab),
    (e) => e.status === 400 && /уже разобрано/.test(e.message));
  const row = { ...db.prepare('SELECT resolved_at, resolved_by, detail FROM lab_device_messages WHERE id=?').get(id) };
  assert.deepEqual(row, attached, 'запись о привязке осталась прежней');

  // Дважды убрать тоже нельзя: первая причина остаётся в истории.
  ingestMessage(db, { raw: oru('1531') });
  const id2 = labInboxList(db, {}, lab).rows[0].id;
  labInboxDismiss(db, { id: id2, reason: 'контроль качества' }, lab);
  assert.throws(() => labInboxDismiss(db, { id: id2, reason: 'другое' }, lab), /уже разобрано/);
  assert.match(db.prepare('SELECT detail FROM lab_device_messages WHERE id=?').get(id2).detail, /контроль качества/);
  db.close();
});
