// server/services/rpc/partner-bot.js
// TELEGRAM_PARTNER_BOT_V1 — вкладка «Telegram-бот» в «Медпредставителях».
//
// Токен — полный контроль над перепиской бота, поэтому раздел только для
// администратора, как и настройки пациентского бота. Наружу токен не уходит:
// браузер видит хвост из четырёх символов.
import { hasAnyRole } from '../roles.js';
import { getMe, TelegramError } from '../telegram/api.js';
import {
  publicPartnerSettings, savePartnerSettings, getPartnerToken, recordPartnerCheck, PartnerSettingsError,
} from '../telegram/partner/settings.js';
import { wakePartnerBot } from '../telegram/partner/index.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

function requireAdmin(user) {
  if (!hasAnyRole(user, ['admin'])) throw new RpcError('Настройки бота доступны только администратору.', 403);
}

function overview(db) {
  const settings = publicPartnerSettings(db);
  const links = db.prepare(`
    SELECT l.id, l.kind, l.chat_id, l.phone, l.tg_name, l.tg_username, l.linked_at, l.last_seen_at, l.blocked_at,
           COALESCE(rs.name, u.full_name) AS name, rs.code,
           (SELECT COUNT(*) FROM referral_notifications n WHERE n.chat_id = l.chat_id AND n.referral_source_id = l.referral_source_id) AS sent,
           (SELECT COUNT(*) FROM referral_notifications n WHERE n.chat_id = l.chat_id AND n.referral_source_id = l.referral_source_id AND n.seen_at IS NOT NULL) AS seen,
           (SELECT MAX(n.sent_at) FROM referral_notifications n WHERE n.chat_id = l.chat_id AND n.referral_source_id = l.referral_source_id) AS last_sent_at
      FROM telegram_partner_links l
      LEFT JOIN referral_sources rs ON rs.id = l.referral_source_id
      LEFT JOIN users u ON u.id = l.user_id
     WHERE l.revoked_at IS NULL
     ORDER BY l.kind, name COLLATE NOCASE`).all();
  const doctors = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN phone IS NOT NULL AND LENGTH(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'+','')) >= 9 THEN 1 ELSE 0 END) AS with_phone
      FROM referral_sources WHERE active = 1`).get();
  const sent30 = db.prepare(`
    SELECT COUNT(*) AS sent, SUM(CASE WHEN seen_at IS NOT NULL THEN 1 ELSE 0 END) AS seen
      FROM referral_notifications WHERE sent_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days')`).get();
  return {
    settings,
    links,
    stats: {
      doctors_active: doctors.total || 0,
      doctors_with_phone: doctors.with_phone || 0,
      doctors_linked: links.filter((l) => l.kind === 'doctor').length,
      sent_30d: sent30.sent || 0,
      seen_30d: sent30.seen || 0,
    },
  };
}

export function partnerBotGet(db, _args, user) {
  requireAdmin(user);
  return overview(db);
}

// Как у пациентского бота: ввёл токен — и всё. Связь проверяется сразу, и
// если Telegram токен принял, бот включается сам.
export async function partnerBotSave(db, args, user, deps = {}) {
  requireAdmin(user);
  const a = args || {};
  try {
    savePartnerSettings(db, a, (user && user.id) || null, deps);
  } catch (e) {
    if (e instanceof PartnerSettingsError) throw new RpcError(e.message, e.status);
    throw e;
  }
  const tokenAdded = a.bot_token && String(a.bot_token).trim() !== '';
  if (tokenAdded) {
    try {
      const me = await getMe(getPartnerToken(db, deps), deps);
      recordPartnerCheck(db, { ok: true, username: me.username, id: String(me.id) });
      savePartnerSettings(db, { enabled: 1 }, (user && user.id) || null, deps);
    } catch (e) {
      if (!(e instanceof TelegramError)) throw e;
      // Токен сохранён, но не принят: не включаем, иначе экран показывал бы
      // работающего бота, которого нет.
      recordPartnerCheck(db, { ok: false, error: e.message });
      savePartnerSettings(db, { enabled: 0 }, (user && user.id) || null, deps);
    }
  }
  wakePartnerBot();
  return overview(db);
}

export async function partnerBotTest(db, _args, user, deps = {}) {
  requireAdmin(user);
  const token = getPartnerToken(db, deps);
  if (!token) throw new RpcError('Токен бота не задан.', 400);
  try {
    const me = await getMe(token, deps);
    recordPartnerCheck(db, { ok: true, username: me.username, id: String(me.id) });
  } catch (e) {
    if (!(e instanceof TelegramError)) throw e;
    recordPartnerCheck(db, { ok: false, error: e.message });
  }
  return overview(db);
}

export function partnerBotLinkRevoke(db, args, user) {
  requireAdmin(user);
  const id = args && args.id;
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('id must be a positive integer.', 400);
  const r = db.prepare(`UPDATE telegram_partner_links
                           SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), revoked_by = ?
                         WHERE id = ? AND revoked_at IS NULL`).run((user && user.id) || null, id);
  if (!r.changes) throw new RpcError('Подключение не найдено.', 404);
  return overview(db);
}
