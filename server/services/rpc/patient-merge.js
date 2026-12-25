// EASYMED_REVIEW client-shell-1 — «Пациенты → Дубликаты → Объединить».
//
// Раньше слияние делал браузер: отдельный запрос /api/db на каждую таблицу, без
// транзакции. Реестр отказывал в каждой перезаписи patient_id, код шёл дальше,
// удаление дубликата падало 409 — а связи родственников к тому времени уже
// переехали. Карта оставалась объединённой наполовину. Девяти таблиц со ссылкой
// на пациента в списке браузера не было вовсе.
//
// Здесь всё одной транзакцией:
//   • каждая таблица со ссылкой на patients — по самой базе (PRAGMA
//     foreign_key_list): новая таблица из будущей миграции попадает сюда сама;
//   • родственники (patient_relationships) пересобираются: пара лежит меньшим id
//     вперёд (shared/mother-link.js), одна пара — одна строка, связи карты с
//     самой собой нет; у основной карты её собственная связь остаётся;
//   • опекун «самого себя», получившийся из связи основной карты с дубликатом,
//     удаляется;
//   • звонок Cust Dev — один на пациента и день оплаты: если он есть у двух карт
//     за один день, остаётся последний по времени;
//   • показатели листа наблюдения — одна запись на пациента, день и смену: если у
//     двух карт есть запись за одни и те же день и смену, слияние отказывает
//     (409) — какую из двух медицинских записей оставить, решает человек;
//   • дубликаты удаляются.
// Любая ошибка — откат: обе карты остаются как были.
//
// Только администратор: удалять карты пациентов может только он (реестр
// /api/db, patients.delete).
import { hasAnyRole } from '../roles.js';
import { relationshipRow } from '../../../public/js/shared/mother-link.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const MAX_DUPLICATES = 50;   // окно слияния берёт карты со страницы списка (30 строк)
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const quote = (name) => '"' + String(name).replace(/"/g, '""') + '"';

export const MERGE_FORBIDDEN = 'Объединять карты пациентов может только администратор.';
export const MERGE_VITALS_CLASH = 'У объединяемых карт есть показатели за один и тот же день и смену. Оставьте одну из этих записей и повторите объединение.';
export const MERGE_CONFLICT = 'Карты не удалось объединить: их данные противоречат друг другу. Ничего не изменено.';

// Каждая пара (таблица, столбец), что ссылается на patients.id.
export function patientForeignKeys(db) {
  const out = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  for (const { name } of tables) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all()) {
      if (fk.table === 'patients' && (fk.to == null || fk.to === 'id')) out.push({ table: name, column: fk.from });
    }
  }
  return out;
}

const marks = (list) => list.map(() => '?').join(',');

function refuseVitalsClash(db, ids) {
  const clash = db.prepare(`
    SELECT obs_date FROM patient_vitals
     WHERE patient_id IN (${marks(ids)}) AND obs_date IS NOT NULL AND shift IS NOT NULL
     GROUP BY obs_date, shift HAVING COUNT(*) > 1 LIMIT 1`).get(...ids);
  if (clash) throw new RpcError(MERGE_VITALS_CLASH, 409);
}

function keepLatestCustdevCall(db, primary, ids) {
  const rows = db.prepare(`SELECT id, patient_id, paid_day, updated_at FROM custdev_calls WHERE patient_id IN (${marks(ids)})`).all(...ids);
  const byDay = new Map();
  for (const r of rows) {
    if (!byDay.has(r.paid_day)) byDay.set(r.paid_day, []);
    byDay.get(r.paid_day).push(r);
  }
  const drop = db.prepare('DELETE FROM custdev_calls WHERE id = ?');
  for (const list of byDay.values()) {
    if (list.length < 2) continue;
    list.sort((x, y) => String(y.updated_at || '').localeCompare(String(x.updated_at || ''))
      || (x.patient_id === primary ? -1 : y.patient_id === primary ? 1 : 0)
      || x.id - y.id);
    for (const r of list.slice(1)) drop.run(r.id);
  }
}

