// LAB_SAVE_BATCH_V1 — сохранение панели одним вызовом и одной транзакцией.
//
// Главное здесь не скорость, а целостность: половина сохранённого бланка
// выглядит как полный бланк, и отличить их потом нельзя.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { saveLabResults } from './lab.js';
import { ingestMessage } from '../../lis/ingest.js';

const lab   = { id: 2, role: 'lab' };
const admin = { id: 1, role: 'admin' };
const nurse = { id: 3, role: 'nurse' };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  const u = db.prepare('INSERT INTO users (id,username,password_hash,full_name,role) VALUES (?,?,?,?,?)');
  u.run(1, 'boss', 'x', 'Админ', 'admin');
  u.run(2, 'lab1', 'x', 'Лаборант', 'lab');
  u.run(3, 'nur', 'x', 'Медсестра', 'nurse');
  const p = db.prepare("INSERT INTO patients (full_name) VALUES ('Пациент')").run().lastInsertRowid;
  const v = db.prepare("INSERT INTO visits (patient_id, visit_date) VALUES (?, date('now'))").run(p).lastInsertRowid;
  const s = db.prepare("INSERT INTO services (name, price, is_lab) VALUES ('ОАК', 50000, 1)").run().lastInsertRowid;
  const vs = db.prepare("INSERT INTO visit_services (visit_id, service_id, status) VALUES (?,?,'in_progress')").run(v, s).lastInsertRowid;
  return { db, vs };
}

const row = (n, extra = {}) => ({ parameter: n, value: '1', flag: 'normal', ...extra });

