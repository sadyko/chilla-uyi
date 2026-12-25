// WEBSITE_V1 — читающие модели сайта. ЕДИНСТВЕННОЕ место, где сайт трогает
// БД для контента. Каждый SELECT перечисляет колонки явно — это и есть
// граница безопасности: у users наружу не выходит НИЧЕГО, кроме id
// (имя/специальность врача берутся из website_doctors.content). Точно так
// же наружу не проходят внутренние поля services (code, ref_low/high и т.п.)
// и users (пароль, роль) — только то, что явно перечислено в SELECT.
import { LANGS, DEFAULT_LANG } from './i18n.js';

const TTL_MS = 30_000;
let cache = new Map();

export function invalidateContentCache() {
  cache = new Map();
}

function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = fn();
  // undefined (промах по слагу — doctorBySlug/serviceBySlug/departmentBySlug
  // на несуществующий/неопубликованный слаг) НЕ кладём в кэш: ключи вида
  // `doctor:${slug}` контролирует атакующий через URL, и при кэшировании
  // промахов он мог бы бесконечно раздувать Map случайными слагами — это
  // неограниченный по памяти DoS. Не кэшируя undefined, множество ключей
  // остаётся ограничено числом реально существующих сущностей (конечное
  // множество "hit"-ключей), а промахи каждый раз просто перевычисляются.
  if (val !== undefined) cache.set(key, { exp: Date.now() + TTL_MS, val });
  return val;
}

export function getSettings(db) {
  return cached('settings', () => {
    let s = {};
    try {
      s = JSON.parse(db.prepare('SELECT settings FROM website_settings WHERE id=1').get()?.settings || '{}');
    } catch {}
    const doc = db.prepare('SELECT clinic_name, address, phone, email FROM doc_settings WHERE id=1').get() || {};
    return {
      default_lang: 'uz',
      langs: ['uz', 'ru', 'en'],
      hero: {},
      stats: [],
      why_us: [],
      seo: {},
      social: {},
      notify: {},
      legal: {},
      // WEBSITE_V1 (задача W3-2) — retention_days для pruneWebsiteAnalytics()
      // читает settings.analytics.retention_days; дефолт объекта здесь нужен,
      // чтобы обращение к settings.analytics?.retention_days было безопасно
      // даже на установке, где раздел ещё ни разу не сохранялся из админки.
      analytics: {},
      ...s,
      clinic_name: doc.clinic_name || '',
      contact: { phone: doc.phone || '', address: doc.address || '', email: doc.email || '', ...(s.contact || {}) },
    };
  });
}

// W2 — «Язык по умолчанию» и «включённые языки» из settings.default_lang/
// settings.langs (пишет админка, задача website-w1): обе функции терпимы к
// мусору в JSON — невалидные значения откатываются к дефолтам, а не роняют
// сайт. enabledLangsFromSettings/defaultLangFromSettings принимают уже
// прочитанный settings (используются внутри page(), где он и так под рукой),
// enabledLangs/defaultLang — обёртки для мест, где под рукой только db.
export function enabledLangsFromSettings(settings) {
  const arr = Array.isArray(settings?.langs) ? settings.langs.filter((l) => LANGS.includes(l)) : [];
  return arr.length ? arr : LANGS.slice();
}

// W2 (fix-wave 2) — website_settings_save отвергает default_lang, которого
// нет в langs (см. website.js), но settings — read-modify-write JSON без
// поперечной проверки на уровне схемы: два «Основное»-сохранения подряд
// (или сохранение старой копией формы, открытой до чужого изменения langs)
// могут в принципе положить в БД {default_lang:'uz', langs:['ru','en']}
// в обход RPC-валидатора. Без этой защиты такая комбинация давала
// бесконечный редирект: GET / -> /uz/ -> langRouter видит uz выключенным ->
// redirect на langUrl(defaultLang(db), ...) -> снова /uz/, потому что
// defaultLang вернул бы отключённый uz. Поэтому здесь — вторая линия
// обороны: если сохранённый default_lang не входит в enabled, откатываемся
// на ПЕРВЫЙ включённый язык, а не на константу DEFAULT_LANG (она попадает
// в ответ только если сама входит в enabled — тогда откат на неё и на
// enabled[0] совпадают).
export function defaultLangFromSettings(settings) {
  const enabled = enabledLangsFromSettings(settings);
  const dl = LANGS.includes(settings?.default_lang) ? settings.default_lang : DEFAULT_LANG;
  return enabled.includes(dl) ? dl : enabled[0];
}

