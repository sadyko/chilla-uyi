// EASYMED_REVIEW crm-marketing-medreps-5 — вознаграждение рефералу — только за
// деньги, которые клиника получила.
//
// Ведомость внешнему врачу (medrep_doctor_statement → referralDetailReport)
// складывала в «К выплате» строки ЛЮБЫХ неотменённых счетов, в том числе ещё не
// оплаченных, а под таблицей печатала «Выручка — сумма оплаченных услуг после
// скидки». Сводка «Рефералы» считала так же, то есть клиника платила за деньги,
// которых не получала. Гонорар врача давно считается по DOCTOR_PAY_BASIS_V1:
// оплаченный счёт или счёт плательщику по договору (он в кассе не закрывается),
// не отменённый и не возвращённый. Реферал теперь — по тому же правилу, и сводка,
// расшифровка, ведомость и колонка «Выплата реферала» в «Общей выручке» сходятся.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { runReport } from './reports.js';
import { medrepDoctorStatement } from './medreps.js';

const ADMIN = { id: 1, role: 'admin' };
const RANGE = { from: '2000-01-01', to: '2100-01-01' };
const SOURCE = 'Др. Выдуманов';

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id, username, password_hash, role, full_name) VALUES (1,'adm','x','admin','Админ')").run();
  const src = db.prepare("INSERT INTO referral_sources (name, category, active) VALUES (?, 'Внешний врач', 1)").run(SOURCE).lastInsertRowid;
  db.prepare('INSERT INTO referral_rewards (name, percent, active) VALUES (?, 10, 1)').run(SOURCE);
  db.prepare("INSERT INTO services (id, name, price, tax_rate) VALUES (1, 'УЗИ', 100000, 0)").run();
  const payer = db.prepare("INSERT INTO payers (name, kind) VALUES ('ООО Тест-Завод', 'corporate')").run().lastInsertRowid;

  let n = 0;
  const bill = (name, { status, amount = 100000, payerId = null }) => {
    const pid = db.prepare('INSERT INTO patients (full_name, mrn) VALUES (?, ?)').run(name, 'P-' + (++n)).lastInsertRowid;
    const vid = db.prepare("INSERT INTO visits (patient_id, visit_date, referral_source_id) VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?)")
      .run(pid, src).lastInsertRowid;
    const paid = status === 'paid' ? amount : (status === 'partial' ? amount / 2 : 0);
    const inv = db.prepare(`INSERT INTO invoices (invoice_number, visit_id, patient_id, payer_id, subtotal, discount_amount, total_amount, paid_amount, status, created_by, created_at, paid_at)
                            VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?)`)
      .run('INV-' + n, vid, pid, payerId, amount, amount, paid, status,
           status === 'paid' ? new Date().toISOString().slice(0, 19) + 'Z' : null).lastInsertRowid;
    db.prepare("INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total) VALUES (?, 1, 'УЗИ', 1, ?, ?)")
      .run(inv, amount, amount);
  };
  bill('Пациент Оплатил', { status: 'paid' });
  bill('Пациент Должен', { status: 'unpaid' });
  bill('Пациент Половина', { status: 'partial' });
  bill('Пациент По Договору', { status: 'unpaid', amount: 50000, payerId: payer });
  return { db, src };
}

test('crm-marketing-medreps-5: «Рефералы» — только оплаченное и счета по договору', () => {
  const { db } = seed();
  const r = runReport(db, { kind: 'referrals', ...RANGE }, ADMIN);
  const row = r.rows.find((x) => x[0] === SOURCE);
  const col = (name) => row[r.columns.indexOf(name)];
  assert.equal(col('Услуг'), 2, 'оплаченный счёт и счёт плательщику; неоплаченный и частичный — нет');
  assert.equal(col('Сумма услуг'), 150000);
  assert.equal(col('Вознаграждение'), 15000);
});

test('crm-marketing-medreps-5: ведомость врачу — «К выплате» без неоплаченных счетов', () => {
  const { db, src } = seed();
  const s = medrepDoctorStatement(db, { id: src, ...RANGE }, ADMIN);
  assert.equal(s.reward, 15000, '10% от оплаченных 100 000 и 50 000 по договору');
  assert.equal(s.revenue, 150000, '«Выручка» на листе — то, что клиника получила');
  assert.equal(s.lines.length, 2);
  assert.deepEqual(s.lines.map((l) => l.patient).sort(), ['Пациент По Договору', 'Пациент Оплатил'].sort());
  assert.equal(s.patients, 2);
});

test('crm-marketing-medreps-5: расшифровка и «Общая выручка» сходятся со сводкой', () => {
  const { db } = seed();
  const sum = runReport(db, { kind: 'referrals', ...RANGE }, ADMIN);
  const reward = sum.rows.find((x) => x[0] === SOURCE)[6];

  const det = runReport(db, { kind: 'referral_detail', source: SOURCE, ...RANGE }, ADMIN);
  assert.equal(det.total, reward);
  assert.equal(det.services_count, 2);

  // В «Общей выручке» остаются все неотменённые строки (это отчёт о выручке), но
  // выплата реферала у ещё не оплаченной строки — ноль, как в сводке.
  const tr = runReport(db, { kind: 'total_revenue', ...RANGE }, ADMIN);
  assert.equal(tr.rows.length, 4, 'выручка показывает все четыре счёта');
  const pay = tr.columns.indexOf('Выплата реферала');
  const who = tr.columns.indexOf('Пациент');
  const byPatient = Object.fromEntries(tr.rows.map((x) => [x[who], x[pay]]));
  assert.equal(byPatient['Пациент Должен'], 0, 'не оплачено — к выплате ничего');
  assert.equal(byPatient['Пациент Половина'], 0, 'оплачено частично — к выплате ничего');
  assert.equal(byPatient['Пациент Оплатил'], 10000);
  assert.equal(tr.rows.reduce((a, x) => a + Number(x[pay] || 0), 0), reward, 'колонка сходится со сводкой');
});
