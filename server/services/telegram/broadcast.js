// TELEGRAM_BROADCAST_V1 — статистика бота и рассылка сообщений пациентам.
//
// Аудитория рассылки ограничена не нашим решением, а Telegram: бот может
// написать только тому, кто САМ его открыл. Поэтому «все пациенты клиники» —
// недостижимое множество в принципе, и получатели всегда берутся из
// telegram_links, а фильтры лишь сужают их.

import { sendMessage, sendPhoto, sendDocument, photoFileId, TelegramError } from './api.js';
import { findPatientsByPhone } from './documents.js';
import { logMessage } from './flow.js';
import { readMedia } from './media.js';   // TELEGRAM_MEDIA_V1
import { inLocalRange } from '../domain/day.js';   // EASYMED_REVIEW telegram-5 — местные сутки клиники
import { outstandingWhere } from '../domain/money.js';   // EASYMED_REVIEW telegram-6 — долг как в кассе
// TELEGRAM_CHAT_FILE_V1 — лимит подписи к файлу общий с перепиской, а не
// вторая его копия здесь.
import { CAPTION_LIMIT } from '../../../public/js/shared/chat-attachment.js';
// TELEGRAM_PUSH_SEGMENTS_V1 — периоды общие с экраном: см. комментарий в файле.
import { LAST_VISIT_PERIODS, LAST_VISIT_BY_ID } from '../../../public/js/shared/telegram-segments.js';
export { LAST_VISIT_PERIODS };

// Telegram душит рассылки примерно с 30 сообщений в секунду. Держимся ниже:
// потерянное сообщение дороже лишней секунды.
// TELEGRAM_PUSH_FILES_V1 — тип вложения определяем по расширению, а не по
// тому, что сказал браузер: Telegram откажется показать не-картинку как фото,
// и рассылка уйдёт битой. Всё неизвестное отправляем документом — это
// работает всегда.
const PHOTO_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
export function kindForFile(filePath) {
  if (!filePath) return 'text';
  const name = String(filePath).toLowerCase();
  const dot = name.lastIndexOf('.');
  return PHOTO_EXT.has(dot > -1 ? name.slice(dot) : '') ? 'photo' : 'document';
}

const SEND_INTERVAL_MS = 50;
const COVERAGE_WINDOW_DAYS = 90;

// TELEGRAM_BROADCAST_IMG_V1 — подпись к картинке ограничена 1024 символами,
// тогда как у обычного сообщения лимит 4096. Русский и узбекский тексты
// склеиваются, поэтому в подпись они помещаются далеко не всегда. Молча
// обрезать сообщение клиники пациентам НЕЛЬЗЯ: если текст длиннее — картинка
// уходит первой, а текст следом отдельным сообщением, целиком.


// TELEGRAM_MEDIA_V1 — проверка пути и чтение с диска вынесены в media.js:
// той же корзиной telegram-media пользуется вложение оператора в переписке
// (chat.js), и вторая копия проверки обхода каталога разошлась бы с этой.
// Имя сохранено — под ним функция известна тестам и рассылке.
export const readBroadcastImage = readMedia;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Статистика: подключения и охват
// ---------------------------------------------------------------------------
// Окно графика запусков. Тридцать дней — тот же период, что у остальных
// суточных графиков в отчётах: их читают рядом и сравнивают глазами.
const DAILY_WINDOW_DAYS = 30;

