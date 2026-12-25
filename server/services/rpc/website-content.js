// WEBSITE_ADMIN_V1 — управление контентом публичного сайта: врачи, услуги,
// отделения, отзывы, вопрос-ответ. Все пять — «оверлеи» поверх таблиц ЕРП
// (или, для отзывов/FAQ, самостоятельные таблицы): здесь только то, что
// администратор явно опубликовал, сами записи ЕРП никогда не меняются.
//
// Раздел живёт в той же секции 'website', что и настройки сайта и заявки
// (server/services/rpc/website.js) — люди, которые ведут заявки, и есть те,
// кто наполняет карточки врачей/услуг. Гейт-хелперы не импортируются оттуда:
// это приватные функции модуля (как canSee/canWrite там же), поэтому здесь —
// свой маленький повтор того же приёма (тот же приём, что в custdev.js).

import { canViewSection, canEditSection, hasAnyRole } from '../roles.js';
import { invalidateContentCache } from '../../site/content.js';
import { makeSlug } from './website-slug.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const SECTION = 'website';

const isAdmin = (user) => hasAnyRole(user, ['admin']);
const canSee   = (db, user) => isAdmin(user) || canViewSection(db, user, SECTION);
const canWrite = (db, user) => isAdmin(user) || canEditSection(db, user, SECTION);

function requireView(db, user) {
  if (!canSee(db, user)) throw new RpcError('Раздел «Веб-сайт» вам не выдан.', 403);
}
function requireEdit(db, user) {
  requireView(db, user);
  if (!canWrite(db, user)) {
    throw new RpcError('У вас доступ «только чтение»: менять контент сайта нельзя.', 403);
  }
}

const LANGS = ['uz', 'ru', 'en'];
const SLUG_RE = /^[a-z0-9-]{2,80}$/;

// -----------------------------------------------------------------------
// Описание пяти видов контента: таблица оверлея, внешний ключ на ЕРП (или
// null, если сущность самостоятельная), проверка «ключ существует и
// активен», разрешённые скалярные поля (вне content) и есть ли updated_at.

function activeUserCheck(db, id) {
  const u = db.prepare('SELECT id, is_active FROM users WHERE id = ?').get(id);
  if (!u) return null;
  return u.is_active ? u : false;
}
function activeServiceCheck(db, id) {
  const s = db.prepare('SELECT id, active FROM services WHERE id = ?').get(id);
  if (!s) return null;
  return s.active ? s : false;
}
function activeDepartmentCheck(db, id) {
  const d = db.prepare('SELECT id, active FROM departments WHERE id = ?').get(id);
  if (!d) return null;
  return d.active ? d : false;
}

const KIND_CONFIG = {
  doctors: {
    table: 'website_doctors',
    fkCol: 'user_id',
    fkCheck: activeUserCheck,
    scalars: ['photo_path', 'experience_years', 'langs_spoken', 'sort_order'],
    hasUpdatedAt: true,
  },
  services: {
    table: 'website_services',
    fkCol: 'service_id',
    fkCheck: activeServiceCheck,
    scalars: ['image_path', 'featured', 'sort_order'],
    hasUpdatedAt: true,
  },
  departments: {
    table: 'website_departments',
    fkCol: 'department_id',
    fkCheck: activeDepartmentCheck,
    scalars: ['image_path', 'sort_order'],
    hasUpdatedAt: true,
  },
  testimonials: {
    table: 'website_testimonials',
    fkCol: null,
    scalars: ['author_name', 'rating', 'sort_order'],
    hasUpdatedAt: false,
  },
  faq: {
    table: 'website_faq',
    fkCol: null,
    scalars: ['sort_order'],
    hasUpdatedAt: true,
  },
  // Новости (W4) — как отзывы/FAQ, без fk на ЕРП, но, в отличие от них,
  // со СВОИМ слагом (website_posts.slug UNIQUE NOT NULL — см. миграцию 083):
  // hasSlug=true заставляет upsertStandalone() досчитать и записать slug,
  // как это уже делает upsertWithSlug() для врачей/услуг/отделений. Порядок
  // не sort_order (его в таблице нет вовсе) — публикации сортируются по
  // published_at, это учтено отдельно в websiteContentList/Reorder ниже.
  posts: {
    table: 'website_posts',
    fkCol: null,
    scalars: ['cover_path'],
    hasUpdatedAt: true,
    hasSlug: true,
  },
};

