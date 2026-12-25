// LIS_INGEST_V1 — приём результатов с анализаторов.
//
// Эти тесты проверяются БЕЗ анализатора: сообщение — это текст, и весь путь от
// байтов до бланка воспроизводится в памяти. Именно поэтому связку можно было
// собрать и проверить до того, как кто-то подойдёт к прибору в лаборатории.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { parseMessage, buildAck } from './hl7.js';
import { ingestMessage } from './ingest.js';
import { extractFrames } from './mllp-server.js';
import { orderIdFrom, pickOrderId } from '../../public/js/shared/lab-sample-id.js';

// Сообщение как его шлёт Mindray BC-20 через переадресатор: сегменты через \r,
// имя модели уже в MSH-3, проценты уже приведены.
function oru({ sample = 'LAB-000123', obx = [], device = 'BC-20', control = 'MSG0001' } = {}) {
  const lines = [
    `MSH|^~\\&|${device}|LAB|EASYMED|CLINIC|20261023120000||ORU^R01|${control}|P|2.3.1`,
    'PID|1||P-1||Иванов^Иван',
    `OBR|1||${sample}|00001^Automated Count^99MRC`,
  ];
  obx.forEach((o, i) => {
    lines.push(`OBX|${i + 1}|${o.t || 'NM'}|${o.code}^${o.code}^99MRC||${o.value}|${o.unit || ''}|${o.range || ''}|${o.flag || ''}|||${o.status || 'F'}`);
  });
  return lines.join('\r') + '\r';
}

function seed() {
  const db = openDb(':memory:'); migrate(db);
  const pid = db.prepare("INSERT INTO patients (full_name, mrn) VALUES ('Иванов И.','P-1')").run().lastInsertRowid;
  const sid = db.prepare("INSERT INTO services (name, price, is_lab) VALUES ('ОАК',50000,1)").run().lastInsertRowid;
  const vid = db.prepare("INSERT INTO visits (patient_id, visit_date) VALUES (?, date('now'))").run(pid).lastInsertRowid;
  const panel = db.prepare("INSERT INTO lab_panels (name, service_id) VALUES ('ОАК', ?)").run(sid).lastInsertRowid;
  const an = db.prepare(`INSERT INTO lab_panel_analytes (panel_id, code, name, unit, ref_low, ref_high)
                         VALUES (?,?,?,?,?,?)`);
  an.run(panel, 'WBC', 'Лейкоциты (WBC)', '10^9/л', 4, 9);
  an.run(panel, 'HGB', 'Гемоглобин (HGB)', 'г/л', 120, 160);
  const vs = db.prepare(`INSERT INTO visit_services (visit_id, service_id, quantity, unit_price, total, status)
                         VALUES (?,?,1,50000,50000,'collected') RETURNING id`).get(vid, sid).id;
  return { db, vs, panel };
}

// --- номер пробы: главная защита от результата в чужом заказе ---------------

test('этикетка Easy-Med опознаётся, счётчик прибора — никогда', () => {
  assert.equal(orderIdFrom('LAB-000123'), 123);
  assert.equal(orderIdFrom('lab-000123'), 123);
  assert.equal(orderIdFrom('000123'), 123);
  // ВОТ ЭТО и есть защита: BC-20 к середине дня стоит на «1530», и заказ 1530
  // принадлежит другому пациенту.
  assert.equal(orderIdFrom('1530'), null, 'короткое число — счётчик прибора');
  assert.equal(orderIdFrom('LAB-812'), null);
  assert.equal(orderIdFrom('BC20-1530'), null, 'помеченный переадресатором — тем более');
  assert.equal(orderIdFrom(''), null);
});

test('из нескольких полей берётся то, что похоже на этикетку', () => {
  assert.equal(pickOrderId(['1530', 'LAB-000488']), 488, 'место в штативе не побеждает этикетку');
  assert.equal(pickOrderId(['A1000-7', 'QC1']), null);
});

// --- разбор ------------------------------------------------------------------

