// WEBSITE_ADMIN_V1 (задача W3-3) — «Аналитика сайта».
//
// Сценарий проводится ЧЕРЕЗ реальный пайплайн (recordBeacon/handleRequest —
// как маячок и форма пишут в бою), а не руками в website_stats_daily: так
// тест ловит рассинхрон между тем, что реально пишет W3-1/W3-2, и тем, что
// читает этот отчёт. Часть строк переносится в конкретный день/час прямым
// UPDATE — ровно то разрешение, которое даёт бриф задачи 3 для тестов
// диапазона.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';
import { recordBeacon } from '../../site/analytics.js';
import { handleRequest } from '../../site/requests.js';
import { invalidateContentCache } from '../../site/content.js';

function freshDb() {
  const db = openDb(':memory:');
  migrate(db);
  invalidateContentCache();
  return db;
}

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';
const DOCTOR = { id: 2, role: 'doctor', extra_roles: [] };
const ADMIN = { id: 1, role: 'admin', extra_roles: [] };   // REPORT_ACCESS_V1 — у врача по умолчанию нет «Веб-сайта»

// Переносит РОВНО указанное количество (amount) единиц рollup-метрики
// (day, metric, key) из одного дня в другой. Используется вместо тупого
// "UPDATE ... SET day=" по всей метрике: несколько сессий/заявок могут
// попасть в один и тот же реальный "сегодня"-день, и нужно перенести только
// вклад ОДНОЙ из них, не трогая остальные.
function moveStat(db, metric, key, fromDay, toDay, amount) {
  db.prepare(`UPDATE website_stats_daily SET value = value - ? WHERE day=? AND metric=? AND key=?`)
    .run(amount, fromDay, metric, key);
  db.prepare(`INSERT INTO website_stats_daily (day, metric, key, value) VALUES (?,?,?,?)
              ON CONFLICT(day, metric, key) DO UPDATE SET value = value + excluded.value`)
    .run(toDay, metric, key, amount);
}

function today(db) { return db.prepare("SELECT date('now') d").get().d; }
function addDays(day, n) { return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10); }
function utcWeekday(day) { return new Date(`${day}T00:00:00Z`).getUTCDay(); } // 0..6, совпадает с SQLite %w

