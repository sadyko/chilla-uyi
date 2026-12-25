// WEBSITE_ADMIN_V1 (задача W3-3) — «Аналитика сайта»: единый отчёт для
// панели администратора (KPI, график по дням, источники/устройства,
// разрезы по заявкам, часы/дни недели пик нагрузки).
//
// Доступ: раздел «Веб-сайт» или админ. Проверка стоит на входе RPC
// (report-access.js websiteGuard в index.js). Прежнее правило W3-R5 («любой
// вошедший, без гейта по роли», как тогда у отчётов и дашборда) отменено
// (REPORT_ACCESS_V1): владелец хочет, чтобы отчёты видели только те, кому раздел
// выдан в «Настройки → Роли».
//
// Время. Сайт хранит "день"/"час" аналитики как ЛИТЕРАЛЬНУЮ UTC-дату/час
// (см. заголовок server/site/analytics.js::nowIso и server/site/requests.js —
// оба берут new Date().toISOString(), а НЕ местное время клиники, в отличие
// от ЕРП-отчётов, которые переводят всё через server/services/domain/day.js).
// website_stats_daily уже посчитан по этому UTC-дню на момент записи, значит
// весь диапазон здесь читается ТОЙ ЖЕ мерой — как есть, БЕЗ 'localtime':
// иначе рollup-блоки (kpis/by_day/top_pages/sources/devices) разъехались бы с
// точными разрезами, посчитанными напрямую по created_at (request_types/
// request_statuses/crm_outcomes/peak_hours/peak_weekdays).
//
// Источники:
//   kpis.sessions/pageviews / by_day.sessions/pageviews / top_pages / sources /
//     devices — из website_stats_daily (суточные свёртки задачи W3-2):
//     'sessions'/'pageviews' (key=''), 'pageviews_by_path',
//     'sessions_by_source', 'sessions_by_device' (key=разрез).
//   kpis.requests (и conversion_pct) / by_day.requests / appointment_requests /
//     request_types / request_statuses / peak_hours / peak_weekdays — напрямую
//     из website_requests, спам (status='spam') исключается явно везде.
//     Свёртку 'requests' (server/site/requests.js бампает её при приёме, если
//     !isSpam) отчёт не читает (EASYMED_REVIEW website-admin-3): её не меняет
//     «Спам», поставленный или снятый сотрудником, и KPI расходился с разрезами.
//     website_requests не чистится по сроку, так что живой счёт за любой
//     прошлый период тот же.
//   crm_outcomes — crm_requests, ДО которых дошли заявки сайта диапазона
//     (JOIN по website_requests.crm_request_id, source='website',
//     фильтр периода — по created_at ЗАЯВКИ, не лида).
//
// Свёртка 'sessions_returning' (website_stats_daily) уже накапливается
// (server/site/analytics.js::recordBeacon) начиная с задачи W3-2, но этот
// отчёт её пока не читает — задел на будущий KPI "% возвращающихся
// посетителей" (отмечено в код-ревью).

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isValidDate = (v) => typeof v === 'string' && DATE_RE.test(v);

// SQL-фрагмент на два bind-параметра (from, to): UTC-дата колонки попадает в
// диапазон. date(?) нормализует границы той же мерой, что и date(col) —
// обычный UTC, без 'localtime' (см. заголовок файла).
const IN_UTC_RANGE = (col) => `date(${col}) BETWEEN date(?) AND date(?)`;