test('разбор ORU: номер пробы, прибор, показатели', () => {
  const p = parseMessage(oru({ obx: [{ code: 'WBC', value: '6.2', unit: '10*9/L' }] }));
  assert.equal(p.ok, true);
  assert.equal(p.device, 'BC-20');
  assert.ok(p.candidates.includes('LAB-000123'));
  assert.equal(p.observations.length, 1);
  assert.equal(p.observations[0].code, 'WBC');
});

test('сегменты через \\r\\n и через \\n разбираются так же', () => {
  const base = oru({ obx: [{ code: 'WBC', value: '6.2' }] });
  for (const sep of ['\r\n', '\n']) {
    const p = parseMessage(base.replace(/\r/g, sep));
    assert.equal(p.ok, true, sep);
    assert.equal(p.observations.length, 1, sep);
  }
});

// MSH нумеруется со сдвигом: MSH-1 — сам разделитель. Перепутать это значит
// сдвинуть ВСЕ поля и прочитать тип сообщения вместо номера.
test('поля MSH читаются со сдвигом, тип сообщения на месте', () => {
  const p = parseMessage(oru());
  assert.equal(p.type, 'ORU^R01');
  assert.equal(p.controlId, 'MSG0001');
});

test('запрос назначений (QRY) отклоняется внятно, а не разбирается как результат', () => {
  const qry = 'MSH|^~\\&|BC-20|LAB|EASYMED|CLINIC|20261023120000||QRY^Q02|M1|P|2.3.1\r';
  const p = parseMessage(qry);
  assert.equal(p.ok, false);
  assert.match(p.reason, /QRY/);
});

test('ACK несёт тот же control id — по нему прибор сличает ответ', () => {
  const ack = buildAck('MSG0001', 'AA');
  assert.match(ack, /MSA\|AA\|MSG0001/);
  assert.match(buildAck('X', 'AE', 'нет заказа'), /MSA\|AE\|X\|нет заказа/);
});

// --- кадры MLLP --------------------------------------------------------------

test('кадр, разрезанный TCP на части, собирается целиком', () => {
  const msg = oru({ obx: [{ code: 'WBC', value: '6.2' }] });
  const whole = Buffer.concat([Buffer.from([0x0b]), Buffer.from(msg), Buffer.from([0x1c, 0x0d])]);
  const [a, restA] = extractFrames(whole.slice(0, 40));
  assert.equal(a.length, 0, 'половина кадра — ещё не сообщение');
  const [b] = extractFrames(Buffer.concat([restA, whole.slice(40)]));
  assert.equal(b.length, 1);
  assert.equal(b[0], msg);
});

test('два сообщения в одном чтении разбираются оба', () => {
  const f = (m) => Buffer.concat([Buffer.from([0x0b]), Buffer.from(m), Buffer.from([0x1c, 0x0d])]);
  const [out] = extractFrames(Buffer.concat([f(oru({ control: 'A' })), f(oru({ control: 'B' }))]));
  assert.equal(out.length, 2);
});

// EASYMED_REVIEW lab-diagnostics-9 — после 0x1C стоит не 0x0D (переходник прислал LF
// вместо CR). Раньше extractFrames ждал CR на том же 0x1C вечно: все следующие верные
// кадры этого соединения лежали непрочитанными и без ответа, пока буфер не дорастал до
// 256 КБ и не сбрасывался целиком одним AR.
test('кадр с испорченным хвостом не задерживает следующие', () => {
  const f = (m, tail = [0x1c, 0x0d]) => Buffer.concat([Buffer.from([0x0b]), Buffer.from(m), Buffer.from(tail)]);
  const a = oru({ control: 'A' }), b = oru({ control: 'B' }), c = oru({ control: 'C' });
  const [out, rest] = extractFrames(Buffer.concat([f(a, [0x1c, 0x0a]), f(b), f(c)]));
  assert.deepEqual(out, [a, b, c], 'кадр с LF вместо CR принят, следующие — тоже');
  assert.equal(rest.length, 0, 'в буфере ничего не застряло');

  // Испорченный хвост в конце чтения — кадр тоже принят; лишний LF кадром не станет
  // (его отбросит следующий 0x0B).
  const [one, rest1] = extractFrames(f(a, [0x1c, 0x0a]));
  assert.deepEqual(one, [a]);
  assert.ok(!rest1.includes(0x0b), 'начатого кадра в буфере нет');
});

