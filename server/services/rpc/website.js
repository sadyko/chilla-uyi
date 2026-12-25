// WEBSITE_ADMIN_V1 — доступ к разделу «Веб-сайт» из админки ЕРП.
//
// Раздел живёт в role_permissions под собственным ключом 'website' (как
// 'crm' у custdev), а не привязан к другому модулю: настройками сайта и
// заявками с него занимаются не те же люди, что ведут CRM или кассу.

import { canViewSection, canEditSection, hasAnyRole } from '../roles.js';
import { invalidateContentCache } from '../../site/content.js';
import { localDate } from '../domain/day.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const SECTION = 'website';

// Администратор проходит всегда, минуя role_permissions — тот же приём, что
// и в custdev.js: permissions.js снимает ограничения для is_admin, а раздел
// 'website' у роли admin в посеянных правах отдельно не значится.
const isAdmin = (user) => hasAnyRole(user, ['admin']);
const canSee   = (db, user) => isAdmin(user) || canViewSection(db, user, SECTION);
const canWrite = (db, user) => isAdmin(user) || canEditSection(db, user, SECTION);

function requireView(db, user) {
  if (!canSee(db, user)) throw new RpcError('Раздел «Веб-сайт» вам не выдан.', 403);
}
// W4 — единый гейт-хелпер обслуживает и настройки сайта, и заявки с него: то,
// что для settings звучит как «менять настройки сайта нельзя», для заявки
// читается странно («настройки»? какие настройки, я же заявку открыл»).
// Поэтому сообщение — параметр с дефолтом (settings, самый частый вызывающий),
// а вызовы websiteRequestUpdate/websiteRequestToCrm ниже передают свой текст.
function requireEdit(db, user, message = 'У вас доступ «только чтение»: менять настройки сайта нельзя.') {
  requireView(db, user);
  if (!canWrite(db, user)) {
    throw new RpcError(message, 403);
  }
}

const REQUESTS_EDIT_MESSAGE = 'У вас доступ «только чтение»: менять заявки нельзя.';

const LANGS = ['uz', 'ru', 'en'];
const MAX_BYTES = 64 * 1024;

export function websiteSettingsGet(db, args, user) {
  requireView(db, user);
  const row = db.prepare('SELECT settings, updated_at FROM website_settings WHERE id = 1').get();
  let settings = {};
  try { settings = JSON.parse((row && row.settings) || '{}'); } catch { settings = {}; }
  return {
    settings,
    site_port: Number(process.env.SITE_PORT ?? 8001),
    updated_at: row ? row.updated_at : null,
  };
}