test('вся панель сохраняется одним вызовом и переводит услугу в «resulted»', () => {
  const { db, vs } = seed();
  const rows = Array.from({ length: 28 }, (_, i) => row('Показатель ' + i));

  const res = saveLabResults(db, { visit_service_id: vs, rows, notes: 'Заключение' }, lab);

  assert.equal(res.inserted, 28);
  assert.equal(res.updated, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM lab_results WHERE visit_service_id=?').get(vs).c, 28);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'resulted');
  // notes и entered_by проставляются всем строкам разом.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM lab_results WHERE notes=? AND entered_by=2').get('Заключение').c, 28);
});

test('повторное сохранение правит те же строки, а не плодит дубли', () => {
  const { db, vs } = seed();
  saveLabResults(db, { visit_service_id: vs, rows: [row('HGB'), row('WBC')] }, lab);
  const saved = db.prepare('SELECT id, parameter FROM lab_results WHERE visit_service_id=? ORDER BY id').all(vs);

  const res = saveLabResults(db, {
    visit_service_id: vs,
    rows: [{ id: saved[0].id, parameter: 'HGB', value: '148', flag: 'high' },
           { id: saved[1].id, parameter: 'WBC', value: '6.8', flag: 'normal' }],
  }, lab);

  assert.equal(res.updated, 2);
  assert.equal(res.inserted, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM lab_results WHERE visit_service_id=?').get(vs).c, 2);
  assert.equal(db.prepare('SELECT value FROM lab_results WHERE id=?').get(saved[0].id).value, '148');
});

test('битая строка отменяет ВЕСЬ бланк, а не сохраняет половину', () => {
  const { db, vs } = seed();
  // Половина панели введена, в середине — показатель без названия.
  const rows = [row('HGB'), { parameter: '   ', value: '5' }, row('WBC')];

  assert.throws(() => saveLabResults(db, { visit_service_id: vs, rows }, lab), /пустое название/);

  // Ни одной строки и статус не тронут: половина бланка выглядит как целый,
  // и отличить их потом невозможно.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM lab_results WHERE visit_service_id=?').get(vs).c, 0);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'in_progress');
});

test('чужую строку результата переписать нельзя', () => {
  const { db, vs } = seed();
  // Второй заказ с собственным результатом.
  const v2 = db.prepare("INSERT INTO visits (patient_id, visit_date) VALUES (1, date('now'))").run().lastInsertRowid;
  const vs2 = db.prepare("INSERT INTO visit_services (visit_id, service_id, status) VALUES (?,1,'in_progress')").run(v2).lastInsertRowid;
  saveLabResults(db, { visit_service_id: vs2, rows: [row('Чужой', { value: 'оригинал' })] }, lab);
  const foreign = db.prepare('SELECT id FROM lab_results WHERE visit_service_id=?').get(vs2);

  // id приходит от клиента — подставляем чужой.
  saveLabResults(db, { visit_service_id: vs, rows: [{ id: foreign.id, parameter: 'Подмена', value: 'взломано', flag: 'normal' }] }, lab);

  assert.equal(db.prepare('SELECT value FROM lab_results WHERE id=?').get(foreign.id).value, 'оригинал',
    'результат другой услуги должен остаться нетронутым');
  // Значение не потерялось — оно записано новой строкой в СВОЮ услугу.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM lab_results WHERE visit_service_id=?').get(vs).c, 1);
});

test('flag и notes нормализуются: NOT NULL не роняет сохранение', () => {
  const { db, vs } = seed();
  saveLabResults(db, { visit_service_id: vs, rows: [
    { parameter: 'X', value: '1' },                       // флага нет вовсе
    { parameter: 'Y', value: '2', flag: 'выдуманный' },   // флаг вне списка
  ] }, lab);

  const all = db.prepare('SELECT flag, notes FROM lab_results WHERE visit_service_id=? ORDER BY id').all(vs);
  assert.deepEqual(all.map((x) => x.flag), ['normal', 'normal']);
  assert.deepEqual(all.map((x) => x.notes), ['', '']);
});

test('сохранять результаты может только лаборатория или администратор', () => {
  const { db, vs } = seed();
  assert.throws(() => saveLabResults(db, { visit_service_id: vs, rows: [row('X')] }, nurse), (e) => e.status === 403);
  assert.throws(() => saveLabResults(db, { visit_service_id: vs, rows: [row('X')] }, null), (e) => e.status === 403);
  assert.ok(saveLabResults(db, { visit_service_id: vs, rows: [row('X')] }, admin).saved === 1);
});

// EASYMED_REVIEW lab-diagnostics-3 — правка выданного результата.
//
// «Сохранить всё» в листе пациента шлёт заново ВСЕ заполненные строки визита,
// выданные заказы тоже. Неизменённая строка не должна ни возвращать заказ в
// работу, ни снимать подпись; изменённая — обязана снять подпись (иначе бот и
// карта покажут неподписанную правку как проверенную) и записать, кто правил.
function issued(db, vs, rows) {
  saveLabResults(db, { visit_service_id: vs, rows, notes: 'Заключение' }, lab);
  db.prepare(`UPDATE lab_results SET verified_by=1, verified_at='2026-12-24T08:00:00Z',
                     entered_at='2026-12-24T07:00:00Z' WHERE visit_service_id=?`).run(vs);
  db.prepare("UPDATE visit_services SET status='completed' WHERE id=?").run(vs);
  return db.prepare('SELECT * FROM lab_results WHERE visit_service_id=? ORDER BY id').all(vs);
}
const resend = (saved) => saved.map((x) => ({
  id: x.id, parameter: x.parameter, value: x.value, unit: x.unit, reference_range: x.reference_range, flag: x.flag,
}));

test('правка выданного значения снимает подпись со всего заказа и возвращает его на проверку', () => {
  const { db, vs } = seed();
  const saved = issued(db, vs, [row('Лейкоциты', { value: '6.2', unit: '10^9/л', reference_range: '4–9' }),
                                row('Гемоглобин', { value: '140', unit: 'г/л', reference_range: '120–160' })]);
  const rows = resend(saved);
  rows[0].value = '60.2'; rows[0].flag = 'high';

  const res = saveLabResults(db, { visit_service_id: vs, rows, notes: '' }, admin);

  const after = db.prepare('SELECT * FROM lab_results WHERE visit_service_id=? ORDER BY id').all(vs);
  assert.equal(after[0].value, '60.2');
  assert.equal(after[0].verified_by, null);
  assert.equal(after[0].verified_at, null, 'неподписанная правка не выдаётся за проверенную');
  assert.equal(after[0].entered_by, 1, 'видно, кто правил');
  assert.notEqual(after[0].entered_at, '2026-12-24T07:00:00Z', 'и когда');
  assert.equal(after[1].value, '140');
  assert.equal(after[1].verified_at, null, 'заказ снова на проверке целиком: половину бланка не выдаём');
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'resulted');
  assert.equal(res.updated, 1, 'неизменённая строка правкой не считается');
});

test('повторное сохранение без изменений не трогает выданный заказ', () => {
  const { db, vs } = seed();
  const saved = issued(db, vs, [row('Лейкоциты', { value: '6.2', unit: '10^9/л', reference_range: '4–9' }),
                                row('Гемоглобин', { value: '140' })]);

  // Лист пациента шлёт заключение пустым, если его не набрали заново.
  const res = saveLabResults(db, { visit_service_id: vs, rows: resend(saved), notes: '' }, lab);

  assert.equal(res.updated, 0);
  assert.equal(res.inserted, 0);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'completed');
  const after = db.prepare('SELECT * FROM lab_results WHERE visit_service_id=? ORDER BY id').all(vs);
  assert.deepEqual(after, saved, 'ни подпись, ни автор, ни время ввода не тронуты');
});

