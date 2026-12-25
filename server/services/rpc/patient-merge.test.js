// EASYMED_REVIEW client-shell-1 — «Пациенты → Дубликаты → Объединить».
//
// Слияние шло из браузера отдельными запросами /api/db без транзакции. Реестр
// отказывал в каждой перезаписи patient_id (400/403), код шёл дальше, и
// последнее удаление дубликата падало 409 («Эту запись уже используют…»). Но
// связи родственников к тому времени уже переехали к основной карте — слияние
// оставалось сделанным наполовину. Девяти таблиц со ссылкой на пациента в
// списке не было вовсе.
//
// Теперь это один RPC merge_patients в одной транзакции: все таблицы со
// ссылкой на patients (PRAGMA foreign_key_list — новая таблица попадает сама),
// связи родственников пересобираются, дубликат удаляется. Любая ошибка —
// откат, и обе карты остаются как были.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';
import { cashDeposit, depositBalance } from './deposits.js';

const ADMIN = { id: 1, role: 'admin', full_name: 'Админ Тестов' };
const REGISTRAR = { id: 2, role: 'registrar', full_name: 'Регистратор Тестова' };
const CASHIER = { id: 3, role: 'cashier', full_name: 'Кассир Тестов' };
const DOCTOR = { id: 4, role: 'doctor', full_name: 'Врач Тестов' };
const PRIMARY = 1, DUP = 2, OTHER = 3, DUP2 = 4;

const merge = (db, args, user = ADMIN) => getRpc('merge_patients')(db, args, user);