function kindConfig(kind) {
  const cfg = KIND_CONFIG[kind];
  if (!cfg) throw new RpcError('Неизвестный тип контента сайта.', 400);
  return cfg;
}

// -----------------------------------------------------------------------
// website_pick_lists — списки ЕРП-сущностей, годных к публикации. Это
// служебные данные для формы «выбрать врача/услугу», наружу на сайт (через
// server/site/*) они не попадают никогда.

export function websitePickLists(db, args, user) {
  requireView(db, user);
  const doctors = db.prepare(`
    SELECT id AS user_id, full_name, specialty
      FROM users
     WHERE is_active = 1 AND (staff_type = 'doctor' OR is_doctor = 1)
     ORDER BY full_name`).all();
  const services = db.prepare(`
    SELECT id AS service_id, name, price, department_id
      FROM services
     WHERE active = 1
     ORDER BY name`).all();
  const departments = db.prepare(`
    SELECT id AS department_id, name
      FROM departments
     WHERE active = 1
     ORDER BY name`).all();
  return { doctors, services, departments };
}

// -----------------------------------------------------------------------
// website_content_list — полный список строк оверлея (включая неопубликованные),
// content возвращается уже распарсенным объектом.

export function websiteContentList(db, args, user) {
  requireView(db, user);
  const kind = (args || {}).kind;
  const cfg = kindConfig(kind);
  // Новости не имеют sort_order (в таблице такой колонки нет вовсе) — их
  // порядок задаёт сама лента: свежая публикация выше, id тай-брейком для
  // строк с одинаковым published_at. Черновики (published_at IS NULL) — В
  // КОНЦЕ списка: без (published_at IS NULL) первым условием SQLite кладёт
  // NULL раньше любого значения даже в DESC-сортировке, и непубликованные
  // черновики всплывали бы НАД реальной лентой — редактору это выглядело бы
  // как «сначала мусор, потом новости», а не «сначала новости».
  const order = kind === 'posts'
    ? '(published_at IS NULL), published_at DESC, id DESC'
    : 'sort_order, id';
  const rows = db.prepare(`SELECT * FROM ${cfg.table} ORDER BY ${order}`).all();
  for (const row of rows) {
    try { row.content = JSON.parse(row.content || '{}'); } catch { row.content = {}; }
  }
  return { rows };
}

// -----------------------------------------------------------------------
// content приходит от администратора клиники (не с публичной формы), но
// форма всё равно проверяется жёстко: только уз/ру/ен, только строковые
// значения внутри — ничего вложенного (объекты/массивы) не должно долежать
// до JSON, который потом рендерит публичный сайт.
function sanitizeContent(input) {
  if (input === undefined) return {};
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new RpcError('content должен быть объектом { uz, ru, en }.', 400);
  }
  const out = {};
  for (const lang of LANGS) {
    const langObj = input[lang];
    if (!langObj || typeof langObj !== 'object' || Array.isArray(langObj)) continue;
    const cleaned = {};
    for (const [key, val] of Object.entries(langObj)) {
      if (typeof val === 'string') cleaned[key] = val;
    }
    out[lang] = cleaned;
  }
  return out;
}

// name — у врачей/услуг/отделений, title — у новостей (единственный
// pickerless вид с собственным слагом): одна функция обслуживает оба поля,
// отзывы/FAQ её вовсе не зовут (у них нет ни slug, ни contentName-базы).
function contentName(content) {
  return (content.ru && (content.ru.name || content.ru.title))
    || (content.uz && (content.uz.name || content.uz.title))
    || (content.en && (content.en.name || content.en.title))
    || '';
}

