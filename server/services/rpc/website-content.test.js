// WEBSITE_ADMIN_V1 — контент сайта: списки ЕРП-кандидатов, CRUD оверлея
// (врачи/услуги/отделения/отзывы/FAQ), публикация и ручной порядок.
// Гейт — та же секция 'website', что и в website.test.js (admin всегда;
// роль — по уровню в role_permissions).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';
import { makeSlug } from './website-slug.js';
import { serviceBySlug, publishedTestimonials, publishedFaq } from '../../site/content.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }
const admin = { id: 1, role: 'admin', extra_roles: [] };
const doctorUser = { id: 2, role: 'doctor', extra_roles: [] };
function grant(db, role, level) {
  db.prepare(`INSERT INTO role_permissions (role, permissions) VALUES (?, ?)
              ON CONFLICT(role) DO UPDATE SET permissions = excluded.permissions`)
    .run(role, JSON.stringify({ sections: ['website'], levels: { website: level } }));
}

function seedDoctor(db, { full_name = 'Алиев Шерзод', specialty = 'Кардиолог', active = 1 } = {}) {
  return db.prepare(`INSERT INTO users (username, password_hash, full_name, role, is_active, staff_type, specialty)
                      VALUES (lower(hex(randomblob(6))), 'x', ?, 'doctor', ?, 'doctor', ?)`)
    .run(full_name, active, specialty).lastInsertRowid;
}
function seedService(db, { name = 'Массаж спины', price = 150000, active = 1, department_id = null } = {}) {
  return db.prepare(`INSERT INTO services (name, price, active, department_id) VALUES (?, ?, ?, ?)`)
    .run(name, price, active, department_id).lastInsertRowid;
}
function seedDepartment(db, { name = 'Кардиология', active = 1 } = {}) {
  return db.prepare(`INSERT INTO departments (name, active) VALUES (?, ?)`).run(name, active).lastInsertRowid;
}

// ---------------------------------------------------------------------------

test('гейт: без гранта список и сохранение отказывают, viewer читает но не пишет, editor пишет', () => {
  const db = freshDb();
  const list = getRpc('website_content_list');
  const save = getRpc('website_content_save');
  assert.ok(list && save, 'RPC зарегистрированы');

  assert.throws(() => list(db, { kind: 'doctors' }, doctorUser), /403|не/i);
  assert.throws(() => save(db, { kind: 'doctors', row: {} }, doctorUser), /403|не/i);

  grant(db, 'doctor', 'viewer');
  assert.deepEqual(list(db, { kind: 'doctors' }, doctorUser), { rows: [] });
  assert.throws(() => save(db, { kind: 'doctors', row: {} }, doctorUser), /403|не/i, 'viewer не пишет');

  grant(db, 'doctor', 'editor');
  const userId = seedDoctor(db);
  const out = save(db, { kind: 'doctors', row: { user_id: userId, content: { ru: { name: 'Иванов' } } } }, doctorUser);
  assert.ok(out.id > 0);
});

test('website_pick_lists: исключает неактивного пользователя и неактивную услугу', () => {
  // migrate() накатывает базовый сид (справочник услуг/отделений), поэтому
  // списки не пусты сами по себе — проверяем присутствие/отсутствие НАШИХ
  // строк, а не общую длину массива.
  const db = freshDb();
  grant(db, 'doctor', 'viewer');
  const pickLists = getRpc('website_pick_lists');

  const activeDocId = seedDoctor(db, { full_name: 'Активный Врач' });
  const inactiveDocId = seedDoctor(db, { full_name: 'Уволенный Врач', active: 0 });
  const activeSvcId = seedService(db, { name: 'Активная услуга' });
  const inactiveSvcId = seedService(db, { name: 'Снятая услуга', active: 0 });
  const deptId = seedDepartment(db, { name: 'Отдельный тестовый департамент' });

  const out = pickLists(db, {}, doctorUser);
  assert.deepEqual(out.doctors.map((d) => d.user_id), [activeDocId], 'ровно активный врач-кандидат виден');
  assert.ok(!out.doctors.some((d) => d.user_id === inactiveDocId), 'уволенный врач исключён');

  const svcIds = out.services.map((s) => s.service_id);
  assert.ok(svcIds.includes(activeSvcId), 'активная услуга в списке');
  assert.ok(!svcIds.includes(inactiveSvcId), 'снятая услуга исключена');

  const deptIds = out.departments.map((d) => d.department_id);
  assert.ok(deptIds.includes(deptId), 'отделение в списке');
});

