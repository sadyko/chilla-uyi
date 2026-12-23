// TELEGRAM_PARTNER_BOT_V1 — настройки бота партнёров.
//
// Отдельная таблица, а не telegram_settings: см. комментарий в миграции 092.
// Шифрование и проверка формата токена переиспользуются как есть — второй
// реализации у секрета быть не должно.

import { encryptToken, decryptToken, looksLikeBotToken, tokenHint, loadOrCreateKey } from '../crypto.js';

export class PartnerSettingsError extends Error {
  constructor(message, status = 400) { super(message); this.name = 'PartnerSettingsError'; this.status = status; }
}

export function readPartnerRow(db) {
  return db.prepare('SELECT * FROM telegram_partner_settings WHERE id = 1').get() || null;
}

export function publicPartnerSettings(db) {
  const r = readPartnerRow(db);
  if (!r) return { enabled: 0, bot_token_hint: '', bot_username: '', last_check_status: '', last_check_error: '', last_check_at: '' };
  return {
    enabled: r.enabled ? 1 : 0,
    bot_token_hint: r.bot_token_hint || '',
    bot_username: r.bot_username || '',
    last_check_status: r.last_check_status || '',
    last_check_error: r.last_check_error || '',
    last_check_at: r.last_check_at || '',
  };
}

export function savePartnerSettings(db, args = {}, userId = null, { keyPath } = {}) {
  const enabled = args.enabled ? 1 : 0;
  const raw = String(args.bot_token == null ? '' : args.bot_token).trim();

  // Пустой токен означает «не менять»: экран настроек присылает форму целиком,
  // и снятие галочки не должно стирать секрет, которого в форме и не было.
  if (raw) {
    if (!looksLikeBotToken(raw)) throw new PartnerSettingsError('Токен не похож на токен бота', 400);
    const key = loadOrCreateKey(keyPath);
    db.prepare(`UPDATE telegram_partner_settings
                   SET bot_token_enc = ?, bot_token_hint = ?, bot_username = '', bot_id = '',
                       last_check_status = '', last_check_error = '', last_check_at = ''
                 WHERE id = 1`)
      .run(encryptToken(raw, key), tokenHint(raw));
  }

  db.prepare(`UPDATE telegram_partner_settings
                 SET enabled = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), updated_by = ?
               WHERE id = 1`).run(enabled, userId);
}

export function getPartnerToken(db, { keyPath } = {}) {
  const r = readPartnerRow(db);
  if (!r || !r.bot_token_enc) return '';
  const key = loadOrCreateKey(keyPath);
  return decryptToken(r.bot_token_enc, key);
}

export function recordPartnerCheck(db, { ok, error = '', username = '', id = '' }) {
  db.prepare(`UPDATE telegram_partner_settings
                 SET last_check_status = ?, last_check_error = ?, last_check_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
                     bot_username = COALESCE(NULLIF(?,''), bot_username),
                     bot_id       = COALESCE(NULLIF(?,''), bot_id)
               WHERE id = 1`)
    .run(ok ? 'ok' : 'error', String(error || ''), String(username || ''), String(id || ''));
}