// today/addUtcDays считают в JS, а не через SQL date('now'): "день" сайта —
// UTC-дата, взятая ровно тем же способом, что и в server/site/analytics.js
// (nowIso().slice(0,10)) и server/site/requests.js — а голый date('now') в
// rpc/-модуле ловит общий на весь ЕРП guard-тест domain/no-drift.test.js,
// который считает такую запись повторным (и неверным здесь) определением
// МЕСТНОГО "сегодня" клиники (domain/day.js::today() — 'localtime').
function utcToday() {
  return new Date().toISOString().slice(0, 10);
}
function addUtcDays(day, delta) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function resolveRange(args) {
  const a = args || {};
  const hasTo = a.to !== undefined && a.to !== null && a.to !== '';
  // EASYMED_REVIEW website-admin-9 — ошибки — русские ключи словаря (i18n-strings.js):
  // вид показывает их через tr(), и на en/uz они переводятся, а не встают английским
  // текстом в любой экран. «с»/«по» — подписи полей периода в «Отчёте по сайту».
  const to = hasTo ? a.to : utcToday();
  if (!isValidDate(to)) throw new RpcError('Дата «по» должна быть в формате ГГГГ-ММ-ДД.', 400);

  const hasFrom = a.from !== undefined && a.from !== null && a.from !== '';
  // По умолчанию — последние 30 дней включительно, считая от to.
  const from = hasFrom ? a.from : addUtcDays(to, -29);
  if (!isValidDate(from)) throw new RpcError('Дата «с» должна быть в формате ГГГГ-ММ-ДД.', 400);

  if (from > to) throw new RpcError('Дата «с» не может быть позже даты «по».', 400);
  return { from, to };
}

// Непрерывный список 'YYYY-MM-DD' от from до to включительно. Обычная
// арифметика в UTC-миллисекундах (без обращения к БД) корректно переходит
// границы месяца/года — даты уже провалидированы resolveRange().
function eachDay(from, to) {
  const days = [];
  let t = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  while (t <= end) {
    days.push(new Date(t).toISOString().slice(0, 10));
    t += 24 * 60 * 60 * 1000;
  }
  return days;
}

const round1 = (n) => Math.round(n * 10) / 10;

// Одно число рollup-метрики (key='') за диапазон дней.
function sumStat(db, db_metric, from, to) {
  return db.prepare(`
    SELECT COALESCE(SUM(value), 0) AS v FROM website_stats_daily
     WHERE metric = ? AND key = '' AND day BETWEEN ? AND ?
  `).get(db_metric, from, to).v;
}

// Разбивка по ключу рollup-метрики за диапазон, по убыванию суммы.
function byKeyStat(db, metric, from, to, limit) {
  const sql = `
    SELECT key AS k, SUM(value) AS v FROM website_stats_daily
     WHERE metric = ? AND day BETWEEN ? AND ?
     GROUP BY key ORDER BY v DESC${limit ? ' LIMIT ' + Number(limit) : ''}`;
  return db.prepare(sql).all(metric, from, to);
}

// Значения рollup-метрики (key='') ПО ДНЯМ — для непрерывного by_day.
function statByDay(db, metric, from, to) {
  return new Map(db.prepare(`
    SELECT day, value FROM website_stats_daily
     WHERE metric = ? AND key = '' AND day BETWEEN ? AND ?
  `).all(metric, from, to).map((r) => [r.day, r.value]));
}

// --- top_doctors ----------------------------------------------------------
// Слаг из пути карточки врача: '/uz/doctors/aliev-sherzod' -> 'aliev-sherzod'.
// Хвостовой слэш — не отдельная страница; путь глубже карточки отбрасывается
// (такой страницы нет, но путь приходит из публичного ввода — см. analytics.js).
// Список врачей ('/uz/doctors') сюда не попадает: у него нет четвёртого сегмента.
function doctorSlugFromPath(path) {
  const parts = String(path || '').replace(/[/]+$/, '').split('/');
  // ['', lang, 'doctors', slug] — ровно четыре сегмента, третий из них 'doctors'.
  if (parts.length !== 4 || parts[0] !== '' || parts[2] !== 'doctors') return '';
  return parts[3];
}

// Имя врача для отчёта. Карточка хранит имя по языкам (website_doctors.content),
// а у отчёта языка нет — берём ru, затем uz/en, затем имя сотрудника из ЕРП.
// Врач, снятый с публикации, всё равно должен называться: последний фолбэк —
// сам слаг, иначе строка отчёта осталась бы без подписи.
function doctorNameFor(row, slug) {
  if (row) {
    let c = {};
    try { c = JSON.parse(row.content || '{}') || {}; } catch { c = {}; }
    for (const l of ['ru', 'uz', 'en']) {
      const n = c[l] && typeof c[l].name === 'string' ? c[l].name.trim() : '';
      if (n) return n;
    }
    const full = typeof row.full_name === 'string' ? row.full_name.trim() : '';
    if (full) return full;
  }
  return slug;
}