test('website_content_save (doctors): авто-слаг, зачистка мусора в content, повторное сохранение — UPDATE', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');
  const userId = seedDoctor(db, { full_name: 'Алиев Шерзод' });

  const junkContent = {
    ru: { name: 'Алиев Шерзод', bio: 'Хороший врач', evil: { nested: 1 }, count: 5 },
    de: { name: 'sollte verschwinden' },
  };
  const out = save(db, { kind: 'doctors', row: { user_id: userId, content: junkContent } }, doctorUser);
  assert.ok(out.id > 0);

  let rows = list(db, { kind: 'doctors' }, doctorUser).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].slug, 'aliev-sherzod');
  assert.deepEqual(rows[0].content, { ru: { name: 'Алиев Шерзод', bio: 'Хороший врач' } }, 'de-язык и не-строковые поля вычищены');

  // Повторное сохранение по тому же user_id правит ту же строку.
  save(db, { kind: 'doctors', row: { user_id: userId, content: { ru: { name: 'Алиев Шерзод', bio: 'Обновлено' } } } }, doctorUser);
  rows = list(db, { kind: 'doctors' }, doctorUser).rows;
  assert.equal(rows.length, 1, 'не появилась вторая строка');
  assert.equal(rows[0].content.ru.bio, 'Обновлено');
});

test('website_content_save: коллизия слага получает -2', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');

  const u1 = seedDoctor(db, { full_name: 'Алиев Шерзод' });
  const u2 = seedDoctor(db, { full_name: 'Алиев Шерзод' }); // то же имя -> тот же авто-слаг

  save(db, { kind: 'doctors', row: { user_id: u1, content: { ru: { name: 'Алиев Шерзод' } } } }, doctorUser);
  save(db, { kind: 'doctors', row: { user_id: u2, content: { ru: { name: 'Алиев Шерзод' } } } }, doctorUser);

  const rows = list(db, { kind: 'doctors' }, doctorUser).rows;
  const slugs = rows.map((r) => r.slug).sort();
  assert.deepEqual(slugs, ['aliev-sherzod', 'aliev-sherzod-2']);
});

test('website_content_save: отказы — неизвестный kind, отсутствующий/неактивный user_id, content не объект', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');

  assert.throws(() => save(db, { kind: 'bogus', row: {} }, doctorUser), /неизвестн|400/i);
  assert.throws(() => save(db, { kind: 'doctors', row: { user_id: 999999 } }, doctorUser), /не найдена|400/i);

  const inactiveId = seedDoctor(db, { active: 0 });
  assert.throws(() => save(db, { kind: 'doctors', row: { user_id: inactiveId } }, doctorUser), /неактивна|400/i);

  const activeId = seedDoctor(db);
  assert.throws(() => save(db, { kind: 'doctors', row: { user_id: activeId, content: 'not an object' } }, doctorUser), /объект|400/i);
  assert.throws(() => save(db, { kind: 'doctors', row: { user_id: activeId, content: [1, 2, 3] } }, doctorUser), /объект|400/i);
});

