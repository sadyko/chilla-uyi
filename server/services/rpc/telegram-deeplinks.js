// TELEGRAM_DEEPLINK_V1 — админка рекламных ссылок в бота.
//
// Через RPC, а не через schema-registry и /api/db, по той же причине, что и
// остальные настройки бота: это конфигурация того, что бот говорит людям, и
// дотянуться до неё должен только администратор. Общий табличный доступ
// открыл бы её всем, у кого есть право читать справочники.
//
// Правила ключа и разбор кнопок берутся из public/js/shared/deeplink.js —
// того же модуля, которым пользуются форма в браузере и сам бот.

import { keyError, normaliseKey, parseButtons, deeplinkUrl } from '../../../public/js/shared/deeplink.js';

// Каждый модуль rpc/ объявляет свой RpcError — дисптчеру важно только поле
// status (routes/rpc.js). Следуем тому же, чем жить одним импортом крест-накрест.
class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

function requireAdmin(user) {
  if (!user || user.role !== 'admin') throw new RpcError('Только администратор.', 403);
}

const TYPES = ['appointment', 'contact', 'callback'];
const str = (v) => String(v == null ? '' : v).trim();

function botUsername(db) {
  const r = db.prepare('SELECT bot_username FROM telegram_settings WHERE id = 1').get();
  return (r && r.bot_username) || '';
}

// Список отдаёт ГОТОВУЮ ссылку, а не только ключ. Собрать её в браузере можно
// было бы и самому, но тогда правило «как выглядит ссылка» жило бы в двух
// местах, и однажды админка показала бы URL, по которому бот не отвечает.
export function telegramDeeplinksList(db, _args, user) {
  requireAdmin(user);
  const bot = botUsername(db);
  const rows = db.prepare('SELECT * FROM telegram_deeplinks ORDER BY active DESC, key').all();
  return {
    bot_username: bot,
    rows: rows.map((r) => ({
      id: r.id, key: r.key, title: r.title,
      url: deeplinkUrl(bot, r.key),
      request_type: r.request_type,
      answer_ru: r.answer_ru, answer_uz: r.answer_uz, answer_en: r.answer_en,
      buttons: parseButtons(r.buttons),
      file_path: r.file_path, file_name: r.file_name,
      active: !!r.active,
      starts: r.starts, requests: r.requests,
    })),
  };
}

// Кнопки приходят массивом объектов, а хранятся строкой JSON. Прогоняем через
// parseButtons ДО записи: мусорная кнопка, сохранённая молча, обнаружилась бы
// только тем, что у ответа в Telegram пропала вся клавиатура — Telegram
// отвергает её целиком, а не по одной кнопке.
export function telegramDeeplinkSave(db, args, user) {
  requireAdmin(user);
  const a = args || {};
  const key = normaliseKey(a.key);
  const err = keyError(key);
  if (err) throw new RpcError(err, 400);

  const type = TYPES.includes(a.request_type) ? a.request_type : 'callback';
  const buttons = JSON.stringify(parseButtons(a.buttons));

  // Ответ хотя бы на одном языке: ссылка без текста открывает пустой чат, и
  // человек с объявления решает, что бот сломан.
  const ru = str(a.answer_ru), uz = str(a.answer_uz), en = str(a.answer_en);
  if (!ru && !uz && !en) throw new RpcError('Заполните ответ бота хотя бы на одном языке.', 400);

  const id = Number(a.id) || 0;
  const fields = [str(a.title), type, ru, uz, en, buttons, str(a.file_path), str(a.file_name),
                  a.active === false ? 0 : 1];

  if (id) {
    // Ключ менять НЕЛЬЗЯ: он уже напечатан в объявлении. Новый ключ — новая
    // ссылка, иначе реклама, за которую заплачено, однажды перестанет вести
    // куда-либо, и понять это можно будет только по тишине.
    const cur = db.prepare('SELECT key FROM telegram_deeplinks WHERE id = ?').get(id);
    if (!cur) throw new RpcError('Ссылка не найдена.', 404);
    db.prepare(`UPDATE telegram_deeplinks
                   SET title=?, request_type=?, answer_ru=?, answer_uz=?, answer_en=?,
                       buttons=?, file_path=?, file_name=?, active=?,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                 WHERE id = ?`).run(...fields, id);
    return { id, key: cur.key };
  }

  if (db.prepare('SELECT 1 FROM telegram_deeplinks WHERE key = ?').get(key)) {
    throw new RpcError(`Ссылка с ключом «${key}» уже есть.`, 400);
  }
  const row = db.prepare(`
    INSERT INTO telegram_deeplinks
      (key, title, request_type, answer_ru, answer_uz, answer_en, buttons, file_path, file_name, active, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .get(key, ...fields, user.id);
  return { id: row.id, key };
}

// Удаление — не выключение. Выключенная ссылка остаётся в статистике и
// по-прежнему узнаётся ботом (он ответит приветствием); удалённая исчезает
// вместе с цифрами, по которым считали эффект кампании. Поэтому удаление
// отдельной кнопкой и только по явному действию.
export function telegramDeeplinkDelete(db, args, user) {
  requireAdmin(user);
  const id = Number(args && args.id);
  if (!Number.isInteger(id) || id <= 0) throw new RpcError('id обязателен.', 400);
  db.prepare('DELETE FROM telegram_deeplinks WHERE id = ?').run(id);
  return { ok: true };
}