// Просмотры карточек врачей за диапазон, по убыванию. Языки СКЛАДЫВАЮТСЯ: один
// и тот же врач на uz/ru/en — один человек, а не три строки отчёта.
function topDoctors(db, from, to, limit) {
  const rows = db.prepare(`
    SELECT key AS k, SUM(value) AS v FROM website_stats_daily
     WHERE metric = 'pageviews_by_path' AND day BETWEEN ? AND ?
       AND key LIKE '/%/doctors/%'
     GROUP BY key
  `).all(from, to);

  const bySlug = new Map();
  for (const r of rows) {
    const slug = doctorSlugFromPath(r.k);
    if (!slug) continue;
    bySlug.set(slug, (bySlug.get(slug) || 0) + r.v);
  }
  if (bySlug.size === 0) return [];

  // Одним запросом на весь отчёт, а не по врачу на строку: врачей десятки,
  // и N+1 здесь был бы платой ни за что.
  const known = new Map(db.prepare(`
    SELECT wd.slug, wd.content, u.full_name
      FROM website_doctors wd LEFT JOIN users u ON u.id = wd.user_id
  `).all().map((d) => [d.slug, d]));

  return [...bySlug.entries()]
    .map(([slug, views]) => ({ slug, name: doctorNameFor(known.get(slug), slug), views }))
    .sort((a, b) => b.views - a.views || a.name.localeCompare(b.name, 'ru'))
    .slice(0, limit);
}

