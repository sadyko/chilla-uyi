// SERVICE_DELETE_V1 — removing a service from the price list.
//
// Until now `services` had no delete at all (schema-registry granted the delete
// verb to no role) and the UI only offered «active = 0». That is right for a
// service the clinic has actually used — its name is what an old invoice line
// and an old visit record point at, and deleting the row would either be
// refused by SQLite's foreign keys or leave a patient's billing history naming
// nothing. It is wrong for the mistyped «test lab» rows every clinic
// accumulates while setting the catalogue up, which can never be cleaned away.
//
// So deletion is conditional, and the condition is history:
//
//   BLOCKED  — the service appears in a visit, an invoice, an inpatient stay, a
//              printed queue ticket, a lab panel, a CRM lead (or one of its
//              service lines), a website request or website card, or a doctor's
//              recommendation for a patient. These are records of things that
//              happened (or content someone wrote); the caller is told what is
//              holding the service and pointed at deactivation instead.
//   ALLOWED  — nothing references it but pure configuration (a doctor's rate
//              for it). Those rows exist only to describe the service, so they
//              go with it, in one transaction.
//
// EASYMED_REVIEW settings-catalog-2/-5 — every table with a foreign key to
// services.id must be in one of the two lists below (catalog.test.js checks it):
// a table in neither made the check say «deletable» and the DELETE then fail with
// a bare FOREIGN KEY error (500 «RPC failed.»).
//
// Deactivation is not a lesser outcome — it is the correct one for a used
// service, and stays available from the same modal.

export class RpcError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

// Tables whose rows are RECORDS OF EVENTS. A reference from any of these means
// the service is part of the clinic's history and must survive as a name.
// `label` is user-facing (Russian, like the rest of the admin UI).
const HISTORY_REFS = [
  { table: 'visit_services',        label: 'визиты' },
  { table: 'invoice_items',         label: 'счета' },
  { table: 'admission_services',    label: 'госпитализации' },
  { table: 'service_queue_tickets', label: 'талоны очереди' },
  { table: 'lab_panels',            label: 'лабораторные панели' },
  { table: 'crm_requests',          label: 'заявки CRM' },
  // A lead's second and later services live here, not in crm_requests.service_id.
  { table: 'crm_request_services',  label: 'заявки CRM (услуги)' },
  { table: 'website_requests',      label: 'заявки с сайта' },
  { table: 'website_services',      label: 'карточка на сайте' },
  // A doctor's order for a patient (who, from which visit, notes, status) —
  // clinical history, not configuration.
  { table: 'recommended_services',  label: 'рекомендации врача' },
];

// Pure configuration ABOUT the service — meaningless once it is gone.
const CONFIG_REFS = ['doctor_rates'];

/**
 * delete_service — hard-delete a service that has no history.
 * args: { p_service_id }  ->  { deleted: true, name }
 * Refuses with 409 and a per-table breakdown when history exists.
 */
export function deleteService(db, args, user) {
  if (!user || user.role !== 'admin') {
    throw new RpcError('Удалять услуги может только администратор.', 403);
  }

  const id = Number(args && (args.p_service_id ?? args.service_id));
  if (!Number.isInteger(id) || id <= 0) {
    throw new RpcError('p_service_id must be a positive integer.', 400);
  }

  const svc = db.prepare('SELECT id, name FROM services WHERE id = ?').get(id);
  if (!svc) throw new RpcError('Услуга не найдена.', 404);

  const blocking = [];
  for (const ref of HISTORY_REFS) {
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM "${ref.table}" WHERE service_id = ?`).get(id);
    if (n > 0) blocking.push({ ...ref, count: n });
  }

  if (blocking.length) {
    const detail = blocking.map((b) => `${b.label}: ${b.count}`).join(', ');
    // 409, not 400: the request is well-formed, the state forbids it.
    throw new RpcError(
      `Услуга «${svc.name}» уже используется (${detail}) — её нельзя удалить без потери истории. ` +
      'Отключите её: она исчезнет из списков, а прошлые записи останутся целыми.',
      409,
    );
  }

  const run = db.transaction(() => {
    for (const table of CONFIG_REFS) {
      db.prepare(`DELETE FROM "${table}" WHERE service_id = ?`).run(id);
    }
    db.prepare('DELETE FROM services WHERE id = ?').run(id);
  });
  run();

  return { deleted: true, id, name: svc.name };
}

/**
 * service_delete_check — what would happen, without doing it. Lets the UI show
 * «удалить навсегда» vs «отключить» before the registrar commits to a click,
 * rather than offering delete and then explaining it was never possible.
 * args: { p_service_id }  ->  { deletable, blocking: [{table,label,count}], name }
 */
export function serviceDeleteCheck(db, args, user) {
  if (!user || user.role !== 'admin') {
    throw new RpcError('Удалять услуги может только администратор.', 403);
  }
  const id = Number(args && (args.p_service_id ?? args.service_id));
  if (!Number.isInteger(id) || id <= 0) {
    throw new RpcError('p_service_id must be a positive integer.', 400);
  }
  const svc = db.prepare('SELECT id, name FROM services WHERE id = ?').get(id);
  if (!svc) throw new RpcError('Услуга не найдена.', 404);

  const blocking = [];
  for (const ref of HISTORY_REFS) {
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM "${ref.table}" WHERE service_id = ?`).get(id);
    if (n > 0) blocking.push({ table: ref.table, label: ref.label, count: n });
  }
  return { name: svc.name, deletable: blocking.length === 0, blocking };
}

