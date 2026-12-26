// PAYROLL_V1 — «Финансы → Зарплата»: месяц за месяцем, строка на сотрудника.
//
// Что закрепляется:
//   • «Заполнить» берёт оклад, гонорар за услуги и KPI продаж по тем же правилам,
//     что кабинет врача и отчёты (doctorSalaryDetail, salesKpiReport) — одна
//     цифра везде, а не три похожих;
//   • премия, удержание и примечание финансиста переживают повторное заполнение;
//   • доллары: оклад в $ и сумовые части переводятся по курсу месяца; нет курса —
//     «нет курса», а не выдуманное число, и месяц не подтвердить;
//   • подтверждённый месяц хранит свои суммы и курс: правка курса задним числом
//     ничего не меняет;
//   • выплата — операция fin_entries (payout) со своим курсом; из Кассы, с Карты
//     или из Банка, доллары — только из Кассы;
//   • «Выдать зарплату» (payroll_payouts_create) — несколько выплат одним разом
//     по тем же правилам: всё или ничего, отказ называет сотрудника;
//   • «Условия» меняют ровно пять полей сотрудника и ничего больше.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { today } from '../domain/day.js';
import { doctorSalaryDetail } from './reports.js';
import { salesKpiReport } from './sales-kpi.js';
import { fxRateSet } from './fx-rates.js';
import { voidEntries, insertEntry } from '../finance/ledger.js';
import {
  payrollMonthGet, payrollFill, payrollLineSave, payrollConfirm, payrollReopen,
  payrollPayoutCreate, payrollPayoutsCreate, payrollTermsSet,
} from './payroll.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [] };
const FIN = { id: 2, role: 'finance', extra_roles: [] };
const CASHIER = { id: 3, role: 'cashier', extra_roles: [] };
const CASHIER_FIN = { id: 4, role: 'cashier', extra_roles: ['finance'] };

const addMonth = (m, k) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + k, 1));
  return d.toISOString().slice(0, 7);
};
const lastDay = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
};

// Сотрудники: у каждого свой тип оплаты (имена — заведомо выдуманные).
const EMP = {
  fixed: 10, pct: 11, fpk: 12, fpkNoKpi: 13, usd: 14, gone: 15, idle: 16, unset: 17, mgr: 18, fixedDoc: 19,
};

function seed({ rate = 12000 } = {}) {
  const db = openDb(':memory:'); migrate(db);
  const T = today(db);
  const CM = T.slice(0, 7);
  const PM = addMonth(CM, -1);
  const u = db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, is_active, salary_type,
                          salary_fixed, salary_currency, salary_percent, kpi_links, is_doctor)
                        VALUES (?, ?, 'x', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  u.run(1, 'boss', 'Админ Тестов', 'admin', 1, '', 0, 'UZS', 0, null, 0);
  u.run(2, 'fin', 'Финансист Тестов', 'finance', 1, '', 0, 'UZS', 0, null, 0);
  u.run(3, 'cash', 'Кассир Тестов', 'cashier', 1, '', 0, 'UZS', 0, null, 0);
  u.run(4, 'cash2', 'Кассир Второй', 'cashier', 1, '', 0, 'UZS', 0, null, 0);
  u.run(EMP.fixed, 'e10', 'Окладов Тест', 'nurse', 1, 'fixed', 3000000, 'UZS', 0, null, 0);
  u.run(EMP.pct, 'e11', 'Процентов Тест', 'doctor', 1, 'percentage', 0, 'UZS', 0, null, 1);
  u.run(EMP.fpk, 'e12', 'Плюсов Тест', 'doctor', 1, 'fix_plus_kpi', 1000000, 'UZS', 0, '["services"]', 1);
  u.run(EMP.fpkNoKpi, 'e13', 'Безкпи Тест', 'doctor', 1, 'fix_plus_kpi', 1000000, 'UZS', 0, '["referrals"]', 1);
  u.run(EMP.usd, 'e14', 'Долларов Тест', 'doctor', 1, 'fix_plus_kpi', 500, 'USD', 0, '["consultations"]', 1);
  u.run(EMP.gone, 'e15', 'Ушедший Тест', 'doctor', 0, 'percentage', 0, 'UZS', 0, null, 1);
  u.run(EMP.idle, 'e16', 'Неактивный Тест', 'nurse', 0, 'fixed', 2000000, 'UZS', 0, null, 0);
  u.run(EMP.unset, 'e17', 'Безтипа Тест', 'doctor', 1, '', 0, 'UZS', 0, null, 1);
  u.run(EMP.mgr, 'e18', 'Менеджер Тест', 'registrar', 1, 'percentage', 5, 'UZS', 5, null, 0);
  u.run(EMP.fixedDoc, 'e19', 'Фиксов Тест', 'doctor', 1, 'fixed', 2500000, 'UZS', 0, null, 1);
  db.prepare("INSERT INTO patients (id, full_name, mrn, created_by) VALUES (1, 'Тестов Пациент', 'P-1', ?)").run(EMP.mgr);
  if (rate) db.prepare("INSERT INTO fx_rates (day, currency, buy, sell, source) VALUES (?, 'USD', ?, NULL, 'ofb')").run(lastDay(PM), rate);
  db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(PM + '-01');
  return { db, T, CM, PM };
}

// Оплаченная услуга врача в месяце m (счёт → строка → услуга визита), процент — в doctor_rates.
let seq = 0;
function fee(db, m, doctorId, price, pct) {
  const n = ++seq;
  const at = `${m}-10T09:00:00Z`;
  const sid = db.prepare('INSERT INTO services (name, price) VALUES (?, ?) RETURNING id').get('Услуга ' + n, price).id;
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, discount_amount, total_amount, paid_amount,
                            status, created_at, paid_at) VALUES (?, 1, ?, 0, ?, ?, 'paid', ?, ?) RETURNING id`)
    .get('INV-P' + n, price, price, price, at, at).id;
  const item = db.prepare(`INSERT INTO invoice_items (invoice_id, service_id, description, quantity, unit_price, total)
                             VALUES (?, ?, 'x', 1, ?, ?) RETURNING id`).get(inv, sid, price, price).id;
  const visit = db.prepare("INSERT INTO visits (patient_id, doctor_id, visit_date, status) VALUES (1, ?, ?, 'arrived') RETURNING id")
    .get(doctorId, m + '-10').id;
  db.prepare("INSERT INTO visit_services (visit_id, service_id, doctor_id, invoice_item_id, status) VALUES (?, ?, ?, ?, 'done')")
    .run(visit, sid, doctorId, item);
  db.prepare('INSERT INTO doctor_rates (doctor_id, service_id, percent, active) VALUES (?, ?, ?, 1)').run(doctorId, sid, pct);
  return inv;
}
// Деньги, которые касса получила по пациенту менеджера (база KPI продаж).
function patientMoney(db, m, amount, patientId = 1) {
  const at = `${m}-12T10:00:00Z`;
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, patient_id, subtotal, total_amount, paid_amount, status, created_at, paid_at)
                            VALUES (?, ?, ?, ?, ?, 'paid', ?, ?) RETURNING id`).get('INV-K' + (++seq), patientId, amount, amount, amount, at, at).id;
  db.prepare("INSERT INTO payments (invoice_id, amount, method, paid_at) VALUES (?, ?, 'cash', ?)").run(inv, amount, at);
}
// Типичный месяц: гонорары врачей и деньги пациентов менеджера.
function typicalMonth(db, m) {
  fee(db, m, EMP.pct, 200000, 50);        // 100 000
  fee(db, m, EMP.fpk, 300000, 20);        //  60 000
  fee(db, m, EMP.fpkNoKpi, 100000, 50);   //  50 000 — не идёт: KPI «за услуги» не отмечен
  fee(db, m, EMP.usd, 120000, 50);        //  60 000 сум → $5 по 12 000
  fee(db, m, EMP.gone, 80000, 50);        //  40 000 — врач уже отключён
  fee(db, m, EMP.unset, 40000, 50);       //  20 000 — тип не задан: гонорар всегда
  fee(db, m, EMP.fixedDoc, 500000, 50);   // 250 000 — оклад: гонорар не идёт никогда
  patientMoney(db, m, 1000000);           // KPI менеджера 5% = 50 000
}

const status = (fn) => { try { fn(); } catch (e) { return [e.status, e.message]; } return null; };
const PAYOUT_PLACES = 'Зарплату выплачивают из Кассы, с Карты или из Банка.';
const lineOf = (view, id) => view.lines.find((l) => l.employee_id === id);
const range = (m) => ({ from: m + '-01', to: lastDay(m) });

test('доступ: только администратор и финансист (и доп. ролью); остальным 403', () => {
  const { db, PM } = seed();
  const calls = [
    (u) => payrollMonthGet(db, { month: PM }, u),
    (u) => payrollFill(db, { month: PM }, u),
    (u) => payrollLineSave(db, { month: PM, employee_id: EMP.fixed, bonus: 1 }, u),
    (u) => payrollConfirm(db, { month: PM }, u),
    (u) => payrollReopen(db, { month: PM }, u),
    (u) => payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'advance', account: 'cash', currency: 'UZS', amount: 1, day: PM + '-15' }, u),
    (u) => payrollTermsSet(db, { employee_id: EMP.fixed, salary_fixed: 1 }, u),
  ];
  for (const call of calls) {
    assert.deepEqual(status(() => call(CASHIER)), [403, 'Раздел «Финансы» вам не выдан.']);
    assert.equal(status(() => call(null))[0], 401);
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_months').get().n, 0, 'отказ ничего не записал');
  assert.ok(payrollMonthGet(db, { month: PM }, CASHIER_FIN).month);
  assert.ok(payrollFill(db, { month: PM }, FIN).lines.length);
  assert.ok(payrollMonthGet(db, { month: PM }, ADMIN).lines.length);
  db.close();
});

test('месяц: ГГГГ-ММ, не позже текущего; без месяца — текущий; ‹ › для листания', () => {
  const { db, CM, PM } = seed();
  for (const bad of ['2026-13', '2026-1', '26-12', '', 202612, null]) {
    if (bad === null || bad === '') continue;
    assert.deepEqual(status(() => payrollMonthGet(db, { month: bad }, FIN)), [400, 'Месяц — в виде ГГГГ-ММ.'], String(bad));
  }
  assert.deepEqual(status(() => payrollMonthGet(db, { month: addMonth(CM, 1) }, FIN)), [400, 'Этот месяц ещё не наступил.']);
  assert.deepEqual(status(() => payrollFill(db, { month: addMonth(CM, 1) }, FIN)), [400, 'Этот месяц ещё не наступил.']);
  const cur = payrollMonthGet(db, {}, FIN);
  assert.equal(cur.month, CM);
  assert.equal(cur.current_month, CM);
  assert.equal(cur.next_month, null, 'дальше текущего месяца не листает');
  assert.equal(cur.prev_month, PM);
  assert.equal(cur.status, null, 'не заполнялся');
  const prev = payrollMonthGet(db, { month: PM }, FIN);
  assert.equal(prev.next_month, CM);
  assert.equal(prev.prev_month, addMonth(PM, -1));
  db.close();
});

