// LIS_INGEST_V1 — лоток «Необработанные»: результаты, не нашедшие заказ.
//
// Лоток существует затем, чтобы смазанная этикетка стоила ЩЕЛЧКА, а не
// повторного забора крови у пациента. Всё, что прибор прислал и Easy-Med не
// смог разложить, лежит здесь целиком — вместе с сырым сообщением.
//
// Через RPC, а не табличным доступом: привязка повторно ПРОГОНЯЕТ приём
// (ingestMessage), то есть пишет в бланк. Это действие, а не правка строки.

import { ingestMessage } from '../../lis/ingest.js';
import { orderIdFrom } from '../../../public/js/shared/lab-sample-id.js';
import { labAccession } from '../../../public/js/admin/views/lab-doc.js';
import { LAB_INBOX_ROLES, holdsAnyRole } from '../../../public/js/shared/lab-access.js';   // LAB_ACCESS_V1

class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Лоток ведёт лаборатория; администратор видит всё по умолчанию. Список ролей
// общий с экраном и считает дополнительные роли (LAB_ACCESS_V1).
function requireLab(user) {
  if (!holdsAnyRole(user, LAB_INBOX_ROLES)) throw new RpcError('Доступ только лаборатории.', 403);
}

// Открытые сообщения: всё, что ещё не разобрано человеком. 'applied'
// проставляет resolved_at само, поэтому успешные сюда не попадают.
export function labInboxList(db, args, user) {
  requireLab(user);
  const limit = Math.min(Number(args && args.limit) || 100, 300);
  const rows = db.prepare(`
    SELECT m.id, m.device, m.peer, m.sample_id, m.status, m.detail, m.received_at, m.raw,
           m.visit_service_id,
           pt.full_name AS patient, s.name AS service
      FROM lab_device_messages m
      LEFT JOIN visit_services vs ON vs.id = m.visit_service_id
      LEFT JOIN visits v ON v.id = vs.visit_id
      LEFT JOIN patients pt ON pt.id = v.patient_id
      LEFT JOIN services s ON s.id = vs.service_id
     WHERE m.resolved_at IS NULL
     ORDER BY m.received_at DESC
     LIMIT ?`).all(limit);

  return {
    open: rows.length,
    rows: rows.map((r) => ({
      ...r,
      // Сырое сообщение нужно целиком: по нему лаборант и опознаёт пробу,
      // когда этикетка не читается. Режем только на абсурдной длине.
      raw: String(r.raw || '').slice(0, 20000),
    })),
  };
}

// Привязать к заказу. Принимает и номер этикетки (LAB-000123), и голый id:
// лаборант смотрит на пробирку, а не в базу.
export function labInboxAttach(db, args, user) {
  requireLab(user);
  const id = Number(args && args.id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('id обязателен.', 400);

  const raw = String((args && args.order) || '').trim();
  if (!raw) throw new RpcError('Укажите номер заказа с этикетки.', 400);
  // Этикетка или просто число: lab-sample-id знает правило «6 цифр и больше»,
  // но ВРУЧНУЮ разрешаем и короткий id — человек смотрит на пробирку и на
  // экран, и это его решение, а не догадка машины.
  const vsId = orderIdFrom(raw) ?? (/^\d+$/.test(raw) ? Number(raw) : null);
  if (!vsId) throw new RpcError('Это не похоже на номер заказа: ожидается LAB-000123 или число.', 400);

  const msg = db.prepare('SELECT * FROM lab_device_messages WHERE id = ?').get(id);
  if (!msg) throw new RpcError('Сообщение не найдено.', 404);
  if (msg.resolved_at) throw new RpcError('Это сообщение уже разобрано.', 400);
  // EASYMED_REVIEW lab-diagnostics-8 — в неразобранном сообщении нет результатов:
  // повторный приём снова его отвергнет и ничего не запишет. Раньше привязка всё
  // равно отвечала «ок», закрывала исходное как «привязано вручную…» и оставляла
  // в лотке новую открытую копию.
  if (msg.status === 'rejected') {
    throw new RpcError('Это сообщение не разобрано: результатов в нём нет, привязывать нечего. '
      + 'Уберите его из лотка, а результат отправьте с прибора ещё раз.', 400);
  }

  const vs = db.prepare(`
    SELECT vs.*, s.is_lab FROM visit_services vs
      JOIN services s ON s.id = vs.service_id WHERE vs.id = ?`).get(vsId);
  if (!vs) throw new RpcError(`Заказ ${vsId} не найден.`, 400);
  if (!vs.is_lab) throw new RpcError(`Заказ ${vsId} — не лабораторная услуга.`, 400);
  // EASYMED_REVIEW lab-diagnostics-1 — привязка переписала бы числа выданного
  // результата, а подпись осталась бы на месте. Выданное правят только руками.
  if (vs.status === 'completed') {
    throw new RpcError(`Заказ ${labAccession(vsId)} уже выдан: результат из лотка в него не записывается. `
      + 'Если его нужно исправить, внесите значение вручную в бланк заказа.', 400);
  }

  // Повторный прогон приёма с явным заказом. Он сам запишет новую строку в
  // лоток с исходом; старую закрываем ссылкой на заказ.
  const res = ingestMessage(db, { raw: msg.raw, peer: msg.peer, forceVisitServiceId: vsId });

  db.prepare(`UPDATE lab_device_messages
                 SET visit_service_id = ?, resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
                     resolved_by = ?, detail = ?
               WHERE id = ?`)
    .run(vsId, user.id, `привязано вручную к заказу ${vsId}: ${res.detail || ''}`.slice(0, 300), id);

  return { ok: true, status: res.status, detail: res.detail, visit_service_id: vsId };
}

// Убрать из лотка, ничего не записывая. Для контроля качества, случайного
// прогона, чужой пробирки.
//
// Сообщение НЕ удаляется: оно остаётся в базе с отметкой, кто и когда его
// закрыл. Удалять присланное прибором нельзя — это единственное свидетельство
// того, что результат вообще приходил.
export function labInboxDismiss(db, args, user) {
  requireLab(user);
  const id = Number(args && args.id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('id обязателен.', 400);
  const msg = db.prepare('SELECT * FROM lab_device_messages WHERE id = ?').get(id);
  if (!msg) throw new RpcError('Сообщение не найдено.', 404);
  // EASYMED_REVIEW lab-diagnostics-8 — разобранное (привязанное или уже убранное)
  // не переписываем: со второго, устаревшего экрана «Убрать» заменял запись о
  // привязке на «убрано из лотка», хотя результат уже лежал в бланке.
  if (msg.resolved_at) throw new RpcError('Это сообщение уже разобрано.', 400);

  const why = String((args && args.reason) || '').trim().slice(0, 200);
  db.prepare(`UPDATE lab_device_messages
                 SET resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), resolved_by = ?,
                     detail = ?
               WHERE id = ?`)
    .run(user.id, (why ? `убрано из лотка: ${why}` : 'убрано из лотка без записи в бланк'), id);
  return { ok: true };
}

// Счётчик для значка в «Лаборатории». Отдельным RPC, потому что его дёргают
// фоном, и тянуть ради числа все сырые сообщения незачем.
export function labInboxCount(db, _args, user) {
  requireLab(user);
  const r = db.prepare('SELECT COUNT(*) n FROM lab_device_messages WHERE resolved_at IS NULL').get();
  return { open: r.n || 0 };
}