test('0x1C последним байтом чтения — ждём CR, а не принимаем кадр раньше времени', () => {
  const msg = oru({ control: 'A' });
  const whole = Buffer.concat([Buffer.from([0x0b]), Buffer.from(msg), Buffer.from([0x1c, 0x0d])]);
  const [a, restA] = extractFrames(whole.slice(0, -1));   // ...0x1C | 0x0D придёт следующим чтением
  assert.equal(a.length, 0);
  const [b, restB] = extractFrames(Buffer.concat([restA, whole.slice(-1)]));
  assert.deepEqual(b, [msg]);
  assert.equal(restB.length, 0, 'CR съеден вместе с кадром');
});

// --- приём -------------------------------------------------------------------

test('результат ложится в заказ и доводит его до «Проверить и выдать»', () => {
  const { db, vs } = seed();
  const r = ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`,
    obx: [{ code: 'WBC', value: '6.2' }, { code: 'HGB', value: '140' }] }), peer: '192.168.1.50' });

  assert.equal(r.status, 'applied', r.detail);
  const rows = db.prepare('SELECT * FROM lab_results WHERE visit_service_id = ? ORDER BY parameter').all(vs);
  assert.equal(rows.length, 2);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'resulted');
  db.close();
});

// D3 — САМОЕ ВАЖНОЕ свойство всей связки. Машина печатает, подписывает человек.
test('приём НИКОГДА не подписывает результат', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`, obx: [{ code: 'WBC', value: '6.2' }] }) });
  const row = db.prepare('SELECT * FROM lab_results WHERE visit_service_id=?').get(vs);
  assert.equal(row.verified_by, null);
  assert.equal(row.verified_at, null);
  assert.equal(row.entered_by, null, 'и не выдаёт себя за сотрудника');
  assert.equal(row.source, 'analyzer');
  db.close();
});

// D6 — имя и единица из панели: бланк клиники остаётся на одном языке.
test('в бланк идёт название и единица клиники, а не мнемоника прибора', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`,
    obx: [{ code: 'WBC', value: '6.2', unit: '10*9/L' }] }) });
  const row = db.prepare('SELECT * FROM lab_results WHERE visit_service_id=?').get(vs);
  assert.equal(row.parameter, 'Лейкоциты (WBC)');
  assert.equal(row.unit, '10^9/л');
  db.close();
});

// D5 — диапазон клиники побеждает прибор: он зависит от метода лаборатории.
test('флаг считается по диапазону клиники, а не по флагу прибора', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`,
    obx: [{ code: 'WBC', value: '12.0', flag: 'N' }] }) });
  assert.equal(db.prepare("SELECT flag FROM lab_results WHERE parameter LIKE 'Лейкоциты%'").get().flag, 'high',
    'прибор сказал «норма», диапазон клиники — «высокий»');
  db.close();
});

test('без диапазона клиники берётся флаг прибора, HH — критический', () => {
  const { db, vs, panel } = seed();
  db.prepare("INSERT INTO lab_panel_analytes (panel_id, code, name) VALUES (?,'PLT','Тромбоциты (PLT)')").run(panel);
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`,
    obx: [{ code: 'PLT', value: '900', flag: 'HH' }] }) });
  assert.equal(db.prepare("SELECT flag FROM lab_results WHERE parameter LIKE 'Тромбоциты%'").get().flag, 'critical');
  db.close();
});

// «<0.01» — это не ноль. Превратив его в число, бланк соврал бы.
test('значение вне диапазона измерения остаётся текстом', () => {
  const { db, vs, panel } = seed();
  db.prepare("INSERT INTO lab_panel_analytes (panel_id, code, name) VALUES (?,'AFP','АФП')").run(panel);
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`,
    obx: [{ code: 'AFP', value: '>1000', t: 'ST' }] }) });
  const row = db.prepare("SELECT * FROM lab_results WHERE parameter='АФП'").get();
  assert.equal(row.value, '>1000');
  assert.equal(row.numeric_value, null);
  db.close();
});