export function botStats(db) {
  const links = db.prepare('SELECT * FROM telegram_links').all();
  const active = links.filter((l) => !l.revoked_at && !l.blocked_at);

  // Сколько КАРТ открывают активные связки. Число больше количества чатов:
  // один номер — это часто вся семья, и администратор должен видеть именно
  // столько карт, сколько реально доступно через бота.
  const cards = new Set();
  for (const l of active) for (const p of findPatientsByPhone(db, l.phone)) cards.add(p.id);

  // Охват считаем от пациентов, которые ЛЕЧАТСЯ, а не от всего архива: в базе
  // почти 70 000 карт, и охват «от всех» навсегда остался бы околонулевым и
  // ничего бы не говорил.
  const recent = db.prepare(
    `SELECT COUNT(DISTINCT patient_id) c FROM visits
      WHERE visit_date >= date('now', ?)`).get(`-${COVERAGE_WINDOW_DAYS} days`).c;
  const recentConnected = db.prepare(
    `SELECT COUNT(DISTINCT v.patient_id) c FROM visits v
      WHERE v.visit_date >= date('now', ?) AND v.patient_id IN (${
        cards.size ? [...cards].join(',') : 'NULL'})`).get(`-${COVERAGE_WINDOW_DAYS} days`).c;

  // Подключения по неделям — видно, работает ли продвижение на стойке.
  const weekly = db.prepare(
    `SELECT strftime('%Y-%W', linked_at) AS week, COUNT(*) c
       FROM telegram_links
      WHERE linked_at >= date('now','-56 days')
      GROUP BY week ORDER BY week`).all();

  // TG_DAILY_STARTS_V1 — сколько человек ЗАПУСКАЕТ бота каждый день.
  //
  // Плитки отвечают «сколько подключено всего», но не «растёт ли это». Столбики
  // по дням показывают отдачу от продвижения на стойке: поставили табличку с
  // QR — видно назавтра.
  //
  // «Запустил» — это ПЕРВОЕ входящее сообщение чата, а не нажатие /start:
  // /start жмут по многу раз, и график считал бы одного человека десятком.
  // Первое сообщение у чата ровно одно, поэтому каждый попадает в свой день
  // единожды.
  //
  // Рядом — сколько из них дошло до подключения (поделились номером). Это две
  // разные величины: человек может открыть бота и уйти, так и не дав телефон,
  // и разрыв между столбиками — ровно то место, где теряются пациенты.
  const startedRaw = new Map(db.prepare(`
    WITH firsts AS (
      SELECT chat_id, MIN(created_at) AS first_at
        FROM telegram_messages WHERE direction = 'in' GROUP BY chat_id)
    SELECT date(first_at, 'localtime') AS day, COUNT(*) AS c
      FROM firsts
     WHERE date(first_at, 'localtime') >= date('now', 'localtime', ?)
     GROUP BY day`).all(`-${DAILY_WINDOW_DAYS - 1} days`).map((r) => [r.day, r.c]));

  const linkedRaw = new Map(db.prepare(`
    SELECT date(linked_at, 'localtime') AS day, COUNT(*) AS c
      FROM telegram_links
     WHERE date(linked_at, 'localtime') >= date('now', 'localtime', ?)
     GROUP BY day`).all(`-${DAILY_WINDOW_DAYS - 1} days`).map((r) => [r.day, r.c]));

  // Дни без единого запуска обязаны быть в ряду: пропуск в графике читается как
  // «данных нет», а не как «никто не пришёл», и провал становится невидимым.
  const daily = db.prepare(`
    WITH RECURSIVE d(day) AS (
      SELECT date('now','localtime', ?)
      UNION ALL SELECT date(day, '+1 day') FROM d WHERE day < date('now','localtime'))
    SELECT day FROM d`).all(`-${DAILY_WINDOW_DAYS - 1} days`)
    .map((r) => ({ day: r.day, started: startedRaw.get(r.day) || 0, linked: linkedRaw.get(r.day) || 0 }));

  return {
    daily,
    daily_window_days: DAILY_WINDOW_DAYS,
    chats_active: active.length,
    chats_revoked: links.filter((l) => l.revoked_at).length,
    chats_blocked: links.filter((l) => l.blocked_at && !l.revoked_at).length,
    cards_reachable: cards.size,
    recent_patients: recent,
    recent_connected: recentConnected,
    coverage_pct: recent ? Math.round((recentConnected / recent) * 100) : 0,
    coverage_window_days: COVERAGE_WINDOW_DAYS,
    weekly,
    documents_sent: db.prepare("SELECT COUNT(*) c FROM telegram_deliveries WHERE status='sent'").get().c,
  };
}

