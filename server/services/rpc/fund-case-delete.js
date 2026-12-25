// FUND_CASE_DELETE_V1 — удалить заявку в фонд (мягко) и вернуть удалённую.
//
// Отдельным файлом от fund-cases.js намеренно: тот файл сейчас правит другая
// сессия, и дописываться в него значит спорить за одни и те же строки. Здесь
// только удаление и возврат; всё остальное про заявки живёт там.
//
// ПОЧЕМУ НЕ «ОТКАЗ». «Отказ» — это исход: фонд не дал денег, и такие заявки
// считают, чтобы знать долю отказов. Удаление — это «записи не должно было
// быть»: завели по ошибке, дважды, на тестовом пациенте. Сведи их в один этап,
// и статистика отказов начнёт врать.
//
// ПОЧЕМУ МЯГКО. У заявки есть история: кто приложил документ, кто менял этап,
// кто отправил в фонд. Это след обращения клиники за государственными
// деньгами. Физическое удаление стёрло бы его вместе со строкой.

class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Удаляет только администратор.
//
// Менеджер фонда ведёт заявки и ставит «Отказ» — это его работа. Убрать заявку
// из системы целиком — решение другого веса: у неё есть документы пациента и
// история обращения за бюджетными деньгами.
function requireAdmin(user) {
  if (!user || user.role !== 'admin') {
    throw new RpcError('Удалять заявки может только администратор. Чтобы закрыть заявку, переведите её в «Отказ».', 403);
  }
}

const nowSql = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

// Колонка автора события — user_id (так заведена fund_case_events). Пишем
// теми же полями, что и fund-cases.js: иначе история заявки стала бы
// наполовину безымянной.
function logEvent(db, caseId, kind, detail, userId) {
  db.prepare('INSERT INTO fund_case_events (case_id, kind, detail, user_id) VALUES (?,?,?,?)')
    .run(caseId, kind, detail, userId);
}

export function fundCaseDelete(db, args, user) {
  requireAdmin(user);
  const id = Number(args && args.case_id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('case_id обязателен.', 400);

  // Причина обязательна. Удалённая заявка — это пропавшая из работы запись, и
  // через месяц на вопрос «а куда делась» должен быть ответ в базе, а не в
  // памяти того, кто нажал кнопку.
  const reason = String((args && args.reason) || '').trim();
  if (reason.length < 3) throw new RpcError('Напишите причину удаления.', 400);

  const c = db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(id);
  if (!c) throw new RpcError('Заявка не найдена.', 404);
  if (c.deleted_at) throw new RpcError('Заявка уже удалена.', 400);

  const run = db.transaction(() => {
    db.prepare(`UPDATE fund_cases SET deleted_at = ${nowSql}, deleted_by = ?, delete_reason = ?,
                  updated_at = ${nowSql} WHERE id = ?`)
      .run(user.id, reason.slice(0, 300), id);

    // В историю — тем же способом и в ту же таблицу, что и остальные события
    // заявки (fund-cases.js). Внутри транзакции: запись об удалении, которой
    // не случилось, хуже отсутствия удаления.
    logEvent(db, id, 'deleted', 'Заявка удалена: ' + reason.slice(0, 200), user.id);
    return { ok: true, id };
  });

  return run();
}

// Вернуть удалённую. Мягкое удаление без возврата — это то же физическое
// удаление, только медленнее: ошибиться кнопкой можно ровно так же.
export function fundCaseRestore(db, args, user) {
  requireAdmin(user);
  const id = Number(args && args.case_id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('case_id обязателен.', 400);

  const c = db.prepare('SELECT * FROM fund_cases WHERE id = ?').get(id);
  if (!c) throw new RpcError('Заявка не найдена.', 404);
  if (!c.deleted_at) throw new RpcError('Эта заявка не удалена.', 400);

  // EASYMED_REVIEW clinical-documents-funds-3 — как у удаления: возврат и запись о нём в
  // истории — одно целое. Без транзакции сбой записи события оставлял заявку
  // возвращённой без следа «кто вернул».
  const run = db.transaction(() => {
    db.prepare(`UPDATE fund_cases SET deleted_at = NULL, deleted_by = NULL, delete_reason = '',
                  updated_at = ${nowSql} WHERE id = ?`).run(id);
    logEvent(db, id, 'restored', 'Заявка возвращена из удалённых', user.id);
    return { ok: true, id };
  });
  return run();
}

// Корзина: что удалено и кем. Без неё возврат невозможен — удалённую заявку
// просто негде найти.
export function fundCaseDeletedList(db, args, user) {
  requireAdmin(user);
  const limit = Math.min(Number(args && args.limit) || 100, 300);
  const rows = db.prepare(`
    SELECT c.id, c.fund, c.stage, c.deleted_at, c.delete_reason,
           p.full_name AS patient_name, p.mrn,
           u.full_name AS deleted_by_name
      FROM fund_cases c
      JOIN patients p ON p.id = c.patient_id
      LEFT JOIN users u ON u.id = c.deleted_by
     WHERE c.deleted_at IS NOT NULL
     ORDER BY c.deleted_at DESC
     LIMIT ?`).all(limit);
  return { rows };
}
