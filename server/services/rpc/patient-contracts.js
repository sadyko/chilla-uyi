// server/services/rpc/patient-contracts.js
// PATIENT_CONTRACTS_V1 — договоры пациента (вкладка «Договоры» карты пациента).
//
// Подписанный договор — событие со своей датой (день подписания), сроком
// оказания услуг, стоимостью и данными заказчика на тот день. Данные заказчика
// хранятся снимком: карту потом могут править, а повторная печать обязана
// выдать то, что подписали. Что ввели при оформлении (паспорт, ПИНФЛ, адрес,
// телефон), по умолчанию уходит и в карту пациента: договор — обычно первое
// место, где эти данные вообще появляются.
//
// Номер договора — сквозной по клинике, как в бумажном журнале. Запись идёт
// здесь, а не через реестр /api/db: у номера своё правило, а снимок и правка
// карты должны лечь одной транзакцией.
import { hasAnyRole } from '../roles.js';
import { isYmd } from '../../../public/js/shared/admission-forms.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Смотреть — все, кто открывает карту пациента; оформлять и удалять — те, кто
// работает с пациентом за стойкой.
const ROLES_VIEW = ['admin', 'registrar', 'cashier', 'doctor', 'nurse'];
const ROLES_EDIT = ['admin', 'registrar', 'cashier'];
function requireRole(user, roles) {
  if (!hasAnyRole(user, roles)) throw new RpcError('Your role is not allowed to perform this action.', 403);
}

const posInt = (v) => Number.isInteger(v) && v > 0;
const MAX_AMOUNT = 1e11;
// Поля заказчика, которые оформляющий может уточнить; предел — от опечаток «залип клавиш».
const PARTY_FIELDS = { passport_number: 200, passport_issued_by: 200, national_id: 200, address: 300, phone: 200 };

const COLS = `c.id, c.patient_id, c.contract_no, c.signed_at, c.period_from, c.period_to, c.amount, c.full_name,
       c.passport_number, c.passport_issued_by, c.national_id, c.address, c.phone, c.created_at, c.created_by,
       u.full_name AS created_by_name`;
const FROM = 'patient_contracts c LEFT JOIN users u ON u.id = c.created_by';

function loadPatient(db, id) {
  if (!posInt(id)) throw new RpcError('patient_id must be a positive integer.', 400);
  const p = db.prepare('SELECT id, full_name, passport_number, passport_issued_by, national_id, address, phone FROM patients WHERE id = ?').get(id);
  if (!p) throw new RpcError('Пациент не найден.', 404);
  return p;
}

export function patientContracts(db, args, user) {
  requireRole(user, ROLES_VIEW);
  const p = loadPatient(db, args && args.patient_id);
  return { contracts: db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE c.patient_id = ? ORDER BY c.id DESC`).all(p.id) };
}

// Пустое — нет даты; иначе — настоящая 'YYYY-MM-DD'.
function cleanDate(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (!isYmd(v)) throw new RpcError(label, 400);
  return v;
}

function cleanAmount(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v.replace(/\s/g, '').replace(',', '.')) : (typeof v === 'number' ? v : NaN);
  if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT) throw new RpcError('Стоимость: укажите сумму в сумах.', 400);
  return n;
}

/** Оформить договор: номер по порядку, снимок данных заказчика, при желании — правка карты. */
export function savePatientContract(db, args, user) {
  requireRole(user, ROLES_EDIT);
  const a = args || {};
  const p = loadPatient(db, a.patient_id);

  if (!isYmd(a.signed_at)) throw new RpcError('Дата договора: укажите день подписания.', 400);
  const from = cleanDate(a.period_from, 'Срок оказания услуг: проверьте даты.');
  const to = cleanDate(a.period_to, 'Срок оказания услуг: проверьте даты.');
  if (from && to && to < from) throw new RpcError('Срок оказания услуг: окончание раньше начала.', 400);
  const amount = cleanAmount(a.amount);

  // Данные заказчика: что не передали — берём из карты как есть.
  const party = {};
  for (const [k, max] of Object.entries(PARTY_FIELDS)) {
    const v = a[k];
    if (v === undefined || v === null) { party[k] = String(p[k] || ''); continue; }
    if (typeof v !== 'string') throw new RpcError(`${k} must be a string.`, 400);
    const s = v.trim();
    if (s.length > max) throw new RpcError(`Слишком длинное значение: ${k}.`, 400);
    party[k] = s;
  }
  const updatePatient = a.update_patient !== false;
  const uid = (user && user.id) || null;

  return db.transaction(() => {
    if (updatePatient) {
      // В карту уходит только непустое и отличающееся: пустым полем карту не стирают.
      const sets = [], vals = [];
      for (const k of Object.keys(PARTY_FIELDS)) {
        if (party[k] && party[k] !== String(p[k] || '')) { sets.push(`${k} = ?`); vals.push(party[k]); }
      }
      if (sets.length) db.prepare(`UPDATE patients SET ${sets.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?`).run(...vals, p.id);
    }
    const no = db.prepare('SELECT COALESCE(MAX(contract_no), 0) + 1 AS n FROM patient_contracts').get().n;
    const id = db.prepare(`
      INSERT INTO patient_contracts (patient_id, contract_no, signed_at, period_from, period_to, amount, full_name,
                                     passport_number, passport_issued_by, national_id, address, phone, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(p.id, no, a.signed_at, from, to, amount, String(p.full_name || ''),
        party.passport_number, party.passport_issued_by, party.national_id, party.address, party.phone, uid).lastInsertRowid;
    return db.prepare(`SELECT ${COLS} FROM ${FROM} WHERE c.id = ?`).get(id);
  })();
}

export function deletePatientContract(db, args, user) {
  requireRole(user, ROLES_EDIT);
  const id = args && args.id;
  if (!posInt(id)) throw new RpcError('id must be a positive integer.', 400);
  const r = db.prepare('DELETE FROM patient_contracts WHERE id = ?').run(id);
  if (!r.changes) throw new RpcError('Договор не найден.', 404);
  return { deleted: true, id };
}