// D8 — повторный прогон пробирки обновляет, а не удваивает строку.
test('повторный прогон обновляет результат, а не добавляет второй', () => {
  const { db, vs } = seed();
  const sample = `LAB-${String(vs).padStart(6, '0')}`;
  ingestMessage(db, { raw: oru({ sample, obx: [{ code: 'WBC', value: '6.2' }] }) });
  ingestMessage(db, { raw: oru({ sample, obx: [{ code: 'WBC', value: '7.1' }] }) });
  const rows = db.prepare("SELECT * FROM lab_results WHERE parameter LIKE 'Лейкоциты%'").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].value, '7.1');
  db.close();
});

// D7 — ничего не теряется. Для прибора это УСПЕХ: результат у нас.
test('незнакомый номер пробы попадает в лоток, а прибору отвечаем «принято»', () => {
  const { db } = seed();
  const r = ingestMessage(db, { raw: oru({ sample: '1530', obx: [{ code: 'WBC', value: '6.2' }] }), peer: '10.0.0.5' });
  assert.equal(r.ok, true, 'прибор не должен слать повторно: результат сохранён');
  assert.equal(r.status, 'unmatched');
  const msg = db.prepare('SELECT * FROM lab_device_messages ORDER BY id DESC').get();
  assert.equal(msg.status, 'unmatched');
  assert.match(msg.detail, /счётчик прибора/);
  assert.ok(msg.raw.includes('WBC'), 'сырое сообщение сохранено целиком');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM lab_results').get().n, 0, 'в чужой заказ ничего не легло');
  db.close();
});

test('лаборант привязывает результат из лотка вручную', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru({ sample: '1530', obx: [{ code: 'WBC', value: '6.2' }] }) });
  const stuck = db.prepare("SELECT * FROM lab_device_messages WHERE status='unmatched'").get();
  const r = ingestMessage(db, { raw: stuck.raw, forceVisitServiceId: vs });
  assert.equal(r.status, 'applied');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM lab_results WHERE visit_service_id=?').get(vs).n, 1);
  db.close();
});

test('неизвестный код анализа не теряет остальные и назван в лотке', () => {
  const { db, vs } = seed();
  const r = ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`,
    obx: [{ code: 'WBC', value: '6.2' }, { code: 'ZZZ', value: '1' }] }) });
  assert.equal(r.status, 'unmapped');
  assert.match(r.detail, /ZZZ/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM lab_results WHERE visit_service_id=?').get(vs).n, 1,
    'известный показатель всё равно записан');
  db.close();
});

test('ручная настройка кода прибора побеждает совпадение по коду', () => {
  const { db, vs } = seed();
  db.prepare("INSERT INTO lab_device_map (device, device_code, analyte_code) VALUES ('BC-20','WBC_X','WBC')").run();
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`, obx: [{ code: 'WBC_X', value: '6.2' }] }) });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lab_results WHERE parameter LIKE 'Лейкоциты%'").get().n, 1);
  db.close();
});

