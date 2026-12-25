// WEBSITE_ADMIN_V1 — доступ к разделу «Веб-сайт»: admin всегда; роль — по
// уровню секции website (viewer читает, editor пишет), как в custdev.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';
import { handleRequest } from '../../site/requests.js';
import { invalidateContentCache } from '../../site/content.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }
const admin = { id: 1, role: 'admin', extra_roles: [] };
const doctor = { id: 2, role: 'doctor', extra_roles: [] };
function grant(db, role, level) {
  db.prepare(`INSERT INTO role_permissions (role, permissions) VALUES (?, ?)
              ON CONFLICT(role) DO UPDATE SET permissions = excluded.permissions`)
    .run(role, JSON.stringify({ sections: ['website'], levels: { website: level } }));
}

// Две заявки с сайта: одна «на приём» уже конвертирована в CRM-лид (как будто
// оператор сделал это раньше), другая «перезвоните мне» ещё не тронута.
// Телефон заявки на приём подобран так, чтобы q='0000040' (без пробелов) на
// него откликался, а на второй — нет.
function seedRequests(db) {
  const crmId = db.prepare(`INSERT INTO crm_requests (full_name, phone, source, note, status)
                             VALUES (?, ?, 'website', ?, 'in_process')`)
    .run('Иванов Пётр', '+998 90 000 00 40', 'ранее сконвертированная заявка').lastInsertRowid;
  const apptId = db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, email, message, crm_request_id)
                              VALUES ('appointment', 'new', ?, ?, '', 'Хочу записаться на приём', ?)`)
    .run('Иванов Пётр', '+998 90 000 00 40', crmId).lastInsertRowid;
  const cbId = db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, email, message)
                            VALUES ('callback', 'new', ?, ?, '', 'Перезвоните мне')`)
    .run('Вторая Заявка', '+998 90 555 55 55').lastInsertRowid;
  return { crmId, apptId, cbId };
}

test('website_settings: get/save зарегистрированы и гейтятся по секции', () => {
  const db = freshDb();
  const get = getRpc('website_settings_get');
  const save = getRpc('website_settings_save');
  assert.ok(get && save, 'RPC зарегистрированы');
  assert.throws(() => get(db, {}, doctor), /403|не/i);
  grant(db, 'doctor', 'viewer');
  const out = get(db, {}, doctor);
  assert.deepEqual(out.settings, {});
  assert.ok(out.site_port > 0);
  assert.throws(() => save(db, { settings: { x: 1 } }, doctor), /403|не/i, 'viewer не пишет');
  grant(db, 'doctor', 'editor');
  save(db, { settings: { default_lang: 'ru' } }, doctor);
  assert.equal(get(db, {}, doctor).settings.default_lang, 'ru');
  assert.equal(get(db, {}, admin).settings.default_lang, 'ru', 'admin без грантов видит всё');
});

// W4 Task 2 — заявки и настройки читают один и тот же requireEdit(), но с
// разным текстом сообщения (параметр message): viewer заявок не должен
// видеть «настройки сайта» в отказе — это сбивает с толку, речь ведь о
// заявке, а не о вкладке «Веб-сайт» в настройках.
test('websiteRequestUpdate/websiteRequestToCrm: 403 «только чтение» — своя формулировка, про заявки, не про настройки', () => {
  const db = freshDb();
  const { apptId, cbId } = seedRequests(db);
  grant(db, 'doctor', 'viewer');
  const update = getRpc('website_request_update');
  const toCrm = getRpc('website_request_to_crm');
  const saveSettings = getRpc('website_settings_save');

  assert.throws(() => update(db, { id: apptId, status: 'done' }, doctor),
    /менять заявки нельзя/, 'формулировка заявок');
  assert.throws(() => update(db, { id: apptId, status: 'done' }, doctor),
    (e) => !/настройки сайта/.test(e.message), 'формулировка не про настройки');

  assert.throws(() => toCrm(db, { id: cbId }, doctor),
    /менять заявки нельзя/, 'та же формулировка у конверсии в CRM');

  assert.throws(() => saveSettings(db, { settings: {} }, doctor),
    /менять настройки сайта нельзя/, 'настройки сохранили свою прежнюю формулировку');
});

test('website_settings_save: валидация', () => {
  const db = freshDb();
  const save = getRpc('website_settings_save');
  assert.throws(() => save(db, { settings: 'not an object' }, admin));
  assert.throws(() => save(db, { settings: { default_lang: 'de' } }, admin));
  assert.throws(() => save(db, { settings: { langs: ['uz', 'xx'] } }, admin));
});

