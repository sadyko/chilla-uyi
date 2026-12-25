// TELEGRAM_DEEPLINK_V1 — что бот делает, когда пришли по рекламной ссылке.
//
// Человек видит объявление, жмёт ссылку, попадает в чат — и Telegram первым же
// сообщением присылает боту `/start <ключ>`. Дальше бот обязан сразу дать то,
// за чем шли: прайс с PDF, описание пакета, фото палаты. Не поздороваться,
// не спросить номер телефона.
//
// ГЛАВНОЕ ЗДЕСЬ — порядок проверок в flow.js. Разбор ссылки стоит ДО гейта
// «поделитесь номером». Пришедший по рекламе почти всегда новый человек, связки
// с картой пациента у него нет, и общий путь увёл бы его на «подтвердите номер,
// чтобы получить документы» — требование, бессмысленное для того, кто просто
// спросил цену. Просить номер уместно потом, когда он сам нажмёт «Оставить
// заявку».
//
// Правила ключа, URL и выбора языка живут в public/js/shared/deeplink.js —
// там же, откуда их берёт админка.

import { sendMessage, sendDocument } from './api.js';
import { pickAnswer, buttonsFor, startPayload, DEFAULT_LEAD_BUTTON, hasStep } from '../../../public/js/shared/deeplink.js';
import { resolveMedia } from './media.js';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../../data-dir.js';   // UPDATER_V1

export { startPayload };

// Префикс callback_data наших кнопок. Короткий намеренно: Telegram даёт на
// callback_data 64 БАЙТА, а в value кнопки лежит ключ ответа длиной до 64.
export const CB_PREFIX = 'dl:';

export function findDeeplink(db, key) {
  if (!key) return null;
  return db.prepare('SELECT * FROM telegram_deeplinks WHERE key = ? AND active = 1').get(key) || null;
}

// Переход засчитываем ОДИН раз на сообщение, даже если ответ не ушёл: вопрос
// «сколько людей открыло ссылку» не зависит от того, смог ли бот ответить, а
// расхождение между «переходов 0» и полным чатом разбирать невозможно.
export function countStart(db, key) {
  db.prepare('UPDATE telegram_deeplinks SET starts = starts + 1 WHERE key = ?').run(key);
}

// Inline-клавиатура из кнопок маркетолога.
//
// 'link' уходит URL-кнопкой: Telegram открывает её сам, боту ничего не
// присылая. 'lead' и 'answer' возвращаются к нам в callback_query.
// TELEGRAM_DEEPLINK_CB_BYTES_V1 — лимит callback_data считается В БАЙТАХ.
//
// Здесь стояло data.slice(0, 64), и комментарий рядом говорил «64 байта» —
// но slice режет СИМВОЛЫ. На кириллице символ занимает два байта, и значение
// кнопки «Показать другой ответ» с русским текстом давало 116 байт при
// лимите 64. Telegram на такое не отвечает ошибкой в чат — он отвергает
// СООБЩЕНИЕ ЦЕЛИКОМ: пациент по рекламной ссылке не получал ни текста, ни
// кнопок, а счётчик переходов при этом рос. Именно так 25.10.2026 «молчала»
// ссылка «Endokrin»: восемь переходов, ноль ответов.
//
// Обрезать по байтам тоже нельзя: callback_data у «другого ответа» — это КЛЮЧ
// соседней ссылки, и обрезанный ключ просто не найдётся, то есть кнопка будет
// вести в никуда. Поэтому неподъёмную кнопку ВЫБРАСЫВАЕМ, а ответ отправляем:
// объявление важнее кнопки (это и имел в виду прежний комментарий).
const CB_LIMIT = 64;

// node — это сама ссылка либо шаг воронки внутри неё (см. STEP_MAX_DEPTH в
// shared/deeplink.js). Путь basePath — цепочка индексов кнопок от ссылки до
// этого шага; он и едет в callback_data, поэтому кнопка третьего уровня стоит
// боту те же несколько байт, что и первого.
function keyboardFor(row, node = row, basePath = []) {
  const rows = [];
  for (const [i, raw] of buttonsFor(node).entries()) {
    const b = { ...raw, index: i };
    const path = basePath.concat(i);
    if (b.kind === 'link') { rows.push([{ text: b.text, url: String(b.value) }]); continue; }
    // TELEGRAM_DEEPLINK_ANSWER_TEXT_V1 — у «другого ответа» в callback_data
    // едет НОМЕР кнопки (dl:a:<id ссылки>:<индекс>), а не её содержимое: это
    // восемь байт при тексте любой длины, и маркетолог может писать в кнопку
    // хоть абзац. Что показать — сервер возьмёт из своей же строки.
    //
    // Запасной путь по ключу остаётся для строк без id (их быть не должно,
    // но данные из будущих импортов не обязаны о нём знать).
    const data = b.kind === 'answer'
      ? (row.id != null ? `${CB_PREFIX}a:${row.id}:${path.join(':')}` : `${CB_PREFIX}a:${b.value}`)
      : `${CB_PREFIX}l:${row.key}`;
    if (Buffer.byteLength(data, 'utf8') > CB_LIMIT) {
      // Молча — но в журнал: админ должен иметь возможность узнать, почему
      // кнопка пропала, не разбирая трафик Telegram.
      console.warn('[deeplink] кнопка «' + b.text + '» в ссылке «' + row.key
        + '» пропущена: callback_data ' + Buffer.byteLength(data, 'utf8') + ' байт при лимите ' + CB_LIMIT);
      continue;
    }
    rows.push([{ text: b.text, callback_data: data }]);
  }
  return { inline_keyboard: rows };
}

