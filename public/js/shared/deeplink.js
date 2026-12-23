// TELEGRAM_DEEPLINK_V1 — правила маркетинговой ссылки в бота.
//
// Живёт в public/js/shared, потому что ОБА рантайма решают одно и то же:
// браузер показывает маркетологу готовый URL и проверяет ключ в форме, сервер
// разбирает `/start <ключ>` из входящего сообщения и отдаёт тот же URL в
// список. Разойдись они хоть в одном символе — админка показывала бы ссылку,
// по которой бот не отвечает, и найти это можно было бы только вручную,
// открыв ссылку телефоном.
//
// Чистый модуль: ни DOM, ни node-встроенных. Как shared/payment-methods.js.

// Telegram отдаёт payload у /start длиной до 64 символов и принимает в нём
// только латиницу, цифры, «-» и «_». Всё остальное он либо режет, либо
// ссылка просто не открывается — поэтому это не «валидация для красоты»,
// а граница, за которой ключ перестаёт работать.
export const KEY_MAX = 64;
const KEY_RE = /^[A-Za-z0-9_-]+$/;

// Приводим к виду, который точно переживёт дорогу: пробелы по краям срезаем,
// внутренние заменяем на «_». Регистр НЕ трогаем — Telegram payload
// регистрозависим, и «Price» с «price» это разные ссылки. На листовке уже
// напечатано то, что напечатано.
export function normaliseKey(raw) {
  return String(raw || '').trim().replace(/\s+/g, '_').slice(0, KEY_MAX);
}

export function keyError(raw) {
  const k = normaliseKey(raw);
  if (!k) return 'Ключ обязателен.';
  if (!KEY_RE.test(k)) return 'Только латиница, цифры, «-» и «_».';
  if (k.length > KEY_MAX) return `Не длиннее ${KEY_MAX} символов.`;
  return '';
}

export const isValidKey = (raw) => keyError(raw) === '';

// Готовая ссылка для рекламы. Пустой username — пустая строка, а НЕ
// «https://t.me/?start=price»: бот ещё не подключён, и показать битую ссылку
// хуже, чем не показать никакой — её скопируют в объявление.
export function deeplinkUrl(botUsername, key) {
  const u = String(botUsername || '').trim().replace(/^@/, '');
  const k = normaliseKey(key);
  if (!u || !k) return '';
  return `https://t.me/${u}?start=${k}`;
}

// Ключ из входящего сообщения: '/start price' → 'price'.
//
// Разбирать приходится здесь, а не сравнением строк на месте: flow.js делал
// `cmd === '/start'` по ВСЕЙ строке, поэтому обычный /start узнавал, а
// `/start price` проваливался в ветку «вопрос живому человеку» — пациент по
// рекламной ссылке получал «мы прочитаем ваше сообщение» вместо прайса.
//
// '@BotName' после команды (так Telegram пишет её в группах) отбрасываем.
export function startPayload(text) {
  const m = /^\/start(?:@\S+)?(?:\s+(\S+))?/i.exec(String(text || '').trim());
  if (!m) return null;                 // это вообще не /start
  return m[1] ? normaliseKey(m[1]) : '';   // '' — чистый /start, без ключа
}

// Какой перевод показать. Telegram даёт language_code вида 'uz', 'ru-RU', 'en'.
//
// Откат на русский, а не на первый непустой: заполняют обычно русский, и
// англичанин, которому прилетел узбекский текст, решит, что бот сломан.
// Русский в этой клинике понимают все, кто вообще пишет боту.
export function pickAnswer(row, languageCode) {
  const lang = String(languageCode || '').slice(0, 2).toLowerCase();
  const byLang = { uz: row && row.answer_uz, en: row && row.answer_en };
  const chosen = (byLang[lang] || '').trim();
  return chosen || String((row && row.answer_ru) || '').trim();
}

// Кнопки под ответом. Хранятся JSON-строкой, и прийти может что угодно:
// пустая строка у старой записи, обрезанный JSON, объект вместо массива.
// Ни один из этих случаев не должен ронять ответ боту — человек по рекламе
// уже в чате и ждёт, а кнопки это добавка к тексту, а не сам текст.
export const BUTTON_KINDS = ['lead', 'link', 'answer'];

// TELEGRAM_DEEPLINK_FUNNEL_V1 — шаг воронки живёт ВНУТРИ кнопки.
//
// «Показать подробности» может нести собственную страницу: текст, фото и свои
// кнопки, у которых снова может быть своя страница. Это воронка: объявление →
// подробнее о враче (с фото) → цены → записаться.
//
// Шаг намеренно устроен как МИНИ-ССЫЛКА: те же поля answer_ru/uz/en,
// file_path, file_name, buttons. Поэтому и pickAnswer, и buttonsFor, и
// отправка файла работают с ним без единой ветки «а если это шаг».
//
// Хранится шаг прямо в JSON кнопок родительской ссылки, а не отдельной
// строкой в таблице: строке нужен ключ, ключ печатается в рекламе, и список
// рекламных ссылок заполнился бы служебными «endo__d2», которые никто не
// рекламирует. Адресуется шаг путём индексов (см. callback_data в deeplinks.js).
export const STEP_MAX_DEPTH = 3;

export function parseButtons(raw, depth = 0) {
  let list = raw;
  if (!Array.isArray(list)) {
    try { list = JSON.parse(String(raw || '') || '[]'); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  return list.filter(isUsableButton).map((b) => normaliseButton(b, depth));
}

// Вложенность ограничена: JSON кнопок правится и руками, и циклическая или
// бесконечно глубокая структура не должна уводить бота в рекурсию.
function normaliseButton(b, depth) {
  if (!hasStep(b)) return b;
  const s = b.step;
  return { ...b, step: {
    answer_ru: str(s.answer_ru), answer_uz: str(s.answer_uz), answer_en: str(s.answer_en),
    file_path: str(s.file_path), file_name: str(s.file_name),
    buttons: depth >= STEP_MAX_DEPTH ? [] : parseButtons(s.buttons, depth + 1),
  } };
}

const str = (v) => String(v == null ? '' : v).trim();

// Шаг считается заполненным, если есть что показать: текст или файл. Пустая
// страница хуже отсутствия кнопки — человек нажал и получил тишину.
export function hasStep(b) {
  const s = b && b.kind === 'answer' && b.step;
  if (!s || typeof s !== 'object') return false;
  return !!(str(s.answer_ru) || str(s.answer_uz) || str(s.answer_en) || str(s.file_path));
}

function isUsableButton(b) {
  if (!b || typeof b !== 'object') return false;
  if (!String(b.text || '').trim()) return false;              // кнопка без подписи
  if (!BUTTON_KINDS.includes(b.kind)) return false;
  // 'lead' сам по себе осмыслен; у 'answer' может быть своя страница вместо
  // значения; остальным нужно, КУДА вести.
  if (b.kind === 'lead') return true;
  if (hasStep(b)) return true;
  return !!String(b.value || '').trim();
}

// Подпись кнопки «оставить заявку», когда маркетолог не задал ни одной своей.
// Ответ без единой кнопки — тупик: человек прочитал прайс, захотел записаться
// и не нашёл чем.
export const DEFAULT_LEAD_BUTTON = 'Оставить заявку';

export function buttonsFor(row) {
  const list = parseButtons(row && row.buttons);
  return list.length ? list : [{ text: DEFAULT_LEAD_BUTTON, kind: 'lead', value: '' }];
}