// Подбирает свободный слаг: сама база, потом -2, -3, … -20. excludeId — id
// текущей строки при апдейте (чтобы строка не конфликтовала сама с собой).
function resolveUniqueSlug(db, table, base, excludeId) {
  const ex = excludeId || 0;
  const free = (candidate) => !db.prepare(`SELECT id FROM ${table} WHERE slug = ? AND id != ?`).get(candidate, ex);
  if (free(base)) return base;
  for (let i = 2; i <= 20; i++) {
    const candidate = `${base}-${i}`;
    if (free(candidate)) return candidate;
  }
  throw new RpcError('Не удалось подобрать свободный слаг — задайте его вручную.', 400);
}

// W4 — «сквозные» строковые поля (пути к файлам и пара текстовых колонок):
// все они TEXT NOT NULL DEFAULT '' в миграции 083_website.sql, но RPC-контракт
// ничего не гарантирует насчёт того, что реально пришло в row — форма админки
// шлёт строку, но чужой/битый клиент мог прислать что угодно. Раньше эти поля
// проходили в scalars КАК ЕСТЬ (кроме author_name, который слепо заворачивался
// в String(x ?? '') — а значит, объект/массив долежали бы до колонки как
// "[object Object]"). Здесь — явная и единая нормализация для всех пяти сразу:
// строка остаётся строкой, число/булево приводится String()'ом (то, что ввод
// вообще мог прийти нестрокой — например, чекбокс или number-инпут где-то в
// цепочке — не повод падать), а объект/массив/функция — это уже испорченный
// ввод, а не «путь к файлу», отклоняем явно, до записи в БД.
const STRING_SCALAR_FIELDS = new Set(['photo_path', 'image_path', 'langs_spoken', 'cover_path', 'author_name']);

function coerceStringScalar(field, value) {
  if (value === null || value === undefined) return '';
  const t = typeof value;
  if (t === 'string') return value;
  if (t === 'number' || t === 'boolean') return String(value);
  throw new RpcError(`Поле «${field}» должно быть строкой.`, 400);
}

function normalizeScalars(kind, cfg, row) {
  const scalars = {};
  for (const field of cfg.scalars) {
    if (row[field] !== undefined) scalars[field] = row[field];
  }

  for (const field of cfg.scalars) {
    if (STRING_SCALAR_FIELDS.has(field) && scalars[field] !== undefined) {
      scalars[field] = coerceStringScalar(field, scalars[field]);
    }
  }

  if (kind === 'testimonials' && scalars.rating !== undefined) {
    const rating = Number(scalars.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw new RpcError('Оценка отзыва — целое число от 1 до 5.', 400);
    }
    scalars.rating = rating;
  }
  if (scalars.sort_order !== undefined) {
    const so = Number(scalars.sort_order);
    scalars.sort_order = Number.isFinite(so) ? Math.trunc(so) : 0;
  }
  if (kind === 'services' && scalars.featured !== undefined) {
    scalars.featured = scalars.featured ? 1 : 0;
  }
  if (kind === 'doctors' && 'experience_years' in scalars) {
    const ey = scalars.experience_years;
    scalars.experience_years = ey === null || ey === '' ? null : (Number.isFinite(Number(ey)) ? Math.trunc(Number(ey)) : null);
  }
  return scalars;
}

// Единое правило «дата выхода у новостей выставляется РОВНО один раз»: и
// website_content_publish, и явный published внутри website_content_save
// (WEBSITE_DOCTOR_CARD_V1 — контракт карточки сотрудника, Part 1 ниже) должны
// решать это ОДИНАКОВО, поэтому COALESCE-приём вынесен в одну функцию, а не
// продублирован в двух местах, которые потом неизбежно разъедутся.
// Возвращает SQL-выражение для published_at (COALESCE сохраняет уже
// заполненную дату), либо null — когда published_at трогать не нужно
// (не новости, или published=0: снятие с публикации дату не стирает).
function publishedAtSetClause(kind, published) {
  return (kind === 'posts' && published) ? "COALESCE(published_at, strftime('%Y-%m-%dT%H:%M:%SZ','now'))" : null;
}