// Отправка ответа. Файл идёт ВТОРЫМ сообщением, а не подписью к документу:
// подпись у Telegram ограничена 1024 символами, а прайс на несколько абзацев
// её превышает — такой documentSend просто падает, и человек не получает
// ничего. Текст важнее файла, поэтому он уходит первым и отдельно.
export async function sendDeeplinkAnswer(db, token, chatId, row, languageCode, deps = {}) {
  return sendNode(token, chatId, row, row, [], languageCode, deps);
}

// Шаг воронки отправляется ровно так же, как сама ссылка: текст с кнопками,
// следом файл. Общий код — потому что для человека в чате разницы нет, а
// вторая копия отправки разошлась бы с первой на первой же правке.
export async function sendDeeplinkStep(token, chatId, row, step, path, languageCode, deps = {}) {
  return sendNode(token, chatId, row, step, path, languageCode, deps);
}

async function sendNode(token, chatId, row, node, basePath, languageCode, deps = {}) {
  const text = pickAnswer(node, languageCode);
  const send = deps.send || sendMessage;
  const sendDoc = deps.sendDocument || sendDocument;

  if (text) {
    await send(token, chatId, text, { reply_markup: keyboardFor(row, node, basePath) }, deps);
  }

  if (!node.file_path) return { text, file: false };

  // Файла может не быть на диске: кампанию завели, файл потом убрали руками.
  // Это не повод терять ответ — текст уже ушёл.
  try {
    const abs = node.file_path.startsWith('telegram-media/')
      ? resolveMedia(node.file_path.slice('telegram-media/'.length))
      : path.join(getDataDir(), 'storage', node.file_path);
    if (!abs || !fs.existsSync(abs)) return { text, file: false };
    await sendDoc(token, chatId, fs.readFileSync(abs), node.file_name || path.basename(abs), deps);
    return { text, file: true };
  } catch (e) {
    console.warn('[deeplink file]', (e && e.message) || e);
    return { text, file: false };
  }
}

// --- заявка -----------------------------------------------------------------

// Между «нажал кнопку» и «прислал контакт» проходит отдельное сообщение, и
// состояния у чата нет. Запоминаем намерение строкой на чат.
export function rememberLead(db, chatId, key) {
  db.prepare(`INSERT INTO telegram_deeplink_pending (chat_id, key) VALUES (?, ?)
              ON CONFLICT(chat_id) DO UPDATE SET key = excluded.key,
                created_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`)
    .run(String(chatId), key);
}

// EASYMED_REVIEW telegram-10 — намерение живёт сутки. Нажал «Оставить заявку»
// и номер не прислал — через месяц он делится номером уже ради документов, и
// бессрочное намерение съедало этот контакт: устаревший лид в CRM и «Заявка
// принята» вместо привязки карты. Строку стираем в любом случае: устаревшая
// не должна ждать следующего контакта.
export function takeLead(db, chatId) {
  const row = db.prepare(
    `SELECT key FROM telegram_deeplink_pending
      WHERE chat_id = ? AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day')`).get(String(chatId));
  db.prepare('DELETE FROM telegram_deeplink_pending WHERE chat_id = ?').run(String(chatId));
  return row ? row.key : null;
}