export function websiteReport(db, args, _user) {
  const { from, to } = resolveRange(args);

  // --- kpis ---------------------------------------------------------------
  const sessions = sumStat(db, 'sessions', from, to);
  const pageviews = sumStat(db, 'pageviews', from, to);
  // EASYMED_REVIEW website-admin-3 — заявки считаем вживую (как разрезы ниже), а не
  // свёрткой 'requests': та бампается один раз при приёме, и «Спам», поставленный
  // или снятый сотрудником, её не меняет — KPI расходился с типами и статусами.
  const requests = db.prepare(`
    SELECT COUNT(*) AS n FROM website_requests
     WHERE status <> 'spam' AND ${IN_UTC_RANGE('created_at')}
  `).get(from, to).n;
  const appointmentRow = db.prepare(`
    SELECT COUNT(*) AS n FROM website_requests
     WHERE type = 'appointment' AND status <> 'spam' AND ${IN_UTC_RANGE('created_at')}
  `).get(from, to);

  const kpis = {
    // Упрощение, документируется намеренно: отдельного счётчика уникальных
    // посетителей у сайта нет, а сессия — ближайший к "визиту" объект.
    // visitors ≈ sessions за период; расходятся они только если один и тот
    // же человек откроет две сессии подряд (истекло 30-минутное окно
    // простоя, server/site/analytics.js::SESSION_WINDOW_MS) — это счётчик
    // визитов, а не уникальных людей.
    visitors: sessions,
    sessions,
    pageviews,
    requests,
    appointment_requests: appointmentRow.n,
    conversion_pct: sessions > 0 ? round1((requests / sessions) * 100) : 0,
  };

  // --- by_day: непрерывный, обнулённый по всему диапазону ------------------
  const sessByDay = statByDay(db, 'sessions', from, to);
  const pvByDay = statByDay(db, 'pageviews', from, to);
  const reqByDay = new Map(db.prepare(`
    SELECT date(created_at) AS day, COUNT(*) AS n FROM website_requests
     WHERE status <> 'spam' AND ${IN_UTC_RANGE('created_at')}
     GROUP BY day
  `).all(from, to).map((r) => [r.day, r.n]));
  const by_day = eachDay(from, to).map((day) => ({
    day,
    sessions: sessByDay.get(day) || 0,
    pageviews: pvByDay.get(day) || 0,
    requests: reqByDay.get(day) || 0,
  }));

  // --- top_pages / sources / devices (рollups, разбивка по ключу) ---------
  const top_pages = byKeyStat(db, 'pageviews_by_path', from, to, 10)
    .map((r) => ({ path: r.k, views: r.v }));
  const sources = byKeyStat(db, 'sessions_by_source', from, to)
    .map((r) => ({ source: r.k, sessions: r.v }));
  const devices = byKeyStat(db, 'sessions_by_device', from, to)
    .map((r) => ({ device: r.k, sessions: r.v }));

  // --- top_doctors: какие карточки врачей открывают чаще -------------------
  // Источник — тот же рollup pageviews_by_path, что и у top_pages, а НЕ сырые
  // website_pageviews (там есть page_type='doctor', но эти строки чистятся по
  // сроку хранения — analytics.js::pruneWebsiteAnalytics; свёртки не чистятся
  // никогда, и отчёт за прошлый квартал не должен пустеть).
  const top_doctors = topDoctors(db, from, to, 10);

  // --- request_types / request_statuses (напрямую, спам исключён) ---------
  const request_types = db.prepare(`
    SELECT type, COUNT(*) AS count FROM website_requests
     WHERE status <> 'spam' AND ${IN_UTC_RANGE('created_at')}
     GROUP BY type ORDER BY count DESC
  `).all(from, to);

  const request_statuses = db.prepare(`
    SELECT status, COUNT(*) AS count FROM website_requests
     WHERE status <> 'spam' AND ${IN_UTC_RANGE('created_at')}
     GROUP BY status ORDER BY count DESC
  `).all(from, to);

  // --- crm_outcomes: статусы лидов, до которых дошли заявки сайта ----------
  // диапазона (по дате самой ЗАЯВКИ, не лида — лид мог быть тронут позже).
  const crm_outcomes = db.prepare(`
    SELECT cr.status AS status, COUNT(*) AS count
      FROM website_requests wr
      JOIN crm_requests cr ON cr.id = wr.crm_request_id
     WHERE wr.status <> 'spam' AND cr.source = 'website'
       AND ${IN_UTC_RANGE('wr.created_at')}
     GROUP BY cr.status ORDER BY count DESC
  `).all(from, to);

  // --- peak_hours / peak_weekdays ------------------------------------------
  // Час '00'..'23' и день недели '0'..'6' (SQLite strftime('%w',...), 0 =
  // воскресенье) — оба В UTC, БЕЗ перевода в местное время (см. заголовок).
  // Все 24 часа и все 7 дней присутствуют всегда, даже с нулём: пустой час —
  // тоже факт, а не дыра в графике (тот же приём, что в rpc/callcenter.js).
  const hourRows = db.prepare(`
    SELECT strftime('%H', created_at) AS hour, COUNT(*) AS c FROM website_requests
     WHERE status <> 'spam' AND ${IN_UTC_RANGE('created_at')}
     GROUP BY hour
  `).all(from, to);
  const hourMap = new Map(hourRows.map((r) => [r.hour, r.c]));
  const peak_hours = Array.from({ length: 24 }, (_, i) => {
    const hour = String(i).padStart(2, '0');
    return { hour, requests: hourMap.get(hour) || 0 };
  });

  const wdRows = db.prepare(`
    SELECT strftime('%w', created_at) AS weekday, COUNT(*) AS c FROM website_requests
     WHERE status <> 'spam' AND ${IN_UTC_RANGE('created_at')}
     GROUP BY weekday
  `).all(from, to);
  const wdMap = new Map(wdRows.map((r) => [r.weekday, r.c]));
  const peak_weekdays = Array.from({ length: 7 }, (_, i) => ({
    weekday: String(i), requests: wdMap.get(String(i)) || 0,
  }));

  return {
    kpis, by_day, top_pages, sources, devices, top_doctors,
    request_types, request_statuses, crm_outcomes,
    peak_hours, peak_weekdays,
  };
}