// DEPARTMENT_CRUD_V1 — удаление отделения.
//
// Отделения заводятся по ходу дела: открыли ЛОР — появилось отделение, начали
// разносить по нему услуги. Ошибиться в названии на этом пути легко, а убрать
// ошибку было нечем: schema-registry не даёт глагол delete НИ ОДНОЙ роли, и
// лишняя строка оставалась в списке навсегда, путаясь под руку при каждом
// выборе отделения.
//
// Просто открыть delete нельзя. На отделение ссылаются услуги, сотрудники,
// должности, заявки на закупку, карточка на сайте и заявки с сайта; при
// foreign_keys = ON база откажет невнятной
// ошибкой FOREIGN KEY constraint failed, а если ссылки обнулить — 25 услуг тихо
// останутся без отделения, и никто не узнает, когда это случилось.
//
// Поэтому здесь тот же порядок, что и у услуг: сперва сказать, ЧТО держит
// отделение, и предложить отключить его вместо удаления. Отличие одно —
// у отделения нет «истории»: всё, что на него ссылается, это текущая
// расстановка, и её нужно сначала переназначить руками. Молча переносить чужие
// услуги в другое отделение эта ручка не имеет права.
const DEPARTMENT_REFS = [
  { table: 'services',               label: 'услуги' },
  { table: 'users',                  label: 'сотрудники' },
  { table: 'positions',              label: 'должности' },
  { table: 'purchase_requisitions',  label: 'заявки на закупку' },
  // EASYMED_REVIEW settings-catalog-7 — сайт тоже ссылается на отделение. Без этих
  // двух проверка говорила «можно удалить», а DELETE падал на внешнем ключе (500).
  // catalog.department.test.js сверяет список со всеми внешними ключами на departments.
  { table: 'website_departments',    label: 'карточка на сайте' },
  { table: 'website_requests',       label: 'заявки с сайта' },
];

function departmentRefCounts(db, id) {
  const blocking = [];
  for (const ref of DEPARTMENT_REFS) {
    // Таблица может отсутствовать на старой базе — отделение из-за этого
    // не должно становиться неудаляемым.
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(ref.table);
    if (!exists) continue;
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM "${ref.table}" WHERE department_id = ?`).get(id);
    if (n > 0) blocking.push({ table: ref.table, label: ref.label, count: n });
  }
  return blocking;
}

function requireAdminDept(user) {
  if (!user || user.role !== 'admin') {
    throw new RpcError('Управлять отделениями может только администратор.', 403);
  }
}

function departmentById(db, args) {
  const id = Number(args && (args.p_department_id ?? args.department_id));
  if (!Number.isInteger(id) || id <= 0) {
    throw new RpcError('p_department_id must be a positive integer.', 400);
  }
  const dep = db.prepare('SELECT id, name FROM departments WHERE id = ?').get(id);
  if (!dep) throw new RpcError('Отделение не найдено.', 404);
  return dep;
}

/**
 * department_delete_check — что будет, если удалить, без самого удаления.
 * args: { p_department_id } -> { name, deletable, blocking: [{table,label,count}] }
 */
export function departmentDeleteCheck(db, args, user) {
  requireAdminDept(user);
  const dep = departmentById(db, args);
  const blocking = departmentRefCounts(db, dep.id);
  return { id: dep.id, name: dep.name, deletable: blocking.length === 0, blocking };
}

/**
 * delete_department — удаляет отделение, на которое никто не ссылается.
 * args: { p_department_id } -> { deleted: true, id, name }
 */
export function deleteDepartment(db, args, user) {
  requireAdminDept(user);
  const dep = departmentById(db, args);
  const blocking = departmentRefCounts(db, dep.id);
  if (blocking.length) {
    const detail = blocking.map((b) => `${b.label}: ${b.count}`).join(', ');
    // 409, а не 400: запрос правильный, мешает состояние базы.
    throw new RpcError(
      `Отделение «${dep.name}» занято (${detail}) — сначала перенесите их в другое отделение. ` +
      'Либо отключите отделение: оно исчезнет из списков выбора, а расстановка останется прежней.',
      409,
    );
  }
  db.prepare('DELETE FROM departments WHERE id = ?').run(dep.id);
  return { deleted: true, id: dep.id, name: dep.name };
}