// ---------------------------------------------------------------------------
// Отбор получателей
// ---------------------------------------------------------------------------
//
// Возвращает [{link, patients}] — связки, у которых ХОТЯ БЫ ОДИН пациент
// проходит фильтр. Заблокировавшие бота и отвязанные исключены всегда.
export function resolveAudience(db, filters = {}) {
  const links = db.prepare(
    'SELECT * FROM telegram_links WHERE revoked_at IS NULL AND blocked_at IS NULL ORDER BY id').all();

  const out = [];
  for (const link of links) {
    const patients = findPatientsByPhone(db, link.phone);
    const matching = patients.filter((p) => matchesFilters(db, p.id, filters));
    if (matching.length) out.push({ link, patients: matching });
  }
  return out;
}

// Список ключей — ОДИН на проверку «фильтров нет» и на саму проверку.
// Разойдись они, фильтр, которого нет в этом списке, выбранный в одиночку,
// означал бы «фильтров нет» — то есть рассылку ВСЕМ вместо узкой группы.
// Это худшая из возможных ошибок здесь, и она молчаливая.
const FILTER_KEYS = ['visited_from', 'visited_to', 'unpaid', 'doctor_id',
                     'gender', 'age_min', 'age_max', 'last_visit',
                     // TELEGRAM_PUSH_DOCTOR_GROUP_V1 — «какую группу услуг получал».
                     'service_type_id'];
const isSet = (v) => v !== undefined && v !== null && v !== '' && v !== false;