// Предварительный результат, подписанный врачом как окончательный, — это
// неверный результат с подписью.
test('предварительный результат в бланк не пишется', () => {
  const { db, vs } = seed();
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`,
    obx: [{ code: 'WBC', value: '6.2', status: 'P' }] }) });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM lab_results').get().n, 0);
  db.close();
});

test('непонятное сообщение — отказ прибору, чтобы он прислал снова', () => {
  const { db } = seed();
  const r = ingestMessage(db, { raw: 'это не HL7', peer: '10.0.0.9' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'rejected');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lab_device_messages WHERE status='rejected'").get().n, 1);
  db.close();
});

test('прибор запоминается при первом же сообщении', () => {
  const { db } = seed();
  ingestMessage(db, { raw: oru({ device: 'BS-200', sample: '1530' }), peer: '192.168.1.77' });
  const d = db.prepare('SELECT * FROM lab_devices').get();
  assert.equal(d.name, 'BS-200');
  assert.equal(d.peer, '192.168.1.77');
  assert.equal(d.messages, 1);
  db.close();
});

// Имя берём из MSH-3, иначе MSH-4 (учреждение), иначе — адрес отправителя.
// Переадресатор проставляет модель в MSH-3 именно потому, что BC-20 шлёт его
// пустым: без имени прибор в списке не опознать.
test('имя прибора берётся из MSH-4, когда MSH-3 пуст', () => {
  const { db } = seed();
  ingestMessage(db, { raw: oru({ device: '', sample: '1530' }), peer: '10.0.0.12' });
  assert.equal(db.prepare('SELECT name FROM lab_devices').get().name, 'LAB');
  db.close();
});

test('совсем безымянный прибор опознаётся по адресу, а не теряется', () => {
  const { db } = seed();
  const raw = oru({ device: '', sample: '1530' }).replace('|LAB|EASYMED|', '||EASYMED|');
  ingestMessage(db, { raw, peer: '10.0.0.12' });
  assert.equal(db.prepare('SELECT name FROM lab_devices').get().name, 'Анализатор 10.0.0.12');
  db.close();
});

// Подписанный результат автоматика не переоткрывает.
test('выданный заказ не возвращается в работу', () => {
  const { db, vs } = seed();
  db.prepare("UPDATE visit_services SET status='completed' WHERE id=?").run(vs);
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`, obx: [{ code: 'WBC', value: '6.2' }] }) });
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'completed');
  db.close();
});

// EASYMED_REVIEW lab-diagnostics-1 — повторный прогон пробирки уже выданного
// заказа не переписывает подписанные числа: иначе бот отправил бы пациенту
// новое значение как проверенное. Повтор ложится в лоток, лаборант решает сам.
test('повторный прогон выданного заказа не трогает подписанный результат и ложится в лоток', () => {
  const { db, vs } = seed();
  const sample = `LAB-${String(vs).padStart(6, '0')}`;
  db.prepare("INSERT INTO users (id,username,password_hash,role,full_name) VALUES (5,'l','x','lab','Лаборант')").run();
  ingestMessage(db, { raw: oru({ sample, obx: [{ code: 'WBC', value: '6.2' }] }) });
  db.prepare("UPDATE lab_results SET verified_by=5, verified_at='2026-12-24T08:00:00Z' WHERE visit_service_id=?").run(vs);
  db.prepare("UPDATE visit_services SET status='completed' WHERE id=?").run(vs);

  const r = ingestMessage(db, { raw: oru({ sample, control: 'MSG0002', obx: [{ code: 'WBC', value: '15.9' }] }) });

  assert.equal(r.ok, true, 'для прибора это успех: результат у нас');
  assert.equal(r.status, 'unmatched');
  const row = db.prepare('SELECT * FROM lab_results WHERE visit_service_id=?').get(vs);
  assert.equal(row.value, '6.2', 'подписанное значение не переписано');
  assert.equal(row.flag, 'normal');
  assert.equal(row.verified_at, '2026-12-24T08:00:00Z');
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'completed');

  const open = db.prepare('SELECT * FROM lab_device_messages WHERE resolved_at IS NULL').all();
  assert.equal(open.length, 1, 'повтор виден в лотке');
  assert.equal(open[0].status, 'unmatched');
  assert.equal(open[0].visit_service_id, vs, 'в лотке видно, чей это заказ');
  assert.match(open[0].detail, new RegExp(`${sample} уже выдан`));
  assert.ok(open[0].raw.includes('15.9'), 'присланное сохранено целиком');
  db.close();
});