// Fix-wave 2 — {default_lang:'uz', langs:['ru','en']} даёт бесконечный
// редирект на публичном сайте (langRouter уводит с отключённого uz на
// default_lang, а он тоже uz). Отклоняем на записи, а не только смягчаем
// на чтении (server/site/content.js defaultLangFromSettings — вторая линия
// обороны на случай, если такая строка всё же попала в БД в обход RPC).
test('website_settings_save: default_lang вне langs отклоняется', () => {
  const db = freshDb();
  const save = getRpc('website_settings_save');
  assert.throws(() => save(db, { settings: { default_lang: 'uz', langs: ['ru', 'en'] } }, admin), /default_lang/);
  // default_lang, входящий в langs, — по-прежнему проходит.
  save(db, { settings: { default_lang: 'ru', langs: ['ru', 'en'] } }, admin);
});

test('website_requests_list: гейт по секции + форма строк без ip_hash/user_agent', () => {
  const db = freshDb();
  const { apptId, cbId } = seedRequests(db);
  const list = getRpc('website_requests_list');
  assert.ok(list, 'RPC зарегистрирован');
  assert.throws(() => list(db, {}, doctor), /403|не/i, 'без гранта — отказ');

  grant(db, 'doctor', 'viewer');
  const all = list(db, {}, doctor);
  assert.equal(all.total, 2);
  assert.equal(all.rows.length, 2);
  for (const row of all.rows) {
    assert.ok(!('ip_hash' in row), 'ip_hash не отдаётся персоналу');
    assert.ok(!('user_agent' in row), 'user_agent не отдаётся персоналу');
  }

  const byType = list(db, { type: 'callback' }, doctor);
  assert.equal(byType.total, 1);
  assert.equal(byType.rows[0].id, cbId);

  const byQ = list(db, { q: '0000040' }, doctor);
  assert.equal(byQ.total, 1);
  assert.equal(byQ.rows[0].id, apptId);

  const limited = list(db, { limit: 1 }, doctor);
  assert.equal(limited.rows.length, 1);
  assert.equal(limited.total, 2, 'total честный, лимит его не режет');
});

// W2-T2 (доделано в W4 Task 2) — фильтр по статусу: обе посаженные заявки
// стартуют 'new' (seedRequests), одну переводим в 'done' через сам RPC
// обновления, а не прямым SQL — так тест заодно проверяет, что фильтр видит
// изменения, сделанные тем же путём, что и реальная админка.
test('website_requests_list: фильтр по статусу', () => {
  const db = freshDb();
  const { apptId, cbId } = seedRequests(db);
  grant(db, 'doctor', 'editor');
  const list = getRpc('website_requests_list');
  const update = getRpc('website_request_update');

  update(db, { id: apptId, status: 'done' }, doctor);

  const done = list(db, { status: 'done' }, doctor);
  assert.equal(done.total, 1);
  assert.equal(done.rows[0].id, apptId);

  const stillNew = list(db, { status: 'new' }, doctor);
  assert.equal(stillNew.total, 1);
  assert.equal(stillNew.rows[0].id, cbId);
});

// W2-T2 (доделано в W4 Task 2) — фильтр по диапазону дат (from/to), тот же
// приём фильтра периода, что и в CRM. created_at выставлен явным SQL (не
// через seedRequests, где он всегда "сейчас") — иначе три заявки в разных
// годах было бы нечем различить.
test('website_requests_list: фильтр from/to по дате создания', () => {
  const db = freshDb();
  grant(db, 'doctor', 'viewer');
  const list = getRpc('website_requests_list');

  const mk = (createdAt, name) => db.prepare(`
    INSERT INTO website_requests (type, status, full_name, phone, created_at)
    VALUES ('callback', 'new', ?, '+998900000000', ?)`).run(name, createdAt).lastInsertRowid;

  const oldId = mk('2020-01-01T10:00:00Z', 'Старая заявка');
  const midId = mk('2024-06-15T10:00:00Z', 'Средняя заявка');
  const newId = mk('2099-01-01T10:00:00Z', 'Будущая заявка');

  const ranged = list(db, { from: '2024-01-01', to: '2024-12-31' }, doctor);
  assert.equal(ranged.total, 1, 'только средняя заявка попадает в 2024 год');
  assert.equal(ranged.rows[0].id, midId);

  const fromOnly = list(db, { from: '2021-01-01' }, doctor);
  assert.equal(fromOnly.total, 2, 'from без to — всё начиная с даты и позже');
  assert.deepEqual(fromOnly.rows.map((r) => r.id).sort(), [midId, newId].sort());

  const toOnly = list(db, { to: '2021-01-01' }, doctor);
  assert.equal(toOnly.total, 1, 'to без from — всё до даты включительно');
  assert.equal(toOnly.rows[0].id, oldId);
});