function matchesFilters(db, patientId, f) {
  const noFilters = !f || !FILTER_KEYS.some((k) => isSet(f[k]));
  if (noFilters) return true;

  if (isSet(f.gender)) {
    const g = db.prepare('SELECT gender FROM patients WHERE id = ?').get(patientId);
    if (!g || String(g.gender || '') !== String(f.gender)) return false;
  }

  if (isSet(f.age_min) || isSet(f.age_max)) {
    // Возраст считаем от даты рождения, а не держим отдельным полем: поле
    // пришлось бы пересчитывать, и однажды оно бы отстало.
    const r = db.prepare(
      `SELECT CAST((julianday('now') - julianday(date_of_birth)) / 365.25 AS INTEGER) AS age
         FROM patients WHERE id = ? AND date_of_birth IS NOT NULL AND TRIM(date_of_birth) <> ''`).get(patientId);
    // Без даты рождения пациент в возрастную группу не попадает: включить его
    // «на всякий случай» значит отправить подростковую акцию кому угодно.
    if (!r || r.age == null) return false;
    if (isSet(f.age_min) && r.age < Number(f.age_min)) return false;
    if (isSet(f.age_max) && r.age > Number(f.age_max)) return false;
  }

  if (isSet(f.last_visit)) {
    const period = LAST_VISIT_BY_ID.get(f.last_visit);
    if (!period) return false;
    const last = db.prepare('SELECT MAX(visit_date) AS d FROM visits WHERE patient_id = ?').get(patientId);
    // Ни одного визита — ни в одну группу: «не был больше года» про того, кто
    // когда-то был, а не про того, кто не приходил никогда.
    if (!last || !last.d) return false;
    const edge = db.prepare(`SELECT date('now', ?) AS d`).get('-' + period.months + ' months').d;
    if (period.over ? !(last.d < edge) : !(last.d >= edge)) return false;
  }

  if (f.visited_from || f.visited_to) {
    // EASYMED_REVIEW telegram-5 — visit_date хранится меткой времени в UTC, а
    // «с … по …» — местные дни. Строковое BETWEEN по дням выбрасывало весь
    // последний день (…T06:30Z > '…-20') и считало ночные визиты вчерашними.
    const from = f.visited_from || '0000-01-01';
    const to = f.visited_to || '9999-12-31';
    const n = db.prepare(
      `SELECT COUNT(*) c FROM visits WHERE patient_id = ? AND ${inLocalRange('visit_date')}`)
      .get(patientId, from, to).c;
    if (!n) return false;
  }

  if (f.doctor_id) {
    // TELEGRAM_PUSH_DOCTOR_GROUP_V1 — врач считается И как врач визита, И как
    // ИСПОЛНИТЕЛЬ услуги.
    //
    // У визита один doctor_id — тот, к кому записаны, — но услуги внутри
    // ведут разные люди: УЗИ в день приёма делает узист, а визит оформлен на
    // гинеколога. Отбор только по визиту терял бы всех пациентов узиста, и
    // «рассылка пациентам УЗИ» уходила бы в пустоту при тысяче исследований.
    const doctorId = Number(f.doctor_id);
    const n = db.prepare(`
      SELECT COUNT(*) c FROM visits v
       WHERE v.patient_id = ?
         AND (v.doctor_id = ?
              OR EXISTS (SELECT 1 FROM visit_services vs
                          WHERE vs.visit_id = v.id AND vs.doctor_id = ?))`)
      .get(patientId, doctorId, doctorId).c;
    if (!n) return false;
  }

  // TELEGRAM_PUSH_DOCTOR_GROUP_V1 — «какую группу услуг получал».
  //
  // Группа — это services.type_id (Консультации, Диагностика, Лаборатория…),
  // то же поле, по которому считаются групповые ставки врачей. Берём ПОЛУЧЕННЫЕ
  // услуги, то есть строки визитов пациента, а не то, что ему когда-то
  // предлагали: рассылка про УЗИ нужна тем, кто его делал.
  if (isSet(f.service_type_id)) {
    const n = db.prepare(`
      SELECT COUNT(*) c
        FROM visit_services vs
        JOIN visits v   ON v.id = vs.visit_id
        JOIN services sv ON sv.id = vs.service_id
       WHERE v.patient_id = ? AND sv.type_id = ?`)
      .get(patientId, Number(f.service_type_id)).c;
    if (!n) return false;
  }

  if (f.unpaid) {
    // EASYMED_REVIEW telegram-6 — долг пациента считается так же, как в кассе:
    // свой счёт (payer_id IS NULL) в статусе из OUTSTANDING_STATUSES. Счёт
    // плательщика (госпрограмма, страховая, организация) в кассе не
    // оплачивается никогда, а возвращённый — не долг; своё правило здесь
    // слало напоминание о долге тем, у кого касса долга не видит.
    const n = db.prepare(
      `SELECT COUNT(*) c FROM invoices
        WHERE patient_id = ? AND payer_id IS NULL AND ${outstandingWhere()}`)
      .get(patientId).c;
    if (!n) return false;
  }
  return true;
}

// Предпросмотр: точное число получателей и несколько имён — чтобы человек
// увидел, кому это уйдёт, ДО отправки, а не после.
export function previewAudience(db, filters = {}, sampleSize = 8) {
  const audience = resolveAudience(db, filters);
  return {
    count: audience.length,
    cards: audience.reduce((n, a) => n + a.patients.length, 0),
    sample: audience.slice(0, sampleSize).map((a) => ({
      name: a.patients.map((p) => p.full_name).join(', '),
      tg: a.link.tg_name || a.link.tg_username || '',
    })),
  };
}

// ---------------------------------------------------------------------------
// Отправка
// ---------------------------------------------------------------------------
export function composeText(textRu, textUz) {
  const ru = String(textRu || '').trim();
  const uz = String(textUz || '').trim();
  return uz ? `${ru}\n\n${uz}` : ru;
}