function rebuildRelationships(db, primary, dups) {
  const where = `patient_id_a IN (${marks(dups)}) OR patient_id_b IN (${marks(dups)})`;
  const rows = db.prepare(`SELECT id, patient_id_a, patient_id_b, relation_type, created_at FROM patient_relationships WHERE ${where} ORDER BY id`)
    .all(...dups, ...dups);
  db.prepare(`DELETE FROM patient_relationships WHERE ${where}`).run(...dups, ...dups);
  const dupSet = new Set(dups);
  // OR IGNORE: пара, которая уже есть у основной карты, остаётся её собственной.
  const ins = db.prepare('INSERT OR IGNORE INTO patient_relationships (patient_id_a, patient_id_b, relation_type, created_at) VALUES (?,?,?,?)');
  let n = 0;
  for (const r of rows) {
    const a = dupSet.has(r.patient_id_a) ? primary : r.patient_id_a;
    const b = dupSet.has(r.patient_id_b) ? primary : r.patient_id_b;
    if (a === b) continue;   // связь карты с самой собой
    // «a — это {relation_type} для b» = «other (a) — это … для current (b)».
    const row = relationshipRow(b, a, r.relation_type);
    n += ins.run(row.patient_id_a, row.patient_id_b, row.relation_type, r.created_at).changes;
  }
  return n;
}

export function mergePatients(db, args, user) {
  if (!hasAnyRole(user, ['admin'])) throw new RpcError(MERGE_FORBIDDEN, 403);
  const a = args || {};
  const primary = a.primary_id;
  if (!isPositiveInt(primary)) throw new RpcError('primary_id must be a positive integer.', 400);
  if (!Array.isArray(a.duplicate_ids) || !a.duplicate_ids.length || !a.duplicate_ids.every(isPositiveInt)) {
    throw new RpcError('duplicate_ids must be a non-empty array of positive integers.', 400);
  }
  const dups = [...new Set(a.duplicate_ids)];
  if (dups.includes(primary)) throw new RpcError('duplicate_ids must not include primary_id.', 400);
  if (dups.length > MAX_DUPLICATES) throw new RpcError(`duplicate_ids: at most ${MAX_DUPLICATES} ids.`, 400);

  const run = db.transaction(() => {
    const ids = [primary, ...dups];
    const found = db.prepare(`SELECT COUNT(*) n FROM patients WHERE id IN (${marks(ids)})`).get(...ids).n;
    if (found !== ids.length) throw new RpcError('Пациент не найден.', 404);

    const fks = patientForeignKeys(db);
    const has = (table) => fks.some((f) => f.table === table);
    if (has('patient_vitals')) refuseVitalsClash(db, ids);
    if (has('custdev_calls')) keepLatestCustdevCall(db, primary, ids);

    const moved = {};
    for (const { table, column } of fks) {
      if (table === 'patient_relationships') continue;
      const n = db.prepare(`UPDATE ${quote(table)} SET ${quote(column)} = ? WHERE ${quote(column)} IN (${marks(dups)})`)
        .run(primary, ...dups).changes;
      moved[table] = (moved[table] || 0) + n;
    }
    if (has('patient_guardians')) {
      db.prepare('DELETE FROM patient_guardians WHERE patient_id = ? AND guardian_patient_id = ?').run(primary, primary);
    }
    if (has('patient_relationships')) moved.patient_relationships = rebuildRelationships(db, primary, dups);

    const deleted = db.prepare(`DELETE FROM patients WHERE id IN (${marks(dups)})`).run(...dups).changes;
    return { primary_id: primary, duplicates_deleted: deleted, moved };
  });

  try {
    return run();
  } catch (e) {
    if (e instanceof RpcError) throw e;
    // Уникальный индекс или ссылка, о которых здесь не знают, — откат и понятный отказ.
    if (e && typeof e.code === 'string' && e.code.startsWith('SQLITE_CONSTRAINT')) throw new RpcError(MERGE_CONFLICT, 409);
    throw e;
  }
}