test('«Заполнить»: оклад, услуги и KPI продаж — по правилу кабинета врача для каждого типа', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  const v = payrollFill(db, { month: PM }, FIN);
  assert.equal(v.status, 'draft');
  const fees = (id) => doctorSalaryDetail(db, { doctor_id: id, ...range(PM) }, ADMIN).total;

  // fixed — только оклад, гонорар не идёт никогда (даже когда он есть)
  assert.deepEqual(pick(lineOf(v, EMP.fixed)), { currency: 'UZS', fixed_amount: 3000000, service_fees_uzs: 0, sales_kpi_uzs: 0, owed: 3000000 });
  assert.equal(fees(EMP.fixedDoc), 250000);
  assert.deepEqual(pick(lineOf(v, EMP.fixedDoc)), { currency: 'UZS', fixed_amount: 2500000, service_fees_uzs: 0, sales_kpi_uzs: 0, owed: 2500000 });
  // percentage — услуги, ровно doctorSalaryDetail().total
  assert.equal(fees(EMP.pct), 100000);
  assert.deepEqual(pick(lineOf(v, EMP.pct)), { currency: 'UZS', fixed_amount: 0, service_fees_uzs: fees(EMP.pct), sales_kpi_uzs: 0, owed: 100000 });
  // fix_plus_kpi с KPI «за услуги» — оклад + услуги
  assert.deepEqual(pick(lineOf(v, EMP.fpk)), { currency: 'UZS', fixed_amount: 1000000, service_fees_uzs: fees(EMP.fpk), sales_kpi_uzs: 0, owed: 1060000 });
  // fix_plus_kpi только с «Направлениями» — услуги не идут
  assert.equal(fees(EMP.fpkNoKpi), 50000);
  assert.deepEqual(pick(lineOf(v, EMP.fpkNoKpi)), { currency: 'UZS', fixed_amount: 1000000, service_fees_uzs: 0, sales_kpi_uzs: 0, owed: 1000000 });
  // тип не задан — гонорар всегда (как в кабинете)
  assert.deepEqual(pick(lineOf(v, EMP.unset)), { currency: 'UZS', fixed_amount: 0, service_fees_uzs: 20000, sales_kpi_uzs: 0, owed: 20000 });
  db.close();
});

const pick = (l) => ({ currency: l.currency, fixed_amount: l.fixed_amount, service_fees_uzs: l.service_fees_uzs, sales_kpi_uzs: l.sales_kpi_uzs, owed: l.owed });

test('KPI продаж — kpi_amount из salesKpiReport за месяц', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  const kpi = salesKpiReport(db, range(PM), ADMIN);
  const row = kpi.rows.find((r) => r[0] === 'Менеджер Тест');
  const amount = row[kpi.columns.indexOf('KPI к выплате')];
  assert.equal(amount, 50000);
  const v = payrollFill(db, { month: PM }, FIN);
  assert.deepEqual(pick(lineOf(v, EMP.mgr)), { currency: 'UZS', fixed_amount: 0, service_fees_uzs: 0, sales_kpi_uzs: amount, owed: 50000 });
  db.close();
});

// KPI продаж — по id сотрудника (salesKpiReport.user_ids), не по ФИО: тёзки
// получают каждый свой KPI, и подпись колонки отчёта роли не играет.
test('KPI продаж: два сотрудника с одним именем — каждый получает свой KPI', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, salary_type, salary_percent) VALUES (30, 'twin', 'x', 'Менеджер Тест', 'callcenter', 'percentage', 3)").run();
  db.prepare("INSERT INTO patients (id, full_name, mrn, created_by) VALUES (2, 'Тестов Второй', 'P-2', 30)").run();
  patientMoney(db, PM, 2000000, 2);   // 3% = 60 000
  const v = payrollFill(db, { month: PM }, FIN);
  assert.equal(v.warnings, undefined, 'предупреждать больше не о чем');
  assert.equal(lineOf(v, EMP.mgr).sales_kpi_uzs, 50000);
  assert.equal(lineOf(v, 30).sales_kpi_uzs, 60000);
  const rep = salesKpiReport(db, range(PM), ADMIN);
  assert.equal(rep.user_ids.length, rep.rows.length, 'id по одному на строку, в том же порядке');
  assert.equal(rep.kpi_amounts.length, rep.rows.length);
  assert.deepEqual(rep.rows.map((r, i) => [rep.user_ids[i], rep.kpi_amounts[i]]).filter(([id]) => id === 30 || id === EMP.mgr).sort(),
    [[30, 60000], [EMP.mgr, 50000]].sort());
  db.close();
});