test('исправленное вручную число прибора помечается как ручное, с автором', () => {
  const { db, vs } = seed();
  db.prepare(`INSERT INTO lab_results (visit_service_id, parameter, value, numeric_value, flag, entered_by, source)
              VALUES (?, 'Лейкоциты', '6.2', 6.2, 'normal', NULL, 'analyzer')`).run(vs);
  db.prepare("UPDATE visit_services SET status='resulted' WHERE id=?").run(vs);
  const id = db.prepare('SELECT id FROM lab_results WHERE visit_service_id=?').get(vs).id;

  saveLabResults(db, { visit_service_id: vs, rows: [{ id, parameter: 'Лейкоциты', value: '7.4', numeric_value: 7.4, flag: 'normal' }] }, lab);

  const r = db.prepare('SELECT value, source, entered_by FROM lab_results WHERE id=?').get(id);
  assert.deepEqual({ ...r }, { value: '7.4', source: 'manual', entered_by: 2 },
    'значок «прибор» у набранного руками числа ввёл бы проверяющего в заблуждение');
});

test('без изменений, но до выдачи — заказ по-прежнему переходит на проверку', () => {
  const { db, vs } = seed();
  saveLabResults(db, { visit_service_id: vs, rows: [row('X')] }, lab);
  db.prepare("UPDATE visit_services SET status='in_progress' WHERE id=?").run(vs);
  const saved = db.prepare('SELECT * FROM lab_results WHERE visit_service_id=?').all(vs);

  saveLabResults(db, { visit_service_id: vs, rows: resend(saved) }, lab);
  assert.equal(db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status, 'resulted');
});

test('до выдачи правка одного комментария сохраняется', () => {
  const { db, vs } = seed();
  saveLabResults(db, { visit_service_id: vs, rows: [row('X')], notes: 'старый' }, lab);
  const saved = db.prepare('SELECT * FROM lab_results WHERE visit_service_id=?').all(vs);

  saveLabResults(db, { visit_service_id: vs, rows: resend(saved), notes: 'новый' }, lab);
  assert.equal(db.prepare('SELECT notes FROM lab_results WHERE id=?').get(saved[0].id).notes, 'новый');
});

// EASYMED_REVIEW lab-diagnostics-3 (доработка) — строки, пришедшие с ПРИБОРА.
//
// Лист пациента шлёт единицу и норму не из сохранённой строки, а из НАСТРОЕК
// показателя (laboratory.js: resolveAnalyteRows → refFor → wsRowPayload →
// saveAnalyteRows). Прибор же оставляет в строке своё: свою единицу, если у
// показателя её нет, и свой диапазон, если у клиники нормы нет. Нетронутое
// «Сохранить всё» по такому выданному заказу не должно ни возвращать его на
// проверку, ни снимать подпись, ни записывать число прибора как ручное, ни
// стирать единицу и норму.

// refFor из laboratory.js — дословно: сам модуль в node не грузится (ui.js
// трогает document).
function refFor(analyte, gender) {
  let low = analyte.ref_low, high = analyte.ref_high;
  if (gender === 'male' && (analyte.ref_low_m != null || analyte.ref_high_m != null)) {
    low = analyte.ref_low_m; high = analyte.ref_high_m;
  } else if (gender === 'female' && (analyte.ref_low_f != null || analyte.ref_high_f != null)) {
    low = analyte.ref_low_f; high = analyte.ref_high_f;
  }
  let text = '';
  if (low != null && high != null) text = `${low}–${high}`;
  else if (low != null) text = `≥ ${low}`;
  else if (high != null) text = `≤ ${high}`;
  else if (analyte.ref_text) text = analyte.ref_text;
  return { low, high, text };
}