function upsertWithSlug(db, cfg, kind, row, content, contentJson, scalars, contentProvided, publishedOverride) {
  const fkId = Number(row[cfg.fkCol]);
  if (!Number.isInteger(fkId) || fkId <= 0) {
    throw new RpcError(`Не указан ${cfg.fkCol}.`, 400);
  }
  const check = cfg.fkCheck(db, fkId);
  if (check === null) throw new RpcError('Связанная запись ЕРП не найдена.', 400);

  const existing = db.prepare(`SELECT id FROM ${cfg.table} WHERE ${cfg.fkCol} = ?`).get(fkId);
  // EASYMED_REVIEW website-admin-2 — неактивная запись ЕРП отказывает только там, где
  // карточка выходит на сайт: новая карточка и явное published:1. Снять с сайта и
  // поправить уже заведённую можно: отделение, врача или услугу выключают в ЕРП и
  // после публикации, и галочка «На сайте» (bulkSaveVisibility) обязана их скрыть.
  if (check === false && (!existing || publishedOverride === 1)) {
    throw new RpcError('Связанная запись ЕРП неактивна.', 400);
  }
  const patExpr = publishedOverride === undefined ? null : publishedAtSetClause(kind, publishedOverride);

  if (existing) {
    // Слаг пересчитывается из content только когда есть, из чего считать:
    // явный row.slug — в приоритете; иначе — из content, но лишь если content
    // реально пришёл в ЭТОМ вызове (contentProvided). Массовое включение
    // видимости (Part 2, website-settings.js) шлёт published БЕЗ content —
    // трогать чужой слаг в этом случае нельзя, оставляем как есть.
    let slug = null;
    if (typeof row.slug === 'string' && SLUG_RE.test(row.slug)) {
      slug = row.slug;
    } else if (contentProvided) {
      slug = makeSlug(contentName(content)) || `${cfg.fkCol}-${fkId}`;
    }
    if (slug != null) slug = resolveUniqueSlug(db, cfg.table, slug, existing.id);

    const sets = [];
    const params = { id: existing.id };
    if (slug != null) { sets.push('slug = @slug'); params.slug = slug; }
    // content — только если реально прислан: undefined означает «не трогать»
    // (see verification в Part 2: пустой content не должен молча стирать уже
    // сохранённую карточку у существующего оверлея).
    if (contentProvided) { sets.push('content = @content'); params.content = contentJson; }
    for (const field of cfg.scalars) {
      if (scalars[field] !== undefined) { sets.push(`${field} = @${field}`); params[field] = scalars[field]; }
    }
    if (publishedOverride !== undefined) {
      if (patExpr) { sets.push('published = 1', `published_at = ${patExpr}`); }
      else { sets.push('published = @published'); params.published = publishedOverride; }
    }
    if (cfg.hasUpdatedAt) sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')");
    if (sets.length) db.prepare(`UPDATE ${cfg.table} SET ${sets.join(', ')} WHERE id = @id`).run(params);
    return existing.id;
  }

  // Новая строка: слог NOT NULL UNIQUE — считаем всегда, из явного row.slug
  // или из content (для полностью пустого content даёт запасной вариант
  // `fkCol-fkId`, как и раньше).
  let slug = typeof row.slug === 'string' && SLUG_RE.test(row.slug) ? row.slug : null;
  if (!slug) slug = makeSlug(contentName(content)) || `${cfg.fkCol}-${fkId}`;
  slug = resolveUniqueSlug(db, cfg.table, slug, 0);

  const fields = [cfg.fkCol, 'slug', 'content'];
  const placeholders = ['@fk', '@slug', '@content'];
  const params = { fk: fkId, slug, content: contentJson };
  for (const field of cfg.scalars) {
    if (scalars[field] !== undefined) { fields.push(field); placeholders.push(`@${field}`); params[field] = scalars[field]; }
  }
  if (publishedOverride !== undefined) {
    fields.push('published'); placeholders.push('@published'); params.published = publishedOverride;
    // Новая строка: COALESCE(published_at, …) тут не годится — в VALUES()
    // при INSERT нельзя ссылаться на колонку самой вставляемой строки (её
    // ещё не существует), а хранить и нечего — прямой strftime(), без COALESCE.
    if (patExpr) { fields.push('published_at'); placeholders.push("strftime('%Y-%m-%dT%H:%M:%SZ','now')"); }
  }
  const info = db.prepare(`INSERT INTO ${cfg.table} (${fields.join(', ')}) VALUES (${placeholders.join(', ')})`).run(params);
  return info.lastInsertRowid;
}