// ---------------------------------------------------------------------------
// Единый сценарий: 3 сессии на 2 дня (Day_T = сегодня, Day_Y = вчера), пустой
// Day0 = позавчера — проверяет обнуление by_day. 7 просмотров на 2 пути.
// 3 не-спам заявки (2 записи со связкой в CRM на РАЗНЫЕ статусы, 1 звонок) +
// 1 спам-заявка на приём (проверяет, что спам не считается нигде, включая
// appointment_requests и peak_hours).
// ---------------------------------------------------------------------------
function seedScenario(db) {
  const dayT = today(db);
  const dayY = addDays(dayT, -1);
  const day0 = addDays(dayT, -2);

  // Сессия A: Day_T, desktop, внешний источник google.com, новая. 3 просмотра
  // на 2 пути (/uz/ x1, /uz/doctors x2).
  const a = recordBeacon(db, { path: '/uz/', page_type: 'home', ref: 'https://google.com/x', lang: 'uz' }, { ua: DESKTOP_UA });
  recordBeacon(db, { path: '/uz/doctors', page_type: 'doctors', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });
  recordBeacon(db, { path: '/uz/doctors', page_type: 'doctors', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });

  // Сессия B: Day_T, mobile, прямой источник, ВОЗВРАЩЕНИЕ (кука wvid уже
  // была). 2 просмотра на /uz/.
  const b = recordBeacon(db, { path: '/uz/', page_type: 'home', ref: '', lang: 'uz' }, { ua: MOBILE_UA, wvid: 'bbbbbbbbbbbbbbbbbbbbbbbb' });
  recordBeacon(db, { path: '/uz/', page_type: 'home', ref: '', lang: 'uz' }, { ua: MOBILE_UA, wsid: b.wsid, wvid: b.wvid });

  // Сессия C: изначально пишется в Day_T (recordBeacon не умеет писать в
  // прошлое), затем её ВКЛАД переносится в Day_Y — desktop, прямой источник,
  // новая. 2 просмотра: /uz/doctors, /uz/.
  const c = recordBeacon(db, { path: '/uz/doctors', page_type: 'doctors', ref: '', lang: 'uz' }, { ua: DESKTOP_UA });
  recordBeacon(db, { path: '/uz/', page_type: 'home', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: c.wsid, wvid: c.wvid });

  moveStat(db, 'sessions', '', dayT, dayY, 1);
  moveStat(db, 'sessions_by_source', 'direct', dayT, dayY, 1);
  moveStat(db, 'sessions_by_device', 'desktop', dayT, dayY, 1);
  moveStat(db, 'pageviews', '', dayT, dayY, 2);
  moveStat(db, 'pageviews_by_path', '/uz/doctors', dayT, dayY, 1);
  moveStat(db, 'pageviews_by_path', '/uz/', dayT, dayY, 1);

  // Заявки. Req1 (appointment) и Req3 (callback) — Day_T, час 09. Req4 —
  // спам appointment, тот же час 09 (проверяет, что спам не задирает счётчик
  // часа). Req2 (appointment) — переносится в Day_Y, час 14.
  const NOW = Date.now();
  const req1 = handleRequest(db, {
    type: 'appointment', full_name: 'Заявка Один', phone: '+998901112201',
    website: '', ts: NOW - 10_000,
  }, { ip: '10.0.0.1', ua: DESKTOP_UA });
  const req3 = handleRequest(db, {
    type: 'callback', full_name: 'Заявка Три', phone: '+998901112203',
    website: '', ts: NOW - 10_000,
  }, { ip: '10.0.0.3', ua: DESKTOP_UA });
  handleRequest(db, {
    type: 'appointment', full_name: 'Спам', phone: '+998901112204',
    website: 'http://trap', ts: NOW - 10_000,
  }, { ip: '10.0.0.4', ua: DESKTOP_UA }); // honeypot -> spam
  const req2 = handleRequest(db, {
    type: 'appointment', full_name: 'Заявка Два', phone: '+998901112202',
    website: '', ts: NOW - 10_000,
  }, { ip: '10.0.0.2', ua: DESKTOP_UA });

  moveStat(db, 'requests', '', dayT, dayY, 1); // перенос вклада Req2

  db.prepare(`UPDATE website_requests SET created_at = ? WHERE id = ?`).run(`${dayT}T09:15:00Z`, req1.id);
  db.prepare(`UPDATE website_requests SET created_at = ? WHERE id = ?`).run(`${dayT}T09:45:00Z`, req3.id);
  db.prepare(`UPDATE website_requests SET created_at = ? WHERE id = ?`).run(`${dayT}T09:30:00Z`,
    db.prepare(`SELECT id FROM website_requests WHERE status='spam'`).get().id);
  db.prepare(`UPDATE website_requests SET created_at = ? WHERE id = ?`).run(`${dayY}T14:00:00Z`, req2.id);

  // CRM-статусы двух заявок на приём — РАЗНЫЕ, для crm_outcomes.
  const crm1 = db.prepare(`SELECT crm_request_id FROM website_requests WHERE id=?`).get(req1.id).crm_request_id;
  const crm2 = db.prepare(`SELECT crm_request_id FROM website_requests WHERE id=?`).get(req2.id).crm_request_id;
  db.prepare(`UPDATE crm_requests SET status='came' WHERE id=?`).run(crm1);
  db.prepare(`UPDATE crm_requests SET status='scheduled' WHERE id=?`).run(crm2);

  return { dayT, dayY, day0 };
}

function asMap(rows, keyField, valField) {
  return new Map(rows.map((r) => [r[keyField], r[valField]]));
}