// Строки так, как их шлёт «Сохранить всё»: значение и флаг — из сохранённой
// строки (поле и флаг предзаполнены ею), единица и норма — из настроек
// показателя (wsRowPayload: unit: e.a.unit || null, referenceRange: e.ref.text || null).
function worksheetRows(db, vs, gender = '') {
  const analytes = db.prepare(`SELECT a.* FROM lab_panel_analytes a
      JOIN lab_panels p ON p.id = a.panel_id
      JOIN visit_services vs ON vs.service_id = p.service_id
     WHERE vs.id = ? ORDER BY a.id`).all(vs);
  const prevBy = new Map(db.prepare('SELECT * FROM lab_results WHERE visit_service_id=?').all(vs).map((x) => [x.parameter, x]));
  return analytes.map((a) => {
    const ref = refFor(a, gender);
    const prev = prevBy.get(a.name) || prevBy.get(a.code);
    const raw = String(prev.value || '').trim();
    const n = parseFloat(raw.replace(',', '.'));
    const isNum = (a.value_type || 'numeric') === 'numeric' && Number.isFinite(n);
    return {
      id: prev.id, parameter: a.name || a.code || 'Результат', value: raw,
      numeric_value: isNum ? n : null, unit: a.unit || null,
      reference_range: ref.text || null, ref_low: ref.low ?? null, ref_high: ref.high ?? null,
      flag: prev.flag || 'normal',
    };
  });
}

// Заказ, числа которого прислал прибор (через настоящий ingestMessage).
function analyzerOrder() {
  const { db, vs } = seed();
  const sid = db.prepare('SELECT service_id FROM visit_services WHERE id=?').get(vs).service_id;
  const panel = db.prepare("INSERT INTO lab_panels (name, service_id) VALUES ('Панель', ?)").run(sid).lastInsertRowid;
  const an = db.prepare(`INSERT INTO lab_panel_analytes (panel_id, code, name, unit, ref_low, ref_high, ref_text)
                         VALUES (?,?,?,?,?,?,?)`);
  an.run(panel, 'WBC', 'Лейкоциты', '10^9/л', 4, 9, null);          // обе границы
  an.run(panel, 'CRP', 'СРБ', 'мг/л', null, 5, null);                // только верхняя: «≤ 5»
  an.run(panel, 'PCT', 'Тромбокрит', '%', null, null, null);         // у клиники нормы нет
  an.run(panel, 'MPV', 'Объём тромбоцита', null, 7, 11, null);       // у показателя нет единицы
  an.run(panel, 'RF', 'Ревматоидный фактор', 'МЕ/мл', null, null, 'до 14'); // норма текстом
  an.run(panel, 'PH', 'pH', null, 5, 8, null);                       // единицы нет нигде
  db.prepare("UPDATE visit_services SET status='collected' WHERE id=?").run(vs);
  const obx = [
    ['WBC', '6.2', '10*9/L', '4.0-10.0'], ['CRP', '3.1', 'mg/L', '0-5'], ['PCT', '0.21', '%', '0.108-0.282'],
    ['MPV', '9.1', 'fL', '7.0-11.0'], ['RF', '8', 'IU/mL', '0-14'], ['PH', '6.5', '', '5-8'],
  ];
  const raw = [
    'MSH|^~\\&|BC-20|LAB|EASYMED|CLINIC|20261023120000||ORU^R01|MSG1|P|2.3.1',
    'PID|1||P-1||Testov^Test',
    `OBR|1||LAB-${String(vs).padStart(6, '0')}|00001^Automated Count^99MRC`,
    ...obx.map(([c, v, u, r], i) => `OBX|${i + 1}|NM|${c}^${c}^99MRC||${v}|${u}|${r}||||F`),
  ].join('\r') + '\r';
  assert.equal(ingestMessage(db, { raw }).written, obx.length);
  // «Проверить и выдать»: подпись на всех строках и статус заказа.
  db.prepare("UPDATE lab_results SET verified_by=1, verified_at='2026-12-24T08:00:00Z' WHERE visit_service_id=?").run(vs);
  db.prepare("UPDATE visit_services SET status='completed' WHERE id=?").run(vs);
  const all = () => db.prepare('SELECT * FROM lab_results WHERE visit_service_id=? ORDER BY id').all(vs);
  const by = (name) => db.prepare('SELECT * FROM lab_results WHERE visit_service_id=? AND parameter=?').get(vs, name);
  const status = () => db.prepare('SELECT status FROM visit_services WHERE id=?').get(vs).status;
  return { db, vs, all, by, status };
}