test('website_request_update: гейт по уровню + statuses + append staff_notes', () => {
  const db = freshDb();
  const { apptId } = seedRequests(db);
  const actorId = db.prepare(`INSERT INTO users (username, password_hash, full_name, role)
                               VALUES ('operator1', 'x', 'Иванова О.', 'registrar')`).run().lastInsertRowid;
  const update = getRpc('website_request_update');
  assert.ok(update, 'RPC зарегистрирован');

  assert.throws(() => update(db, { id: apptId, status: 'in_progress' }, doctor), /403|не/i, 'без гранта — отказ');
  grant(db, 'doctor', 'viewer');
  assert.throws(() => update(db, { id: apptId, status: 'in_progress' }, doctor), /403|не/i, 'viewer не пишет');

  grant(db, 'doctor', 'editor');
  update(db, { id: apptId, status: 'in_progress', assigned_to: actorId, note: 'Перезвонили, уточнили время' }, doctor);
  let row = db.prepare('SELECT * FROM website_requests WHERE id = ?').get(apptId);
  assert.equal(row.status, 'in_progress');
  assert.equal(row.assigned_to, actorId);
  assert.match(row.staff_notes, /Перезвонили, уточнили время/);

  update(db, { id: apptId, note: 'Пациент подтвердил визит' }, doctor);
  row = db.prepare('SELECT * FROM website_requests WHERE id = ?').get(apptId);
  const lines = row.staff_notes.trim().split('\n');
  assert.equal(lines.length, 2, 'обе заметки на месте, staff_notes не заменяется');
  assert.match(lines[0], /Перезвонили, уточнили время/);
  assert.match(lines[1], /Пациент подтвердил визит/);

  assert.throws(() => update(db, { id: apptId, status: 'bogus' }, doctor), /400|стат/i, 'плохой статус');
  assert.throws(() => update(db, { id: 999999, status: 'done' }, doctor), /400|не найдена/i, 'неизвестный id');
});

// W2-T2 (доделано в W4 Task 2) — assigned_to, указывающий на несуществующего
// сотрудника, отклоняется тем же путём, что и неизвестный id заявки выше;
// null (снять назначение) по-прежнему проходит без проверки — это не id.
test('website_request_update: несуществующий assigned_to отклонён', () => {
  const db = freshDb();
  const { apptId } = seedRequests(db);
  grant(db, 'doctor', 'editor');
  const update = getRpc('website_request_update');

  assert.throws(() => update(db, { id: apptId, assigned_to: 999999 }, doctor), /не найден|400/i);

  const actorId = db.prepare(`INSERT INTO users (username, password_hash, full_name, role)
                               VALUES ('operator2', 'x', 'Петрова И.', 'registrar')`).run().lastInsertRowid;
  update(db, { id: apptId, assigned_to: actorId }, doctor);
  update(db, { id: apptId, assigned_to: null }, doctor);
  const row = db.prepare('SELECT assigned_to FROM website_requests WHERE id = ?').get(apptId);
  assert.equal(row.assigned_to, null, 'assigned_to: null по-прежнему снимает назначение');
});

test('website_request_to_crm: конвертирует ровно один раз', () => {
  const db = freshDb();
  const { apptId, cbId } = seedRequests(db);
  const toCrm = getRpc('website_request_to_crm');
  assert.ok(toCrm, 'RPC зарегистрирован');

  assert.throws(() => toCrm(db, { id: cbId }, doctor), /403|не/i, 'без гранта — отказ');
  grant(db, 'doctor', 'editor');

  const out = toCrm(db, { id: cbId }, doctor);
  assert.ok(out.crm_request_id > 0);
  const crmRow = db.prepare('SELECT * FROM crm_requests WHERE id = ?').get(out.crm_request_id);
  assert.equal(crmRow.source, 'website');
  assert.equal(crmRow.status, 'in_process');
  const linked = db.prepare('SELECT crm_request_id FROM website_requests WHERE id = ?').get(cbId);
  assert.equal(linked.crm_request_id, out.crm_request_id);

  assert.throws(() => toCrm(db, { id: cbId }, doctor), /400|уже/i, 'повторно — отказ');
  assert.throws(() => toCrm(db, { id: apptId }, doctor), /400|уже/i, 'уже привязана в сиде — отказ');
});

test('website_counts: бейдж никогда не падает', () => {
  const db = freshDb();
  const { apptId } = seedRequests(db);
  const counts = getRpc('website_counts');
  assert.ok(counts, 'RPC зарегистрирован');

  assert.deepEqual(counts(db, {}, doctor), { new_requests: 0 }, 'без гранта — 0, без исключения');

  grant(db, 'doctor', 'viewer');
  assert.equal(counts(db, {}, doctor).new_requests, 2);

  grant(db, 'doctor', 'editor');
  const update = getRpc('website_request_update');
  update(db, { id: apptId, status: 'done' }, doctor);
  assert.equal(counts(db, {}, doctor).new_requests, 1);
});