// W4 Task 2 — сквозные строковые скаляры (photo_path/image_path/
// langs_spoken/cover_path/author_name): строка проходит как есть,
// число/булево приводится String()'ом, объект/массив/функция отклоняются
// явной RpcError 400 вместо того, чтобы долежать до колонки как
// "[object Object]" (см. normalizeScalars/coerceStringScalar).
test('website_content_save: строковые скаляры — число/булево приводится к строке, объект/массив/функция отклоняются', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');
  const rowOf = (kind, id) => list(db, { kind }, doctorUser).rows.find((r) => r.id === id);

  // doctors: photo_path (число) + langs_spoken (булево).
  const userId = seedDoctor(db);
  let out = save(db, { kind: 'doctors', row: { user_id: userId, photo_path: 123, langs_spoken: true, content: {} } }, doctorUser);
  let row = rowOf('doctors', out.id);
  assert.equal(row.photo_path, '123', 'число приведено к строке');
  assert.equal(row.langs_spoken, 'true', 'булево приведено к строке');
  assert.throws(() => save(db, { kind: 'doctors', row: { user_id: userId, photo_path: { x: 1 }, content: {} } }, doctorUser), /строкой|400/i, 'объект отклонён');
  assert.throws(() => save(db, { kind: 'doctors', row: { user_id: userId, langs_spoken: ['ru', 'en'], content: {} } }, doctorUser), /строкой|400/i, 'массив отклонён');

  // services: image_path (булево false — граничный случай, не должен просто выпасть как falsy).
  const svcId = seedService(db);
  out = save(db, { kind: 'services', row: { service_id: svcId, image_path: false, content: {} } }, doctorUser);
  row = rowOf('services', out.id);
  assert.equal(row.image_path, 'false');
  assert.throws(() => save(db, { kind: 'services', row: { service_id: svcId, image_path: [1, 2], content: {} } }, doctorUser), /строкой|400/i);

  // departments: image_path — функция тоже отклонена (typeof 'function', не только object/array).
  const deptId = seedDepartment(db);
  assert.throws(() => save(db, { kind: 'departments', row: { department_id: deptId, image_path: () => {}, content: {} } }, doctorUser), /строкой|400/i);

  // testimonials: author_name (число).
  out = save(db, { kind: 'testimonials', row: { author_name: 42, rating: 5, content: {} } }, doctorUser);
  row = rowOf('testimonials', out.id);
  assert.equal(row.author_name, '42');
  assert.throws(() => save(db, { kind: 'testimonials', row: { author_name: { name: 'x' }, rating: 5, content: {} } }, doctorUser), /строкой|400/i);

  // posts: cover_path (число).
  out = save(db, { kind: 'posts', row: { cover_path: 7, content: { ru: { title: 'Тест' } } } }, doctorUser);
  row = rowOf('posts', out.id);
  assert.equal(row.cover_path, '7');
  assert.throws(() => save(db, { kind: 'posts', row: { cover_path: [], content: { ru: { title: 'Тест2' } } } }, doctorUser), /строкой|400/i);
});

// ---------------------------------------------------------------------------
// Part 1 (WEBSITE_DOCTOR_CARD_V1) — website_content_save учится принимать
// ЯВНЫЙ published в row: раньше он молча отбрасывался (KIND_CONFIG.scalars
// его не содержит), теперь — читается ОТДЕЛЬНО от scalars и пишется в
// колонку published, только если реально передан. Чтобы карточка сотрудника
// («Показывать на сайте») публиковала одним RPC, а массовое включение
// видимости (website-settings.js) стоило один вызов на строку.

test('website_content_save: явный published:1 публикует строку сразу (виден serviceBySlug)', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');

  const svcId = seedService(db, { name: 'Массаж спины' });
  const { id } = save(db, { kind: 'services', row: {
    service_id: svcId, content: { ru: { name: 'Массаж спины' } }, published: 1,
  } }, doctorUser);
  assert.ok(id > 0);

  const slug = makeSlug('Массаж спины');
  const published = serviceBySlug(db, slug);
  assert.ok(published, 'save() с явным published:1 публикует строку без отдельного publish()');
});

test('website_content_save: save БЕЗ published не сбрасывает уже опубликованную строку', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');
  const list = getRpc('website_content_list');

  const svcId = seedService(db, { name: 'Массаж спины' });
  const { id } = save(db, { kind: 'services', row: { service_id: svcId, content: { ru: { name: 'Массаж спины' } } } }, doctorUser);
  publish(db, { kind: 'services', id, published: true }, doctorUser);

  // Правим стаж/скаляр без published в форме — тот же случай, что и
  // employee-editor.js: published отсутствует, значит не трогаем.
  save(db, { kind: 'services', row: { service_id: svcId, content: { ru: { name: 'Массаж спины (обновлено)' } } } }, doctorUser);
  const row = list(db, { kind: 'services' }, doctorUser).rows.find((r) => r.id === id);
  assert.equal(row.published, 1, 'save() без published не снимает публикацию');
});

