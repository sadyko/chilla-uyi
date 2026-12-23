// COVERAGE_PATIENT_QUEUED_V1 — доска врача («Мои приёмы») показывает строку
// пациента по госгарантии как покрытую, а не «ожидает кассу». Держится это на
// ОДНОМ поле, приезжающем вложенным embed'ом: visit_services → visits →
// patients.payer_id. Подрежет кто-нибудь колонки embed'а в schema-registry —
// подпись «ФМС» молча исчезнет, кнопка «Начать» снова запрётся, и узнают об
// этом от врача, у которого под дверью сидит пациент. Поэтому запрос, который
// вьюха реально шлёт, проверяется сквозным тестом.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { hashPassword } from '../services/auth.js';
import { createApp } from '../app.js';

function startServer() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (1,?,?,?,?)')
    .run('boss', hashPassword('password1'), 'Boss', 'admin');
  db.prepare('INSERT INTO users (id, username, password_hash, full_name, role) VALUES (2,?,?,?,?)')
    .run('doc', hashPassword('password1'), 'Доктор', 'doctor');
  const gov = db.prepare("INSERT INTO payers (name, kind, active) VALUES ('ФМС','government',1)").run().lastInsertRowid;
  const svc = db.prepare("INSERT INTO services (name, price) VALUES ('Консультация', 50000)").run().lastInsertRowid;
  const pid = db.prepare("INSERT INTO patients (full_name, payer_id) VALUES ('Пациент Госгарантия', ?)").run(gov).lastInsertRowid;
  const vid = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date) VALUES (?,2,strftime('%Y-%m-%dT%H:%M:%SZ','now'))").run(pid).lastInsertRowid;
  db.prepare('INSERT INTO visit_services (visit_id, service_id, doctor_id, quantity, unit_price, total) VALUES (?,?,2,1,50000,50000)')
    .run(vid, svc);
  return new Promise((resolve) => {
    const server = createApp(db).listen(0, '127.0.0.1', () => {
      resolve({ db, server, base: `http://127.0.0.1:${server.address().port}`, gov });
    });
  });
}

async function loginAdmin(base) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'boss', password: 'password1' }),
  });
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

test('доска врача видит плательщика пациента и строку, уже выпущенную в работу', async (t) => {
  const { db: sqlite, server, base, gov } = await startServer();
  t.after(() => { server.close(); sqlite.close(); });
  const cookie = await loginAdmin(base);

  // Ровно тот вложенный select, что строит consultation.js::loadServices.
  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      table: 'visit_services', op: 'select',
      columns: 'id, status, visit_id, visits(visit_date, patient_id, patients(full_name, last_name, first_name, mrn, phone, payer_id))',
      filters: [{ col: 'status', op: 'in', val: ['added', 'queued', 'in_progress', 'completed'] }],
    }),
  });
  const json = await res.json().catch(() => ({}));
  assert.equal(res.status, 200, 'запрос доски не должен падать: ' + JSON.stringify(json));
  const row = (json.data || [])[0];
  assert.ok(row, 'строка визита должна вернуться');
  assert.equal(row.visits.patients.payer_id, gov,
    'payer_id обязан приезжать вложенным embed\'ом — на нём держится подпись «ФМС» и разблокировка кнопки');
  assert.equal(row.status, 'queued',
    'строка гос-пациента выпущена в работу ещё триггером (миграция 090), а не кассой');
});

test('плательщик пациента виден и в самой таблице payers — доска берёт оттуда kind', async (t) => {
  const { db: sqlite, server, base } = await startServer();
  t.after(() => { server.close(); sqlite.close(); });
  const cookie = await loginAdmin(base);

  const res = await fetch(base + '/api/db', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ table: 'payers', op: 'select', columns: 'id, name, kind, active' }),
  });
  const json = await res.json().catch(() => ({}));
  assert.equal(res.status, 200);
  assert.deepEqual(json.data.map((p) => [p.name, p.kind, p.active]), [['ФМС', 'government', 1]]);
});