// EASYMED_REVIEW website-admin-6 — запись на приём, которую приём заявки счёл спамом
// (форма отправлена быстрее 3 секунд после показа страницы: автозаполнение и быстрое
// нажатие), лежит без лида CRM. Оператор переводит её в CRM руками — и лид обязан
// получить ту же строку услуги (crm_request_services: услуга, дата, врач, время дня),
// что приём заявки пишет сам для обычной записи. Без строки CRM не видит ни услуги,
// ни врача, ни времени. Имена выдуманные.
test('website_request_to_crm: запись на приём из спама получает ту же строку услуги, что пишет приём заявки', () => {
  const db = freshDb();
  invalidateContentCache();
  const svcId = db.prepare(`INSERT INTO services (name) VALUES ('Приём терапевта')`).run().lastInsertRowid;
  db.prepare(`INSERT INTO website_services (service_id, published, slug) VALUES (?, 1, 'priyom-terapevta-w6')`).run(svcId);
  const docId = db.prepare(`INSERT INTO users (username, password_hash, full_name, role)
                             VALUES ('doc_w6', 'x', 'Тестова Врач', 'doctor')`).run().lastInsertRowid;
  db.prepare(`INSERT INTO website_doctors (user_id, published, slug) VALUES (?, 1, 'testova-vrach-w6')`).run(docId);
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const form = {
    type: 'appointment', full_name: 'Быстрый Посетитель', phone: '+998 90 111 22 33',
    service: 'priyom-terapevta-w6', doctor: 'testova-vrach-w6', preferred_date: day, preferred_time: 'morning', lang: 'ru',
  };
  const meta = { ip: '127.0.0.1', ua: 'test' };
  const LINE = 'SELECT service_id, scheduled_date, status, doctor_id, note FROM crm_request_services WHERE request_id = ? ORDER BY id';

  // Эталон: та же форма без спешки — приём сам заводит лид и строку услуги.
  const calm = handleRequest(db, { ...form, ts: Date.now() - 60000 }, meta);
  const calmCrm = db.prepare('SELECT crm_request_id FROM website_requests WHERE id = ?').get(calm.id).crm_request_id;
  const reference = db.prepare(LINE).all(calmCrm).map((r) => ({ ...r }));
  assert.deepEqual(reference, [{ service_id: svcId, scheduled_date: day, status: 'pending', doctor_id: docId, note: 'morning' }]);

  // Быстрее 3 секунд — спам, лида нет.
  const fast = handleRequest(db, { ...form, ts: Date.now() }, meta);
  const stored = db.prepare('SELECT status, crm_request_id FROM website_requests WHERE id = ?').get(fast.id);
  assert.deepEqual({ ...stored }, { status: 'spam', crm_request_id: null });

  const out = getRpc('website_request_to_crm')(db, { id: fast.id }, admin);
  const crm = db.prepare('SELECT service_id, scheduled_date FROM crm_requests WHERE id = ?').get(out.crm_request_id);
  assert.deepEqual({ ...crm }, { service_id: svcId, scheduled_date: day });
  assert.deepEqual(db.prepare(LINE).all(out.crm_request_id).map((r) => ({ ...r })), reference,
    'строка услуги — как у обычной записи: услуга, дата, врач, время дня');
});

// EASYMED_REVIEW website-admin-7 — форма сайта хранит телефон как набран (без маски):
// «+998 (90) 123-45-67». Поиск «Имя или телефон…» убирал из номера только пробелы, и
// по цифрам («901234567», «90 123 45 67», «4567») такая заявка не находилась.
test('website_requests_list: телефон ищется по цифрам, как бы его ни набрал посетитель', () => {
  const db = freshDb();
  const list = getRpc('website_requests_list');
  const mk = (name, phone) => db.prepare(`INSERT INTO website_requests (type, status, full_name, phone)
                                          VALUES ('callback', 'new', ?, ?)`).run(name, phone).lastInsertRowid;
  const typed = mk('Скобкин Тест', '+998 (90) 123-45-67');
  const spaced = mk('Пробелов Тест', '+998 90 765 43 21');
  const ids = (q) => list(db, { q }, admin).rows.map((r) => r.id);

  for (const q of ['901234567', '90 123 45 67', '123-45-67', '4567', '(90) 123', '+998901234567']) {
    assert.deepEqual(ids(q), [typed], `«${q}» находит номер со скобками и дефисами`);
  }
  for (const q of ['907654321', '4321']) assert.deepEqual(ids(q), [spaced], `«${q}» находит номер с пробелами`);
  assert.deepEqual(ids('скобкин'), [typed], 'имя по-прежнему ищется, без учёта регистра');
  assert.deepEqual(ids('Нет такого'), [], 'запрос без цифр не совпадает с каждым телефоном');
});