// Запускает рассылку и возвращает её id СРАЗУ: сотня получателей — это
// несколько секунд, и держать всё это время открытым HTTP-запрос незачем.
// Ход выполнения читается из строки telegram_broadcasts.
export function startBroadcast(db, token, { textRu, textUz = '', filters = {}, userId = null, imagePath = null, filePath = null, linkUrl = null, linkText = '' }, deps = {}) {
  const text = composeText(textRu, textUz);
  if (!text) throw new Error('Пустое сообщение не рассылается.');

  // TELEGRAM_PUSH_FILES_V1 — вложением может быть не только картинка.
  // `imagePath` остаётся ради существующего экрана рассылки; `filePath` —
  // общий случай (прайс, памятка в PDF). Это ОДНО поле в базе и один путь
  // кода: два параллельных вложения разошлись бы при первой же правке.
  const mediaPath = filePath || imagePath;
  const kind = kindForFile(mediaPath);

  // Файл читаем ДО вставки строки и до первой отправки: если он пропал,
  // честнее отказать сразу, чем разослать половине пациентов голый текст,
  // который администратор задумывал как баннер с подписью.
  const media = mediaPath ? readBroadcastImage(mediaPath) : null;
  if (mediaPath && !media) throw new Error('Файл не найден на диске — загрузите его заново.');
  const image = media ? { ...media, kind } : null;
  const imagePathForRow = mediaPath;

  // Ссылку проверяем ДО первой отправки. Telegram отвергает кнопку с кривым
  // URL ответом на ВЕСЬ запрос — то есть рассылка молча не уйдёт никому, и
  // причина будет видна только в логе.
  const link = normalizeLink(linkUrl, linkText);

  const audience = resolveAudience(db, filters);
  const bc = db.prepare(
    `INSERT INTO telegram_broadcasts (text_ru, text_uz, filters, audience_count, created_by, image_path, link_url, link_text)
     VALUES (?,?,?,?,?,?,?,?) RETURNING id`)
    .get(String(textRu || ''), String(textUz || ''), JSON.stringify(filters || {}), audience.length, userId,
         imagePathForRow || null, link ? link.url : null, link ? link.text : null);

  const addTarget = db.prepare(
    'INSERT OR IGNORE INTO telegram_broadcast_targets (broadcast_id, chat_id) VALUES (?,?)');
  for (const a of audience) addTarget.run(bc.id, a.link.chat_id);

  // Сама отправка — вне HTTP-запроса. Ошибки внутрь не пускаем: рассылка не
  // должна ронять сервер.
  runBroadcast(db, token, bc.id, text, deps, image, link).catch((e) => {
    console.warn('[telegram] broadcast', bc.id, 'failed:', (e && e.message) || e);
    try {
      db.prepare("UPDATE telegram_broadcasts SET status='failed', finished_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").run(bc.id);
    } catch { /* база уже закрыта */ }
  });

  return { id: bc.id, audience_count: audience.length };
}

// TELEGRAM_PUSH_LINK_V1 — ссылка превращается в кнопку под сообщением.
// Telegram принимает только http(s) и tg://; всё остальное он отвергает
// ответом на весь запрос, поэтому мусор отсекаем здесь, а не у него.
export function normalizeLink(url, text) {
  const u = String(url || '').trim();
  if (!u) return null;
  if (!/^(https?:\/\/|tg:\/\/)/i.test(u)) throw new Error('Ссылка должна начинаться с https:// — Telegram другие не принимает.');
  // Подпись кнопки по умолчанию, а не пустая: кнопка без текста невозможна.
  const label = String(text || '').trim() || 'Подробнее';
  if (label.length > 64) throw new Error('Надпись на кнопке длиннее 64 символов.');
  return { url: u, text: label };
}

const linkMarkup = (link) => (link ? { reply_markup: { inline_keyboard: [[{ text: link.text, url: link.url }]] } } : {});

