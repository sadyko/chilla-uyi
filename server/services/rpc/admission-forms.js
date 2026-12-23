// server/services/rpc/admission-forms.js
// ADMISSION_FORMS_V1 — документы госпитализации.
//
// После поступления сестра заполняет бланк: на ребёнка — «Справка о состоянии
// ребёнка», на мать — «Чек-лист состояния после родов». Документ хранится при
// госпитализации, один каждого вида (миграция 107), а его поля — одним JSON.
//
// Состав бланков описан в public/js/shared/admission-forms.js; этим же описанием
// здесь проверяется запрос. Сервер браузеру не верит: значения проходят ту же
// проверку второй раз, и в документ попадает только то, что бланк знает.
//
// Запись идёт здесь, а не через реестр /api/db: у документа своё правило («один
// на госпитализацию, номер выдаётся при первом сохранении и больше не меняется»),
// и в реестре его пришлось бы повторять в каждом экране.
//
// Какой вид документа положен пациенту, сервер не решает. Это делает карточка —
// по той же границе «младше года», что и блок «Мать» (см. BABY_VITALS_V1: отказ
// «пациенту исполнился год» посреди госпитализации оборвал бы ведение документа).
import { FORMS, cleanFormData, isYmd } from '../../../public/js/shared/admission-forms.js';
import { parentLinksOf, pickMother } from '../../../public/js/shared/mother-link.js';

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
    SELECT a.id, a.patient_id, a.admitted_at, a.discharged_at, a.status,
           p.full_name AS patient_name, p.date_of_birth AS birth_date, p.gender,
           b.code AS bed, w.name AS ward
      FROM admissions a
      LEFT JOIN patients p ON p.id = a.patient_id
      LEFT JOIN beds b ON b.id = a.bed_id
      LEFT JOIN wards w ON w.id = COALESCE(b.ward_id, a.ward_id)
     WHERE a.id = ?`).get(id);
  if (!a) throw new RpcError('Госпитализация не найдена.', 404);
  return a;
}

// Мать пациента — по тем же правилам, что и блок «Мать» в карточке койки
// (shared/mother-link.js): связь лежит в общей таблице родственников.
// Экспортируется: её же печатает почасовой лист ребёнка (BABY_HOURLY_V1).
export function motherName(db, patientId) {
  const rows = db.prepare(`
    SELECT id, patient_id_a, patient_id_b, relation_type FROM patient_relationships
     WHERE patient_id_a = ? OR patient_id_b = ? ORDER BY id`).all(patientId, patientId);
  const parents = parentLinksOf(rows, patientId)
    .map((l) => ({ ...l, ...(db.prepare('SELECT full_name, gender FROM patients WHERE id = ?').get(l.id) || {}) }))
    .filter((l) => l.full_name);
  const mother = pickMother(parents);
  return mother ? mother.full_name : null;
}

const FORM_COLS = `f.id, f.admission_id, f.kind, f.doc_no, f.doc_date, f.data, f.created_at, f.updated_at,
       cu.full_name AS created_by_name, uu.full_name AS updated_by_name`;
const FORM_FROM = `admission_forms f
       LEFT JOIN users cu ON cu.id = f.created_by
       LEFT JOIN users uu ON uu.id = f.updated_by`;

function parseRow(row) {
  let data = {};
  try { data = JSON.parse(row.data) || {}; } catch { data = {}; }
  return { ...row, data };
}

// Документы госпитализации и всё, что бланк берёт из системы, а не с клавиатуры.
export function admissionForms(db, args, user) {
  requireRole(user);
  const adm = loadAdmission(db, args && args.admission_id);
  const forms = db.prepare(`SELECT ${FORM_COLS} FROM ${FORM_FROM} WHERE f.admission_id = ? ORDER BY f.id`).all(adm.id).map(parseRow);
  return {
    forms,
    context: {
      patient_id: adm.patient_id,
      patient_name: adm.patient_name || null,
      birth_date: adm.birth_date || null,
      gender: adm.gender || null,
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
    case 'range':     return `${e.field}: допустимо ${e.min}–${e.max}.`;
    case 'integer':   return `${e.field}: нужно целое число.`;
    case 'number':    return `${e.field}: нужно число.`;
    case 'time':      return `${e.field}: время в формате ЧЧ:ММ.`;
    case 'datetime':  return `${e.field}: проверьте дату и время.`;
    case 'bp_pair':   return `${e.field}: укажите оба числа давления.`;
    case 'text_long': return `${e.field}: слишком длинный текст.`;
    case 'text':      return `${e.field}: нужен текст.`;
    default:          return `${e.field}: недопустимое значение.`;
  }
}

// Сохранить документ. Первое сохранение создаёт его и выдаёт номер — следующий
// по порядку в пределах вида; повторное заменяет поля целиком (форма открывается
// с прежними значениями, и убранное из неё поле должно исчезнуть), а номер и
// автор создания остаются прежними.
export function saveAdmissionForm(db, args, user) {
  requireRole(user);
  const a = args || {};
  const adm = loadAdmission(db, a.admission_id);
  if (typeof a.kind !== 'string' || !FORMS[a.kind]) throw new RpcError('kind is not a known form.', 400);
  if (!isYmd(a.doc_date)) throw new RpcError('doc_date must be YYYY-MM-DD.', 400);

  const { data, error } = cleanFormData(a.kind, a.data);
  if (error) throw new RpcError(refusal(error), 400);
  if (!Object.keys(data).length) throw new RpcError('Заполните хотя бы одно поле.', 400);

  const json = JSON.stringify(data);
  const uid = (user && user.id) || null;
  return db.transaction(() => {
    const existing = db.prepare('SELECT id FROM admission_forms WHERE admission_id = ? AND kind = ?').get(adm.id, a.kind);
    let id;
    if (existing) {
      db.prepare(`
        UPDATE admission_forms
           SET data = ?, doc_date = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id = ?`).run(json, a.doc_date, uid, existing.id);
      id = existing.id;
    } else {
      const no = db.prepare('SELECT COALESCE(MAX(doc_no), 0) + 1 AS n FROM admission_forms WHERE kind = ?').get(a.kind).n;
      id = db.prepare(`
        INSERT INTO admission_forms (admission_id, kind, doc_no, doc_date, data, created_by, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(adm.id, a.kind, no, a.doc_date, json, uid, uid).lastInsertRowid;
    }
    return parseRow(db.prepare(`SELECT ${FORM_COLS} FROM ${FORM_FROM} WHERE f.id = ?`).get(id));
  })();
}