test('«Сохранить всё» без правок не трогает выданный заказ с числами прибора', () => {
  const { db, vs, all, status } = analyzerOrder();
  const before = all();

  const res = saveLabResults(db, { visit_service_id: vs, notes: '', rows: worksheetRows(db, vs) }, lab);

  assert.equal(status(), 'completed', 'выданный заказ не вернулся на проверку');
  assert.deepEqual({ inserted: res.inserted, updated: res.updated }, { inserted: 0, updated: 0 });
  assert.deepEqual(all(), before,
    'подпись, «прибор», автор, единица и норма прибора — всё как было');
});

test('исправленное число прибора: единица и норма прибора не стираются, ручным помечается только оно', () => {
  const { db, vs, by, status } = analyzerOrder();
  const rows = worksheetRows(db, vs);
  const fix = (name, v) => { const r = rows.find((x) => x.parameter === name); r.value = v; r.numeric_value = Number(v); };
  fix('Тромбокрит', '0.25');
  fix('Объём тромбоцита', '9.4');

  const res = saveLabResults(db, { visit_service_id: vs, notes: '', rows }, lab);

  assert.equal(res.updated, 2, 'правкой считаются только две исправленные строки');
  const pct = by('Тромбокрит');
  assert.deepEqual({ value: pct.value, unit: pct.unit, reference_range: pct.reference_range, source: pct.source, entered_by: pct.entered_by },
    { value: '0.25', unit: '%', reference_range: '0.108-0.282', source: 'manual', entered_by: 2 },
    'диапазон прибора остаётся: у клиники своей нормы нет');
  const mpv = by('Объём тромбоцита');
  assert.deepEqual({ value: mpv.value, unit: mpv.unit, source: mpv.source }, { value: '9.4', unit: 'fL', source: 'manual' },
    'единица прибора остаётся: у показателя своей нет');
  const wbc = by('Лейкоциты');
  assert.deepEqual({ source: wbc.source, entered_by: wbc.entered_by, verified_at: wbc.verified_at },
    { source: 'analyzer', entered_by: null, verified_at: null }, 'нетронутое число прибора — по-прежнему прибора; подпись снята со всего заказа');
  assert.equal(status(), 'resulted');
});

test('единица, вписанная в пустое поле, сохраняется, а число остаётся числом прибора', () => {
  const { db, vs, by, status } = analyzerOrder();
  const rows = worksheetRows(db, vs);
  rows.find((x) => x.parameter === 'pH').unit = 'ед.';   // LAB_FILL_EMPTY_UNIT_V1: поле ввода у пустой единицы

  const res = saveLabResults(db, { visit_service_id: vs, notes: '', rows }, lab);

  assert.equal(res.updated, 1);
  const ph = by('pH');
  assert.deepEqual({ value: ph.value, unit: ph.unit, source: ph.source, entered_by: ph.entered_by, verified_at: ph.verified_at },
    { value: '6.5', unit: 'ед.', source: 'analyzer', entered_by: null, verified_at: null },
    'бланк изменился — подпись снята; но число набирал не человек');
  assert.equal(status(), 'resulted', 'изменённый бланк — снова на проверку');
});

test('пустой список и несуществующая услуга отклоняются', () => {
  const { db, vs } = seed();
  assert.throws(() => saveLabResults(db, { visit_service_id: vs, rows: [] }, lab), /Нет ни одного показателя/);
  assert.throws(() => saveLabResults(db, { visit_service_id: 999999, rows: [row('X')] }, lab), /не найдена/);
});