test('website_report: полный сценарий — каждый блок посчитан по контракту', () => {
  const db = freshDb();
  const { dayT, dayY, day0 } = seedScenario(db);
  const websiteReport = getRpc('website_report');
  assert.ok(websiteReport, 'RPC зарегистрирован');

  const r = websiteReport(db, { from: day0, to: dayT }, ADMIN);

  // --- kpis ---
  assert.equal(r.kpis.sessions, 3);
  assert.equal(r.kpis.visitors, 3, 'упрощение: visitors = sessions');
  assert.equal(r.kpis.pageviews, 7);
  assert.equal(r.kpis.requests, 3, 'не-спам заявки: Req1+Req2+Req3, Req4(спам) исключена');
  assert.equal(r.kpis.appointment_requests, 2, 'Req1+Req2, спам-appointment (Req4) исключена');
  assert.equal(r.kpis.conversion_pct, 100, '3 заявки / 3 сессии * 100 = 100.0');

  // --- by_day: непрерывный диапазон, обнулённый ---
  assert.equal(r.by_day.length, 3);
  assert.deepEqual(r.by_day.map((d) => d.day), [day0, dayY, dayT]);
  const byDay = new Map(r.by_day.map((d) => [d.day, d]));
  assert.deepEqual(byDay.get(day0), { day: day0, sessions: 0, pageviews: 0, requests: 0 }, 'пустой день зафилен нулями');
  assert.deepEqual(byDay.get(dayY), { day: dayY, sessions: 1, pageviews: 2, requests: 1 });
  assert.deepEqual(byDay.get(dayT), { day: dayT, sessions: 2, pageviews: 5, requests: 2 });

  // --- top_pages: 7 просмотров, ровно 2 пути ---
  assert.equal(r.top_pages.length, 2);
  const pages = asMap(r.top_pages, 'path', 'views');
  assert.equal(pages.get('/uz/'), 4);
  assert.equal(pages.get('/uz/doctors'), 3);
  assert.equal(r.top_pages[0].path, '/uz/', 'отсортировано по убыванию просмотров');

  // --- sources ---
  const sources = asMap(r.sources, 'source', 'sessions');
  assert.equal(sources.get('direct'), 2);
  assert.equal(sources.get('google.com'), 1);

  // --- devices: split ---
  const devices = asMap(r.devices, 'device', 'sessions');
  assert.equal(devices.get('desktop'), 2);
  assert.equal(devices.get('mobile'), 1);

  // --- request_types / request_statuses (спам исключён) ---
  const types = asMap(r.request_types, 'type', 'count');
  assert.equal(types.get('appointment'), 2);
  assert.equal(types.get('callback'), 1);
  assert.equal(types.has('contact'), false);
  assert.equal(r.request_statuses.length, 1, 'все 3 не-спам заявки в статусе new');
  assert.equal(r.request_statuses[0].status, 'new');
  assert.equal(r.request_statuses[0].count, 3);

  // --- crm_outcomes: два разных статуса лида, по одному разу ---
  const outcomes = asMap(r.crm_outcomes, 'status', 'count');
  assert.equal(outcomes.get('came'), 1);
  assert.equal(outcomes.get('scheduled'), 1);
  assert.equal(r.crm_outcomes.reduce((n, x) => n + x.count, 0), 2, 'ровно 2 лида, callback в CRM не попадает');

  // --- peak_hours: '00'..'23', спам не считается ---
  assert.equal(r.peak_hours.length, 24);
  assert.deepEqual(r.peak_hours.map((h) => h.hour), Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')));
  const hours = asMap(r.peak_hours, 'hour', 'requests');
  assert.equal(hours.get('09'), 2, 'Req1(09:15)+Req3(09:45); спам-заявка в 09:30 не считается');
  assert.equal(hours.get('14'), 1, 'Req2 перенесена в Day_Y, час 14');
  assert.equal([...hours.values()].reduce((a, b) => a + b, 0), 3, 'сумма по часам = не-спам заявкам');

  // --- peak_weekdays: '0'..'6', UTC-день недели ---
  assert.equal(r.peak_weekdays.length, 7);
  const weekdays = asMap(r.peak_weekdays, 'weekday', 'requests');
  assert.equal(weekdays.get(String(utcWeekday(dayT))), 2, 'Req1+Req3 в день Day_T');
  assert.equal(weekdays.get(String(utcWeekday(dayY))), 1, 'Req2 в день Day_Y');
  assert.equal([...weekdays.values()].reduce((a, b) => a + b, 0), 3);
});

// EASYMED_REVIEW website-admin-3 — «Заявки» (KPI), конверсия и «Заявки по дням» брали
// свёртку 'requests', которую форма бампает один раз при приёме и больше не трогает.
// Разрезы по типам и статусам считают website_requests вживую без спама. Оператор
// пометил заявку «Спам» — KPI оставался 3, а типы и статусы показывали 2; заявку,
// которую фильтр счёл спамом, вернули «В работу» — в разрезах она есть, в KPI нет.
test('website_report: спам, помеченный или снятый сотрудником, — KPI, по дням и разрезы сходятся', () => {
  const db = freshDb();
  const report = getRpc('website_report');
  const update = getRpc('website_request_update');
  recordBeacon(db, { path: '/uz/', page_type: 'home', ref: '', lang: 'uz' }, { ua: DESKTOP_UA });
  recordBeacon(db, { path: '/uz/', page_type: 'home', ref: '', lang: 'uz' }, { ua: MOBILE_UA });

  const NOW = Date.now();
  const send = (name, phone, ip, extra = {}) => handleRequest(db, {
    type: 'callback', full_name: name, phone, website: '', ts: NOW - 10_000, ...extra,
  }, { ip, ua: DESKTOP_UA });
  send('Заявка Один', '+998901112211', '10.0.1.1');
  const two = send('Заявка Два', '+998901112212', '10.0.1.2');
  send('Заявка Три', '+998901112213', '10.0.1.3');
  send('Ловушка', '+998901112214', '10.0.1.4', { website: 'http://trap' });   // фильтр: спам
  const flagged = db.prepare("SELECT id FROM website_requests WHERE status = 'spam'").get().id;

  const totals = (r) => ({
    kpi: r.kpis.requests,
    by_day: r.by_day.reduce((n, d) => n + d.requests, 0),
    types: r.request_types.reduce((n, x) => n + x.count, 0),
    statuses: r.request_statuses.reduce((n, x) => n + x.count, 0),
  });

  assert.deepEqual(totals(report(db, {}, ADMIN)), { kpi: 3, by_day: 3, types: 3, statuses: 3 }, 'до правок');

  update(db, { id: two.id, status: 'spam' }, ADMIN);
  let r = report(db, {}, ADMIN);
  assert.deepEqual(totals(r), { kpi: 2, by_day: 2, types: 2, statuses: 2 }, 'оператор пометил заявку «Спам»');
  assert.equal(r.kpis.conversion_pct, 100, '2 заявки / 2 сессии');

  update(db, { id: flagged, status: 'in_progress' }, ADMIN);
  r = report(db, {}, ADMIN);
  assert.deepEqual(totals(r), { kpi: 3, by_day: 3, types: 3, statuses: 3 }, 'заявку из спама вернули в работу');
  assert.equal(r.kpis.conversion_pct, 150, '3 заявки / 2 сессии');
  db.close();
});

// REPORT_ACCESS_V1 — правило W3-R5 («любой вошедший, без гейта по роли») отменено
// владельцем: отчёты и аналитика открываются только тем, кому выдан раздел.
test('website_report: только с разделом «Веб-сайт» или админу', () => {
  const db = freshDb();
  const websiteReport = getRpc('website_report');
  assert.throws(() => websiteReport(db, {}, DOCTOR), (e) => e.status === 403, 'роль без «Веб-сайта» получает 403');
  db.prepare(`INSERT INTO role_permissions (role, permissions) VALUES ('doctor', ?)
              ON CONFLICT(role) DO UPDATE SET permissions = excluded.permissions`)
    .run(JSON.stringify({ sections: ['website'], levels: { website: 'viewer' } }));
  const r = websiteReport(db, {}, DOCTOR);
  assert.ok(r.kpis && r.by_day && r.peak_hours, 'форма ответа на месте даже без данных');
});

// ---------------------------------------------------------------------------
// DOCTOR_VIEWS_V1 — top_doctors: просмотры КАРТОЧЕК врачей, свёрнутые с путей
// на людей. Отдельный сценарий, а не довесок к общему: нужны свои врачи в
// website_doctors, а общий seedScenario намеренно обходится без контента.
// ---------------------------------------------------------------------------
function seedDoctors(db) {
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (11,'d1','x','Алиев Шерзод','doctor')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (12,'d2','x','Каримова Нигора','doctor')").run();
  db.prepare("INSERT INTO users (id, username, password_hash, full_name, role) VALUES (13,'d3','x','Безымянный Врач','doctor')").run();
  db.prepare(`INSERT INTO website_doctors (user_id, published, slug, content)
              VALUES (11, 1, 'aliev-sherzod', '{"ru":{"name":"Алиев Шерзод"},"uz":{"name":"Aliyev Sherzod"}}')`).run();
  db.prepare(`INSERT INTO website_doctors (user_id, published, slug, content)
              VALUES (12, 1, 'karimova-nigora', '{"uz":{"name":"Karimova Nigora"}}')`).run();
  // Без имени в content вообще — подпись обязана взяться из users.full_name.
  db.prepare(`INSERT INTO website_doctors (user_id, published, slug, content)
              VALUES (13, 1, 'bezymyannyy-vrach', '{}')`).run();
}

test('website_report: top_doctors — языки складываются, список врачей не считается', () => {
  const db = freshDb();
  seedDoctors(db);

  // Алиев: 2 просмотра на /uz/ + 1 на /ru/ = 3 (один человек, не три строки).
  const a = recordBeacon(db, { path: '/uz/doctors/aliev-sherzod', page_type: 'doctor', ref: '', lang: 'uz' }, { ua: DESKTOP_UA });
  recordBeacon(db, { path: '/uz/doctors/aliev-sherzod', page_type: 'doctor', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });
  recordBeacon(db, { path: '/ru/doctors/aliev-sherzod', page_type: 'doctor', ref: '', lang: 'ru' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });
  // Каримова: 1 просмотр. Имени на ru нет — подпись берётся из uz.
  recordBeacon(db, { path: '/ru/doctors/karimova-nigora', page_type: 'doctor', ref: '', lang: 'ru' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });
  // Врач без имени в content — подпись из users.full_name.
  recordBeacon(db, { path: '/uz/doctors/bezymyannyy-vrach', page_type: 'doctor', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });
  // Шум, который НЕ должен попасть в блок: список врачей, главная, услуга.
  recordBeacon(db, { path: '/uz/doctors', page_type: 'doctors', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });
  recordBeacon(db, { path: '/uz/doctors/', page_type: 'doctors', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });
  recordBeacon(db, { path: '/uz/', page_type: 'home', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });
  recordBeacon(db, { path: '/uz/services/ekg', page_type: 'service', ref: '', lang: 'uz' }, { ua: DESKTOP_UA, wsid: a.wsid, wvid: a.wvid });

  const r = getRpc('website_report')(db, {}, ADMIN);

  assert.equal(r.top_doctors.length, 3, 'ровно три врача; списки и прочие страницы не в счёт');
  assert.deepEqual(r.top_doctors[0], { slug: 'aliev-sherzod', name: 'Алиев Шерзод', views: 3 },
    'uz+ru одного врача сложены, имя — русское из content');
  const byName = new Map(r.top_doctors.map((x) => [x.name, x.views]));
  assert.equal(byName.get('Karimova Nigora'), 1, 'нет имени на ru — берётся uz');
  assert.equal(byName.get('Безымянный Врач'), 1, 'пустой content — подпись из users.full_name');
  const views = r.top_doctors.map((x) => x.views);
  assert.deepEqual(views, [...views].sort((a, b) => b - a), 'отсортировано по убыванию просмотров');
});

test('website_report: top_doctors — врач, снятый с сайта, всё равно назван (фолбэк на слаг)', () => {
  const db = freshDb();
  // Карточки в website_doctors нет вообще: врача удалили из сайта после
  // просмотров. Строка отчёта обязана остаться — просмотры-то были.
  recordBeacon(db, { path: '/uz/doctors/byvshiy-vrach', page_type: 'doctor', ref: '', lang: 'uz' }, { ua: DESKTOP_UA });

  const r = getRpc('website_report')(db, {}, ADMIN);
  assert.deepEqual(r.top_doctors, [{ slug: 'byvshiy-vrach', name: 'byvshiy-vrach', views: 1 }]);
});

test('website_report: top_doctors — пустой блок, когда карточек не открывали', () => {
  const db = freshDb();
  recordBeacon(db, { path: '/uz/', page_type: 'home', ref: '', lang: 'uz' }, { ua: DESKTOP_UA });
  const r = getRpc('website_report')(db, {}, ADMIN);
  assert.deepEqual(r.top_doctors, []);
});

test('website_report: валидация диапазона — мусорные даты и from > to бросают ошибку', () => {
  const db = freshDb();
  const websiteReport = getRpc('website_report');
  assert.throws(() => websiteReport(db, { from: 'not-a-date', to: '2026-01-01' }, ADMIN));
  assert.throws(() => websiteReport(db, { from: '2026-01-01', to: 'garbage' }, ADMIN));
  // EASYMED_REVIEW website-admin-9 — сообщение теперь русский ключ словаря, а не английский текст.
  assert.throws(() => websiteReport(db, { from: '2026-02-01', to: '2026-01-01' }, ADMIN), /Дата «с» не может быть позже даты «по»/);
});