export async function runBroadcast(db, token, broadcastId, text, deps = {}, image = null, link = null) {
  const targets = db.prepare(
    "SELECT * FROM telegram_broadcast_targets WHERE broadcast_id = ? AND status = 'pending'").all(broadcastId);

  // Текст помещается в подпись — значит уходит ОДНИМ сообщением с картинкой.
  // Не помещается — картинка, следом текст: обрезать нельзя (см. CAPTION_LIMIT).
  const asCaption = !!image && text.length <= CAPTION_LIMIT;
  // file_id первой успешной загрузки. Дальше все получатели получают картинку
  // по нему, без повторной заливки тех же байтов.
  let fileId = null;

  let sent = 0, failed = 0;
  for (const t of targets) {
    try {
      let res;
      if (!image) {
        res = await sendMessage(token, t.chat_id, text, linkMarkup(link), deps);
      } else if (image.kind === 'document') {
        // TELEGRAM_PUSH_FILES_V1 — файл (PDF и прочее). file_id здесь НЕ
        // переиспользуем: у документов он свой, и подставить сюда id фотографии
        // значит разослать всем, кроме первого, битое вложение.
        const docRes = await sendDocument(token, t.chat_id, image.buffer, image.filename,
          { caption: asCaption ? text : '', ...(asCaption ? linkMarkup(link) : {}), ...deps });
        res = asCaption ? docRes : await sendMessage(token, t.chat_id, text, linkMarkup(link), deps);
      } else {
        const photoRes = await sendPhoto(token, t.chat_id, fileId || image.buffer, {
          caption: asCaption ? text : '', filename: image.filename,
          ...(asCaption ? linkMarkup(link) : {}), ...deps,
        });
        if (!fileId) fileId = photoFileId(photoRes);
        // Ответом считаем ТЕКСТОВОЕ сообщение, если оно было: именно его
        // message_id связывает ленту переписки с тем, что прочитал пациент.
        res = asCaption ? photoRes : await sendMessage(token, t.chat_id, text, linkMarkup(link), deps);
      }
      db.prepare("UPDATE telegram_broadcast_targets SET status='sent', sent_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").run(t.id);
      // Рассылка ложится в ленту переписки: сотрудник, открывший чат, должен
      // видеть, что пациенту уже писала клиника, — иначе он ответит на вопрос,
      // на который час назад ответила рассылка. Картинку помечаем в тексте:
      // в ленте она не показывается, а знать о ней сотруднику нужно.
      logMessage(db, t.chat_id, 'out', (image ? '🖼 ' : '') + text,
        { kind: 'broadcast', tgMessageId: res && res.message_id });
      sent++;
    } catch (e) {
      // 403 — пациент заблокировал бота. Это не сбой отправки, а его решение:
      // помечаем связку и больше не беспокоим ни этой, ни следующей рассылкой.
      const blocked = e instanceof TelegramError && e.status === 403;
      db.prepare('UPDATE telegram_broadcast_targets SET status=?, error=? WHERE id=?')
        .run(blocked ? 'blocked' : 'failed', String((e && e.message) || e).slice(0, 300), t.id);
      if (blocked) {
        db.prepare(`UPDATE telegram_links SET blocked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                     WHERE chat_id = ? AND blocked_at IS NULL`).run(t.chat_id);
      }
      failed++;
    }
    db.prepare('UPDATE telegram_broadcasts SET sent_count=?, failed_count=? WHERE id=?').run(sent, failed, broadcastId);
    if (SEND_INTERVAL_MS) await sleep(SEND_INTERVAL_MS);
  }

  db.prepare(`UPDATE telegram_broadcasts SET status='done', sent_count=?, failed_count=?,
              finished_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?`).run(sent, failed, broadcastId);
  return { sent, failed };
}