// Сохранение доверяет содержимому строк (тот же уровень доверия, что у
// doc_settings): это ввод администратора, а не публичной формы, поэтому
// HTML внутри значений не экранируется. Проверяются только форма и размер
// объекта — а не то, что администратор туда написал.
export function websiteSettingsSave(db, args, user) {
  requireEdit(db, user);
  const a = args || {};
  const input = a.settings;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RpcError('Настройки сайта должны быть объектом.', 400);
  }

  // JSON.parse(JSON.stringify()) — тот же круговой проход, что нормализует
  // JSON везде в проекте: функции/undefined/симовлы молча выпадают, а не
  // падают на сохранении или на публичной отдаче content.js.
  let settings;
  try { settings = JSON.parse(JSON.stringify(input)); }
  catch { throw new RpcError('Настройки сайта нельзя сериализовать в JSON.', 400); }

  const json = JSON.stringify(settings);
  if (Buffer.byteLength(json, 'utf8') > MAX_BYTES) {
    throw new RpcError('Настройки сайта превышают 64 КБ.', 400);
  }
  if (settings.default_lang !== undefined && !LANGS.includes(settings.default_lang)) {
    throw new RpcError('default_lang должен быть uz, ru или en.', 400);
  }
  if (settings.langs !== undefined) {
    if (!Array.isArray(settings.langs) || settings.langs.some((l) => !LANGS.includes(l))) {
      throw new RpcError('langs должен быть подмножеством uz, ru, en.', 400);
    }
  }
  // W2 (fix-wave 2) — {default_lang:'uz', langs:['ru','en']} на сайте
  // означает бесконечный редирект (/uz/ отключён -> уводит на default_lang,
  // а default_lang сам отключён), поэтому это отклоняется здесь же, до
  // записи в БД, а не только смягчается на чтении (server/site/content.js
  // defaultLangFromSettings — вторая линия обороны на случай, если строка
  // в website_settings всё же оказалась в таком виде в обход этой проверки).
  if (settings.default_lang !== undefined && Array.isArray(settings.langs) && settings.langs.length &&
      !settings.langs.includes(settings.default_lang)) {
    throw new RpcError('default_lang должен входить в langs — иначе сайт не открывается.', 400);
  }

  // WEBSITE_SETTINGS_LOST_UPDATE_V1 — защита от «потерянного обновления».
  //
  // Сохранение всегда шлёт ВЕСЬ объект (read-modify-write), и до сих пор оно
  // записывалось вслепую. Значит вкладка, открывшая настройки час назад, при
  // нажатии «Сохранить» затирала всё, что записали после неё, — своей давно
  // устаревшей копией. Ровно так и пропал заполненный герой вместе с блоком
  // преимуществ: объект вернулся к пустым {} с новым updated_at, и по базе это
  // выглядело как обычное сохранение.
  //
  // Клиент присылает updated_at, который он ПРОЧИТАЛ. Не совпало с тем, что
  // сейчас в базе, — значит между чтением и записью кто-то успел сохранить, и
  // мы отказываем вместо того, чтобы молча стереть его работу.
  //
  // Поле необязательное: старый клиент (и любой вызов без него) работает
  // по-прежнему. Это осознанный компромисс — иначе обновление сервера ломало
  // бы вкладки, открытые до него.
  const prev = a.prev_updated_at;
  if (prev !== undefined && prev !== null && prev !== '') {
    const cur = db.prepare('SELECT updated_at FROM website_settings WHERE id = 1').get();
    if (cur && String(cur.updated_at) !== String(prev)) {
      throw new RpcError(
        'Настройки сайта изменились в другом окне уже после того, как эта страница их прочитала. '
        + 'Обновите страницу и внесите правку заново — иначе вы сотрёте чужие изменения.', 409);
    }
  }

  // Метка времени с МИЛЛИСЕКУНДАМИ (%f, а не %S). С точностью до секунды два
  // сохранения внутри одной секунды неразличимы, и проверка версии выше их
  // пропускала бы — окно маленькое, но это ровно та дыра, ради закрытия
  // которой проверка и добавлена.
  db.prepare(`UPDATE website_settings
                 SET settings = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id = 1`).run(json);
  // Публичный сайт кэширует настройки на 30с (server/site/content.js); без
  // сброса админ увидел бы своё изменение, а посетитель — старые данные ещё
  // до половины минуты.
  invalidateContentCache();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// WEBSITE_ADMIN_V1 — «Входящие заявки» (website_requests): очередь того, что
// прислали с публичного сайта, + перевод заявки в CRM-лид.

const REQUEST_STATUSES = ['new', 'in_progress', 'done', 'spam'];

// Полный набор колонок website_requests, КРОМЕ ip_hash/user_agent — это
// техническая защита от злоупотреблений на публичной форме, персоналу она
// не нужна и наружу (даже во внутренний RPC) не отдаётся.
const REQUEST_COLUMNS = `
  wr.id, wr.type, wr.status, wr.full_name, wr.phone, wr.email, wr.message,
  wr.service_id, wr.doctor_id, wr.department_id, wr.preferred_date, wr.preferred_time,
  wr.locale, wr.page, wr.crm_request_id, wr.assigned_to, wr.staff_notes,
  wr.created_at, wr.updated_at
`;

