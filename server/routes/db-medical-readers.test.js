// MEDICAL_READERS_V1 — медицинские данные через /api/db читают только роли, у
// которых есть медицинский экран.
//
// ALL_STAFF (все роли ЕРП) открывал склад, колл-центру и менеджеру фондов не только
// справочники, но и результаты анализов, заключения врачей, аллергии, хронические
// болезни, диагнозы (patient_conditions) и документы визитов: оператор колл-центра
// одним запросом читал положительный тест на ВИЧ любого пациента. Их экраны
// (склад, CRM и чат, фонды) медицинских данных не показывают.
//   • lab_results, patient_conditions, visit_documents — 403 этим ролям;
//   • patients.allergies / chronic_conditions и visits.conclusion — этим ролям
//     приходят пустыми (null): строку пациента и визита они читают, как и раньше.
// Врач, медсестра, лаборант, регистратор, кассир (его «Пациенты» открывает карту
// пациента) и администратор читают всё, как раньше.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { dbRoutes } from './db.js';
import * as registry from '../db/schema-registry.js';

const NON_MEDICAL = ['inventory', 'callcenter', 'fund_manager'];
const MEDICAL = ['admin', 'registrar', 'doctor', 'nurse', 'lab', 'cashier'];

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  const cookies = {};
  for (const role of [...NON_MEDICAL, ...MEDICAL]) {
    const id = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, ?)")
      .run('u_' + role, 'Тест ' + role, role).lastInsertRowid;
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, '2099-01-01T00:00:00Z')").run('sid-' + role, id);
    cookies[role] = 'emsid=sid-' + role;
  }
  const pid = db.prepare(`INSERT INTO patients (full_name, phone, allergies, chronic_conditions)
      VALUES ('Выдуманов Пациент', '+998900000001', 'пенициллин', 'астма')`).run().lastInsertRowid;
  const sid = db.prepare("INSERT INTO services (name, price, is_lab, type) VALUES ('Тестовый анализ', 50000, 1, 'lab')").run().lastInsertRowid;
  const vid = db.prepare(`INSERT INTO visits (patient_id, visit_date, conclusion, conclusion_type)
      VALUES (?, '2026-12-20T09:00:00Z', 'Заключение: выдуманный диагноз', 'consultation')`).run(pid).lastInsertRowid;
  const vsid = db.prepare('INSERT INTO visit_services (visit_id, service_id) VALUES (?, ?)').run(vid, sid).lastInsertRowid;
  db.prepare("INSERT INTO lab_results (visit_service_id, parameter, value) VALUES (?, 'HIV', 'положительно')").run(vsid);
  db.prepare("INSERT INTO patient_conditions (patient_id, label, status) VALUES (?, 'Выдуманный диагноз', 'active')").run(pid);
  db.prepare("INSERT INTO visit_documents (patient_id, visit_id, title, doc_type) VALUES (?, ?, 'Протокол', 'protocol')").run(pid, vid);
  return { db, cookies, pid, vid };
}

function start(db) {
  const app = express();
  app.use(express.json());
  app.use(attachUser(db));
  app.use('/api/db', requireAuth, dbRoutes(db));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function q(base, cookie, body) {
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const sel = (table, columns, extra = {}) => ({ table, op: 'select', columns, ...extra });

test('склад, колл-центр, фонды: анализы, диагнозы и документы визитов — 403', async (t) => {
  const { db, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });
  for (const role of NON_MEDICAL) {
    for (const [table, cols] of [['lab_results', 'parameter, value'], ['patient_conditions', 'label'], ['visit_documents', 'id, title, file_path']]) {
      const r = await q(base, cookies[role], sel(table, cols));
      assert.equal(r.status, 403, `${role} → ${table}: ${JSON.stringify(r.json)}`);
    }
  }
});

test('склад, колл-центр, фонды: аллергии, хронические болезни и заключение приходят пустыми', async (t) => {
  const { db, cookies, pid, vid } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });
  for (const role of NON_MEDICAL) {
    let r = await q(base, cookies[role], sel('patients', 'id, full_name, phone, allergies, chronic_conditions'));
    assert.equal(r.status, 200, role + ': ' + JSON.stringify(r.json));
    assert.deepEqual(r.json.data, [{ id: pid, full_name: 'Выдуманов Пациент', phone: '+998900000001', allergies: null, chronic_conditions: null }], role);

    r = await q(base, cookies[role], sel('patients', '*'));
    assert.equal(r.status, 200);
    assert.equal(r.json.data[0].allergies, null, role + ' *');
    assert.equal(r.json.data[0].chronic_conditions, null, role + ' *');
    assert.equal(r.json.data[0].full_name, 'Выдуманов Пациент');

    r = await q(base, cookies[role], sel('visits', 'id, status, conclusion, conclusion_type, patients(full_name)'));
    assert.equal(r.status, 200, role + ': ' + JSON.stringify(r.json));
    assert.deepEqual(r.json.data, [{ id: vid, status: 'scheduled', conclusion: null, conclusion_type: 'consultation', patients: { full_name: 'Выдуманов Пациент' } }], role);
  }
});