export function broadcastStatus(db, id) {
  const bc = db.prepare('SELECT * FROM telegram_broadcasts WHERE id = ?').get(Number(id));
  if (!bc) return null;
  return {
    ...bc,
    blocked_count: db.prepare("SELECT COUNT(*) c FROM telegram_broadcast_targets WHERE broadcast_id=? AND status='blocked'").get(bc.id).c,
  };
}

// TELEGRAM_PUSH_STATS_V1 — разбивка доставки по рассылке.
//
// ЧЕГО ЗДЕСЬ НЕТ И НЕ МОЖЕТ БЫТЬ: «прочитано». Telegram не сообщает ботам,
// открыл ли человек сообщение — ни флагом, ни событием. Любая цифра
// «просмотров» в таком интерфейсе была бы выдумана, а решения по ней
// принимались бы как по настоящей.
//
// Что есть на самом деле:
//   sent    — Telegram принял сообщение и доставил на устройство;
//   blocked — человек запретил боту писать (ответ 403), сообщение не дошло;
//   failed  — прочий отказ Telegram.
export function broadcastStats(db, id) {
  const rows = db.prepare(
    'SELECT status, COUNT(*) n FROM telegram_broadcast_targets WHERE broadcast_id = ? GROUP BY status').all(id);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  const total = rows.reduce((n, r) => n + r.n, 0);
  return {
    total,
    sent:    by.sent    || 0,
    blocked: by.blocked || 0,
    failed:  by.failed  || 0,
    pending: by.pending || 0,
    opened:  openedAfter(db, id),
  };
}

// TELEGRAM_PUSH_OPENED_V1 — сколько человек ВЕРНУЛИСЬ в бота после рассылки.
//
// Это НЕ «просмотрено»: прочтение сообщения Telegram боту не сообщает вовсе —
// ни флагом, ни событием, и выдумывать эту цифру нельзя (по ней будут решать,
// работает ли рассылка). Достоверно известно другое: когда человек в последний
// раз что-то делал в боте — telegram_links.last_seen_at обновляет любой
// входящий апдейт (flow.js::touch). Значит можно честно посчитать тех, кто
// после отправки в бота заходил: написал, нажал кнопку, забрал документ.
//
// Момент отсчёта — finished_at, а если рассылка ещё идёт, created_at: иначе у
// незавершённой рассылки отсчёт был бы в будущем и «вернулись» всегда ноль.
//
// Считаем только по доставленным (status='sent'): у заблокировавшего бота
// активность могла быть до блокировки, и приписывать её рассылке — враньё.
function openedAfter(db, id) {
  const b = db.prepare('SELECT created_at, finished_at FROM telegram_broadcasts WHERE id = ?').get(id);
  if (!b) return 0;
  const since = b.finished_at || b.created_at;
  if (!since) return 0;
  return db.prepare(`
    -- DISTINCT по чату: один chat_id может иметь НЕСКОЛЬКО связок
    -- (один телефон на семью, повторная привязка), и обычный COUNT(*)
    -- умножал бы человека на число его связок. На боевой базе это давало
    -- «вернулись 4» при двух доставленных — 200%, то есть число, которое
    -- само себя опровергает.
    SELECT COUNT(DISTINCT t.chat_id) n
      FROM telegram_broadcast_targets t
      JOIN telegram_links l ON l.chat_id = t.chat_id
     WHERE t.broadcast_id = ? AND t.status = 'sent'
       AND l.last_seen_at IS NOT NULL AND l.last_seen_at >= ?`).get(id, since).n;
}

export function broadcastHistory(db, limit = 20) {
  return db.prepare(
    `SELECT b.*, u.full_name AS author FROM telegram_broadcasts b
       LEFT JOIN users u ON u.id = b.created_by
      ORDER BY b.created_at DESC LIMIT ?`).all(Math.min(Math.max(Number(limit) || 20, 1), 100));
}

export { SEND_INTERVAL_MS, COVERAGE_WINDOW_DAYS };