export function websiteRequestsList(db, args, user) {
  requireView(db, user);
  const a = args || {};

  const where = [];
  const params = [];
  // EASYMED_REVIEW website-admin-4 — инбокс шлёт календарные даты клиники (ymdLocal),
  // поэтому день заявки — местный: ночная заявка 02:30 по Ташкенту лежит в «Сегодня»,
  // а не во вчерашнем UTC-дне. «Отчёт по сайту» считает всё в UTC (см. заголовок
  // website-report.js) и шлёт utc_days: его «Все заявки» — тем же днём, что KPI.
  const day = a.utc_days === true ? 'date(wr.created_at)' : localDate('wr.created_at');
  if (a.from) { where.push(`${day} >= date(?)`); params.push(a.from); }
  if (a.to)   { where.push(`${day} <= date(?)`); params.push(a.to); }
  if (a.type)   { where.push('wr.type = ?'); params.push(a.type); }
  if (a.status) { where.push('wr.status = ?'); params.push(a.status); }
  const q = a.q != null ? String(a.q).trim() : '';
  if (q) {
    // Имя — через lower_uni (регистронезависимо и для кириллицы), телефон —
    // по цифрам. EASYMED_REVIEW website-admin-7 — форма сайта хранит номер как
    // набран («+998 (90) 123-45-67»), поэтому из него убираются не только пробелы,
    // но и скобки, дефисы, плюс и точки. Запрос без цифр телефон не ищет: '%%'
    // совпал бы с каждой заявкой.
    const digits = q.replace(/\D/g, '');
    if (digits) {
      where.push(`(lower_uni(wr.full_name) LIKE lower_uni(?) OR
        REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(wr.phone, ' ', ''), '-', ''), '(', ''), ')', ''), '+', ''), '.', '') LIKE ?)`);
      params.push(`%${q}%`, `%${digits}%`);
    } else {
      where.push('lower_uni(wr.full_name) LIKE lower_uni(?)');
      params.push(`%${q}%`);
    }
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM website_requests wr ${whereSql}`).get(...params);
  const total = totalRow ? totalRow.n : 0;

  let limit = Number(a.limit);
  if (!Number.isFinite(limit) || limit <= 0) limit = 50;
  limit = Math.min(Math.floor(limit), 200);
  let offset = Number(a.offset);
  if (!Number.isFinite(offset) || offset < 0) offset = 0;
  offset = Math.floor(offset);

  const rows = db.prepare(`
    SELECT ${REQUEST_COLUMNS},
           cr.status  AS crm_status,
           sv.name    AS service_name,
           doc.full_name AS doctor_name,
           au.full_name  AS assigned_name
      FROM website_requests wr
      LEFT JOIN crm_requests cr ON cr.id = wr.crm_request_id
      LEFT JOIN services sv     ON sv.id = wr.service_id
      LEFT JOIN users doc       ON doc.id = wr.doctor_id
      LEFT JOIN users au        ON au.id = wr.assigned_to
      ${whereSql}
     ORDER BY wr.created_at DESC
     LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  // WEBSITE_ADMIN_V1 (W2-R2) — «Ответственный» в карточке заявки выбирает из
  // живых сотрудников клиники, а не пишет id руками: список сотрудников не
  // зарегистрирован в schema-registry (та же причина, что и у website_* таблиц
  // выше), поэтому вьюха не может дотянуться до него через supabase.from('users').
  // id+full_name — ровно то, что нужно <select>, ничего больше.
  const assignable = db.prepare(
    `SELECT id, full_name FROM users WHERE active = 1 ORDER BY full_name`
  ).all();

  return { rows, total, assignable };
}

// staff_notes только РАСТЁТ: каждая заметка — новая строка с временем и
// именем сотрудника, старые никогда не перезаписываются и не пропадают.
export function websiteRequestUpdate(db, args, user) {
  requireEdit(db, user, REQUESTS_EDIT_MESSAGE);
  const a = args || {};

  const existing = db.prepare('SELECT id FROM website_requests WHERE id = ?').get(a.id);
  if (!existing) throw new RpcError('Заявка не найдена.', 400);

  const sets = [];
  const params = [];

  if (a.status !== undefined) {
    if (!REQUEST_STATUSES.includes(a.status)) {
      throw new RpcError('Недопустимый статус заявки.', 400);
    }
    sets.push('status = ?');
    params.push(a.status);
  }

  if (a.assigned_to !== undefined) {
    if (a.assigned_to === null) {
      sets.push('assigned_to = NULL');
    } else {
      const u = db.prepare('SELECT id FROM users WHERE id = ?').get(a.assigned_to);
      if (!u) throw new RpcError('Указанный сотрудник не найден.', 400);
      sets.push('assigned_to = ?');
      params.push(a.assigned_to);
    }
  }

  if (a.note) {
    // EASYMED_REVIEW website-admin-5 — метка по часам клиники: toISOString() давал
    // UTC, и история заметок отставала на пять часов.
    const stamp = db.prepare("SELECT strftime('%Y-%m-%d %H:%M','now','localtime') s").get().s;
    const actor = (user && (user.full_name || user.username)) || 'system';
    sets.push('staff_notes = staff_notes || ?');
    params.push(`[${stamp} ${actor}] ${String(a.note)}\n`);
  }

  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')");
  db.prepare(`UPDATE website_requests SET ${sets.join(', ')} WHERE id = ?`).run(...params, a.id);
  return { ok: true };
}

// Разовый переход «заявка сайта» -> «лид CRM»: обратной ссылки достаточно
// (crm_request_id), поэтому повторная конверсия той же заявки запрещена, а
// не перезаписывает лид.
export function websiteRequestToCrm(db, args, user) {
  requireEdit(db, user, REQUESTS_EDIT_MESSAGE);
  const a = args || {};

  const row = db.prepare('SELECT * FROM website_requests WHERE id = ?').get(a.id);
  if (!row) throw new RpcError('Заявка не найдена.', 400);
  if (row.crm_request_id != null) {
    throw new RpcError('Заявка уже конвертирована в CRM.', 400);
  }

  const run = db.transaction(() => {
    const note = `${row.message || ''} [конвертировано из заявки сайта]`;
    const crmId = db.prepare(`
      INSERT INTO crm_requests (full_name, phone, source, note, status, service_id, scheduled_date)
      VALUES (?, ?, 'website', ?, 'in_process', ?, ?)
    `).run(row.full_name, row.phone, note, row.service_id ?? null, row.preferred_date ?? null).lastInsertRowid;

    // EASYMED_REVIEW website-admin-6 — запись на приём без лида (приём заявки счёл её
    // спамом) получает ту же строку услуги, что handleRequest (server/site/requests.js)
    // пишет обычной записи: список услуг лида CRM читает из crm_request_services, и без
    // строки пропали бы услуга, врач и время дня.
    if (row.type === 'appointment') {
      db.prepare(`INSERT INTO crm_request_services (request_id, service_id, scheduled_date, status, doctor_id, note)
                  VALUES (?, ?, ?, 'pending', ?, ?)`)
        .run(crmId, row.service_id ?? null, row.preferred_date ?? null, row.doctor_id ?? null, row.preferred_time || null);
    }

    db.prepare(`UPDATE website_requests
                   SET crm_request_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                 WHERE id = ?`).run(crmId, a.id);
    return crmId;
  });

  return { crm_request_id: run() };
}

// Бейдж в левом меню опрашивает этот RPC регулярно у ЛЮБОГО вошедшего
// пользователя — раздел «Веб-сайт» может быть не выдан вовсе никому из
// текущей смены, и это не повод, чтобы опрос падал с 403.
export function websiteCounts(db, args, user) {
  if (!canSee(db, user)) return { new_requests: 0 };
  const row = db.prepare("SELECT COUNT(*) AS n FROM website_requests WHERE status = 'new'").get();
  return { new_requests: row ? row.n : 0 };
}