// Каждая таблица со ссылкой на patients — с точки зрения самой базы.
function patientRefs(db) {
  const out = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  for (const { name } of tables) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list("${name}")`).all()) {
      if (fk.table === 'patients') out.push({ table: name, column: fk.from });
    }
  }
  return out;
}
const refsTo = (db, id) => patientRefs(db)
  .map(({ table, column }) => ({ table, column, n: db.prepare(`SELECT COUNT(*) n FROM "${table}" WHERE "${column}" = ?`).get(id).n }))
  .filter((r) => r.n > 0);

function freshDb() {
  const db = openDb(':memory:');
  migrate(db);
  const u = db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (?,?,?,?,?)');
  for (const x of [ADMIN, REGISTRAR, CASHIER, DOCTOR]) u.run(x.id, 'u' + x.id, 'x', x.full_name, x.role);
  const p = db.prepare('INSERT INTO patients (id, mrn, full_name, first_name, last_name, phone) VALUES (?,?,?,?,?,?)');
  p.run(PRIMARY, 'P-1', 'Вымышленов Азиз', 'Азиз', 'Вымышленов', '+998900000001');
  p.run(DUP, 'P-2', 'Вымышленов Азиз', 'Азиз', 'Вымышленов', '+998900000001');
  p.run(OTHER, 'P-3', 'Вымышленова Дилноза', 'Дилноза', 'Вымышленова', '+998900000001');
  p.run(DUP2, 'P-4', 'Вымышленов Азиз', 'Азиз', 'Вымышленов', '');
  return db;
}

// По строке у дубликата в КАЖДОЙ таблице, что ссылается на пациента.
function fillDuplicate(db) {
  const run = (sql, ...a) => db.prepare(sql).run(...a).lastInsertRowid;
  const visit = run("INSERT INTO visits (patient_id, visit_date, status) VALUES (?, '2026-12-20T05:00:00Z', 'arrived')", DUP);
  run("INSERT INTO invoices (invoice_number, patient_id, visit_id, subtotal, total_amount, paid_amount, status) VALUES ('INV-T-2', ?, ?, 100000, 100000, 0, 'unpaid')", DUP, visit);
  cashDeposit(db, { patient_id: DUP, amount: 500000, currency: 'UZS' }, CASHIER);   // депозит из окна кассы
  const adm = run("INSERT INTO admissions (patient_id, status, pathway) VALUES (?, 'discharged', 'therapy')", DUP);
  run('INSERT INTO admission_prescriptions (patient_id, admission_id) VALUES (?, ?)', DUP, adm);
  run('INSERT INTO med_administrations (patient_id, admission_id) VALUES (?, ?)', DUP, adm);
  const ward = run("INSERT INTO wards (name) VALUES ('Палата Т')");
  const bed = run("INSERT INTO beds (code, ward_id) VALUES ('T-1', ?)", ward);
  run("INSERT INTO bed_bookings (patient_id, ward_id, bed_id, check_in, check_out, status) VALUES (?, ?, ?, '2026-12-01', '2026-12-05', 'cancelled')", DUP, ward, bed);
  run("INSERT INTO crm_requests (full_name, patient_id) VALUES ('Вымышленов Азиз', ?)", DUP);
  run("INSERT INTO custdev_calls (patient_id, paid_day, status) VALUES (?, '2026-12-20', 'happy')", DUP);
  run("INSERT INTO fund_cases (patient_id, fund) VALUES (?, 'vaqf')", DUP);
  run("INSERT INTO patient_activity_log (patient_id, action) VALUES (?, 'created')", DUP);
  run('INSERT INTO patient_conditions (patient_id) VALUES (?)', DUP);
  run("INSERT INTO patient_contracts (patient_id, contract_no, signed_at) VALUES (?, 9001, '2026-12-01')", DUP);
  run("INSERT INTO patient_vitals (patient_id, obs_date, shift, pulse_bpm) VALUES (?, '2026-12-02', 'day', 80)", DUP);
  run('INSERT INTO recommended_services (patient_id) VALUES (?)', DUP);
  run("INSERT INTO telegram_deliveries (patient_id, chat_id, doc_kind, doc_ref, trigger) VALUES (?, '100', 'lab', 'x', 'pull')", DUP);
  run('INSERT INTO visit_documents (patient_id, visit_id) VALUES (?, ?)', DUP, visit);
  // Опекуны: дубликат — опекун третьей карты; и «основная — опекун дубликата»,
  // что после слияния стало бы ссылкой карты на саму себя.
  run("INSERT INTO patient_guardians (patient_id, guardian_patient_id, name) VALUES (?, ?, 'Опекун')", OTHER, DUP);
  run("INSERT INTO patient_guardians (patient_id, guardian_patient_id, name) VALUES (?, ?, 'Опекун')", DUP, PRIMARY);
  // Родственники: дубликат — брат третьей карты; и связь «основная — дубликат».
  run("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'sibling')", DUP, OTHER);
  run("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?, ?, 'other')", PRIMARY, DUP);
  return { visit };
}
const links = (db) => db.prepare('SELECT patient_id_a a, patient_id_b b, relation_type t FROM patient_relationships ORDER BY a, b').all();

test('merge_patients зарегистрирован (раньше слияние шло из браузера по частям)', () => {
  assert.equal(typeof getRpc('merge_patients'), 'function');
});

test('все строки дубликата во всех таблицах со ссылкой на пациента переходят к основной карте, дубликат удалён', () => {
  const db = freshDb();
  const { visit } = fillDuplicate(db);
  // Охват: строка есть в КАЖДОЙ таблице со ссылкой на patients. Появится новая
  // таблица — этот тест попросит дописать её сюда, а слияние подхватит её само.
  const covered = new Set(refsTo(db, DUP).map((r) => r.table + '.' + r.column));
  for (const r of patientRefs(db)) {
    if (r.table === 'patient_relationships') continue;   // связь лежит то в a, то в b
    assert.ok(covered.has(r.table + '.' + r.column), `в фикстуре нет строки ${r.table}.${r.column}`);
  }
  const before = depositBalance(db, { patient_id: DUP }, CASHIER).balance;
  assert.equal(before, 500000);

  const res = merge(db, { primary_id: PRIMARY, duplicate_ids: [DUP] });

  assert.equal(res.duplicates_deleted, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patients WHERE id = ?').get(DUP).n, 0, 'дубликат удалён');
  assert.deepEqual(refsTo(db, DUP), [], 'на дубликат не ссылается ничего');
  assert.equal(db.prepare('SELECT patient_id FROM visits WHERE id = ?').get(visit).patient_id, PRIMARY);
  assert.equal(depositBalance(db, { patient_id: PRIMARY }, CASHIER).balance, 500000, 'депозит теперь на основной карте');
  // История карты не пропала каскадом вместе с дубликатом.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM patient_activity_log WHERE patient_id = ? AND action = 'created'").get(PRIMARY).n, 1);
  for (const t of ['admission_prescriptions', 'bed_bookings', 'crm_requests', 'custdev_calls', 'fund_cases',
                   'med_administrations', 'patient_conditions', 'patient_contracts', 'telegram_deliveries']) {
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM "${t}" WHERE patient_id = ?`).get(PRIMARY).n, 1, t);
  }
  // Родственники: брат перешёл к основной карте, связь «с самой собой» исчезла.
  assert.deepEqual(links(db), [{ a: PRIMARY, b: OTHER, t: 'sibling' }]);
  // Опекуны: дубликат-опекун стал основной картой; «опекун самого себя» удалён.
  assert.deepEqual(db.prepare('SELECT patient_id p, guardian_patient_id g FROM patient_guardians ORDER BY id').all(),
    [{ p: OTHER, g: PRIMARY }]);
  assert.equal(res.moved.visits, 1);
  assert.equal(res.moved.patient_deposits, 1);
});

