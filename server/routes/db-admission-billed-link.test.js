// ADMISSION_BILLED_LINK_V1 — admission_services.invoice_item_id is the "already billed"
// link of a stay line. Only the billing RPCs write it (create_invoice_for_admission sets it,
// «Из счёта» clears it), in SQL. Through /api/db it used to be open to admin, registrar,
// doctor, nurse and cashier:
//   • clearing it on a billed line let the same line be billed again — the patient got
//     a second invoice for one service;
//   • pointing an unbilled line at an existing item made billing skip it — the service
//     was never billed.
// The test goes the same way the browser does: session → /api/db; billing is the real RPC.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { dbRoutes } from './db.js';
import { admitPatient } from '../services/rpc/inpatient.js';
import { createInvoiceForAdmission } from '../services/rpc/billing.js';

const ROLES = { boss: 'admin', reg: 'registrar', doc: 'doctor', nurse: 'nurse', cash: 'cashier' };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  const ids = {};
  const cookies = {};
  for (const [username, role] of Object.entries(ROLES)) {
    ids[username] = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, ?)")
      .run(username, 'Тест ' + username, role).lastInsertRowid;
    const sid = 'sid-' + username;
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, '2099-01-01T00:00:00Z')").run(sid, ids[username]);
    cookies[username] = 'emsid=' + sid;
  }
  db.prepare("INSERT INTO patients (id, full_name) VALUES (1, 'Тестов Пациент')").run();
  db.prepare("INSERT INTO wards (id, name, active) VALUES (1, '201', 1)").run();
  db.prepare("INSERT INTO beds (id, ward_id, code, status, active) VALUES (1, 1, 'K1', 'free', 1)").run();
  db.prepare("INSERT INTO services (id, name, price) VALUES (1, 'Перевязка', 180000)").run();
  const { admission } = admitPatient(db, { patient_id: 1, bed_id: 1 }, { id: ids.reg, role: 'registrar' });
  return { db, ids, cookies, adm: admission };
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

async function addLine(base, cookie, admissionId) {
  const r = await q(base, cookie, { table: 'admission_services', op: 'insert', returning: true,
    values: { admission_id: admissionId, service_id: 1, quantity: 1, unit_price: 180000, total: 180000, status: 'added', billable: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const row = Array.isArray(r.json.data) ? r.json.data[0] : r.json.data;
  return row.id;
}

const linkOf = (db, id) => db.prepare('SELECT invoice_item_id FROM admission_services WHERE id = ?').get(id).invoice_item_id;
const invoiceCount = (db, admissionId) => db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE admission_id = ?').get(admissionId).n;

test('a billed stay line cannot be unlinked through /api/db, so it is never billed twice', async (t) => {
  const { db, ids, cookies, adm } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  const line = await addLine(base, cookies.nurse, adm.id);
  const { invoice } = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [line] }, { id: ids.cash, role: 'cashier' });
  assert.equal(invoice.total_amount, 180000);
  const item = linkOf(db, line);
  assert.ok(item, 'billing sets invoice_item_id');

  for (const who of Object.keys(ROLES)) {
    // Only the link — nothing left to write: refused.
    const r = await q(base, cookies[who], { table: 'admission_services', op: 'update',
      values: { invoice_item_id: null }, filters: [{ col: 'id', op: 'eq', val: line }] });
    assert.equal(r.status, 400, who + ' may not clear invoice_item_id: ' + JSON.stringify(r.json));
    assert.equal(linkOf(db, line), item, who + ': the link stays');
    // Together with an allowed column: the allowed column is written, the link is not.
    const r2 = await q(base, cookies[who], { table: 'admission_services', op: 'update',
      values: { notes: 'правка ' + who, invoice_item_id: null }, filters: [{ col: 'id', op: 'eq', val: line }] });
    assert.equal(r2.status, 200, who + ': ' + JSON.stringify(r2.json));
    assert.equal(linkOf(db, line), item, who + ': the link stays when sent with notes');
  }

  // Billing the same line again is still refused: one invoice for one service.
  assert.throws(
    () => createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [line] }, { id: ids.cash, role: 'cashier' }),
    /already invoiced/,
  );
  assert.equal(invoiceCount(db, adm.id), 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invoice_items').get().n, 1);
});

test('an unbilled stay line cannot be pointed at an existing item, so billing does not skip it', async (t) => {
  const { db, ids, cookies, adm } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  const first = await addLine(base, cookies.nurse, adm.id);
  createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [first] }, { id: ids.cash, role: 'cashier' });
  const oldItem = linkOf(db, first);

  const second = await addLine(base, cookies.nurse, adm.id);
  for (const who of Object.keys(ROLES)) {
    const r = await q(base, cookies[who], { table: 'admission_services', op: 'update',
      values: { invoice_item_id: oldItem }, filters: [{ col: 'id', op: 'eq', val: second }] });
    assert.equal(r.status, 400, who + ' may not set invoice_item_id: ' + JSON.stringify(r.json));
    assert.equal(linkOf(db, second), null, who + ': the line stays unbilled');
  }

  // The second line is billed normally.
  const { invoice } = createInvoiceForAdmission(db, { admission_id: adm.id, admission_service_ids: [second] }, { id: ids.cash, role: 'cashier' });
  assert.equal(invoice.total_amount, 180000);
  assert.ok(linkOf(db, second), 'billing sets invoice_item_id on the second line');
  assert.notEqual(linkOf(db, second), oldItem);
});