// Правило KPI продаж в зарплате: врачу (по признаку кабинета — is_doctor, роль
// «doctor» или специальность) KPI продаж не начисляется — кабинет его не
// показывает; остальным — по правилу самого отчёта (тип «Процент» или
// «Оклад + KPI» и процент больше нуля).
test('KPI продаж — только не врачам: у врача с процентом, заведшего пациента, KPI нет', () => {
  const { db, PM } = seed();
  const u = db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, is_active, salary_type, salary_fixed,
                          salary_percent, kpi_links, is_doctor, specialty) VALUES (?, ?, 'x', ?, ?, 1, ?, ?, ?, ?, ?, ?)`);
  u.run(40, 'd40', 'Врач Процентный', 'doctor', 'percentage', 0, 30, null, 1, '');
  u.run(41, 'd41', 'Врач Плюсов', 'nurse', 'fix_plus_kpi', 1000000, 10, '["referrals"]', 0, 'Терапевт');   // специальность — врач
  u.run(42, 'd42', 'Врач По Роли', 'doctor', 'fix_plus_kpi', 1000000, 10, '["revenue"]', 0, '');
  u.run(43, 'm43', 'Оператор Тест', 'callcenter', 'fix_plus_kpi', 1000000, 10, null, 0, '');
  const pat = db.prepare("INSERT INTO patients (id, full_name, mrn, created_by) VALUES (?, ?, ?, ?)");
  for (const id of [40, 41, 42, 43]) { pat.run(id, 'Тестов ' + id, 'P-' + id, id); patientMoney(db, PM, 1000000, id); }
  const rep = salesKpiReport(db, range(PM), ADMIN);
  const inReport = (id) => rep.kpi_amounts[rep.user_ids.indexOf(id)];
  assert.deepEqual([inReport(40), inReport(41), inReport(42), inReport(43)], [300000, 100000, 100000, 100000], 'отчёт сам по себе считает всем');
  const v = payrollFill(db, { month: PM }, FIN);
  assert.deepEqual([40, 41, 42, 43].map((id) => lineOf(v, id).sales_kpi_uzs), [0, 0, 0, 100000]);
  assert.equal(lineOf(v, 43).owed, 1100000);
  db.close();
});

test('кто попадает в месяц: активные с типом оплаты; отключённые — только с гонораром, KPI или выплатой', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  let v = payrollFill(db, { month: PM }, FIN);
  const ids = v.lines.map((l) => l.employee_id).sort((a, b) => a - b);
  assert.deepEqual(ids, [EMP.fixed, EMP.pct, EMP.fpk, EMP.fpkNoKpi, EMP.usd, EMP.gone, EMP.unset, EMP.mgr, EMP.fixedDoc].sort((a, b) => a - b));
  // отключён посреди месяца, а гонорар за месяц есть — в ведомости, с гонораром
  const gone = lineOf(v, EMP.gone);
  assert.equal(gone.active, false);
  assert.equal(gone.service_fees_uzs, 40000);
  assert.equal(lineOf(v, EMP.idle), undefined, 'отключён и ничего не заработал — нет строки');
  // «с гонораром» — Услуги ПОСЛЕ правила типа: отключённому на «Окладе» поздно
  // оплаченный счёт строку не даёт (его Услуги — 0)
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(EMP.fixedDoc);
  v = payrollFill(db, { month: PM }, FIN);
  assert.equal(lineOf(v, EMP.fixedDoc), undefined, 'отключён, на окладе, гонорар не идёт — нет строки');
  assert.equal(lineOf(v, EMP.gone).active, false, 'отключённый с Услугами — в ведомости, помечен');
  assert.equal(lineOf(v, 1), undefined, 'без типа оплаты и без гонорара — нет строки');
  // выплата отключённому без начислений — и он в месяце
  payrollPayoutCreate(db, { employee_id: EMP.idle, month: PM, type: 'salary', account: 'cash', currency: 'UZS', amount: 100000, day: PM + '-20' }, FIN);
  v = payrollFill(db, { month: PM }, FIN);
  assert.equal(lineOf(v, EMP.idle).fixed_amount, 2000000);
  assert.equal(lineOf(v, EMP.idle).paid, 100000);
  db.close();
});

test('премия, удержание и примечание переживают «Заполнить»; автоматические части пересчитываются', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  payrollFill(db, { month: PM }, FIN);
  let v = payrollLineSave(db, { month: PM, employee_id: EMP.pct, bonus: 15000, deduction: 5000, note: 'за дежурства' }, FIN);
  assert.equal(lineOf(v, EMP.pct).owed, 110000);
  v = payrollLineSave(db, { month: PM, employee_id: EMP.pct, note: 'за дежурства и ночь' }, FIN);
  assert.equal(lineOf(v, EMP.pct).bonus, 15000, 'не присланное поле не трогается');
  fee(db, PM, EMP.pct, 100000, 50);   // ещё 50 000 гонорара
  v = payrollFill(db, { month: PM }, FIN);
  const l = lineOf(v, EMP.pct);
  assert.deepEqual({ fees: l.service_fees_uzs, bonus: l.bonus, deduction: l.deduction, note: l.note, owed: l.owed },
    { fees: 150000, bonus: 15000, deduction: 5000, note: 'за дежурства и ночь', owed: 160000 });
  // строка с премией остаётся, даже когда сотрудник из месяца иначе выпал бы
  db.prepare("UPDATE users SET salary_type = '' WHERE id = ?").run(EMP.fixed);
  payrollLineSave(db, { month: PM, employee_id: EMP.fixed, bonus: 7000 }, FIN);
  v = payrollFill(db, { month: PM }, FIN);
  assert.deepEqual(pick(lineOf(v, EMP.fixed)), { currency: 'UZS', fixed_amount: 0, service_fees_uzs: 0, sales_kpi_uzs: 0, owed: 7000 });
  for (const bad of [{ bonus: -1 }, { deduction: 'x' }, { bonus: 1.005 }]) {
    assert.equal(status(() => payrollLineSave(db, { month: PM, employee_id: EMP.pct, ...bad }, FIN))[0], 400, JSON.stringify(bad));
  }
  assert.deepEqual(status(() => payrollLineSave(db, { month: PM, employee_id: EMP.idle, bonus: 1 }, FIN)),
    [400, 'Сначала нажмите «Заполнить».'], 'строки нет — сохранять некуда');
  db.close();
});

test('валюты вперемешку: оклад в $, сумовые части по курсу месяца; выплаты в другой валюте — по их курсу', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  payrollFill(db, { month: PM }, FIN);
  let v = payrollLineSave(db, { month: PM, employee_id: EMP.usd, bonus: 20, deduction: 5 }, FIN);
  assert.equal(v.rate, 12000);
  assert.equal(v.rate_day, lastDay(PM));
  const usd = lineOf(v, EMP.usd);
  // 500 $ + 60 000 сум / 12 000 + 20 − 5 = 520 $
  assert.deepEqual({ currency: usd.currency, owed: usd.owed, no_rate: usd.owed_no_rate }, { currency: 'USD', owed: 520, no_rate: false });

  // $ оклад: аванс 100 $ из Кассы и 1 200 000 сум с Карты по 12 000 → выплачено 200 $
  payrollPayoutCreate(db, { employee_id: EMP.usd, month: PM, type: 'advance', account: 'cash', currency: 'USD', amount: 100, rate: 12000, day: PM + '-15' }, FIN);
  payrollPayoutCreate(db, { employee_id: EMP.usd, month: PM, type: 'salary', account: 'card', currency: 'UZS', amount: 1200000, rate: 12000, day: PM + '-28' }, FIN);
  // сумовый оклад: 3 000 000, выплачено 1 000 000 сум + 50 $ по 12 500 = 1 625 000
  payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'advance', account: 'cash', currency: 'UZS', amount: 1000000, day: PM + '-15' }, FIN);
  payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'salary', account: 'cash', currency: 'USD', amount: 50, rate: 12500, day: PM + '-28' }, FIN);
  v = payrollMonthGet(db, { month: PM }, FIN);
  assert.deepEqual(vals(lineOf(v, EMP.usd)), { owed: 520, paid: 200, left: 320 });
  assert.deepEqual(vals(lineOf(v, EMP.fixed)), { owed: 3000000, paid: 1625000, left: 1375000 });
  assert.equal(v.totals.USD.owed, 520);
  assert.equal(v.totals.USD.paid, 200);
  assert.equal(v.totals.UZS.paid, 1625000);
  assert.equal(v.payouts.length, 4);
  assert.deepEqual(v.payouts.map((p) => p.type).sort(), ['advance', 'advance', 'salary', 'salary']);
  db.close();
});
const vals = (l) => ({ owed: l.owed, paid: l.paid, left: l.left });

test('«нет курса»: $ оклад с сумовыми частями без курса — нет числа, месяц не подтвердить', () => {
  const { db, PM } = seed({ rate: null });
  typicalMonth(db, PM);
  const v = payrollFill(db, { month: PM }, FIN);
  assert.equal(v.rate, null);
  const usd = lineOf(v, EMP.usd);
  assert.deepEqual({ owed: usd.owed, no_rate: usd.owed_no_rate, left: usd.left }, { owed: null, no_rate: true, left: null });
  assert.equal(v.no_rate, true);
  assert.equal(lineOf(v, EMP.fixed).owed, 3000000, 'сумовым курс не нужен');
  assert.deepEqual(status(() => payrollConfirm(db, { month: PM }, FIN)), [400, 'Нет курса доллара за месяц.']);
  assert.equal(db.prepare('SELECT status FROM payroll_months WHERE month = ?').get(PM).status, 'draft');
  // $ оклад без сумовых частей курса не требует
  db.prepare('DELETE FROM visit_services WHERE doctor_id = ?').run(EMP.usd);
  const v2 = payrollFill(db, { month: PM }, FIN);
  assert.deepEqual({ owed: lineOf(v2, EMP.usd).owed, no_rate: lineOf(v2, EMP.usd).owed_no_rate }, { owed: 500, no_rate: false });
  assert.equal(payrollConfirm(db, { month: PM }, FIN).status, 'confirmed');
  db.close();
});

// §7: подтвердить нельзя, пока в любой строке «нет курса» — и в «Выплачено» тоже:
// выплата в сумах без курса, а оклад потом стал долларовым.
test('«нет курса» в «Выплачено» — месяц не подтвердить; выплату отменили — подтверждается', () => {
  const { db, PM } = seed({ rate: null });
  typicalMonth(db, PM);
  db.prepare('DELETE FROM visit_services WHERE doctor_id = ?').run(EMP.usd);   // «Начислено» везде без курса
  payrollFill(db, { month: PM }, FIN);
  const { id } = payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'advance', account: 'cash', currency: 'UZS',
    amount: 1000000, day: PM + '-15' }, FIN);   // оклад в сумах: курс не нужен, его и нет
  payrollTermsSet(db, { employee_id: EMP.fixed, salary_currency: 'USD', salary_fixed: 300 }, FIN);
  const v = payrollFill(db, { month: PM }, FIN);
  const line = lineOf(v, EMP.fixed);
  assert.deepEqual({ currency: line.currency, owed: line.owed, paid: line.paid, paid_no_rate: line.paid_no_rate },
    { currency: 'USD', owed: 300, paid: null, paid_no_rate: true });
  assert.ok(v.lines.every((l) => !l.owed_no_rate), '«Начислено» посчитано у всех');
  assert.deepEqual(status(() => payrollConfirm(db, { month: PM }, FIN)),
    [400, 'Есть строки с «нет курса» — проверьте выплаты и курс месяца.']);
  assert.equal(db.prepare('SELECT status FROM payroll_months WHERE month = ?').get(PM).status, 'draft');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_lines WHERE month = ? AND owed IS NOT NULL').get(PM).n, 0, 'owed не записан');
  voidEntries(db, { id }, FIN, 'не та валюта');
  assert.equal(payrollConfirm(db, { month: PM }, FIN).status, 'confirmed');
  db.close();
});

test('«Подтвердить месяц» хранит суммы и курс; правка курса после — ничего не меняет', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  payrollFill(db, { month: PM }, FIN);
  const v = payrollConfirm(db, { month: PM }, FIN);
  assert.equal(v.status, 'confirmed');
  assert.equal(v.rate, 12000);
  assert.equal(v.rate_stored, true);
  assert.equal(v.confirmed_by_name, 'Финансист Тестов');
  const m = db.prepare('SELECT status, rate, confirmed_by, confirmed_at FROM payroll_months WHERE month = ?').get(PM);
  assert.deepEqual({ status: m.status, rate: m.rate, by: m.confirmed_by }, { status: 'confirmed', rate: 12000, by: 2 });
  assert.ok(m.confirmed_at);
  assert.equal(db.prepare('SELECT owed FROM payroll_lines WHERE month = ? AND employee_id = ?').get(PM, EMP.usd).owed, 505);

  fxRateSet(db, { day: lastDay(PM), buy: 15000 }, FIN);
  fee(db, PM, EMP.pct, 1000000, 50);   // и новый гонорар задним числом
  const after = payrollMonthGet(db, { month: PM }, FIN);
  assert.equal(after.rate, 12000);
  assert.equal(lineOf(after, EMP.usd).owed, 505);
  assert.equal(lineOf(after, EMP.pct).owed, 100000);

  assert.deepEqual(status(() => payrollFill(db, { month: PM }, FIN)), [400, 'Месяц подтверждён — откройте его снова.']);
  assert.deepEqual(status(() => payrollLineSave(db, { month: PM, employee_id: EMP.pct, bonus: 1 }, FIN)), [400, 'Месяц подтверждён — откройте его снова.']);
  assert.deepEqual(status(() => payrollConfirm(db, { month: PM }, FIN)), [400, 'Месяц уже подтверждён.']);
  // выплаты — в любом состоянии месяца
  payrollPayoutCreate(db, { employee_id: EMP.pct, month: PM, type: 'salary', account: 'cash', currency: 'UZS', amount: 100000, day: PM + '-28' }, FIN);
  assert.equal(lineOf(payrollMonthGet(db, { month: PM }, FIN), EMP.pct).left, 0);
  db.close();
});

test('«Подтвердить» без «Заполнить» — отказ', () => {
  const { db, PM } = seed();
  assert.deepEqual(status(() => payrollConfirm(db, { month: PM }, FIN)), [400, 'Сначала нажмите «Заполнить».']);
  db.close();
});

test('«Открыть снова»: месяц снова черновик, суммы и курс считаются заново', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  payrollFill(db, { month: PM }, FIN);
  payrollConfirm(db, { month: PM }, FIN);
  assert.deepEqual(status(() => payrollReopen(db, { month: addMonth(PM, -1) }, FIN)), [400, 'Месяц не подтверждён.']);
  fxRateSet(db, { day: lastDay(PM), buy: 15000 }, FIN);
  const v = payrollReopen(db, { month: PM }, FIN);
  assert.equal(v.status, 'draft');
  assert.equal(v.rate, 15000);
  assert.equal(v.rate_stored, false);
  assert.equal(lineOf(v, EMP.usd).owed, 504);   // 500 + 60 000 / 15 000
  assert.deepEqual(db.prepare('SELECT status, rate, confirmed_by FROM payroll_months WHERE month = ?').get(PM),
    { status: 'draft', rate: null, confirmed_by: null });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_lines WHERE month = ? AND owed IS NOT NULL').get(PM).n, 0);
  assert.equal(payrollFill(db, { month: PM }, FIN).status, 'draft', '«Заполнить» снова можно');
  assert.deepEqual(status(() => payrollReopen(db, { month: PM }, FIN)), [400, 'Месяц не подтверждён.']);
  db.close();
});

test('курс текущего месяца — на сегодня', () => {
  const { db, T, CM } = seed();
  db.prepare("INSERT INTO fx_rates (day, currency, buy, source) VALUES (?, 'USD', 12345, 'manual')").run(T);
  const v = payrollFill(db, { month: CM }, FIN);
  assert.equal(v.rate_day, T);
  assert.equal(v.rate, 12345);
  db.close();
});

test('выплата: операция payout со статьёй по типу, месяцем и сотрудником', () => {
  const { db, PM } = seed();
  const { id } = payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'bonus', account: 'card', currency: 'UZS',
    amount: '250 000', day: lastDay(PM), note: 'к празднику' }, FIN);
  const e = db.prepare('SELECT * FROM fin_entries WHERE id = ?').get(id);
  const code = db.prepare('SELECT system_code FROM fin_categories WHERE id = ?').get(e.category_id).system_code;
  assert.deepEqual({ kind: e.kind, account: e.account, currency: e.currency, direction: e.direction, amount: e.amount,
    employee_id: e.employee_id, payroll_month: e.payroll_month, note: e.note, created_by: e.created_by, day: e.day, code },
  { kind: 'payout', account: 'card', currency: 'UZS', direction: 'out', amount: 250000, employee_id: EMP.fixed,
    payroll_month: PM, note: 'к празднику', created_by: 2, day: lastDay(PM), code: 'payout_bonus' });
  assert.equal(e.rate, 12000, 'курс дня сохраняется, когда он есть');
  for (const [type, want] of [['advance', 'payout_advance'], ['salary', 'payout_salary']]) {
    const r = payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type, account: 'cash', currency: 'UZS', amount: 1, day: PM + '-20' }, FIN);
    const c = db.prepare('SELECT c.system_code FROM fin_entries e JOIN fin_categories c ON c.id = e.category_id WHERE e.id = ?').get(r.id);
    assert.equal(c.system_code, want);
  }
  db.close();
});

// Отменённая выплата (fin_entry_void — «Финансы → Операции») не считается нигде:
// ни в «Выплачено», ни в списке, ни в «кто попадает в месяц». Отменить можно и в
// подтверждённом месяце — «Осталось» тогда снова растёт.
test('отменённая выплата не считается: «Осталось» снова растёт — в черновике и в подтверждённом месяце', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  payrollFill(db, { month: PM }, FIN);
  const owed = lineOf(payrollMonthGet(db, { month: PM }, FIN), EMP.pct).owed;
  const a = payrollPayoutCreate(db, { employee_id: EMP.pct, month: PM, type: 'advance', account: 'cash', currency: 'UZS', amount: 40000, day: lastDay(PM) }, FIN);
  const b = payrollPayoutCreate(db, { employee_id: EMP.pct, month: PM, type: 'salary', account: 'card', currency: 'UZS', amount: 60000, day: lastDay(PM) }, FIN);
  assert.deepEqual(vals(lineOf(payrollMonthGet(db, { month: PM }, FIN), EMP.pct)), { owed, paid: 100000, left: owed - 100000 });

  assert.equal(voidEntries(db, { id: a.id }, FIN, 'ошибка'), 1);
  let v = payrollMonthGet(db, { month: PM }, FIN);
  assert.deepEqual(vals(lineOf(v, EMP.pct)), { owed, paid: 60000, left: owed - 60000 }, 'черновик: отменённая не в «Выплачено»');
  assert.deepEqual(v.payouts.map((p) => p.id), [b.id], 'и не в списке выплат');
  assert.equal(v.totals.UZS.paid, 60000);

  payrollConfirm(db, { month: PM }, FIN);
  assert.equal(voidEntries(db, { id: b.id }, FIN, 'не та карта'), 1);
  v = payrollMonthGet(db, { month: PM }, FIN);
  assert.equal(v.status, 'confirmed');
  assert.deepEqual(vals(lineOf(v, EMP.pct)), { owed, paid: 0, left: owed }, 'подтверждённый: «Осталось» снова вся сумма');
  assert.deepEqual(v.payouts, []);

  // Отключённый без гонорара с одной отменённой выплатой — в месяц не попадает.
  const { db: db2, PM: PM2 } = seed();
  const g = payrollPayoutCreate(db2, { employee_id: EMP.idle, month: PM2, type: 'advance', account: 'cash', currency: 'UZS', amount: 1000, day: lastDay(PM2) }, FIN);
  voidEntries(db2, { id: g.id }, FIN, 'ошибка');
  const f = payrollFill(db2, { month: PM2 }, FIN);
  assert.equal(lineOf(f, EMP.idle), undefined, 'ни строки, ни строки «только выплаты»');
  assert.equal(f.employees.some((e) => e.id === EMP.idle), false);
  db.close(); db2.close();
});

test('выплата: правила — $ только из Кассы, курс для другой валюты и для $, Касса, Карта или Банк, дата', () => {
  const { db, PM, T } = seed({ rate: null });
  const base = { employee_id: EMP.fixed, month: PM, type: 'salary', account: 'cash', currency: 'UZS', amount: 1000, day: PM + '-20' };
  const bad = (o) => status(() => payrollPayoutCreate(db, { ...base, ...o }, FIN));
  assert.deepEqual(bad({ account: 'card', currency: 'USD', amount: 10, rate: 12000 }), [400, 'Доллары бывают только в Кассе.']);
  assert.deepEqual(bad({ account: 'bank', currency: 'USD', amount: 10, rate: 12000 }), [400, 'Доллары бывают только в Кассе.']);
  assert.deepEqual(bad({ account: 'safe' }), [400, PAYOUT_PLACES]);
  assert.deepEqual(bad({ type: 'loan' }), [400, 'Тип выплаты — аванс, заработная плата или поощрение.']);
  assert.deepEqual(bad({ employee_id: 999 }), [404, 'Сотрудник не найден.']);
  assert.deepEqual(bad({ month: '2026-1' }), [400, 'Месяц — в виде ГГГГ-ММ.']);
  // курса в базе нет: $ выплате и выплате не в валюте оклада он обязателен
  assert.deepEqual(bad({ currency: 'USD', amount: 10 }), [400, 'Нужен курс доллара: укажите его.']);
  assert.deepEqual(bad({ employee_id: EMP.usd, currency: 'UZS', amount: 1000 }), [400, 'Нужен курс доллара: укажите его.']);
  assert.deepEqual(bad({ currency: 'USD', amount: 10, rate: 'abc' }), [400, 'Курс — число от 1 000 до 100 000, до двух знаков после запятой.']);
  assert.deepEqual(bad({ currency: 'USD', amount: 10.5, rate: 12000 }), [400, 'Доллары — целое число.']);
  assert.deepEqual(bad({ amount: 0 }), [400, 'Сумма — число больше нуля.']);
  // порядок отказов: нужен курс → доллары не из Кассы → сумма
  assert.deepEqual(bad({ account: 'card', currency: 'USD', amount: 0 }), [400, 'Нужен курс доллара: укажите его.']);
  assert.deepEqual(bad({ account: 'bank', currency: 'USD', amount: 0, rate: 12000 }), [400, 'Доллары бывают только в Кассе.']);
  assert.deepEqual(bad({ employee_id: EMP.usd, account: 'card', amount: 0 }), [400, 'Нужен курс доллара: укажите его.']);
  assert.deepEqual(bad({ currency: 'USD', amount: 0, rate: 12000 }), [400, 'Сумма — число больше нуля.']);
  assert.match(bad({ day: addMonth(PM, -1) + '-28' })[1], /раньше даты начала/);
  const next = db.prepare("SELECT date(?, '+1 day') d").get(T).d;
  assert.match(bad({ day: next })[1], /будущ/);
  // сумовая выплата сумовому окладу без курса — можно, курс пуст
  const ok = payrollPayoutCreate(db, base, FIN);
  assert.equal(db.prepare('SELECT rate FROM fin_entries WHERE id = ?').get(ok.id).rate, null);
  // $ выплата с курсом из формы
  const usd = payrollPayoutCreate(db, { ...base, employee_id: EMP.usd, currency: 'USD', amount: 100, rate: '12 100' }, FIN);
  assert.equal(db.prepare('SELECT rate FROM fin_entries WHERE id = ?').get(usd.id).rate, 12100);
  // без месяца — текущий
  const cur = payrollPayoutCreate(db, { ...base, month: undefined, day: T }, FIN);
  assert.equal(db.prepare('SELECT payroll_month FROM fin_entries WHERE id = ?').get(cur.id).payroll_month, T.slice(0, 7));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind = 'payout'").get().n, 3, 'отказы ничего не записали');
  db.close();
});

test('выплата до даты начала учёта — отказ с подсказкой', () => {
  const { db, PM } = seed();
  db.prepare('UPDATE fin_settings SET start_day = NULL WHERE id = 1').run();
  assert.deepEqual(status(() => payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'salary', account: 'cash',
    currency: 'UZS', amount: 1000, day: 'not-a-day' }, FIN)), [400, 'Сначала задайте дату начала на вкладке «Остатки денег».']);
  // зарплате (заполнить / подтвердить) дата начала не нужна
  assert.equal(payrollFill(db, { month: PM }, FIN).status, 'draft');
  db.close();
});

test('«Условия» (payroll_terms_set) меняют ровно пять полей', () => {
  const { db } = seed();
  const before = db.prepare('SELECT * FROM users WHERE id = ?').get(EMP.fixed);
  const r = payrollTermsSet(db, {
    employee_id: EMP.fixed, salary_type: 'fix_plus_kpi', salary_fixed: 700, salary_currency: 'USD', salary_percent: 7,
    kpi_links: ['services', 'referrals'],
    // всё остальное карточки — только администратору через «Сотрудники»
    role: 'admin', is_active: false, full_name: 'Взломов', username: 'root', password_hash: 'y', extra_roles: ['admin'],
    service_rates: [{ service_id: 1, pct: 99 }], phone: '+998900000099',
  }, FIN);
  assert.deepEqual(r.employee, { id: EMP.fixed, full_name: 'Окладов Тест', salary_type: 'fix_plus_kpi', salary_fixed: 700,
    salary_currency: 'USD', salary_percent: 7, kpi_links: ['services', 'referrals'] });
  const after = db.prepare('SELECT * FROM users WHERE id = ?').get(EMP.fixed);
  const FIVE = ['salary_type', 'salary_fixed', 'salary_currency', 'salary_percent', 'kpi_links', 'updated_at'];
  for (const k of Object.keys(before)) {
    if (FIVE.includes(k)) continue;
    assert.deepEqual(after[k], before[k], 'не должно меняться: ' + k);
  }
  assert.equal(after.kpi_links, '["services","referrals"]');
  // частично: только присланное
  payrollTermsSet(db, { employee_id: EMP.fixed, salary_fixed: 800 }, FIN);
  assert.deepEqual(db.prepare('SELECT salary_type, salary_fixed, salary_currency FROM users WHERE id = ?').get(EMP.fixed),
    { salary_type: 'fix_plus_kpi', salary_fixed: 800, salary_currency: 'USD' });
  const bad = (o) => status(() => payrollTermsSet(db, { employee_id: EMP.fixed, ...o }, FIN));
  assert.deepEqual(bad({ salary_type: 'piece' }), [400, 'Неизвестный тип зарплаты.']);
  assert.deepEqual(bad({ salary_fixed: -1 }), [400, 'Оклад — неотрицательное число.']);
  assert.deepEqual(bad({ salary_fixed: 'abc' }), [400, 'Оклад — неотрицательное число.']);
  assert.deepEqual(bad({ salary_currency: 'EUR' }), [400, 'Валюта оклада — сумы или доллары.']);
  assert.deepEqual(bad({ salary_percent: 101 }), [400, 'Процент — число от 0 до 100.']);
  assert.deepEqual(bad({ kpi_links: ['bonus'] }), [400, 'Неизвестный KPI.']);
  assert.deepEqual(status(() => payrollTermsSet(db, { employee_id: 999, salary_fixed: 1 }, FIN)), [404, 'Сотрудник не найден.']);
  db.close();
});

test('месяц отдаёт сотрудников с условиями — для «+ Выплата» и «Условий»', () => {
  const { db, PM } = seed();
  const v = payrollMonthGet(db, { month: PM }, FIN);
  const e = v.employees.find((x) => x.id === EMP.usd);
  assert.deepEqual(e, { id: EMP.usd, full_name: 'Долларов Тест', role: 'doctor', active: true, salary_type: 'fix_plus_kpi',
    salary_fixed: 500, salary_currency: 'USD', salary_percent: 0, kpi_links: ['consultations'] });
  assert.equal(v.employees.find((x) => x.id === EMP.idle), undefined, 'отключённый без записей месяца — не в списке');
  assert.ok(v.employees.find((x) => x.id === 1), 'активные — все');
  db.close();
});

test('выплата сотруднику без строки месяца видна в ведомости до «Заполнить»', () => {
  const { db, PM } = seed();
  payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'advance', account: 'cash', currency: 'UZS', amount: 500000, day: PM + '-15' }, FIN);
  const v = payrollMonthGet(db, { month: PM }, FIN);
  const l = lineOf(v, EMP.fixed);
  assert.deepEqual({ filled: l.filled, owed: l.owed, paid: l.paid, left: l.left }, { filled: false, owed: 0, paid: 500000, left: -500000 });
  db.close();
});

// ---- после ревью: валюта, устаревшее «Подтвердить», своя зарплата, разбор чисел ----

const CUR_CHANGED = (names) => `Валюта оклада изменилась у: ${names} — Премия и Удержание введены в старой валюте. Обнулите их и нажмите «Заполнить» снова.`;

test('валюта оклада сменилась: строка с Премией или Удержанием — «Заполнить» отказывает; без них — валюта просто меняется', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  payrollFill(db, { month: PM }, FIN);
  payrollLineSave(db, { month: PM, employee_id: EMP.fixed, bonus: 200000 }, FIN);
  payrollLineSave(db, { month: PM, employee_id: EMP.fixedDoc, deduction: 1000 }, FIN);
  payrollLineSave(db, { month: PM, employee_id: EMP.pct, note: 'только примечание' }, FIN);
  db.prepare("UPDATE users SET salary_currency = 'USD', salary_fixed = 250 WHERE id IN (?, ?, ?)").run(EMP.fixed, EMP.fixedDoc, EMP.pct);
  assert.deepEqual(status(() => payrollFill(db, { month: PM }, FIN)), [400, CUR_CHANGED('Окладов Тест, Фиксов Тест')]);
  const kept = db.prepare('SELECT currency, fixed_amount, bonus FROM payroll_lines WHERE month = ? AND employee_id = ?').get(PM, EMP.fixed);
  assert.deepEqual(kept, { currency: 'UZS', fixed_amount: 3000000, bonus: 200000 }, 'отказ ничего не поменял');

  payrollLineSave(db, { month: PM, employee_id: EMP.fixed, bonus: 0 }, FIN);
  payrollLineSave(db, { month: PM, employee_id: EMP.fixedDoc, deduction: 0 }, FIN);
  const v = payrollFill(db, { month: PM }, FIN);
  assert.deepEqual(pick(lineOf(v, EMP.fixed)), { currency: 'USD', fixed_amount: 250, service_fees_uzs: 0, sales_kpi_uzs: 0, owed: 250 });
  assert.equal(lineOf(v, EMP.pct).currency, 'USD', 'с одним примечанием — валюта просто меняется');
  assert.equal(lineOf(v, EMP.pct).note, 'только примечание');
  db.close();
});

const STALE = 'Начисления изменились после «Заполнить» — нажмите «Заполнить» и проверьте.';

test('«Подтвердить» пересчитывает части: изменилось что-то после «Заполнить» — 409, месяц остаётся черновиком', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  const filled = payrollFill(db, { month: PM }, FIN);
  assert.match(filled.filled_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, 'когда заполнено — на экран');

  fee(db, PM, EMP.pct, 400000, 50);   // ещё работа после «Заполнить»
  assert.deepEqual(status(() => payrollConfirm(db, { month: PM }, FIN)), [409, STALE]);
  assert.equal(db.prepare('SELECT status FROM payroll_months WHERE month = ?').get(PM).status, 'draft');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_lines WHERE month = ? AND owed IS NOT NULL').get(PM).n, 0);
  payrollFill(db, { month: PM }, FIN);
  assert.equal(lineOf(payrollConfirm(db, { month: PM }, FIN), EMP.pct).owed, 300000);
  payrollReopen(db, { month: PM }, FIN);

  // оклад в карточке, валюта, KPI, и кто в месяце — тоже
  const changes = [
    () => db.prepare('UPDATE users SET salary_fixed = 3100000 WHERE id = ?').run(EMP.fixed),
    () => db.prepare("UPDATE users SET salary_currency = 'USD' WHERE id = ?").run(EMP.unset),
    () => patientMoney(db, PM, 100000),
    () => payrollPayoutCreate(db, { employee_id: EMP.idle, month: PM, type: 'advance', account: 'cash', currency: 'UZS', amount: 1000, day: lastDay(PM) }, FIN),
    () => db.prepare("UPDATE users SET salary_type = '' WHERE id = ?").run(EMP.fixed),
  ];
  for (const change of changes) {
    payrollFill(db, { month: PM }, FIN);
    change();
    assert.deepEqual(status(() => payrollConfirm(db, { month: PM }, FIN)), [409, STALE], change.toString());
  }
  // а премия, удержание и выплата тому, кто уже в месяце, — не изменение начислений
  payrollFill(db, { month: PM }, FIN);
  payrollLineSave(db, { month: PM, employee_id: EMP.pct, bonus: 1000 }, FIN);
  payrollPayoutCreate(db, { employee_id: EMP.pct, month: PM, type: 'advance', account: 'cash', currency: 'UZS', amount: 1000, day: lastDay(PM) }, FIN);
  assert.equal(payrollConfirm(db, { month: PM }, FIN).status, 'confirmed');
  db.close();
});

test('месяц отдаёт дату начала учёта: без неё «+ Выплата» на экране заперта', () => {
  const { db, PM } = seed();
  assert.equal(payrollMonthGet(db, { month: PM }, FIN).start_day, PM + '-01');
  db.prepare('UPDATE fin_settings SET start_day = NULL WHERE id = 1').run();
  assert.equal(payrollMonthGet(db, { month: PM }, FIN).start_day, null);
  db.close();
});

test('Премия и Удержание: строгий разбор — 0x10, 1e3, Infinity, -0, true и [5] не проходят', () => {
  const { db, PM } = seed();
  payrollFill(db, { month: PM }, FIN);
  const bad = ['0x10', '1e3', 'Infinity', 'NaN', '-0', '-5', -5, '12.345', 12.345, true, null, [5], '0b11', '1,000.5', '', ' '];
  for (const v of bad) {
    assert.deepEqual(status(() => payrollLineSave(db, { month: PM, employee_id: EMP.fixed, bonus: v }, FIN)),
      [400, 'Премия и удержание — число от 0, не больше двух знаков после запятой.'], JSON.stringify(v));
  }
  for (const [v, want] of [[' 1 000,5 ', 1000.5], ['250 000', 250000], [0, 0], ['0', 0], [12.34, 12.34], ['7.10', 7.1]]) {
    assert.equal(lineOf(payrollLineSave(db, { month: PM, employee_id: EMP.fixed, bonus: v }, FIN), EMP.fixed).bonus, want, JSON.stringify(v));
  }
  db.close();
});

test('итоги: «Осталось» — сумма положительных остатков, переплата — отдельно; строки «нет курса» считаются', () => {
  const { db, PM } = seed({ rate: null });
  typicalMonth(db, PM);
  payrollFill(db, { month: PM }, FIN);
  payrollPayoutCreate(db, { employee_id: EMP.pct, month: PM, type: 'salary', account: 'cash', currency: 'UZS', amount: 150000, day: lastDay(PM) }, FIN);
  const v = payrollMonthGet(db, { month: PM }, FIN);
  assert.equal(lineOf(v, EMP.pct).left, -50000, 'переплачено 50 000');
  const uzs = v.lines.filter((l) => l.currency === 'UZS');
  const positive = uzs.reduce((s, l) => s + Math.max(0, l.left), 0);
  assert.deepEqual(v.totals.UZS, { owed: uzs.reduce((s, l) => s + l.owed, 0), paid: 150000, left: positive, overpaid: 50000, no_rate_lines: 0 });
  assert.deepEqual(v.totals.USD, { owed: 0, paid: 0, left: 0, overpaid: 0, no_rate_lines: 1 }, '$ строка без курса — вне итога, но счёт ей есть');
  db.close();
});

test('курс месяца — с какого дня он на самом деле: rate_from; у подтверждённого — записанный', () => {
  const { db, T, CM, PM } = seed();
  const cur = payrollMonthGet(db, { month: CM }, FIN);
  assert.deepEqual({ rate: cur.rate, day: cur.rate_day, from: cur.rate_from }, { rate: 12000, day: T, from: lastDay(PM) },
    'в текущем месяце курса ещё нет — действует последний известный');
  const prev = payrollMonthGet(db, { month: PM }, FIN);
  assert.equal(prev.rate_from, lastDay(PM));
  payrollFill(db, { month: PM }, FIN);
  const c = payrollConfirm(db, { month: PM }, FIN);
  assert.deepEqual({ rate: c.rate, from: c.rate_from, stored: c.rate_stored }, { rate: 12000, from: null, stored: true });
  const none = payrollMonthGet(db, { month: addMonth(PM, -2) }, FIN);
  assert.deepEqual({ rate: none.rate, from: none.rate_from }, { rate: null, from: null }, 'до первого курса — курса нет');
  db.close();
});

// ---- строгие аргументы (M3) и оклад в долларах (M5) ------------------------------------

test('employee_id — только целое число: true, [5], «5x», «10» — 400, ничего не записано', () => {
  const { db, PM } = seed();
  typicalMonth(db, PM);
  payrollFill(db, { month: PM }, FIN);
  db.prepare('UPDATE users SET salary_type = ? WHERE id = 1').run('fixed');   // у сотрудника №1 тоже есть строка
  payrollFill(db, { month: PM }, FIN);
  const BAD = [true, [EMP.fixed], '5x', String(EMP.fixed), 10.5, { id: EMP.fixed }];
  const NO = [400, 'Сотрудник не найден.'];
  const pay = { month: PM, type: 'salary', account: 'cash', currency: 'UZS', amount: 1000, day: PM + '-20' };
  const lines = () => db.prepare('SELECT employee_id, bonus FROM payroll_lines ORDER BY employee_id').all();
  const before = lines();
  for (const v of BAD) {
    const j = JSON.stringify(v);
    assert.deepEqual(status(() => payrollLineSave(db, { month: PM, employee_id: v, bonus: 500 }, FIN)), NO, 'строка ' + j);
    assert.deepEqual(status(() => payrollPayoutCreate(db, { ...pay, employee_id: v }, FIN)), NO, 'выплата ' + j);
    assert.deepEqual(status(() => payrollTermsSet(db, { employee_id: v, salary_fixed: 1 }, FIN)), NO, 'условия ' + j);
  }
  assert.deepEqual(lines(), before, 'премия никому не записана');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind = 'payout'").get().n, 0, 'выплат нет');
  assert.equal(db.prepare('SELECT salary_fixed FROM users WHERE id = 1').get().salary_fixed, 0, 'условия №1 не тронуты');
  // целое число — как раньше
  assert.equal(lineOf(payrollLineSave(db, { month: PM, employee_id: EMP.fixed, bonus: 500 }, FIN), EMP.fixed).bonus, 500);
  db.close();
});

test('примечание — только текст; тип выплаты — только строка', () => {
  const { db, PM } = seed();
  payrollFill(db, { month: PM }, FIN);
  const NOTE = [400, 'Примечание — текст.'];
  const TYPE = [400, 'Тип выплаты — аванс, заработная плата или поощрение.'];
  for (const v of [{ a: 1 }, ['x'], 5, true]) {
    const j = JSON.stringify(v);
    assert.deepEqual(status(() => payrollLineSave(db, { month: PM, employee_id: EMP.fixed, note: v }, FIN)), NOTE, 'строка ' + j);
    assert.deepEqual(status(() => payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'salary', account: 'cash',
      currency: 'UZS', amount: 1000, day: PM + '-20', note: v }, FIN)), NOTE, 'выплата ' + j);
  }
  for (const v of [['salary'], ['advance'], { toString: () => 'bonus' }, null, 1]) {
    assert.deepEqual(status(() => payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: v, account: 'cash',
      currency: 'UZS', amount: 1000, day: PM + '-20' }, FIN)), TYPE, 'тип ' + JSON.stringify(v));
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind = 'payout'").get().n, 0, 'выплат нет');
  assert.equal(db.prepare('SELECT note FROM payroll_lines WHERE month = ? AND employee_id = ?').get(PM, EMP.fixed).note, '');
  // строка и пусто — как раньше
  assert.equal(lineOf(payrollLineSave(db, { month: PM, employee_id: EMP.fixed, note: 'ночь' }, FIN), EMP.fixed).note, 'ночь');
  assert.equal(lineOf(payrollLineSave(db, { month: PM, employee_id: EMP.fixed, note: null }, FIN), EMP.fixed).note, '');
  const ok = payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'bonus', account: 'cash', currency: 'UZS',
    amount: 1000, day: PM + '-20', note: null }, FIN);
  assert.equal(db.prepare('SELECT note FROM fin_entries WHERE id = ?').get(ok.id).note, '');
  db.close();
});

test('«Условия»: оклад в долларах — целым числом; сумы — с копейками, как раньше', () => {
  const { db } = seed();
  const USD_WHOLE = [400, 'Оклад в долларах — целым числом.'];
  const terms = (id) => db.prepare('SELECT salary_fixed, salary_currency FROM users WHERE id = ?').get(id);
  const bad = (o) => status(() => payrollTermsSet(db, o, FIN));
  // доллары с дробью: вместе с валютой, одним окладом у долларового, строкой с запятой
  assert.deepEqual(bad({ employee_id: EMP.fixed, salary_fixed: 500.5, salary_currency: 'USD' }), USD_WHOLE);
  assert.deepEqual(bad({ employee_id: EMP.usd, salary_fixed: '500,50' }), USD_WHOLE);
  assert.deepEqual(bad({ employee_id: EMP.usd, salary_fixed: 0.25 }), USD_WHOLE);
  assert.deepEqual(terms(EMP.fixed), { salary_fixed: 3000000, salary_currency: 'UZS' }, 'отказ ничего не поменял');
  assert.deepEqual(terms(EMP.usd), { salary_fixed: 500, salary_currency: 'USD' });
  // сумовый оклад с дробью, а потом только валюта → доллары: оклад стал бы $1500.5
  payrollTermsSet(db, { employee_id: EMP.fixed, salary_fixed: '1 500,5' }, FIN);
  assert.deepEqual(terms(EMP.fixed), { salary_fixed: 1500.5, salary_currency: 'UZS' });
  assert.deepEqual(bad({ employee_id: EMP.fixed, salary_currency: 'USD' }), USD_WHOLE);
  assert.equal(terms(EMP.fixed).salary_currency, 'UZS');
  // целые доллары и правка других полей — проходят
  payrollTermsSet(db, { employee_id: EMP.fixed, salary_fixed: 700, salary_currency: 'USD' }, FIN);
  assert.deepEqual(terms(EMP.fixed), { salary_fixed: 700, salary_currency: 'USD' });
  payrollTermsSet(db, { employee_id: EMP.usd, salary_fixed: '600' }, FIN);
  assert.equal(terms(EMP.usd).salary_fixed, 600);
  payrollTermsSet(db, { employee_id: EMP.usd, salary_percent: 5 }, FIN);
  assert.equal(db.prepare('SELECT salary_percent FROM users WHERE id = ?').get(EMP.usd).salary_percent, 5);
  db.close();
});

// ---- SALARY_DISPENSE_V1 — Банк и «Выдать зарплату» (несколько сотрудников разом) ----
//
// «Выдать зарплату» в «Операциях» — те же выплаты, что «+ Выплата» в «Зарплате», по
// тем же правилам (одна функция на обе), только разом: всё или ничего. Отказ строки
// начинается с имени сотрудника, неизвестный id — с номера строки.

const BATCH_EMPTY = 'Выберите хотя бы одного сотрудника.';
const BATCH_TOO_MANY = 'За один раз — не больше 200 сотрудников.';
const BATCH_BONUS = 'Поощрение выплачивают только на вкладке «Зарплата».';
const DOCTOR = { id: EMP.pct, role: 'doctor', extra_roles: [] };

const payoutCount = (db) => db.prepare("SELECT COUNT(*) n FROM fin_entries WHERE kind = 'payout'").get().n;
const payoutLogs = (db) => db.prepare("SELECT user_id, employee_id, month, before_json, after_json FROM payroll_log WHERE action = 'payout' ORDER BY id").all()
  .map((r) => ({ user_id: r.user_id, employee_id: r.employee_id, month: r.month, before: r.before_json, after: JSON.parse(r.after_json) }));
const batchOf = (PM, o = {}) => ({ type: 'salary', account: 'cash', currency: 'UZS', month: PM, day: lastDay(PM), ...o });

test('выплата из Банка: операция payout с места «Банк», «Осталось» сотрудника меньше — одной и пакетом', () => {
  const { db, PM } = seed();
  payrollFill(db, { month: PM }, FIN);
  const left = lineOf(payrollMonthGet(db, { month: PM }, FIN), EMP.fixed).left;
  assert.equal(left, 3000000);
  const { id } = payrollPayoutCreate(db, { employee_id: EMP.fixed, month: PM, type: 'salary', account: 'bank', currency: 'UZS',
    amount: 1000000, day: lastDay(PM) }, FIN);
  assert.deepEqual(db.prepare('SELECT kind, account, currency, direction, amount FROM fin_entries WHERE id = ?').get(id),
    { kind: 'payout', account: 'bank', currency: 'UZS', direction: 'out', amount: 1000000 });
  let v = payrollMonthGet(db, { month: PM }, FIN);
  assert.equal(lineOf(v, EMP.fixed).left, 2000000, '«Осталось» меньше на выплату из Банка');
  assert.equal(v.payouts.find((p) => p.id === id).account, 'bank', 'в списке выплат — Банк');

  const r = payrollPayoutsCreate(db, batchOf(PM, { account: 'bank', rows: [{ employee_id: EMP.fixed, amount: 500000 }] }), FIN);
  assert.equal(db.prepare('SELECT account FROM fin_entries WHERE id = ?').get(r.ids[0]).account, 'bank');
  v = payrollMonthGet(db, { month: PM }, FIN);
  assert.equal(lineOf(v, EMP.fixed).left, 1500000);
  db.close();
});

test('Карта и Банк — только сумы: $ — отказ; другое место — отказ; одной и пакетом', () => {
  const { db, PM } = seed();
  const one = (o) => status(() => payrollPayoutCreate(db, { employee_id: EMP.usd, month: PM, type: 'salary', account: 'cash',
    currency: 'UZS', amount: 1000, day: lastDay(PM), ...o }, FIN));
  const many = (o) => status(() => payrollPayoutsCreate(db, batchOf(PM, { rows: [{ employee_id: EMP.usd, amount: 10 }], ...o }), FIN));
  for (const account of ['card', 'bank']) {
    assert.deepEqual(one({ account, currency: 'USD', amount: 10, rate: 12000 }), [400, 'Доллары бывают только в Кассе.'], account);
    assert.deepEqual(many({ account, currency: 'USD', rate: 12000 }), [400, 'Доллары бывают только в Кассе.'], 'пакет ' + account + ': общее поле — без имени');
  }
  for (const account of ['safe', '', null, undefined, ['cash'], 'Cash']) {
    assert.deepEqual(one({ account }), [400, PAYOUT_PLACES], JSON.stringify(account));
    assert.deepEqual(many({ account }), [400, PAYOUT_PLACES], 'пакет ' + JSON.stringify(account));
  }
  assert.equal(payoutCount(db), 0, 'отказы ничего не записали');
  assert.equal(payoutLogs(db).length, 0);
  db.close();
});

test('«Выдать зарплату»: трём сотрудникам — три операции и три записи журнала, как у одной выплаты', () => {
  const { db, PM } = seed();
  const r = payrollPayoutsCreate(db, batchOf(PM, { note: 'за месяц', rows: [
    { employee_id: EMP.fixed, amount: 1000000 }, { employee_id: EMP.pct, amount: '250 000,5' }, { employee_id: EMP.mgr, amount: 300000 },
  ] }), FIN);
  assert.equal(r.ids.length, 3);
  assert.deepEqual(Object.keys(r), ['ids', 'month', 'count', 'total', 'currency', 'negative']);
  assert.deepEqual({ month: r.month, count: r.count, total: r.total, currency: r.currency, negative: r.negative },
    { month: PM, count: 3, total: 1550000.5, currency: 'UZS', negative: [{ account: 'cash', currency: 'UZS', balance: -1550000.5 }] },
    'в Кассе было 0 — она ушла в минус, и ответ это говорит');
  const rows = r.ids.map((id) => db.prepare(`SELECT e.kind, e.account, e.currency, e.direction, e.amount, e.employee_id, e.payroll_month,
      e.note, e.created_by, e.day, e.rate, c.system_code code FROM fin_entries e JOIN fin_categories c ON c.id = e.category_id WHERE e.id = ?`).get(id));
  const same = { kind: 'payout', account: 'cash', currency: 'UZS', direction: 'out', payroll_month: PM, note: 'за месяц', created_by: 2,
    day: lastDay(PM), rate: 12000, code: 'payout_salary' };
  assert.deepEqual(rows, [
    { ...same, amount: 1000000, employee_id: EMP.fixed },
    { ...same, amount: 250000.5, employee_id: EMP.pct },
    { ...same, amount: 300000, employee_id: EMP.mgr },
  ], 'строки — в порядке списка, id — тоже');
  const log = (employee_id, id, amount) => ({ user_id: 2, employee_id, month: PM, before: null,
    after: { id, type: 'salary', amount, currency: 'UZS', account: 'cash' } });
  assert.deepEqual(payoutLogs(db), [log(EMP.fixed, r.ids[0], 1000000), log(EMP.pct, r.ids[1], 250000.5), log(EMP.mgr, r.ids[2], 300000)]);

  // Одна выплата пишет журнал так же — запись та же по виду.
  const single = payrollPayoutCreate(db, { employee_id: EMP.fixedDoc, month: PM, type: 'salary', account: 'cash',
    currency: 'UZS', amount: 1000, day: lastDay(PM) }, FIN);
  assert.deepEqual(payoutLogs(db).at(-1), log(EMP.fixedDoc, single.id, 1000));
  db.close();
});

test('«Выдать зарплату»: аванс до «Заполнить» — проходит и виден в ведомости', () => {
  const { db, PM } = seed();
  const r = payrollPayoutsCreate(db, batchOf(PM, { type: 'advance',
    rows: [{ employee_id: EMP.fixed, amount: 500000 }, { employee_id: EMP.usd, amount: 1200000 }] }), FIN);
  assert.equal(r.count, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_months').get().n, 0, 'месяц не заполняли');
  const codes = r.ids.map((id) => db.prepare('SELECT c.system_code FROM fin_entries e JOIN fin_categories c ON c.id = e.category_id WHERE e.id = ?').get(id).system_code);
  assert.deepEqual(codes, ['payout_advance', 'payout_advance']);
  const v = payrollMonthGet(db, { month: PM }, FIN);
  assert.deepEqual(vals(lineOf(v, EMP.fixed)), { owed: 0, paid: 500000, left: -500000 });
  assert.equal(lineOf(v, EMP.usd).paid, 100, '$ оклад: 1 200 000 сум по курсу 12 000 — $100');
  db.close();
});

// Курс нужен $ выплате всегда — это про общие поля, отказ без имени. Сумовой выплате
// он нужен только тому, у кого оклад в $, — это про сотрудника, отказ с его именем.
test('«Выдать зарплату»: без курса — $ отказ без имени, сумы $ окладу — с именем; с курсом — проходит', () => {
  const { db, PM } = seed({ rate: null });
  const usd = (o) => batchOf(PM, { currency: 'USD', rows: [{ employee_id: EMP.usd, amount: 100 }, { employee_id: EMP.fixed, amount: 50 }], ...o });
  assert.deepEqual(status(() => payrollPayoutsCreate(db, usd({}), FIN)), [400, 'Нужен курс доллара: укажите его.'],
    '$ выплате курс нужен всегда');
  assert.deepEqual(status(() => payrollPayoutsCreate(db, usd({ rows: [{ employee_id: EMP.fixed, amount: 50 }] }), FIN)),
    [400, 'Нужен курс доллара: укажите его.'], '$ сотруднику с окладом в сумах — тоже, и без имени');
  assert.deepEqual(status(() => payrollPayoutsCreate(db, batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 },
    { employee_id: EMP.usd, amount: 1000 }] }), FIN)), [400, '«Долларов Тест»: Нужен курс доллара: укажите его.'], 'сумы $ окладу — с именем');
  assert.deepEqual(status(() => payrollPayoutsCreate(db, usd({ rate: 'abc' }), FIN)),
    [400, 'Курс — число от 1 000 до 100 000, до двух знаков после запятой.'], 'общий курс — без имени: он не про строку');
  assert.equal(payoutCount(db), 0);
  const r = payrollPayoutsCreate(db, usd({ rate: '12 100' }), FIN);
  assert.deepEqual(r.ids.map((id) => db.prepare('SELECT currency, amount, rate FROM fin_entries WHERE id = ?').get(id)),
    [{ currency: 'USD', amount: 100, rate: 12100 }, { currency: 'USD', amount: 50, rate: 12100 }]);
  assert.deepEqual({ total: r.total, currency: r.currency }, { total: 150, currency: 'USD' });
  db.close();
});

test('«Выдать зарплату»: одна плохая строка — не записано ничего, отказ называет сотрудника или номер строки', () => {
  const { db, PM } = seed();
  const ok = { employee_id: EMP.fixed, amount: 1000 };
  const bad = (rows, o) => status(() => payrollPayoutsCreate(db, batchOf(PM, { rows, ...o }), FIN));
  assert.deepEqual(bad([ok, { employee_id: EMP.pct, amount: 0 }, { employee_id: EMP.mgr, amount: 1000 }]),
    [400, '«Процентов Тест»: Сумма — число больше нуля.']);
  assert.deepEqual(bad([ok, { employee_id: EMP.pct, amount: 'abc' }]), [400, '«Процентов Тест»: Сумма — число больше нуля.']);
  assert.deepEqual(bad([ok, { employee_id: EMP.pct }]), [400, '«Процентов Тест»: Сумма — число больше нуля.']);
  assert.deepEqual(bad([{ employee_id: EMP.usd, amount: 100 }, { employee_id: EMP.fixed, amount: 10.5 }], { currency: 'USD', rate: 12000 }),
    [400, '«Окладов Тест»: Доллары — целое число.']);
  assert.deepEqual(bad([ok, { employee_id: 999, amount: 1000 }]), [404, 'Строка 2: Сотрудник не найден.']);
  assert.deepEqual(bad([ok, { employee_id: String(EMP.pct), amount: 1000 }]), [400, 'Строка 2: Сотрудник не найден.'], 'id — только целое');
  assert.deepEqual(bad([null, ok]), [400, 'Строка 1: Сотрудник не найден.']);
  assert.deepEqual(bad([ok, 5]), [400, 'Строка 2: Сотрудник не найден.']);
  assert.equal(payoutCount(db), 0, 'ни одной операции');
  assert.equal(payoutLogs(db).length, 0, 'ни одной записи журнала');
  db.close();
});

test('«Выдать зарплату»: один сотрудник дважды — отказ с его именем', () => {
  const { db, PM } = seed();
  const rows = [{ employee_id: EMP.fixed, amount: 1000 }, { employee_id: EMP.pct, amount: 1000 }, { employee_id: EMP.fixed, amount: 2000 }];
  assert.deepEqual(status(() => payrollPayoutsCreate(db, batchOf(PM, { rows }), FIN)), [400, '«Окладов Тест»: Сотрудник в списке дважды.']);
  assert.equal(payoutCount(db), 0);
  assert.equal(payoutLogs(db).length, 0);
  db.close();
});

test('«Выдать зарплату»: в списке от 1 до 200 сотрудников', () => {
  const { db, PM } = seed();
  for (const rows of [[], undefined, null, 'x', { employee_id: EMP.fixed, amount: 1 }]) {
    assert.deepEqual(status(() => payrollPayoutsCreate(db, batchOf(PM, { rows }), FIN)), [400, BATCH_EMPTY], JSON.stringify(rows));
  }
  const u = db.prepare("INSERT INTO users (id, username, password_hash, full_name, role, is_active) VALUES (?, ?, 'x', ?, 'nurse', 1)");
  const many = [];
  for (let i = 0; i < 201; i++) { u.run(1000 + i, 'n' + i, 'Сотрудник ' + i); many.push({ employee_id: 1000 + i, amount: 1000 }); }
  assert.deepEqual(status(() => payrollPayoutsCreate(db, batchOf(PM, { rows: many }), FIN)), [400, BATCH_TOO_MANY]);
  assert.equal(payoutCount(db), 0);
  const r = payrollPayoutsCreate(db, batchOf(PM, { rows: many.slice(0, 200) }), FIN);
  assert.deepEqual({ count: r.count, total: r.total }, { count: 200, total: 200000 });
  assert.equal(payoutCount(db), 200);
  assert.equal(payoutLogs(db).length, 200);
  db.close();
});

test('«Выдать зарплату»: премия — только на вкладке «Зарплата»; неизвестный вид — отказ', () => {
  const { db, PM } = seed();
  const rows = [{ employee_id: EMP.fixed, amount: 1000 }];
  assert.deepEqual(status(() => payrollPayoutsCreate(db, batchOf(PM, { type: 'bonus', rows }), FIN)), [400, BATCH_BONUS]);
  for (const type of ['loan', '', null, undefined, ['salary']]) {
    assert.deepEqual(status(() => payrollPayoutsCreate(db, batchOf(PM, { type, rows }), FIN)),
      [400, 'Тип выплаты — аванс, заработная плата или поощрение.'], JSON.stringify(type));
  }
  assert.equal(payoutCount(db), 0);
  db.close();
});

test('«Выдать зарплату»: только администратор и финансист — кассиру и врачу 403, без входа 401', () => {
  const { db, PM } = seed();
  const call = (u) => payrollPayoutsCreate(db, batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 }] }), u);
  assert.deepEqual(status(() => call(CASHIER)), [403, 'Раздел «Финансы» вам не выдан.']);
  assert.deepEqual(status(() => call(DOCTOR)), [403, 'Раздел «Финансы» вам не выдан.']);
  assert.deepEqual(status(() => call(null)), [401, 'Войдите в систему.']);
  assert.equal(payoutCount(db), 0, 'отказ ничего не записал');
  assert.equal(call(CASHIER_FIN).count, 1, 'кассир с доп. ролью «Финансы» — может');
  assert.equal(call(ADMIN).count, 1);
  assert.equal(call(FIN).count, 1);
  // и до даты начала учёта — как у одной выплаты
  db.prepare('UPDATE fin_settings SET start_day = NULL WHERE id = 1').run();
  assert.deepEqual(status(() => call(FIN)), [400, 'Сначала задайте дату начала на вкладке «Остатки денег».']);
  db.close();
});

test('«Выдать зарплату»: dry_run ничего не пишет и говорит, что Касса уйдёт в минус — как fin_entry_create', () => {
  const { db, PM } = seed();
  insertEntry(db, { day: PM + '-01', account: 'cash', currency: 'UZS', direction: 'in', amount: 1000000, kind: 'opening' }, FIN);
  const rows = [{ employee_id: EMP.fixed, amount: 600000 }, { employee_id: EMP.pct, amount: 500000 }];
  const logsBefore = db.prepare('SELECT COUNT(*) n FROM payroll_log').get().n;
  const dry = payrollPayoutsCreate(db, batchOf(PM, { rows, dry_run: true }), FIN);
  assert.deepEqual(dry, { dry_run: true, negative: [{ account: 'cash', currency: 'UZS', balance: -100000 }], implied_rate: null, rate_warning: null });
  assert.equal(payoutCount(db), 0, 'dry_run ничего не записал');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payroll_log').get().n, logsBefore, 'и в журнал тоже');
  // хватает — минуса нет; Карта (там 0) — в минусе она
  assert.deepEqual(payrollPayoutsCreate(db, batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000000 }], dry_run: true }), FIN).negative, []);
  assert.deepEqual(payrollPayoutsCreate(db, batchOf(PM, { account: 'card', rows, dry_run: true }), FIN).negative,
    [{ account: 'card', currency: 'UZS', balance: -1100000 }]);
  // dry_run проверяет так же, как настоящая запись
  assert.deepEqual(status(() => payrollPayoutsCreate(db, batchOf(PM, { rows: [rows[0], { employee_id: EMP.pct, amount: 0 }], dry_run: true }), FIN)),
    [400, '«Процентов Тест»: Сумма — число больше нуля.']);
  assert.equal(payoutCount(db), 0);
  // настоящая запись тоже называет места, ушедшие в минус (как fin_entry_create);
  // dry_run не true — запись настоящая
  const fits = payrollPayoutsCreate(db, batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 400000 }] }), FIN);
  assert.deepEqual({ count: fits.count, negative: fits.negative }, { count: 1, negative: [] });
  const r = payrollPayoutsCreate(db, batchOf(PM, { rows: [{ employee_id: EMP.pct, amount: 700000 }], dry_run: 'yes' }), FIN);
  assert.deepEqual({ count: r.count, negative: r.negative }, { count: 1, negative: [{ account: 'cash', currency: 'UZS', balance: -100000 }] });
  assert.equal(payoutCount(db), 2);
  db.close();
});

// SALARY_DISPENSE_V1 — номер запроса (request_id): ответ на «Выплатить» потерялся, человек
// жмёт ещё раз — тот же номер не платит второй раз, а возвращает записанное. Память — в
// процессе сервера (не больше 500 номеров, не дольше часа); отказ ничего не запоминает.
const REQ_BAD = 'Неверный номер запроса.';

test('«Выдать зарплату»: тот же request_id дважды — одна запись и тот же ответ; другой номер — вторая запись', () => {
  const { db, PM } = seed();
  const args = batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 }, { employee_id: EMP.pct, amount: 2000 }], request_id: 'req-AAAA_0001' });
  const first = payrollPayoutsCreate(db, args, FIN);
  assert.equal(payoutCount(db), 2);
  const again = payrollPayoutsCreate(db, args, FIN);
  assert.deepEqual(again, first, 'тот же ответ');
  assert.equal(payoutCount(db), 2, 'второй раз не записано');
  assert.equal(payoutLogs(db).length, 2, 'и в журнал тоже');
  // Проверка без записи номер не трогает: проверяет как обычно и ничего не пишет.
  const dry = payrollPayoutsCreate(db, { ...args, dry_run: true }, FIN);
  assert.equal(dry.dry_run, true);
  assert.equal(payoutCount(db), 2);
  assert.deepEqual(payrollPayoutsCreate(db, args, FIN), first, 'проверка запомненный ответ не подменила');
  assert.equal(payoutCount(db), 2);
  // Номер помнится за тем, кто его прислал: у другого человека тот же номер — новый запрос,
  // и его запись не затирает запомненное у первого.
  const admin = payrollPayoutsCreate(db, args, ADMIN);
  assert.equal(admin.count, 2);
  assert.equal(payoutCount(db), 4);
  assert.deepEqual(payrollPayoutsCreate(db, args, ADMIN), admin);
  assert.equal(payoutCount(db), 4, 'у него — тоже один раз');
  assert.deepEqual(payrollPayoutsCreate(db, args, FIN), first, 'у первого — его ответ, не чужой');
  assert.equal(payoutCount(db), 4);
  const other = payrollPayoutsCreate(db, { ...args, request_id: 'req-AAAA_0002' }, FIN);
  assert.equal(other.count, 2);
  assert.notDeepEqual(other.ids, first.ids);
  assert.equal(payoutCount(db), 6);
  assert.equal(payoutLogs(db).length, 6);
  // Без номера — как раньше: каждый вызов пишет.
  for (const request_id of [undefined, null]) payrollPayoutsCreate(db, { ...args, request_id }, FIN);
  assert.equal(payoutCount(db), 10);
  // Номер помнит своя база: в другой его нет.
  const s2 = seed();
  assert.equal(payrollPayoutsCreate(s2.db, batchOf(s2.PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 }], request_id: 'req-AAAA_0001' }), FIN).count, 1);
  assert.equal(payoutCount(s2.db), 1);
  s2.db.close();
  db.close();
});

// Номер — за теми выплатами, с которыми он пришёл: тот же номер с другими полями — 409,
// ничего не записано (окно так не шлёт: другие поля — новый номер).
test('«Выдать зарплату»: тот же request_id с другими полями — 409, записи нет; с теми же — запомненный ответ', () => {
  const { db, PM } = seed();
  const args = batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 }], request_id: 'same-id-other-args' });
  const first = payrollPayoutsCreate(db, args, FIN);
  for (const other of [
    { ...args, rows: [{ employee_id: EMP.fixed, amount: 2000 }] },
    { ...args, rows: [{ employee_id: EMP.fixed, amount: 1000 }, { employee_id: EMP.pct, amount: 1000 }] },
    { ...args, day: PM + '-01' },
    { ...args, type: 'advance' },
    { ...args, note: 'другое' },
  ]) {
    assert.deepEqual(status(() => payrollPayoutsCreate(db, other, FIN)), [409, REQ_BAD], JSON.stringify(other));
  }
  assert.equal(payoutCount(db), 1, 'ничего не записано');
  // Порядок полей и dry_run: false — те же выплаты.
  const reordered = Object.fromEntries(Object.entries(args).reverse());
  assert.deepEqual(payrollPayoutsCreate(db, { ...reordered, dry_run: false }, FIN), first);
  assert.equal(payoutCount(db), 1);
  db.close();
});

test('«Выдать зарплату»: request_id — 8–100 знаков из латиницы, цифр, «-» и «_»; иначе 400 и ничего не записано', () => {
  const { db, PM } = seed();
  const call = (request_id, o = {}) => status(() => payrollPayoutsCreate(db, batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 }], request_id, ...o }), FIN));
  for (const id of ['', 'abcdefg', 'a'.repeat(101), 'has space1', 'номер-12345', 'abc.defgh', 'abcd/efgh', 12345678, {}, ['abcdefgh'], true]) {
    assert.deepEqual(call(id), [400, REQ_BAD], JSON.stringify(id));
    assert.deepEqual(call(id, { dry_run: true }), [400, REQ_BAD], 'и у проверки ' + JSON.stringify(id));
  }
  assert.equal(payoutCount(db), 0);
  for (const id of ['abcdefgh', 'a'.repeat(100), '0b8e5c1e-3f7a-4d2b-9c6e-1a2b3c4d5e6f', 'A_b-C_d-0']) {
    assert.equal(call(id), null, id);
  }
  assert.equal(payoutCount(db), 4);
  db.close();
});

test('«Выдать зарплату»: отказ с номером ничего не запоминает — повтор с тем же номером пишет, один раз', () => {
  const { db, PM } = seed();
  const start = db.prepare('SELECT start_day FROM fin_settings WHERE id = 1').get().start_day;
  const args = batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 }], request_id: 'retry-after-refusal' });
  db.prepare('UPDATE fin_settings SET start_day = NULL WHERE id = 1').run();
  assert.deepEqual(status(() => payrollPayoutsCreate(db, args, FIN)), [400, 'Сначала задайте дату начала на вкладке «Остатки денег».']);
  db.prepare('UPDATE fin_settings SET start_day = ? WHERE id = 1').run(start);
  // Отказ строки — тоже ничего не запоминает.
  assert.deepEqual(status(() => payrollPayoutsCreate(db, { ...args, rows: [{ employee_id: EMP.fixed, amount: 0 }] }, FIN)),
    [400, '«Окладов Тест»: Сумма — число больше нуля.']);
  assert.equal(payoutCount(db), 0);
  const r = payrollPayoutsCreate(db, args, FIN);
  assert.equal(r.count, 1);
  assert.deepEqual(payrollPayoutsCreate(db, args, FIN), r);
  assert.equal(payoutCount(db), 1);
  db.close();
});

// Выплаты записаны (транзакция закрыта), а запомнить номер не вышло — ответ всё равно удача.
// Отказ (500) отпустил бы номер в окне, и следующая попытка с новым номером заплатила бы второй
// раз. Сбой здесь — structuredClone в rememberRequest: его подменяет тест, кода для теста нет.
test('«Выдать зарплату»: номер не запомнился — ответ всё равно удача, записано один раз', (t) => {
  const { db, PM } = seed();
  const args = batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 }, { employee_id: EMP.pct, amount: 2000 }], request_id: 'remember-fails' });
  const errors = t.mock.method(console, 'error', () => {});
  const clone = t.mock.method(globalThis, 'structuredClone', () => { throw new Error('память кончилась'); });
  let r;
  try { r = payrollPayoutsCreate(db, args, FIN); } finally { clone.mock.restore(); }
  assert.equal(clone.mock.callCount(), 1, 'упало именно запоминание ответа');
  const { ids, negative: _neg, ...rest } = r;
  assert.equal(ids.length, 2);
  assert.deepEqual(rest, { month: PM, count: 2, total: 3000, currency: 'UZS' });
  assert.equal(payoutCount(db), 2, 'записано один раз');
  assert.equal(payoutLogs(db).length, 2);
  assert.equal(errors.mock.callCount(), 1, 'сбой виден в журнале сервера');
  assert.match(errors.mock.calls[0].arguments.join(' '), /payroll_payouts_create.*память кончилась/);
  db.close();
});

test('«Выдать зарплату»: номера запросов — не больше 500 и не дольше часа', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { db, PM } = seed();
  const pay = (request_id) => payrollPayoutsCreate(db, batchOf(PM, { rows: [{ employee_id: EMP.fixed, amount: 1000 }], request_id }), FIN);
  pay('oldest-request');
  for (let i = 1; i <= 500; i++) pay('request-' + String(i).padStart(5, '0'));
  assert.equal(payoutCount(db), 501);
  pay('request-00500');
  pay('request-00001');
  assert.equal(payoutCount(db), 501, 'последние 500 помнит');
  pay('oldest-request');
  assert.equal(payoutCount(db), 502, 'самый старый забыт — пишет снова');
  // Час: через 59 минут помнит, через 61 — нет.
  pay('hour-request');
  t.mock.timers.tick(59 * 60 * 1000);
  pay('hour-request');
  assert.equal(payoutCount(db), 503);
  t.mock.timers.tick(2 * 60 * 1000);
  pay('hour-request');
  assert.equal(payoutCount(db), 504, 'старше часа — забыт');
  db.close();
});