test('несколько дубликатов сразу; одна и та же связь не задваивается, порядок пары — меньший id впереди', () => {
  const db = freshDb();
  const ins = db.prepare('INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (?,?,?)');
  ins.run(PRIMARY, OTHER, 'sibling');
  ins.run(DUP, OTHER, 'sibling');
  ins.run(OTHER, DUP2, 'sibling');
  // Связь двух дубликатов между собой после слияния — связь карты с самой собой.
  ins.run(DUP, DUP2, 'other');
  merge(db, { primary_id: PRIMARY, duplicate_ids: [DUP, DUP2] });
  assert.deepEqual(links(db), [{ a: PRIMARY, b: OTHER, t: 'sibling' }]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patients WHERE id IN (?, ?)').get(DUP, DUP2).n, 0);
});

test('связь родитель—ребёнок при смене стороны пары не переворачивается', () => {
  const db = freshDb();
  // «1 — родитель 2»: мать — карта 1, ребёнок — дубликат 2; оставляем карту 3 как основную.
  db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (1, 2, 'parent')").run();
  merge(db, { primary_id: OTHER, duplicate_ids: [DUP] });
  assert.deepEqual(links(db), [{ a: PRIMARY, b: OTHER, t: 'parent' }], 'мать всё ещё мать ребёнка');
  db.prepare('DELETE FROM patient_relationships').run();
  // «3 — родитель 4»; ребёнок 4 — дубликат карты 1. Пара становится (1, 3), меньший
  // id впереди, и читается «1 — ребёнок 3».
  db.prepare("INSERT INTO patient_relationships (patient_id_a, patient_id_b, relation_type) VALUES (3, 4, 'parent')").run();
  merge(db, { primary_id: PRIMARY, duplicate_ids: [DUP2] });
  assert.deepEqual(links(db), [{ a: PRIMARY, b: OTHER, t: 'child' }], '1 — ребёнок 3 (3 — родитель 1)');
});

test('звонок Cust Dev за один день у обеих карт — остаётся один, последний по времени', () => {
  const db = freshDb();
  const ins = db.prepare('INSERT INTO custdev_calls (patient_id, paid_day, status, comment, updated_at) VALUES (?,?,?,?,?)');
  ins.run(PRIMARY, '2026-12-20', 'pending', null, '2026-12-21T05:00:00Z');
  ins.run(DUP, '2026-12-20', 'happy', 'Всё понравилось', '2026-12-21T07:00:00Z');
  ins.run(DUP, '2026-12-22', 'unhappy', 'Долго ждал', '2026-12-23T07:00:00Z');
  merge(db, { primary_id: PRIMARY, duplicate_ids: [DUP] });
  assert.deepEqual(db.prepare('SELECT patient_id p, paid_day d, status s FROM custdev_calls ORDER BY paid_day').all(), [
    { p: PRIMARY, d: '2026-12-20', s: 'happy' },
    { p: PRIMARY, d: '2026-12-22', s: 'unhappy' },
  ]);
});

test('показатели за один день и смену у обеих карт — отказ 409, и ничего не изменилось', () => {
  const db = freshDb();
  const { visit } = fillDuplicate(db);
  db.prepare("INSERT INTO patient_vitals (patient_id, obs_date, shift, pulse_bpm) VALUES (?, '2026-12-02', 'day', 90)").run(PRIMARY);
  const linksBefore = links(db);
  assert.throws(() => merge(db, { primary_id: PRIMARY, duplicate_ids: [DUP] }), (e) => e.status === 409 && /показател/i.test(e.message));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patients WHERE id = ?').get(DUP).n, 1, 'дубликат на месте');
  assert.equal(db.prepare('SELECT patient_id FROM visits WHERE id = ?').get(visit).patient_id, DUP, 'визит не переехал');
  assert.deepEqual(links(db), linksBefore, 'связи не тронуты — слияния наполовину нет');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patient_vitals WHERE patient_id = ?').get(DUP).n, 1);
});

test('объединять может только администратор; остальным 403, и ничего не изменилось', () => {
  for (const user of [REGISTRAR, CASHIER, DOCTOR]) {
    const db = freshDb();
    fillDuplicate(db);
    const linksBefore = links(db);
    assert.throws(() => merge(db, { primary_id: PRIMARY, duplicate_ids: [DUP] }, user), (e) => e.status === 403, user.role);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM patients WHERE id = ?').get(DUP).n, 1);
    assert.deepEqual(links(db), linksBefore);
  }
});

test('ввод проверяется: id — целые > 0, дубликаты есть, основной среди них нет, карты существуют', () => {
  const db = freshDb();
  const bad = (args, status) => assert.throws(() => merge(db, args), (e) => e.status === status, JSON.stringify(args));
  bad({}, 400);
  bad({ primary_id: '1', duplicate_ids: [DUP] }, 400);
  bad({ primary_id: PRIMARY, duplicate_ids: [] }, 400);
  bad({ primary_id: PRIMARY, duplicate_ids: [0] }, 400);
  bad({ primary_id: PRIMARY, duplicate_ids: 'x' }, 400);
  bad({ primary_id: PRIMARY, duplicate_ids: [PRIMARY] }, 400);
  bad({ primary_id: PRIMARY, duplicate_ids: Array.from({ length: 51 }, (_, i) => i + 10) }, 400);
  bad({ primary_id: 999, duplicate_ids: [DUP] }, 404);
  bad({ primary_id: PRIMARY, duplicate_ids: [DUP, 999] }, 404);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patients').get().n, 4, 'ни одна карта не удалена');
});
