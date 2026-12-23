// TELEGRAM_PARTNER_BOT_V1 — «ваш пациент пришёл»: сообщение врачу-источнику.
//
// Кому: подключённому к боту врачу, если визит засчитан ему так же, как в
// отчётах — источник визита, а если его нет, источник из карты пациента.
// Когда: визит отмечен «пришёл» (status = 'arrived') и в нём есть услуги.
// Что: ФИО пациента, время визита и список услуг — без цен и диагнозов.
//
// Отсрочка SETTLE: регистратор добавляет услуги по одной, и сообщение,
// отправленное после первой, показало бы врачу неполный список. Ждём, пока
// список не меняется пару минут. Услуги, добавленные позже, повторно не шлём.
//
// Защита от повторов — UNIQUE(visit_id, referral_source_id) в
// referral_notifications: строка пишется сразу после успешной отправки, и
// перезапуск сервера ничего не разошлёт второй раз.
//
// Отсечка по linked_at: включённый бот не должен засыпать врача сообщениями о
// пациентах, приходивших до его подключения.

import { sendMessage, TelegramError } from '../api.js';
import { esc } from './flow.js';

export const SETTLE_SECONDS = 120;
const LOOKBACK = '-3 days';
const MAX_PER_SCAN = 20;
const NOW = "strftime('%Y-%m-%dT%H:%M:%SZ','now')";

export function pendingReferralVisits(db, { settleSeconds = SETTLE_SECONDS } = {}) {
  return db.prepare(`
    SELECT v.id AS visit_id, v.visit_date, pt.full_name, l.chat_id, l.id AS link_id,
           l.referral_source_id AS sid
      FROM visits v
      JOIN patients pt ON pt.id = v.patient_id
      JOIN telegram_partner_links l
        ON l.kind = 'doctor' AND l.revoked_at IS NULL AND l.blocked_at IS NULL
       AND l.referral_source_id = COALESCE(v.referral_source_id, pt.referral_source_id)
      JOIN referral_sources rs ON rs.id = l.referral_source_id AND rs.active = 1
     WHERE v.status = 'arrived'
       AND MAX(v.created_at, v.visit_date) >= l.linked_at
       AND v.visit_date >= strftime('%Y-%m-%dT%H:%M:%SZ','now','${LOOKBACK}')
       AND NOT EXISTS (SELECT 1 FROM referral_notifications n
                        WHERE n.visit_id = v.id AND n.referral_source_id = l.referral_source_id)
       AND (SELECT MAX(vs.created_at) FROM visit_services vs WHERE vs.visit_id = v.id)
           <= strftime('%Y-%m-%dT%H:%M:%SZ','now', ?)
     ORDER BY v.visit_date
     LIMIT ${MAX_PER_SCAN}`).all(`-${Number(settleSeconds) || 0} seconds`);
}

export function visitServiceNames(db, visitId) {
  return db.prepare(`
    SELECT COALESCE(s.name, ct.name, 'Услуга') AS name, SUM(COALESCE(vs.quantity, 1)) AS qty
      FROM visit_services vs
      LEFT JOIN services s ON s.id = vs.service_id
      LEFT JOIN consultation_types ct ON ct.id = vs.consultation_type_id
     WHERE vs.visit_id = ?
     GROUP BY 1 ORDER BY MIN(vs.id)`).all(visitId);
}

function fmtWhen(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function buildArrivalText(row, services) {
  const lines = services.map((s) => '• ' + esc(s.name) + (s.qty > 1 ? ' × ' + s.qty : ''));
  return '🩺 <b>Bemor klinikaga keldi / Пациент пришёл в клинику</b>\n\n' +
    '👤 ' + esc(row.full_name) + '\n' +
    (row.visit_date ? '🕒 ' + fmtWhen(row.visit_date) + '\n' : '') +
    '\n<b>Xizmatlar / Услуги:</b>\n' + lines.join('\n');
}

// Один проход. Ошибки сети прерывают проход (следующий через 30 с повторит),
// 403 — врач заблокировал бота — помечает привязку, и ему больше не пишем.
export async function runReferralScan(db, token, deps = {}) {
  const rows = pendingReferralVisits(db, deps);
  let sent = 0;
  for (const row of rows) {
    const services = visitServiceNames(db, row.visit_id);
    if (!services.length) continue;
    const ins = db.prepare(`INSERT OR IGNORE INTO referral_notifications (visit_id, referral_source_id, chat_id)
                            VALUES (?,?,?)`).run(row.visit_id, row.sid, String(row.chat_id));
    if (!ins.changes) continue;
    const nid = ins.lastInsertRowid;
    try {
      const res = await sendMessage(token, row.chat_id, buildArrivalText(row, services), {
        reply_markup: { inline_keyboard: [[{ text: '✓ Tushunarli / Понятно', callback_data: 'seen:' + nid }]] },
      }, deps);
      db.prepare('UPDATE referral_notifications SET tg_message_id = ? WHERE id = ?').run(String((res && res.message_id) || ''), nid);
      sent += 1;
    } catch (e) {
      // Не ушло — строку убираем, иначе визит считался бы отправленным.
      db.prepare('DELETE FROM referral_notifications WHERE id = ?').run(nid);
      if (e instanceof TelegramError && e.status === 403) {
        db.prepare(`UPDATE telegram_partner_links SET blocked_at = ${NOW} WHERE id = ?`).run(row.link_id);
        continue;
      }
      throw e;
    }
  }
  return { sent };
}