test('website_content_save: явный published:0 снимает публикацию', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');
  const list = getRpc('website_content_list');

  const svcId = seedService(db, { name: 'Массаж спины' });
  const { id } = save(db, { kind: 'services', row: { service_id: svcId, content: { ru: { name: 'Массаж спины' } } } }, doctorUser);
  publish(db, { kind: 'services', id, published: true }, doctorUser);

  save(db, { kind: 'services', row: { service_id: svcId, content: { ru: { name: 'Массаж спины' } }, published: false } }, doctorUser);
  const row = list(db, { kind: 'services' }, doctorUser).rows.find((r) => r.id === id);
  assert.equal(row.published, 0, 'явный published:false снимает публикацию тем же RPC');
});

test('website_content_save (posts): published:1 через save выставляет published_at один раз', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');
  const row = (id) => list(db, { kind: 'posts' }, doctorUser).rows.find((r) => r.id === id);

  const { id } = save(db, { kind: 'posts', row: { content: { ru: { title: 'Новость', excerpt: '', body: '' } }, published: 1 } }, doctorUser);
  assert.equal(row(id).published, 1);
  const firstPublishedAt = row(id).published_at;
  assert.ok(firstPublishedAt, 'published:1 через save тоже ставит дату выхода (та же COALESCE-логика, что и publish())');

  // Повторное сохранение с published:1 не переставляет дату на сегодня.
  save(db, { kind: 'posts', row: { id, content: row(id).content, published: 1 } }, doctorUser);
  assert.equal(row(id).published_at, firstPublishedAt, 'повторный save с published:1 не переставляет дату выхода');
});

test('website_content_save: content не передан у СУЩЕСТВУЮЩЕГО оверлея — контент не стирается (undefined = no-op)', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');

  const userId = seedDoctor(db, { full_name: 'Алиев Шерзод' });
  const { id } = save(db, { kind: 'doctors', row: { user_id: userId, content: { ru: { name: 'Алиев Шерзод', bio: 'Био' } } } }, doctorUser);

  // Массовое включение видимости (Part 2 клиента): только fk + published,
  // content вообще не в payload — как если бы у строки уже был оверлей.
  save(db, { kind: 'doctors', row: { user_id: userId, published: 1 } }, doctorUser);

  const row = list(db, { kind: 'doctors' }, doctorUser).rows.find((r) => r.id === id);
  assert.equal(row.published, 1);
  assert.deepEqual(row.content, { ru: { name: 'Алиев Шерзод', bio: 'Био' } }, 'content не пришёл в payload — старое содержимое сохранено, а не стёрто в {}');
  assert.equal(row.slug, 'aliev-sherzod', 'слаг тоже не пересчитан заново на пустом content');
});

test('publish/unpublish проходит через инвалидацию кэша в serviceBySlug (без ручного invalidate)', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');
  const list = getRpc('website_content_list');

  const svcId = seedService(db, { name: 'Массаж спины' });
  const { id } = save(db, { kind: 'services', row: { service_id: svcId, content: { ru: { name: 'Массаж спины' } } } }, doctorUser);
  const slug = list(db, { kind: 'services' }, doctorUser).rows[0].slug;
  assert.equal(slug, makeSlug('Массаж спины'));

  // Ещё не опубликовано.
  assert.equal(serviceBySlug(db, slug), undefined);

  publish(db, { kind: 'services', id, published: true }, doctorUser);
  const published = serviceBySlug(db, slug);
  assert.ok(published, 'RPC сам сбросил кэш — публикация видна немедленно');
  assert.equal(published.slug, slug);

  publish(db, { kind: 'services', id, published: false }, doctorUser);
  assert.equal(serviceBySlug(db, slug), undefined, 'снятие публикации тоже сбросило кэш');
});

