// server/services/rpc/admission-baby.js
// BABY_VITALS_V1 — лист наблюдения ребёнка в карточке его койки.
//
// Младенец лежит в стационаре как отдельный пациент (MOTHER_LINK_V1), и сестра
// ведёт по нему лист «Bemorning 7 kunlik kuzatuvi»: семь дней, в каждом дневная
// и ночная смена. Клетка листа — строка patient_vitals пациента этой
// госпитализации с днём (obs_date) и сменой (shift).
//
// Запись идёт здесь, а не через реестр /api/db: у клетки своё правило («одна
// запись на день и смену, повторное сохранение заменяет»), и в реестре его
// пришлось бы повторять в каждом экране.
//
// Возраст сервер не проверяет. Показывать ли лист, решает карточка — по той же
// границе «младше года», что и блок «Мать». Лист — обычные показатели пациента,
// и отказ «пациенту исполнился год» посреди госпитализации оборвал бы его
// ведение на ровном месте.
import { LIMITS, SHIFTS, isYmd, addDays } from '../../../public/js/shared/baby-sheet.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Тот же круг, что видит и правит «Здоровье пациента» (admission-health.js).
const ROLES = ['admin', 'registrar', 'doctor', 'nurse'];

function requireRole(user) {
  const roles = [user && user.role, ...((user && user.extra_roles) || [])].filter(Boolean);
  if (!roles.some((r) => ROLES.includes(r))) {
    throw new RpcError('Your role is not allowed to perform this action.', 403);
  }
}

const posInt = (v) => Number.isInteger(v) && v > 0;
const MAX_NOTES = 2000;

// Поля запроса save_baby_vitals; границы — общие с формой (shared/baby-sheet.js).
const FIELDS = Object.keys(LIMITS);

// Колонки клетки листа — одни и те же в ответе admission_health и save_baby_vitals.
const SHEET_COLS = `pv.id, pv.obs_date, pv.shift, pv.temp_c, pv.bp_sys, pv.bp_dia, pv.pulse_bpm, pv.resp_rate,
       pv.spo2, pv.weight_kg, pv.pain_score, pv.notes, pv.recorded_at, u.full_name AS recorded_by_name`;

// Первый день, который может попасть в лист этой госпитализации. Дата
// поступления в базе — по UTC, а лист ведут по местному календарю, и поступивший
// до 08:00 относится к ночи предыдущего дня: сутки запаса закрывают и то, и другое.
const sheetStart = (adm) => addDays(String(adm.admitted_at).slice(0, 10), -1);

function loadAdmission(db, id) {
  if (!posInt(id)) throw new RpcError('admission_id must be a positive integer.', 400);
  const a = db.prepare('SELECT id, patient_id, admitted_at, status FROM admissions WHERE id = ?').get(id);
  if (!a) throw new RpcError('Госпитализация не найдена.', 404);
  return a;
}

// Клетки листа пациента за эту госпитализацию — для admission_health.
// adm — строка admissions с patient_id и admitted_at.
export function loadBabySheet(db, adm) {
  return db.prepare(`
    SELECT ${SHEET_COLS}
      FROM patient_vitals pv LEFT JOIN users u ON u.id = pv.recorded_by
     WHERE pv.patient_id = ? AND pv.obs_date IS NOT NULL AND pv.obs_date >= ?
     ORDER BY pv.obs_date, pv.shift`).all(adm.patient_id, sheetStart(adm));
}

function cleanNumber(v, key) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new RpcError(key + ' must be a number.', 400);
  const lim = LIMITS[key];
  if (lim.integer && !Number.isInteger(v)) throw new RpcError(key + ' must be a whole number.', 400);
  if (v < lim.min || v > lim.max) throw new RpcError(`${key}: допустимо ${lim.min}–${lim.max}.`, 400);
  return v;
}

// Записать клетку листа: одна запись на день и смену. Повторное сохранение
// заменяет клетку целиком — форма открывается с прежними значениями, и убранное
// из неё поле должно исчезнуть. Сохранение без единого показателя удаляет
// существующую клетку (так исправляют запись «не в тот день»), а новую пустую
// не создаёт.
export function saveBabyVitals(db, args, user) {
  requireRole(user);
  const a = args || {};
  const adm = loadAdmission(db, a.admission_id);

  if (!isYmd(a.obs_date)) throw new RpcError('obs_date must be YYYY-MM-DD.', 400);
  if (!SHIFTS.includes(a.shift)) throw new RpcError("shift must be 'day' or 'night'.", 400);
  if (a.obs_date < sheetStart(adm)) throw new RpcError('День наблюдения раньше поступления.', 400);
  // «Завтра» по UTC допускаем: местный календарь клиники может опережать UTC.
  const today = db.prepare("SELECT strftime('%Y-%m-%d','now') d").get().d;
  if (a.obs_date > addDays(today, 1)) throw new RpcError('День наблюдения не может быть в будущем.', 400);

  const v = {};
  for (const k of FIELDS) v[k] = cleanNumber(a[k], k);
  let notes = null;
  if (a.notes != null) {
    if (typeof a.notes !== 'string') throw new RpcError('notes must be a string.', 400);
    notes = a.notes.trim() || null;
    if (notes && notes.length > MAX_NOTES) throw new RpcError('notes is too long.', 400);
  }
  const empty = FIELDS.every((k) => v[k] === null);

  return db.transaction(() => {
    const cell = db.prepare('SELECT id FROM patient_vitals WHERE patient_id = ? AND obs_date = ? AND shift = ?')
      .get(adm.patient_id, a.obs_date, a.shift);
    if (empty) {
      if (!cell) throw new RpcError('Заполните хотя бы один показатель.', 400);
      db.prepare('DELETE FROM patient_vitals WHERE id = ?').run(cell.id);
      return { deleted: true, obs_date: a.obs_date, shift: a.shift };
    }
    const values = [v.temp_c, v.bp_sys, v.bp_dia, v.pulse_bpm, v.resp_rate, v.spo2,
      v.weight_g === null ? null : v.weight_g / 1000, v.pain_score, notes, (user && user.id) || null];
    let id;
    if (cell) {
      db.prepare(`
        UPDATE patient_vitals
           SET temp_c = ?, bp_sys = ?, bp_dia = ?, pulse_bpm = ?, resp_rate = ?, spo2 = ?,
               weight_kg = ?, pain_score = ?, notes = ?, recorded_by = ?,
               recorded_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id = ?`).run(...values, cell.id);
      id = cell.id;
    } else {
      id = db.prepare(`
        INSERT INTO patient_vitals (patient_id, obs_date, shift, temp_c, bp_sys, bp_dia, pulse_bpm, resp_rate, spo2,
                                    weight_kg, pain_score, notes, recorded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(adm.patient_id, a.obs_date, a.shift, ...values).lastInsertRowid;
    }
    return db.prepare(`
      SELECT ${SHEET_COLS}
        FROM patient_vitals pv LEFT JOIN users u ON u.id = pv.recorded_by
       WHERE pv.id = ?`).get(id);
  })();
}