test('медицинские роли и кассир читают всё, как раньше', async (t) => {
  const { db, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });
  for (const role of MEDICAL) {
    let r = await q(base, cookies[role], sel('lab_results', 'parameter, value'));
    assert.equal(r.status, 200, role);
    assert.deepEqual(r.json.data, [{ parameter: 'HIV', value: 'положительно' }], role);
    r = await q(base, cookies[role], sel('patient_conditions', 'label'));
    assert.deepEqual(r.json.data, [{ label: 'Выдуманный диагноз' }], role);
    r = await q(base, cookies[role], sel('visit_documents', 'title'));
    assert.deepEqual(r.json.data, [{ title: 'Протокол' }], role);
    r = await q(base, cookies[role], sel('patients', 'allergies, chronic_conditions'));
    assert.deepEqual(r.json.data, [{ allergies: 'пенициллин', chronic_conditions: 'астма' }], role);
    r = await q(base, cookies[role], sel('visits', 'conclusion'));
    assert.deepEqual(r.json.data, [{ conclusion: 'Заключение: выдуманный диагноз' }], role);
  }
});

test('кто правит закрытую колонку, тот её и читает (пустое значение не уйдёт обратно в базу)', () => {
  const bad = [];
  assert.equal(typeof registry.columnGuard, 'function', 'нет правила закрытых колонок');
  for (const [table, entry] of Object.entries(registry.REGISTRY)) {
    for (const col of entry.read.columns) {
      const g = registry.columnGuard(table, col);
      if (!g) continue;
      const upd = entry.write.update;
      if (!upd || !(upd.columns || []).includes(col)) continue;
      for (const role of upd.roles) if (!g.roles.includes(role)) bad.push(`${table}.${col}: ${role}`);
    }
  }
  assert.deepEqual(bad, []);
});

// EASYMED_REVIEW clinical-inpatient-11 — стационар: те же правила. admission_health
// (RPC) медицинские данные стационара этим ролям не отдаёт, а /api/db отдавал
// жалобы и диагноз поступления, показатели (и лист наблюдения ребёнка),
// назначения и журнал введения препаратов любой роли ЕРП.
//   • patient_vitals, admission_prescriptions, med_administrations — 403;
//   • admissions.chief_complaint / admission_diagnosis — null: строку поступления
//     (койка, палата, статус) они читают, как и раньше.
function seedInpatient() {
  const s = seed();
  const { db, pid } = s;
  const wardId = db.prepare("INSERT INTO wards (name) VALUES ('Тестовая палата')").run().lastInsertRowid;
  const bedId = db.prepare("INSERT INTO beds (code, ward_id, status) VALUES ('T-1', ?, 'occupied')").run(wardId).lastInsertRowid;
  const admId = db.prepare(`INSERT INTO admissions (patient_id, bed_id, ward_id, status, chief_complaint, admission_diagnosis)
      VALUES (?, ?, ?, 'active', 'выдуманная жалоба', 'выдуманный диагноз')`).run(pid, bedId, wardId).lastInsertRowid;
  db.prepare("INSERT INTO patient_vitals (patient_id, temp_c, pulse_bpm) VALUES (?, 38.5, 150)").run(pid);
  db.prepare("INSERT INTO admission_prescriptions (admission_id, patient_id, name, dose) VALUES (?, ?, 'Препарат Y', '500 мг')").run(admId, pid);
  db.prepare("INSERT INTO med_administrations (admission_id, patient_id, med_name, dose) VALUES (?, ?, 'Препарат Y', '500 мг')").run(admId, pid);
  return { ...s, admId, bedId };
}

test('стационар: склад, колл-центр, фонды — показатели, назначения и введения 403, жалоба и диагноз пустые', async (t) => {
  const { db, cookies, admId, bedId } = seedInpatient();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });
  for (const role of NON_MEDICAL) {
    for (const [table, cols] of [['patient_vitals', 'temp_c, pulse_bpm'], ['admission_prescriptions', 'name, dose'], ['med_administrations', 'med_name, dose']]) {
      const r = await q(base, cookies[role], sel(table, cols));
      assert.equal(r.status, 403, `${role} → ${table}: ${JSON.stringify(r.json)}`);
    }
    let r = await q(base, cookies[role], sel('admissions', 'id, bed_id, status, chief_complaint, admission_diagnosis'));
    assert.equal(r.status, 200, role + ': ' + JSON.stringify(r.json));
    assert.deepEqual(r.json.data, [{ id: admId, bed_id: bedId, status: 'active', chief_complaint: null, admission_diagnosis: null }], role);
    r = await q(base, cookies[role], sel('admissions', '*, patients(full_name)'));
    assert.equal(r.status, 200, role + ' *: ' + JSON.stringify(r.json));
    assert.equal(r.json.data[0].chief_complaint, null, role + ' *');
    assert.equal(r.json.data[0].admission_diagnosis, null, role + ' *');
    assert.equal(r.json.data[0].patients.full_name, 'Выдуманов Пациент');
  }
});

test('стационар: медицинские роли и кассир читают всё, как раньше (табло коек кассира не ломается)', async (t) => {
  const { db, cookies } = seedInpatient();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });
  for (const role of MEDICAL) {
    let r = await q(base, cookies[role], sel('admissions', 'chief_complaint, admission_diagnosis'));
    assert.deepEqual(r.json.data, [{ chief_complaint: 'выдуманная жалоба', admission_diagnosis: 'выдуманный диагноз' }], role);
    r = await q(base, cookies[role], sel('patient_vitals', 'temp_c, pulse_bpm'));
    assert.deepEqual(r.json.data, [{ temp_c: 38.5, pulse_bpm: 150 }], role);
    r = await q(base, cookies[role], sel('admission_prescriptions', 'name, dose'));
    assert.deepEqual(r.json.data, [{ name: 'Препарат Y', dose: '500 мг' }], role);
    r = await q(base, cookies[role], sel('med_administrations', 'med_name, dose'));
    assert.deepEqual(r.json.data, [{ med_name: 'Препарат Y', dose: '500 мг' }], role);
  }
});