export function enabledLangs(db) {
  return enabledLangsFromSettings(getSettings(db));
}

export function defaultLang(db) {
  return defaultLangFromSettings(getSettings(db));
}

// JOIN users только чтобы проверить is_active — колонки users сюда НЕ входят
// (SELECT явно перечисляет только website_doctors.*), уволенный/деактивированный
// врач должен исчезнуть с публичного сайта, даже если website_doctors.published
// администратор забыл снять.
export function publishedDoctors(db) {
  return cached('doctors', () => db.prepare(`
    SELECT wd.id, wd.slug, wd.photo_path, wd.experience_years, wd.langs_spoken, wd.sort_order, wd.content
      FROM website_doctors wd
      JOIN users u ON u.id = wd.user_id
     WHERE wd.published = 1 AND u.is_active = 1
     ORDER BY wd.sort_order, wd.id`).all());
}

export function doctorBySlug(db, slug) {
  return cached(`doctor:${slug}`, () => db.prepare(`
    SELECT wd.id, wd.slug, wd.photo_path, wd.experience_years, wd.langs_spoken, wd.sort_order, wd.content, wd.user_id
      FROM website_doctors wd
      JOIN users u ON u.id = wd.user_id
     WHERE wd.published = 1 AND u.is_active = 1 AND wd.slug = ?`).get(slug));
}

export function publishedServices(db) {
  return cached('services', () => db.prepare(`
    SELECT ws.id, ws.slug, ws.featured, ws.image_path, ws.sort_order, ws.content,
           s.price AS price, s.duration_minutes AS duration_minutes, s.department_id AS department_id,
           -- CONSULT_FIRST_V1 — ДВА признака «это консультация», и они не
           -- совпадают: s.type — старое поле маршрутизации, type_id — группа
           -- каталога. На боевой базе две бесплатные консультации имеют type,
           -- но не имеют группы, а всего услуг без группы 23. Поэтому тянем оба
           -- и решаем в одном месте (render/service-order.js), а не гадаем здесь.
           s.type AS type, st.name AS type_name
      FROM website_services ws
      JOIN services s ON s.id = ws.service_id
      LEFT JOIN service_types st ON st.id = s.type_id
     WHERE ws.published = 1 AND s.active = 1
     ORDER BY ws.sort_order, ws.id`).all());
}

// service_id (ws.service_id, FK на services) выходит наружу ТОЛЬКО здесь —
// publishedServices() его не выбирает (наружу в списки/карточки не нужен),
// а requests.js (задача 10) резолвит слаг именно сюда, чтобы записать заявку
// в crm_requests/crm_request_services по реальному id услуги ЕРП. Тот же
// приём, что и с user_id у doctorBySlug ниже: белому списку публичных полей
// (см. content.test.js) он не мешает — это отдельная функция, не publishedX().
export function serviceBySlug(db, slug) {
  return cached(`service:${slug}`, () => db.prepare(`
    SELECT ws.id, ws.slug, ws.featured, ws.image_path, ws.sort_order, ws.content, ws.service_id,
           s.price AS price, s.duration_minutes AS duration_minutes, s.department_id AS department_id
      FROM website_services ws
      JOIN services s ON s.id = ws.service_id
     WHERE ws.published = 1 AND s.active = 1 AND ws.slug = ?`).get(slug));
}

// EASYMED_REVIEW website-admin-2 — как у врачей и услуг: JOIN только ради
// departments.active, наружу идут лишь колонки оверлея. Отделение, закрытое в ЕРП,
// уходит с сайта (список, страница, ссылки со страниц услуг), даже если галочку
// «На сайте» не сняли.
export function publishedDepartments(db) {
  return cached('departments', () => db.prepare(`
    SELECT wdp.id, wdp.slug, wdp.image_path, wdp.sort_order, wdp.content, wdp.department_id
      FROM website_departments wdp
      JOIN departments d ON d.id = wdp.department_id
     WHERE wdp.published = 1 AND d.active = 1
     ORDER BY wdp.sort_order, wdp.id`).all());
}