function upsertStandalone(db, cfg, kind, row, content, contentJson, scalars, contentProvided, publishedOverride) {
  const id = row.id != null ? Number(row.id) : null;
  const existing = id ? db.prepare(`SELECT id FROM ${cfg.table} WHERE id = ?`).get(id) : null;
  const patExpr = publishedOverride === undefined ? null : publishedAtSetClause(kind, publishedOverride);

  if (existing) {
    // Тот же приём, что и в upsertWithSlug выше: слаг у видов с cfg.hasSlug
    // (сейчас — только 'posts') пересчитывается из content лишь когда content
    // реально прислан этим вызовом; явный row.slug — как обычно, в приоритете.
    let slug = null;
    if (cfg.hasSlug) {
      if (typeof row.slug === 'string' && SLUG_RE.test(row.slug)) {
        slug = row.slug;
      } else if (contentProvided) {
        slug = makeSlug(contentName(content)) || `post-${Date.now()}`;
      }
      if (slug != null) slug = resolveUniqueSlug(db, cfg.table, slug, existing.id);
    }

    const sets = [];
    const params = { id: existing.id };
    if (contentProvided) { sets.push('content = @content'); params.content = contentJson; }
    if (cfg.hasSlug && slug != null) { sets.push('slug = @slug'); params.slug = slug; }
    for (const field of cfg.scalars) {
      if (scalars[field] !== undefined) { sets.push(`${field} = @${field}`); params[field] = scalars[field]; }
    }
    if (publishedOverride !== undefined) {
      if (patExpr) { sets.push('published = 1', `published_at = ${patExpr}`); }
      else { sets.push('published = @published'); params.published = publishedOverride; }
    }
    if (cfg.hasUpdatedAt) sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')");
    if (sets.length) db.prepare(`UPDATE ${cfg.table} SET ${sets.join(', ')} WHERE id = @id`).run(params);
    return existing.id;
  }

  // Слаг — только у видов с cfg.hasSlug (сейчас это только 'posts'): тот же
  // приём, что и resolveUniqueSlug у fk-видов, просто без проверки внешнего
  // ключа (её здесь нет). Явно заданный слаг из формы (админка его пока не
  // присылает) проходит SLUG_RE, иначе — авто из заголовка/имени.
  let slug;
  if (cfg.hasSlug) {
    let candidate = typeof row.slug === 'string' && SLUG_RE.test(row.slug) ? row.slug : null;
    if (!candidate) candidate = makeSlug(contentName(content)) || `post-${Date.now()}`;
    slug = resolveUniqueSlug(db, cfg.table, candidate, 0);
  }

  const fields = ['content'];
  const placeholders = ['@content'];
  const params = { content: contentJson };
  if (cfg.hasSlug) { fields.push('slug'); placeholders.push('@slug'); params.slug = slug; }
  for (const field of cfg.scalars) {
    if (scalars[field] !== undefined) { fields.push(field); placeholders.push(`@${field}`); params[field] = scalars[field]; }
  }
  if (publishedOverride !== undefined) {
    fields.push('published'); placeholders.push('@published'); params.published = publishedOverride;
    // Новая строка: COALESCE(published_at, …) тут не годится — в VALUES()
    // при INSERT нельзя ссылаться на колонку самой вставляемой строки (её
    // ещё не существует), а хранить и нечего — прямой strftime(), без COALESCE.
    if (patExpr) { fields.push('published_at'); placeholders.push("strftime('%Y-%m-%dT%H:%M:%SZ','now')"); }
  }
  const info = db.prepare(`INSERT INTO ${cfg.table} (${fields.join(', ')}) VALUES (${placeholders.join(', ')})`).run(params);
  return info.lastInsertRowid;
}