// EASYMED_REVIEW lab-diagnostics-4 — нормы клиники по полу важнее общей и
// прибора: тот же гемоглобин у женщины и у мужчины помечается по-разному.
function seedSex(gender) {
  const { db, vs, panel } = seed();
  db.prepare("UPDATE patients SET gender=?").run(gender);
  db.prepare(`INSERT INTO lab_panel_analytes (panel_id, code, name, unit, ref_low_m, ref_high_m, ref_low_f, ref_high_f)
              VALUES (?,'HGB2','Гемоглобин','г/л',130,170,120,150)`).run(panel);
  db.prepare(`INSERT INTO lab_panel_analytes (panel_id, code, name, unit, ref_low, ref_high, ref_low_f, ref_high_f)
              VALUES (?,'RBC','Эритроциты','10^12/л',3.8,5.8,3.8,4.4)`).run(panel);
  const raw = oru({ sample: `LAB-${String(vs).padStart(6, '0')}`, obx: [
    { code: 'HGB2', value: '125', range: '130-175', flag: 'L' },
    { code: 'RBC', value: '5.1', range: '4.0-5.5', flag: 'N' },
  ] });
  ingestMessage(db, { raw });
  const get = (p) => db.prepare('SELECT flag, reference_range, ref_low, ref_high FROM lab_results WHERE parameter=?').get(p);
  return { db, hgb: get('Гемоглобин'), rbc: get('Эритроциты') };
}

test('у женщины флаг и норма — по женской норме клиники', () => {
  const { db, hgb, rbc } = seedSex('female');
  assert.deepEqual(hgb, { flag: 'normal', reference_range: '120–150', ref_low: 120, ref_high: 150 },
    '125 г/л для женщины — норма, хотя прибор сказал L по своему 130-175');
  assert.deepEqual(rbc, { flag: 'high', reference_range: '3.8–4.4', ref_low: 3.8, ref_high: 4.4 },
    '5.1 выше женской нормы 3.8–4.4, хотя в общую 3.8–5.8 входит');
  db.close();
});

// EASYMED_REVIEW lab-diagnostics-3 (доработка) — норма с одной границей пишется
// так же, как её показывает и шлёт лист пациента (refFor: «≤ 5», «≥ 3»), а не
// «–5» / «3–»: «–5» в окне проверки читается как «минус пять», и одна и та же
// норма в двух записях выглядела бы как правка.
test('норма с одной границей — «≤ 5» и «≥ 3», как в листе пациента', () => {
  const { db, vs, panel } = seed();
  db.prepare(`INSERT INTO lab_panel_analytes (panel_id, code, name, unit, ref_low, ref_high)
              VALUES (?,'CRP','СРБ','мг/л',NULL,5), (?,'FE','Ферритин','нг/мл',3,NULL)`).run(panel, panel);
  ingestMessage(db, { raw: oru({ sample: `LAB-${String(vs).padStart(6, '0')}`, obx: [
    { code: 'CRP', value: '7.2', range: '0-5' }, { code: 'FE', value: '40', range: '10-120' },
  ] }) });
  const get = (p) => ({ ...db.prepare('SELECT flag, reference_range, ref_low, ref_high FROM lab_results WHERE parameter=?').get(p) });
  assert.deepEqual(get('СРБ'), { flag: 'high', reference_range: '≤ 5', ref_low: null, ref_high: 5 });
  assert.deepEqual(get('Ферритин'), { flag: 'normal', reference_range: '≥ 3', ref_low: 3, ref_high: null });
  db.close();
});

test('у мужчины — по мужской норме, без своей нормы по полу — по общей', () => {
  const { db, hgb, rbc } = seedSex('male');
  assert.deepEqual(hgb, { flag: 'low', reference_range: '130–170', ref_low: 130, ref_high: 170 });
  assert.deepEqual(rbc, { flag: 'normal', reference_range: '3.8–5.8', ref_low: 3.8, ref_high: 5.8 },
    'мужской нормы у эритроцитов нет — общая');
  db.close();
});