export function departmentBySlug(db, slug) {
  return cached(`department:${slug}`, () => db.prepare(`
    SELECT wdp.id, wdp.slug, wdp.image_path, wdp.sort_order, wdp.content, wdp.department_id
      FROM website_departments wdp
      JOIN departments d ON d.id = wdp.department_id
     WHERE wdp.published = 1 AND d.active = 1 AND wdp.slug = ?`).get(slug));
}

export function departmentDoctors(db, department_id) {
  return cached(`department-doctors:${department_id}`, () => db.prepare(`
    SELECT wd.id, wd.slug, wd.photo_path, wd.experience_years, wd.langs_spoken, wd.sort_order, wd.content
      FROM website_doctors wd
      JOIN users u ON u.id = wd.user_id
     WHERE wd.published = 1 AND u.is_active = 1 AND u.department_id = ?
     ORDER BY wd.sort_order, wd.id`).all(department_id));
}

export function departmentServices(db, department_id) {
  return cached(`department-services:${department_id}`, () => db.prepare(`
    SELECT ws.id, ws.slug, ws.featured, ws.image_path, ws.sort_order, ws.content,
           s.price AS price, s.duration_minutes AS duration_minutes, s.department_id AS department_id
      FROM website_services ws
      JOIN services s ON s.id = ws.service_id
     WHERE ws.published = 1 AND s.active = 1 AND s.department_id = ?
     ORDER BY ws.sort_order, ws.id`).all(department_id));
}

export function publishedTestimonials(db) {
  return cached('testimonials', () => db.prepare(`
    SELECT id, sort_order, author_name, rating, content
      FROM website_testimonials WHERE published = 1
     ORDER BY sort_order, id`).all());
}

export function publishedFaq(db) {
  return cached('faq', () => db.prepare(`
    SELECT id, sort_order, content
      FROM website_faq WHERE published = 1
     ORDER BY sort_order, id`).all());
}

// Новости (W4) — единственный оверлей с собственным слагом, но без fk на
// ЕРП: активность врача/услуги здесь проверять нечего, есть только
// published. Сортировка — published_at DESC (свежее выше), id тай-брейком
// для одинаковой секунды; LIMIT 20 — тот же приём, что и у DOCTORS_LIMIT на
// главной (home.js): лента не должна расти бесконечно на одной странице.
export function publishedPosts(db) {
  return cached('posts', () => db.prepare(`
    SELECT id, slug, cover_path, published_at, content
      FROM website_posts
     WHERE published = 1
     ORDER BY published_at DESC, id DESC
     LIMIT 20`).all());
}

// EASYMED_REVIEW public-site-9 — все опубликованные новости для sitemap.xml,
// без LIMIT 20 ленты: с 21-й публикацией самая старая выпадала из sitemap, хотя
// по своей ссылке открывается (postBySlug без лимита). Только слаг и content —
// по content seo.js проверяет, что у новости есть заголовок.
export function publishedPostSlugs(db) {
  return cached('post-slugs', () => db.prepare(`
    SELECT slug, content
      FROM website_posts
     WHERE published = 1
     ORDER BY published_at DESC, id DESC`).all());
}

export function postBySlug(db, slug) {
  return cached(`post:${slug}`, () => db.prepare(`
    SELECT id, slug, cover_path, published_at, content
      FROM website_posts
     WHERE published = 1 AND slug = ?`).get(slug));
}

// Часы работы клиники — первый активный филиал (branches.active=1), по id.
// Возвращает null, если активных филиалов нет вообще; иначе {is_24_7, hours},
// где hours — распарсенный JSON рабочего времени или null, если он не
// распарсился/оказался не объектом (мусор в БД не должен ронять страницу —
// вызывающий код (static-pages.js) трактует hours===null как «нечего рисовать»).
export function clinicHours(db) {
  return cached('clinic-hours', () => {
    const row = db.prepare(`
      SELECT working_hours, is_24_7 FROM branches
       WHERE active = 1 ORDER BY id LIMIT 1`).get();
    if (!row) return null;
    if (Number(row.is_24_7) === 1) return { is_24_7: true, hours: null };
    let hours = null;
    try {
      const parsed = JSON.parse(row.working_hours || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) hours = parsed;
    } catch {}
    return { is_24_7: false, hours };
  });
}
