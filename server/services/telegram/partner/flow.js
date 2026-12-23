// TELEGRAM_PARTNER_BOT_V1 — разговор бота партнёров.
//
// Врач-источник нажимает /start, делится своим контактом; если номер совпал с
// referral_sources.phone, чат привязывается к этому врачу, и дальше бот сам
// пишет ему о каждом пришедшем пациенте (notify.js). Медпредставитель
// привязывается так же — по users.phone.
//
// Привязка — ТОЛЬКО по контакту, присланному кнопкой, и только своему
// (contact.user_id === from.id): набранный текстом номер или пересланный чужой
// контакт подключили бы постороннего к чужим пациентам.

import { sendMessage, callApi, ackQuietly } from '../api.js';
import { resolveByPhone } from './identity.js';

export const T = {
  greeting:
    'Assalomu alaykum! Bu klinikaning hamkor shifokorlar boti.\n' +
    'Здравствуйте! Это бот клиники для врачей-партнёров.\n\n' +
    'Ulanish uchun pastdagi tugma orqali raqamingizni yuboring.\n' +
    'Чтобы подключиться, отправьте свой номер кнопкой ниже.',
  shareBtn: '📱 Raqamni yuborish / Отправить номер',
  notOwn:
    'Iltimos, aynan o‘z raqamingizni tugma orqali yuboring.\n' +
    'Пожалуйста, отправьте именно свой номер — кнопкой ниже.',
  notFound:
    'Bu raqam klinika bazasida topilmadi. Klinikaga murojaat qiling.\n' +
    'Этот номер не найден в базе клиники. Обратитесь в клинику — вас добавят, и вы сможете подключиться.',
  linkedDoctor: (name, code) =>
    `✅ Siz ulandingiz / Вы подключены: <b>${esc(name)}</b>${code ? ' (код ' + esc(code) + ')' : ''}\n\n` +
    'Siz yo‘llagan bemor klinikaga kelganda shu yerga xabar keladi.\n' +
    'Когда направленный вами пациент придёт в клинику, сюда придёт сообщение: кто пришёл и какие услуги получил.',
  linkedRep: (name) =>
    `✅ Siz ulandingiz / Вы подключены как медпредставитель: <b>${esc(name)}</b>`,
  help:
    'Bot faol. Yangi bemor kelganda xabar keladi.\n' +
    'Бот работает. Сообщение придёт, когда направленный вами пациент придёт в клинику.',
  seen: '✓ Ko‘rildi / Просмотрено',
};

export function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const contactKeyboard = {
  keyboard: [[{ text: T.shareBtn, request_contact: true }]],
  resize_keyboard: true, one_time_keyboard: true,
};

export function activePartnerLink(db, chatId) {
  return db.prepare('SELECT * FROM telegram_partner_links WHERE chat_id = ? AND revoked_at IS NULL').get(String(chatId));
}

// Привязка жива, только пока жив тот, к кому она ведёт: уволенный сотрудник
// и выключенный источник теряют бота при следующем же сообщении.
function linkStillValid(db, link) {
  if (link.kind === 'medrep') {
    const u = db.prepare('SELECT is_active FROM users WHERE id = ?').get(link.user_id);
    return !!(u && u.is_active);
  }
  const s = db.prepare('SELECT active FROM referral_sources WHERE id = ?').get(link.referral_source_id);
  return !!(s && s.active);
}

export async function handlePartnerUpdate(db, token, update, deps = {}) {
  if (update.callback_query) return handleCallback(db, token, update.callback_query, deps);
  const msg = update.message;
  if (!msg || !msg.chat || msg.chat.type !== 'private') return;   // группы бот не обслуживает
  const chatId = msg.chat.id;

  if (msg.contact) return handleContact(db, token, msg, deps);

  let link = activePartnerLink(db, chatId);
  if (link && !linkStillValid(db, link)) {
    db.prepare("UPDATE telegram_partner_links SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?").run(link.id);
    link = null;
  }
  if (!link) return sendMessage(token, chatId, T.greeting, { reply_markup: contactKeyboard }, deps);

  db.prepare("UPDATE telegram_partner_links SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), blocked_at = NULL WHERE id = ?").run(link.id);
  return sendMessage(token, chatId, T.help, { reply_markup: { remove_keyboard: true } }, deps);
}

async function handleContact(db, token, msg, deps) {
  const chatId = msg.chat.id;
  const contact = msg.contact || {};
  const fromId = msg.from && msg.from.id;
  if (!contact.user_id || !fromId || String(contact.user_id) !== String(fromId)) {
    return sendMessage(token, chatId, T.notOwn, { reply_markup: contactKeyboard }, deps);
  }

  const who = resolveByPhone(db, contact.phone_number);
  if (!who) return sendMessage(token, chatId, T.notFound, { reply_markup: contactKeyboard }, deps);

  const tgName = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ');
  db.transaction(() => {
    // Один чат — одна действующая привязка (частичный UNIQUE-индекс 092).
    db.prepare("UPDATE telegram_partner_links SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE chat_id = ? AND revoked_at IS NULL")
      .run(String(chatId));
    db.prepare(`INSERT INTO telegram_partner_links
        (chat_id, kind, user_id, referral_source_id, phone, tg_user_id, tg_username, tg_name, last_seen_at)
        VALUES (?,?,?,?,?,?,?,?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))`)
      .run(String(chatId), who.kind,
        who.kind === 'medrep' ? who.user.id : null,
        who.kind === 'doctor' ? who.source.id : null,
        String(contact.phone_number || ''), String(fromId), (msg.from && msg.from.username) || null, tgName || null);
  })();

  const text = who.kind === 'doctor'
    ? T.linkedDoctor(who.source.name, who.source.code)
    : T.linkedRep(who.user.full_name);
  return sendMessage(token, chatId, text, { reply_markup: { remove_keyboard: true } }, deps);
}

// «✓ Понятно» под уведомлением. id уведомления приходит из кнопки, то есть
// снаружи, — поэтому сверяем, что оно отправлено именно в этот чат.
async function handleCallback(db, token, cq, deps) {
  const data = String(cq.data || '');
  const chatId = cq.message && cq.message.chat && cq.message.chat.id;
  const m = /^seen:(\d+)$/.exec(data);
  if (!m || chatId == null) return ackQuietly(token, cq.id, '', deps);

  const n = db.prepare('SELECT * FROM referral_notifications WHERE id = ? AND chat_id = ?').get(Number(m[1]), String(chatId));
  if (!n) return ackQuietly(token, cq.id, '', deps);
  // Повторное нажатие (Telegram доставляет callback ещё раз при плохой связи)
  // не переписывает время первого.
  db.prepare("UPDATE referral_notifications SET seen_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ? AND seen_at IS NULL").run(n.id);
  await ackQuietly(token, cq.id, '✓', deps);
  try {
    await callApi(token, 'editMessageReplyMarkup', {
      chat_id: chatId, message_id: cq.message.message_id,
      reply_markup: { inline_keyboard: [[{ text: T.seen, callback_data: 'noop' }]] },
    }, deps);
  } catch { /* «message is not modified» при повторе — не важно */ }
}