test('testimonials/faq: сохранение и публикация видны в читающих моделях сайта; rating вне 1..5 отклоняется', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');

  assert.throws(() => save(db, { kind: 'testimonials', row: { author_name: 'Иванов', rating: 0, content: {} } }, doctorUser), /оценк|400/i);
  assert.throws(() => save(db, { kind: 'testimonials', row: { author_name: 'Иванов', rating: 6, content: {} } }, doctorUser), /оценк|400/i);

  const t = save(db, { kind: 'testimonials', row: { author_name: 'Иванов', rating: 5, content: { ru: { text: 'Отлично' } } } }, doctorUser);
  assert.equal(publishedTestimonials(db).length, 0, 'ещё не опубликовано');
  publish(db, { kind: 'testimonials', id: t.id, published: true }, doctorUser);
  const testimonials = publishedTestimonials(db);
  assert.equal(testimonials.length, 1);
  assert.equal(testimonials[0].author_name, 'Иванов');
  assert.equal(testimonials[0].rating, 5);

  const f = save(db, { kind: 'faq', row: { content: { ru: { q: 'Как записаться?', a: 'По телефону.' } } } }, doctorUser);
  assert.equal(publishedFaq(db).length, 0);
  publish(db, { kind: 'faq', id: f.id, published: true }, doctorUser);
  const faqs = publishedFaq(db);
  assert.equal(faqs.length, 1);
  // Читающие модели site/content.js отдают content КАК ЕСТЬ (сырой JSON-текст
  // из колонки) — распарсенный объект отдаёт только website_content_list.
  assert.equal(JSON.parse(faqs[0].content).ru.q, 'Как записаться?');
});

test('website_content_reorder: три строки FAQ переставляются в заданном порядке', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const reorder = getRpc('website_content_reorder');
  const list = getRpc('website_content_list');

  const a = save(db, { kind: 'faq', row: { content: { ru: { q: 'A' } } } }, doctorUser).id;
  const b = save(db, { kind: 'faq', row: { content: { ru: { q: 'B' } } } }, doctorUser).id;
  const c = save(db, { kind: 'faq', row: { content: { ru: { q: 'C' } } } }, doctorUser).id;

  reorder(db, { kind: 'faq', ids: [c, a, b] }, doctorUser);

  const rows = list(db, { kind: 'faq' }, doctorUser).rows;
  const byId = Object.fromEntries(rows.map((r) => [r.id, r.sort_order]));
  assert.equal(byId[c], 0);
  assert.equal(byId[a], 1);
  assert.equal(byId[b], 2);
  assert.deepEqual(rows.map((r) => r.id), [c, a, b], 'список отдаёт новый порядок');
});

test('website_content_delete: убирает оверлей, запись ЕРП остаётся', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const del = getRpc('website_content_delete');
  const list = getRpc('website_content_list');

  const svcId = seedService(db);
  const { id } = save(db, { kind: 'services', row: { service_id: svcId, content: { ru: { name: 'Тест' } } } }, doctorUser);

  del(db, { kind: 'services', id }, doctorUser);
  assert.equal(list(db, { kind: 'services' }, doctorUser).rows.length, 0);

  const erpRow = db.prepare('SELECT * FROM services WHERE id = ?').get(svcId);
  assert.ok(erpRow, 'услуга ЕРП не удалена');
  assert.equal(erpRow.active, 1);
});

// ---------------------------------------------------------------------------
// W4 — «Новости»: единственный pickerless вид со СВОИМ слагом (см. комментарий
// у KIND_CONFIG.posts) и с порядком по published_at, а не sort_order.

test('website-content (posts): слаг авто-генерируется из заголовка, содержимое сохраняется по языкам', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');

  const a = save(db, { kind: 'posts', row: { content: { ru: { title: 'Первая новость', excerpt: 'Кратко', body: 'Текст.' } } } }, doctorUser);
  const b = save(db, { kind: 'posts', row: { content: { ru: { title: 'Вторая новость', excerpt: '', body: '' } } } }, doctorUser);

  const rows = list(db, { kind: 'posts' }, doctorUser).rows;
  assert.equal(rows.find((r) => r.id === a.id).slug, 'pervaya-novost');
  assert.equal(rows.find((r) => r.id === b.id).slug, 'vtoraya-novost');
  assert.equal(rows.find((r) => r.id === a.id).content.ru.excerpt, 'Кратко');
});

