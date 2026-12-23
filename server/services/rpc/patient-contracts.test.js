// server/services/rpc/patient-contracts.test.js
// PATIENT_CONTRACTS_V1 — договоры пациента: список, оформление, удаление.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { patientContracts, savePatientContract, deletePatientContract } from './patient-contracts.js';

const ADMIN = { id: 1, role: 'admin' };
const REG = { id: 2, role: 'registrar' };
const NURSE = { id: 3, role: 'nurse' };
const LAB = { id: 4, role: 'lab' };
const HELPER = { id: 5, role: 'lab', extra_roles: ['registrar'] };

const FULL = 1, BARE = 2;

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, role, full_name, specialty, is_active) VALUES
    (1,'adm','x','admin','Админ','',1),(2,'reg','x','registrar','Регистратор Малика','',1),(3,'n','x','nurse','Сестра','',1),
    (4,'l','x','lab','Лаборант','',1),(5,'h','x','lab','Помощник','',1)`).run();
  db.prepare(`INSERT INTO patients (id, mrn, full_name, phone, address, national_id, passport_number, passport_issued_by) VALUES
    (1,'P-1','Алиева Мадина Рустамовна','+998 90 000 00 11','г. Ташкент, ул. Навои, 5','31234567890123','AB1234567','ИИБ Юнусабадского района'),
    (2,'P-2','Каримова Нигора','','','','','')`).run();
  return db;
}
const refused = (fn, re, status = 400) => assert.throws(fn, (e) => { assert.match(e.message, re); assert.equal(e.status, status); return true; });
const ARGS = { patient_id: FULL, signed_at: '2026-11-16', period_from: '2026-11-16', period_to: '2026-12-05', amount: 1500000 };

test('пока договоров нет — пустой список', () => {
  const db = seed();
  assert.deepEqual(patientContracts(db, { patient_id: FULL }, REG), { contracts: [] });
});

test('оформление: номер по порядку, снимок данных заказчика из карты, автор', () => {
  const db = seed();
  const c = savePatientContract(db, ARGS, REG);
  assert.equal(c.contract_no, 1);
  assert.equal(c.patient_id, FULL);
  assert.equal(c.signed_at, '2026-11-16');
  assert.equal(c.period_from, '2026-11-16');
  assert.equal(c.period_to, '2026-12-05');
  assert.equal(c.amount, 1500000);
  assert.equal(c.full_name, 'Алиева Мадина Рустамовна');
  assert.equal(c.passport_number, 'AB1234567');
  assert.equal(c.passport_issued_by, 'ИИБ Юнусабадского района');
  assert.equal(c.national_id, '31234567890123');
  assert.equal(c.address, 'г. Ташкент, ул. Навои, 5');
  assert.equal(c.phone, '+998 90 000 00 11');
  assert.equal(c.created_by_name, 'Регистратор Малика');
  assert.match(c.created_at, /^\d{4}-\d{2}-\d{2}T/);
  // Второй — следующий номер; у другого пациента — продолжение той же нумерации.
  assert.equal(savePatientContract(db, { ...ARGS, signed_at: '2026-12-06' }, REG).contract_no, 2);
  assert.equal(savePatientContract(db, { patient_id: BARE, signed_at: '2026-12-06' }, REG).contract_no, 3);
  const list = patientContracts(db, { patient_id: FULL }, NURSE).contracts;
  assert.deepEqual(list.map((x) => x.contract_no), [2, 1], 'новые сверху');
  assert.equal(patientContracts(db, { patient_id: BARE }, NURSE).contracts.length, 1);
});

test('данные, введённые при оформлении, идут в договор и — по умолчанию — в карту пациента', () => {
  const db = seed();
  const c = savePatientContract(db, { patient_id: BARE, signed_at: '2026-11-16', passport_number: 'AC 7654321', passport_issued_by: 'ИИБ Чиланзарского района',
    national_id: '41234567890123', address: 'г. Ташкент, Чиланзар', phone: '+998 93 000 11 22' }, REG);
  assert.equal(c.passport_number, 'AC 7654321');
  assert.equal(c.full_name, 'Каримова Нигора', 'имя — из карты, его не набирают');
  const p = db.prepare('SELECT passport_number, passport_issued_by, national_id, address, phone FROM patients WHERE id = ?').get(BARE);
  assert.deepEqual(p, { passport_number: 'AC 7654321', passport_issued_by: 'ИИБ Чиланзарского района', national_id: '41234567890123', address: 'г. Ташкент, Чиланзар', phone: '+998 93 000 11 22' });
  // update_patient: false — карта остаётся как была; пустое значение карту не стирает.
  savePatientContract(db, { patient_id: FULL, signed_at: '2026-11-16', passport_number: 'ZZ0000000', update_patient: false }, REG);
  assert.equal(db.prepare('SELECT passport_number FROM patients WHERE id = ?').get(FULL).passport_number, 'AB1234567');
  savePatientContract(db, { patient_id: FULL, signed_at: '2026-11-16', passport_number: '', address: '' }, REG);
  assert.equal(db.prepare('SELECT passport_number FROM patients WHERE id = ?').get(FULL).passport_number, 'AB1234567');
});

test('отказы: пациент, даты, срок задом наперёд, стоимость, длина', () => {
  const db = seed();
  refused(() => savePatientContract(db, { ...ARGS, patient_id: 99 }, REG), /не найден/, 404);
  refused(() => savePatientContract(db, { ...ARGS, patient_id: 'x' }, REG), /patient_id/);
  refused(() => savePatientContract(db, { ...ARGS, signed_at: '16.11.2026' }, REG), /Дата договора/);
  refused(() => savePatientContract(db, { ...ARGS, signed_at: '' }, REG), /Дата договора/);
  refused(() => savePatientContract(db, { ...ARGS, period_from: '2026-02-31' }, REG), /Срок/);
  refused(() => savePatientContract(db, { ...ARGS, period_from: '2026-12-10', period_to: '2026-12-05' }, REG), /раньше начала/);
  refused(() => savePatientContract(db, { ...ARGS, amount: -1 }, REG), /Стоимость/);
  refused(() => savePatientContract(db, { ...ARGS, amount: 'много' }, REG), /Стоимость/);
  refused(() => savePatientContract(db, { ...ARGS, amount: 1e12 }, REG), /Стоимость/);
  refused(() => savePatientContract(db, { ...ARGS, address: 'x'.repeat(301) }, REG), /длинн/);
  refused(() => savePatientContract(db, { ...ARGS, passport_number: 5 }, REG), /passport_number/);
  // Стоимость «1 500 000» строкой — принимается как число.
  assert.equal(savePatientContract(db, { ...ARGS, amount: '1 500 000' }, REG).amount, 1500000);
  assert.equal(savePatientContract(db, { ...ARGS, amount: '' }, REG).amount, null);
  assert.equal(patientContracts(db, { patient_id: FULL }, REG).contracts.length, 2);
});

test('права: смотреть могут все, кто открывает карту; оформлять и удалять — регистратура и администратор', () => {
  const db = seed();
  refused(() => savePatientContract(db, ARGS, NURSE), /not allowed/, 403);
  refused(() => savePatientContract(db, ARGS, LAB), /not allowed/, 403);
  refused(() => savePatientContract(db, ARGS, null), /not allowed/, 403);
  refused(() => patientContracts(db, { patient_id: FULL }, LAB), /not allowed/, 403);
  const c = savePatientContract(db, ARGS, HELPER);   // дополнительная роль регистратора
  assert.equal(c.created_by_name, 'Помощник');
  patientContracts(db, { patient_id: FULL }, NURSE);
  refused(() => deletePatientContract(db, { id: c.id }, NURSE), /not allowed/, 403);
  assert.deepEqual(deletePatientContract(db, { id: c.id }, ADMIN), { deleted: true, id: c.id });
  refused(() => deletePatientContract(db, { id: c.id }, ADMIN), /не найден/, 404);
  assert.deepEqual(patientContracts(db, { patient_id: FULL }, REG).contracts, []);
});