export function websiteContentSave(db, args, user) {
  requireEdit(db, user);
  const a = args || {};
  const kind = a.kind;
  const cfg = kindConfig(kind);

  const row = a.row;
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    throw new RpcError('row должен быть объектом.', 400);
  }

  // WEBSITE_DOCTOR_CARD_V1 / Part 1 — content и published в row теперь оба
  // необязательны и трактуются РОЗНО от «пустого значения»:
  //  - row.content === undefined → существующий content НЕ трогаем (массовое
  //    включение видимости без правки карточки, см. website-settings.js);
  //    для новой строки это просто '{}', как и раньше.
  //  - row.published === undefined → колонку published не трогаем вовсе:
  //    новая строка получает дефолт 0 из схемы, старая сохраняет то, что было.
  //    Если явно передали (0/1/true/false) — приводим к 0/1 и записываем;
  //    для новостей published:1 сверх того ставит published_at, если он ещё
  //    пуст (та же COALESCE-логика, что и в website_content_publish).
  const contentProvided = row.content !== undefined;
  const content = sanitizeContent(row.content);
  const contentJson = JSON.stringify(content);
  const scalars = normalizeScalars(kind, cfg, row);
  const publishedOverride = row.published === undefined ? undefined : (row.published ? 1 : 0);

  const run = db.transaction(() => (
    cfg.fkCol
      ? upsertWithSlug(db, cfg, kind, row, content, contentJson, scalars, contentProvided, publishedOverride)
      : upsertStandalone(db, cfg, kind, row, content, contentJson, scalars, contentProvided, publishedOverride)
  ));

  const id = run();
  invalidateContentCache();
  return { id };
}

export function websiteContentPublish(db, args, user) {
  requireEdit(db, user);
  const a = args || {};
  const cfg = kindConfig(a.kind);
  const id = Number(a.id);
  const existing = db.prepare(`SELECT id FROM ${cfg.table} WHERE id = ?`).get(id);
  if (!existing) throw new RpcError('Запись не найдена.', 400);

  const published = a.published ? 1 : 0;
  const extra = cfg.hasUpdatedAt ? ", updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')" : '';
  // published_at — «дата выхода», а не «дата последнего нажатия публикации»:
  // ставится ОДИН раз (publishedAtSetClause/COALESCE), общий приём с явным
  // published в website_content_save (Part 1) — см. эту функцию выше.
  const patExpr = publishedAtSetClause(a.kind, published);
  if (patExpr) {
    db.prepare(`UPDATE ${cfg.table}
                   SET published = 1,
                       published_at = ${patExpr}${extra}
                 WHERE id = ?`).run(id);
  } else {
    db.prepare(`UPDATE ${cfg.table} SET published = ?${extra} WHERE id = ?`).run(published, id);
  }
  invalidateContentCache();
  return { ok: true };
}

export function websiteContentDelete(db, args, user) {
  requireEdit(db, user);
  const a = args || {};
  const cfg = kindConfig(a.kind);
  db.prepare(`DELETE FROM ${cfg.table} WHERE id = ?`).run(Number(a.id));
  invalidateContentCache();
  return { ok: true };
}

export function websiteContentReorder(db, args, user) {
  requireEdit(db, user);
  const a = args || {};
  const cfg = kindConfig(a.kind);
  // У новостей нет sort_order (см. KIND_CONFIG.posts) — их порядок это
  // published_at, ручная перестановка сюда не применима в принципе.
  if (a.kind === 'posts') {
    throw new RpcError('Новости сортируются по дате публикации — порядок менять нельзя.', 400);
  }
  const ids = Array.isArray(a.ids) ? a.ids : null;
  if (!ids) throw new RpcError('ids должен быть массивом.', 400);

  const run = db.transaction(() => {
    ids.forEach((id, index) => {
      db.prepare(`UPDATE ${cfg.table} SET sort_order = ? WHERE id = ?`).run(index, Number(id));
    });
  });
  run();
  invalidateContentCache();
  return { ok: true };
}
