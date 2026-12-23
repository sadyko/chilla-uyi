// server/services/rpc/baby-hourly.js
// BABY_HOURLY_V1 — почасовой лист наблюдения ребёнка.
//
// Когда у ребёнка есть проблемы, сестра ведёт по нему лист «по часам»: вес,
// кормление грудью и смесью, температура, билирубин, моча, стул, купание, смена
// памперса, фотолампа. Запись листа — строка baby_hourly_obs (миграция 108):
// одна на госпитализацию, календарный день и час; показатели часа — JSON.
//
// Состав строк описан в public/js/shared/baby-hourly.js; этим же описанием здесь
// проверяется запрос. Сервер браузеру не верит: значения проходят ту же проверку
// второй раз, и в запись попадает только то, что лист знает.
//
// Запись идёт здесь, а не через реестр /api/db: у клетки своё правило («одна
// запись на день и час, повторное сохранение заменяет, пустое — удаляет»).
//
// Возраст сервер не проверяет — как и у листа «7 kunlik kuzatuv»
// (admission-baby.js): показывать ли лист, решает карточка.
import { cleanHourly } from '../../../public/js/shared/baby-hourly.js';
import { isYmd, addDays } from '../../../public/js/shared/baby-sheet.js';
import { motherName } from './admission-forms.js';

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

function loadAdmission(db, id) {
  if (!posInt(id)) throw new RpcError('admission_id must be a positive integer.', 400);
  const a = db.prepare(`
    SELECT a.id, a.patient_id, a.admitted_at, a.discharged_at,
           p.full_name AS patient_name, p.date_of_birth AS birth_date,
           b.code AS bed, w.name AS ward
      FROM admissions a
      LEFT JOIN patients p ON p.id = a.patient_id
      LEFT JOIN beds b ON b.id = a.bed_id
      LEFT JOIN wards w ON w.id = COALESCE(b.ward_id, a.ward_id)
     WHERE a.id = ?`).get(id);
  if (!a) throw new RpcError('Госпитализация не найдена.', 404);
  return a;
}

const CELL_COLS = 'o.id, o.obs_date, o.hour, o.data, o.recorded_at, u.full_name AS recorded_by_name';
const CELL_FROM = 'baby_hourly_obs o LEFT JOIN users u ON u.id = o.recorded_by';

function parseRow(row) {
  let data = {};
  try { data = JSON.parse(row.data) || {}; } catch { data = {}; }
  return { ...row, data };
}

// Лист госпитализации целиком (сутки листает карточка) и то, что печать берёт
// из системы: имя, дата рождения, мать, палата.
export function babyHourly(db, args, user) {
  requireRole(user);
  const adm = loadAdmission(db, args && args.admission_id);
  const cells = db.prepare(`SELECT ${CELL_COLS} FROM ${CELL_FROM} WHERE o.admission_id = ? ORDER BY o.obs_date, o.hour`)
    .all(adm.id).map(parseRow);
  return {
    cells,
    context: {
      patient_id: adm.patient_id,
      patient_name: adm.patient_name || null,
      birth_date: adm.birth_date || null,
      mother_name: motherName(db, adm.patient_id),
      admitted_at: adm.admitted_at || null,
      discharged_at: adm.discharged_at || null,
      ward: adm.ward || null,
      bed: adm.bed || null,
    },
  };
}

// Отказ проверки — человеку, по-русски: его показывает всплывающее сообщение.
function refusal(e) {
  switch (e.code) {
    case 'range':   return `${e.field}: допустимо ${e.min}–${e.max}.`;
    case 'integer': return `${e.field}: нужно целое число.`;
    case 'number':  return `${e.field}: нужно число.`;
    default:        return `${e.field}: недопустимое значение.`;
  }
}

// Записать час. Повторное сохранение заменяет запись целиком — форма открывается
// с прежними значениями, и снятая в ней галочка должна исчезнуть. Сохранение без
// единого показателя удаляет существующую запись (так исправляют «не в тот
// час»), а новую пустую не создаёт.
export function saveBabyHourly(db, args, user) {
  requireRole(user);
  const a = args || {};
  const adm = loadAdmission(db, a.admission_id);

  if (!isYmd(a.obs_date)) throw new RpcError('obs_date must be YYYY-MM-DD.', 400);
  if (!Number.isInteger(a.hour) || a.hour < 0 || a.hour > 23) throw new RpcError('hour must be a whole number from 0 to 23.', 400);
  // Дата поступления в базе — по UTC, а лист ведут по местному календарю, и его
  // сутки начинаются в 08:00: сутки запаса закрывают и то, и другое.
  if (a.obs_date < addDays(String(adm.admitted_at).slice(0, 10), -1)) throw new RpcError('Час наблюдения раньше поступления.', 400);
  // «Завтра» по UTC допускаем: местный календарь клиники может опережать UTC.
  const today = db.prepare("SELECT strftime('%Y-%m-%d','now') d").get().d;
  if (a.obs_date > addDays(today, 1)) throw new RpcError('Час наблюдения не может быть в будущем.', 400);

  const { data, error } = cleanHourly(a.data);
  if (error) throw new RpcError(refusal(error), 400);
  const empty = !Object.keys(data).length;

  return db.transaction(() => {
    const cell = db.prepare('SELECT id FROM baby_hourly_obs WHERE admission_id = ? AND obs_date = ? AND hour = ?')
      .get(adm.id, a.obs_date, a.hour);
    if (empty) {
      if (!cell) throw new RpcError('Заполните хотя бы одно поле.', 400);
      db.prepare('DELETE FROM baby_hourly_obs WHERE id = ?').run(cell.id);
      return { deleted: true, obs_date: a.obs_date, hour: a.hour };
    }
    const json = JSON.stringify(data);
    const uid = (user && user.id) || null;
    let id;
    if (cell) {
      db.prepare(`
        UPDATE baby_hourly_obs
           SET data = ?, recorded_by = ?, recorded_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id = ?`).run(json, uid, cell.id);
      id = cell.id;
    } else {
      id = db.prepare('INSERT INTO baby_hourly_obs (admission_id, obs_date, hour, data, recorded_by) VALUES (?, ?, ?, ?, ?)')
        .run(adm.id, a.obs_date, a.hour, json, uid).lastInsertRowid;
    }
    return parseRow(db.prepare(`SELECT ${CELL_COLS} FROM ${CELL_FROM} WHERE o.id = ?`).get(id));
  })();
}
