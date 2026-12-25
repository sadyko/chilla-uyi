// DEPOSIT_RPC_ONLY_V1 — patient_deposits is the patient's wallet ledger. Its rows are money:
// a 'received' row is spendable balance, a 'spent' row is balance already used. Only the
// deposit and payment RPCs write it, in SQL, with their rules: create_deposit makes a
// pending row only; accept_deposit (cashier) turns it into 'received' together with the
// DEP invoice and the payment in the open shift; «Кошелёк» (record_payment 'wallet') writes
// the 'spent' row in the same transaction as the payment.
//
// Through /api/db the table used to be open to admin, registrar and cashier (insert) and
// to admin and cashier (update, delete):
//   • a registrar inserted a 'received' 5 000 000 row: the wallet held money that no
//     invoice, payment or shift had ever seen;
//   • a cashier deleted the 'spent' row after a wallet payment: the balance came back;
//   • a cashier flipped pending → received: money in the wallet, none in the shift.
// The test goes the same way the browser does: session → /api/db; the money paths are the
// real RPC handlers.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { dbRoutes } from './db.js';
import { createDeposit, acceptDeposit, depositBalance } from '../services/rpc/deposits.js';
import { recordPayment } from '../services/rpc/billing.js';

const ROLES = { boss: 'admin', reg: 'registrar', cash: 'cashier', nurse: 'nurse' };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  const users = {};
  const cookies = {};
  for (const [username, role] of Object.entries(ROLES)) {
    const id = db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES (?, 'x', ?, ?)")
      .run(username, 'Тест ' + username, role).lastInsertRowid;
    users[username] = { id, role, extra_roles: [], full_name: 'Тест ' + username };
    const sid = 'sid-' + username;
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, '2099-01-01T00:00:00Z')").run(sid, id);
    cookies[username] = 'emsid=' + sid;
  }
  db.prepare("INSERT INTO patients (id, full_name, mrn) VALUES (10, 'Тестов Пациент', 'MRN-10')").run();
  return { db, users, cookies };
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

const balance = (db, users) => depositBalance(db, { patient_id: 10 }, users.cash).balance;
const count = (db, table, where = '1') => db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`).get().n;

// A 500 000 deposit made the real way: registrar → pending, cashier accepts it in cash.
function realDeposit(db, users, amount = 500000) {
  const { deposit } = createDeposit(db, { patient_id: 10, amount }, users.reg);
  return acceptDeposit(db, { deposit_id: deposit.id, method: 'cash' }, users.cash).deposit;
}

test('no role inserts a deposit row through /api/db: the wallet grows only by the deposit RPCs', async (t) => {
  const { db, users, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  for (const who of Object.keys(ROLES)) {
    for (const status of ['received', 'pending']) {
      const r = await q(base, cookies[who], { table: 'patient_deposits', op: 'insert', returning: true,
        values: { patient_id: 10, amount: 5000000, method: 'cash', status, notes: 'через /api/db' } });
      assert.equal(r.status, 403, `${who} may not insert a '${status}' deposit row: ${JSON.stringify(r.json)}`);
    }
  }
  assert.equal(count(db, 'patient_deposits'), 0, 'no row was written');
  assert.equal(balance(db, users), 0, 'the wallet is still empty');

  // The real path still works and leaves its documents.
  realDeposit(db, users);
  assert.equal(balance(db, users), 500000);
  assert.equal(count(db, 'invoices', "invoice_number LIKE 'DEP-%'"), 1, 'DEP invoice');
  assert.equal(count(db, 'payments', 'amount = 500000'), 1, 'payment in the shift');
});

test('no role flips a pending deposit to received through /api/db: acceptance is the cashier RPC', async (t) => {
  const { db, users, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  const { deposit } = createDeposit(db, { patient_id: 10, amount: 300000 }, users.reg);
  for (const who of Object.keys(ROLES)) {
    const r = await q(base, cookies[who], { table: 'patient_deposits', op: 'update',
      values: { status: 'received', received_by: users[who].id, received_at: '2026-12-24T10:00:00Z' },
      filters: [{ col: 'id', op: 'eq', val: deposit.id }] });
    assert.equal(r.status, 403, `${who} may not update a deposit row: ${JSON.stringify(r.json)}`);
  }
  const row = db.prepare('SELECT status, received_by, invoice_id FROM patient_deposits WHERE id = ?').get(deposit.id);
  assert.deepEqual(row, { status: 'pending', received_by: null, invoice_id: null }, 'still waiting for the cashier');
  assert.equal(balance(db, users), 0, 'a pending deposit is not spendable');

  // Accepting through the RPC books the invoice and the payment.
  const accepted = acceptDeposit(db, { deposit_id: deposit.id, method: 'card' }, users.cash).deposit;
  assert.equal(accepted.status, 'received');
  assert.ok(accepted.invoice_id, 'DEP invoice linked');
  assert.equal(balance(db, users), 300000);
});

test('no role deletes a spent row through /api/db: a wallet payment cannot be undone into fresh balance', async (t) => {
  const { db, users, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  realDeposit(db, users, 500000);
  const invId = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status)
                            VALUES ('INV-26-90001', 10, 200000, 200000, 0, 'unpaid')`).run().lastInsertRowid;
  const paid = recordPayment(db, { invoice_id: invId, amount: 200000, method: 'wallet' }, users.cash).invoice;
  assert.equal(paid.status, 'paid');
  assert.equal(balance(db, users), 300000, 'the wallet paid 200 000');
  const spent = db.prepare("SELECT id FROM patient_deposits WHERE status = 'spent'").get();
  assert.ok(spent, 'the wallet payment wrote its spent row');

  for (const who of Object.keys(ROLES)) {
    const r = await q(base, cookies[who], { table: 'patient_deposits', op: 'delete',
      filters: [{ col: 'id', op: 'eq', val: spent.id }] });
    assert.equal(r.status, 403, `${who} may not delete a deposit row: ${JSON.stringify(r.json)}`);
    const all = await q(base, cookies[who], { table: 'patient_deposits', op: 'delete',
      filters: [{ col: 'patient_id', op: 'eq', val: 10 }] });
    assert.equal(all.status, 403, `${who} may not delete the patient's ledger: ${JSON.stringify(all.json)}`);
  }
  assert.equal(count(db, 'patient_deposits'), 2, 'received + spent rows stay');
  assert.equal(balance(db, users), 300000, 'the balance did not come back');
});

test('reading the ledger still works for the screens that show the balance', async (t) => {
  const { db, users, cookies } = seed();
  const { server, base } = await start(db);
  t.after(() => { server.close(); db.close(); });

  realDeposit(db, users, 400000);
  for (const who of ['boss', 'reg', 'cash']) {
    const r = await q(base, cookies[who], { table: 'patient_deposits', op: 'select',
      columns: 'amount, refund_amount, status', filters: [{ col: 'patient_id', op: 'eq', val: 10 }] });
    assert.equal(r.status, 200, who + ': ' + JSON.stringify(r.json));
    assert.deepEqual(r.json.data, [{ amount: 400000, refund_amount: null, status: 'received' }]);
  }
});