test('website_content_publish (posts): published_at выставляется один раз; снятие/повторная публикация дату не меняют', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');
  const list = getRpc('website_content_list');
  const row = (id) => list(db, { kind: 'posts' }, doctorUser).rows.find((r) => r.id === id);

  const { id } = save(db, { kind: 'posts', row: { content: { ru: { title: 'Новость', excerpt: '', body: '' } } } }, doctorUser);
  assert.equal(row(id).published_at, null, 'до публикации дата не заполнена');

  publish(db, { kind: 'posts', id, published: true }, doctorUser);
  const firstPublishedAt = row(id).published_at;
  assert.ok(firstPublishedAt, 'публикация выставила дату');

  publish(db, { kind: 'posts', id, published: false }, doctorUser);
  assert.equal(row(id).published_at, firstPublishedAt, 'снятие с публикации не стирает дату выхода');

  publish(db, { kind: 'posts', id, published: true }, doctorUser);
  assert.equal(row(id).published_at, firstPublishedAt, 'повторная публикация сохраняет исходную дату, а не переставляет её на сегодня');
});

test('website_content_list (posts): порядок по published_at DESC, свежая публикация выше', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');
  const list = getRpc('website_content_list');

  const a = save(db, { kind: 'posts', row: { content: { ru: { title: 'Старая новость', excerpt: '', body: '' } } } }, doctorUser).id;
  const b = save(db, { kind: 'posts', row: { content: { ru: { title: 'Новая новость', excerpt: '', body: '' } } } }, doctorUser).id;
  publish(db, { kind: 'posts', id: a, published: true }, doctorUser);
  // Более позднее published_at для b — двигаем его руками, чтобы не зависеть
  // от разрешения секунды strftime('%s','now') между двумя вызовами publish.
  publish(db, { kind: 'posts', id: b, published: true }, doctorUser);
  db.prepare(`UPDATE website_posts SET published_at = '2099-01-01T00:00:00Z' WHERE id = ?`).run(b);

  const rows = list(db, { kind: 'posts' }, doctorUser).rows;
  assert.deepEqual(rows.filter((r) => r.id === a || r.id === b).map((r) => r.id), [b, a], 'свежая публикация (b) выше старой (a)');
});

test('website_content_list (posts): черновик (published_at ещё пуст) — В КОНЦЕ списка, а не первым', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');
  const list = getRpc('website_content_list');

  // Черновик сохранён ПЕРВЫМ (меньший id) — без явного (published_at IS NULL)
  // в ORDER BY SQLite кладёт NULL раньше любого значения даже при DESC, и
  // именно этот черновик всплыл бы над опубликованной новостью ниже.
  const draft = save(db, { kind: 'posts', row: { content: { ru: { title: 'Черновик', excerpt: '', body: '' } } } }, doctorUser).id;
  const published = save(db, { kind: 'posts', row: { content: { ru: { title: 'Опубликованная новость', excerpt: '', body: '' } } } }, doctorUser).id;
  publish(db, { kind: 'posts', id: published, published: true }, doctorUser);

  const rows = list(db, { kind: 'posts' }, doctorUser).rows;
  assert.deepEqual(rows.map((r) => r.id), [published, draft], 'опубликованная новость выше черновика');
});

test('website_content_reorder: для новостей отклонён — их порядок определяет дата публикации, а не ручная сортировка', () => {
  const db = freshDb();
  grant(db, 'doctor', 'editor');
  const save = getRpc('website_content_save');
  const reorder = getRpc('website_content_reorder');

  const { id } = save(db, { kind: 'posts', row: { content: { ru: { title: 'Новость', excerpt: '', body: '' } } } }, doctorUser);
  assert.throws(() => reorder(db, { kind: 'posts', ids: [id] }, doctorUser), /дате публикации|400/i);
});

test('makeSlug: транслитерация RU/UZ-кириллицы', () => {
  assert.equal(makeSlug('Алиев Шерзод'), 'aliev-sherzod');
  assert.equal(makeSlug('Кардиология'), 'kardiologiya');
  assert.equal(makeSlug(''), '');
  assert.equal(makeSlug('  ---  '), '');
  assert.equal(makeSlug('Ўзбекистон қиши ғоят ҳашаматли'), 'ozbekiston-qishi-goyat-hashamatli');
});