// Заявка ложится в website_requests — туда же, куда заявки с сайта.
//
// Своя таблица для Telegram означала бы два списка новых обращений в одном
// окне у одного менеджера, и половина терялась бы просто потому, что второй
// список не открывали. Источник различает deeplink_key.
// TELEGRAM_LEAD_TO_CRM_V1 — заявка из бота сразу становится лидом CRM.
//
// Рекламная ссылка существует ровно ради лида: человек нажал «оставить заявку»
// и отдал номер. Раньше такая заявка ложилась ТОЛЬКО в «Заявки с сайта» и
// ждала, пока её кто-нибудь переложит в CRM кнопкой, — а заявка с сайта
// «Запись на приём» лид заводила сама (site/requests.js). Одно намерение из
// двух каналов вело себя по-разному, и телеграм-лиды оседали в инбоксе: на
// боевой базе первый же такой лид провисел полдня незамеченным.
//
// Лид заводится на ЛЮБОЙ тип заявки из бота, а не только на «запись». На сайте
// у «обратного звонка» есть свои формы для общих вопросов, а в боте кнопку
// «оставить заявку» жмут осознанно — это отклик на объявление, и его должен
// увидеть оператор.
//
// Обе строки пишутся ОДНОЙ транзакцией: заявка без лида — это та самая
// ситуация, которую чиним, а лид без заявки оставил бы менеджера без карточки
// с историей.
export function createLead(db, { key, fullName, phone, type }) {
  const run = db.transaction(() => {
    const dl = db.prepare('SELECT title FROM telegram_deeplinks WHERE key = ?').get(key);
    // Название объявления в заметке: без него менеджер видит лид «из телеграма»
    // и не знает, на что человек откликнулся.
    const note = '[Telegram: «' + ((dl && dl.title) || key) + '»]';
    const crm = db.prepare(`
      INSERT INTO crm_requests (full_name, phone, source, note, status)
      VALUES (?, ?, 'telegram', ?, 'in_process') RETURNING id`)
      .get(fullName || 'Telegram', phone || '', note);

    const row = db.prepare(`
      INSERT INTO website_requests (type, full_name, phone, message, locale, page, deeplink_key, crm_request_id)
      VALUES (?, ?, ?, '', '', 'telegram', ?, ?) RETURNING id`)
      .get(type || 'callback', fullName || 'Telegram', phone || '', key, crm.id);
    db.prepare('UPDATE telegram_deeplinks SET requests = requests + 1 WHERE key = ?').run(key);
    return row.id;
  });
  return run();
}

// --- разбор нажатия ---------------------------------------------------------

// 'dl:l:<key>' — начать заявку, 'dl:a:<key>' — показать другой ответ.
export function parseCallback(data) {
  const s = String(data || '');
  if (!s.startsWith(CB_PREFIX)) return null;
  const rest = s.slice(CB_PREFIX.length);
  const kind = rest.slice(0, 1);
  const payload = rest.slice(2);
  if (kind === 'l') return { kind: 'lead', key: payload };
  if (kind !== 'a') return null;
  // '<id>:<индекс>' — новый формат. Старые кнопки из УЖЕ ОТПРАВЛЕННЫХ сообщений
  // несут ключ соседней ссылки, и они обязаны продолжать работать: вчерашняя
  // реклама не должна сегодня отвечать молчанием.
  const m = /^(\d+):(\d+(?::\d+)*)$/.exec(payload);
  if (m) return { kind: 'answer', id: Number(m[1]), path: m[2].split(':').map(Number) };
  return { kind: 'answer', key: payload };
}

// Что показать по нажатию кнопки «другой ответ».
//
// Значение кнопки совпало с ключом существующей ссылки — показываем ТУ ССЫЛКУ
// (прежнее поведение, цепочка ответов). Не совпало — значит это просто текст,
// который маркетолог хотел показать, и показываем его. Одно правило вместо
// двух настроек: в редакторе от человека не требуется знать, ключ он вписал
// или текст.
export function answerForButton(db, { id, path, index }) {
  const row = db.prepare('SELECT * FROM telegram_deeplinks WHERE id = ? AND active = 1').get(id);
  if (!row) return null;
  const idx = Array.isArray(path) && path.length ? path : [index];

  // Спускаемся по пути: на каждом уровне берём кнопку, и если путь ведёт
  // глубже — переходим на её страницу. Кнопка могла быть перенастроена с
  // прошлого сообщения, поэтому «шага нет» это обычный случай, а не поломка.
  let node = row;
  let b = null;
  for (let d = 0; d < idx.length; d += 1) {
    if (!node) return null;
    b = buttonsFor(node)[idx[d]];
    if (!b) return null;
    if (d < idx.length - 1) node = hasStep(b) ? b.step : null;
  }

  if (hasStep(b)) return { row, step: b.step, path: idx };
  const value = String(b.value == null ? '' : b.value).trim();
  if (!value) return null;
  const chained = findDeeplink(db, value);
  if (chained) return { link: chained };
  // У текста-ответа своих кнопок нет, и без них он тупик: человек прочитал про
  // врача, захотел записаться — и не нашёл чем. Поэтому под текст подставляем
  // кнопку заявки ТОЙ ЖЕ ссылки, с её же подписью («Записаться», а не общее
  // «Оставить заявку», если маркетолог её задал).
  return { text: value, reply_markup: leadKeyboard(row) };
}

function leadKeyboard(row) {
  const data = `${CB_PREFIX}l:${row.key}`;
  if (Buffer.byteLength(data, 'utf8') > CB_LIMIT) return undefined;
  const own = buttonsFor(row).find((b) => b.kind === 'lead');
  return { inline_keyboard: [[{ text: (own && own.text) || DEFAULT_LEAD_BUTTON, callback_data: data }]] };
}
