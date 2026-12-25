// WEBSITE_ADMIN_V1 — пиновочный тест для экрана «Веб-сайт»
// (public/js/admin/views/website-settings.js).
//
// У вьюх админки нет тестового каркаса, поэтому проверяем то, что вьюха на
// самом деле делает с сервером: ТУ ЖЕ последовательность RPC и ТЕ ЖЕ формы
// объектов, что уходят с вкладок «Основное» и «SEO».
//
// Главное, что здесь закреплено: сохранение затирает JSON ЦЕЛИКОМ. Поэтому
// вкладка обязана слать весь объект настроек (read-modify-write), а не свой
// кусок — иначе «SEO» стёрло бы контакты. Последний тест показывает эту
// ошибку явно, чтобы никто не «упростил» вьюху до частичного сохранения.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';
import { publishedDoctors, doctorBySlug, publishedTestimonials, publishedFaq, publishedPosts, postBySlug, getSettings } from '../../site/content.js';
import { renderLegal } from '../../site/render/static-pages.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

// Экран открывает не только admin: ключ 'website' на уровне editor — обычный
// контент-менеджер, и вьюха живёт именно под ним (canEdit('website')).
const editor = { id: 7, role: 'marketing', extra_roles: [] };
function grant(db, role, level) {
  db.prepare(`INSERT INTO role_permissions (role, permissions) VALUES (?, ?)
              ON CONFLICT(role) DO UPDATE SET permissions = excluded.permissions`)
    .run(role, JSON.stringify({ sections: ['website'], levels: { website: level } }));
}

const get  = () => getRpc('website_settings_get');
const save = () => getRpc('website_settings_save');

// Ровно то, что отправляет вкладка «Основное».
const GENERAL = {
  default_lang: 'ru',
  langs: ['uz', 'ru', 'en'],
  contact: {
    phone: '+998 71 200 00 00',
    email: 'info@clinic.uz',
    address: 'Ташкент, ул. Амира Темура, 1',
    map_url: 'https://maps.google.com/?q=clinic',
    map_embed: '<iframe src="https://maps.example/embed"></iframe>',
  },
  social: {
    instagram: 'https://instagram.com/clinic',
    telegram:  'https://t.me/clinic',
    facebook:  '',
    youtube:   '',
  },
  notify: { telegram_chat_id: '-1001234567890' },
};

// Ровно то, что вкладка «SEO» дописывает в тот же объект.
const SEO = {
  base_url: 'https://clinic.uz',
  title:       { uz: 'Klinika', ru: 'Клиника', en: 'Clinic' },
  description: { uz: 'Tavsif', ru: 'Описание', en: 'Description' },
};

test('website-settings: первый заход — пустые настройки, порт сайта и время', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');

  const out = get()(db, {}, editor);
  assert.deepEqual(out.settings, {}, 'вьюха рассчитывает на {} и сама достраивает ветки');
  assert.ok(Number.isFinite(out.site_port) && out.site_port > 0, 'ссылка «Открыть сайт» строится на этом порту');
  assert.ok('updated_at' in out, 'подпись «Последнее изменение» читает это поле');
});

test('website-settings: вкладка «Основное» — сохранили и перечитали без потерь', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');

  save()(db, { settings: JSON.parse(JSON.stringify(GENERAL)) }, editor);
  const s = get()(db, {}, editor).settings;

  assert.deepEqual(s, GENERAL, 'весь объект вернулся ровно таким, каким уехал');
  // Ветки, к которым вьюха обращается напрямую (contact.map_embed и т.д.):
  // проверяем поимённо, чтобы падение указывало на конкретное поле формы.
  assert.equal(s.default_lang, 'ru');
  assert.deepEqual(s.langs, ['uz', 'ru', 'en']);
  assert.equal(s.contact.phone, GENERAL.contact.phone);
  assert.equal(s.contact.address, GENERAL.contact.address, 'адрес — одна строка, как его читает сайт');
  assert.equal(s.contact.map_embed, GENERAL.contact.map_embed, 'HTML виджета карты не экранируется на сохранении');
  assert.equal(s.social.instagram, GENERAL.social.instagram);
  assert.equal(s.notify.telegram_chat_id, GENERAL.notify.telegram_chat_id);
});

test('website-settings: вкладка «SEO» шлёт весь объект — «Основное» переживает сохранение', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');

  save()(db, { settings: JSON.parse(JSON.stringify(GENERAL)) }, editor);

  // read-modify-write: вьюха держит в state.settings то, что пришло из get,
  // дописывает свою ветку и отправляет объект целиком.
  const merged = get()(db, {}, editor).settings;
  merged.seo = JSON.parse(JSON.stringify(SEO));
  save()(db, { settings: merged }, editor);

  const s = get()(db, {}, editor).settings;
  assert.equal(s.seo.base_url, SEO.base_url, 'без base_url сайт не строит sitemap/canonical');
  assert.deepEqual(s.seo.title, SEO.title, 'title хранится как {uz,ru,en} — так его читает siteTitle()/pickText в server/site/render/layout.js (задача W2)');
  assert.deepEqual(s.seo.description, SEO.description);
  assert.equal(s.contact.phone, GENERAL.contact.phone, 'контакты не пострадали');
  assert.deepEqual(s.social, GENERAL.social, 'соцсети не пострадали');
  assert.equal(s.default_lang, 'ru');
});

test('website-settings: частичное сохранение СТИРАЕТ остальное — почему вьюха шлёт весь объект', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');

  save()(db, { settings: JSON.parse(JSON.stringify(GENERAL)) }, editor);
  // Так делать нельзя — и вот что из этого выходит:
  save()(db, { settings: { seo: JSON.parse(JSON.stringify(SEO)) } }, editor);

  const s = get()(db, {}, editor).settings;
  assert.equal(s.seo.base_url, SEO.base_url);
  assert.equal(s.contact, undefined, 'сохранение перезаписывает JSON целиком, а не сливает ветки');
  assert.equal(s.default_lang, undefined);
});

test('website-settings: сервер отбивает то, что вьюха не даёт ввести', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');

  // Селектор языка по умолчанию ограничен uz/ru/en, чекбоксы — тем же набором;
  // сервер проверяет это повторно, независимо от формы.
  assert.throws(() => save()(db, { settings: { ...GENERAL, default_lang: 'de' } }, editor));
  assert.throws(() => save()(db, { settings: { ...GENERAL, langs: ['ru', 'kk'] } }, editor));

  // Уровень «Просмотр» — вьюха прячет кнопку сохранения; сервер отказывает сам.
  grant(db, 'marketing', 'viewer');
  assert.ok(get()(db, {}, editor), 'viewer читает настройки');
  assert.throws(() => save()(db, { settings: GENERAL }, editor), /403|не/i, 'viewer не сохраняет');
});

// ---------------------------------------------------------------------------
// W2 Task 5 — вкладки «Врачи / Услуги / Отделения» (общий генератор в
// website-settings.js). Здесь закреплена ТА ЖЕ последовательность RPC и ТА ЖЕ
// форма payload, что шлёт редактор вкладки: сначала списки-кандидаты, потом
// сохранение с полным content {uz,ru,en} + скалярами, список с распарсенным
// content, публикация, ручная сортировка двух строк, удаление. Сами гарантии
// RPC (санитайз, слаги, гейт) уже проверены в website-content.test.js — этот
// тест пинует именно то, что делает вьюха, а не то, что умеет сервер.
//
// Тесты новые для RPC-последовательности, которую вьюха ещё не отправляла —
// они зелёные сразу же (RPC уже существуют и покрыты своими тестами), это
// нормально: смысл в том, чтобы форма вьюхи и контракт сервера не разошлись
// молча в будущем.

function seedDoctorUser(db, { full_name = 'Каримова Нигора', specialty = 'Педиатр', active = 1 } = {}) {
  return db.prepare(`INSERT INTO users (username, password_hash, full_name, role, is_active, staff_type, is_doctor, specialty)
                      VALUES (lower(hex(randomblob(6))), 'x', ?, 'doctor', ?, 'doctor', 1, ?)`)
    .run(full_name, active, specialty).lastInsertRowid;
}

test('website-content (вкладка «Врачи»): pick_lists → сохранение полного редакторского payload → список → публикация → сортировка → удаление', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const pickLists = getRpc('website_pick_lists');
  const save       = getRpc('website_content_save');
  const list       = getRpc('website_content_list');
  const publish    = getRpc('website_content_publish');
  const reorder    = getRpc('website_content_reorder');
  const del        = getRpc('website_content_delete');

  const uid1 = seedDoctorUser(db, { full_name: 'Каримова Нигора', specialty: 'Педиатр' });
  const uid2 = seedDoctorUser(db, { full_name: 'Тошев Бахтиёр', specialty: 'Хирург' });

  // (1) «Добавить» открывает picker поверх этого списка.
  const picks = pickLists(db, {}, editor);
  assert.ok(picks.doctors.some((d) => d.user_id === uid1 && d.full_name === 'Каримова Нигора'));
  assert.ok(picks.doctors.some((d) => d.user_id === uid2));

  // (2) Редактор шлёт РОВНО такую форму: content на 3 языках (все 5 полей
  // врача) + скаляры experience_years/langs_spoken/photo_path. sort_order не
  // передаётся — им управляют только кнопки ↑/↓ через reorder.
  const editorPayload1 = {
    user_id: uid1,
    slug: '',
    content: {
      uz: { name: 'Karimova Nigora', specialty: 'Pediatr', bio: 'Tajribali shifokor.', education: 'TATU', focus: 'Bolalar salomatligi' },
      ru: { name: 'Каримова Нигора', specialty: 'Педиатр', bio: 'Опытный врач.', education: 'ТашМИ', focus: 'Здоровье детей' },
      en: { name: 'Karimova Nigora', specialty: 'Pediatrician', bio: 'Experienced doctor.', education: 'TashMI', focus: 'Child health' },
    },
    photo_path: '',
    experience_years: '12',   // числовой инпут отдаёт строку — сервер приводит к числу
    langs_spoken: 'ru, uz, en',
  };
  const out1 = save(db, { kind: 'doctors', row: editorPayload1 }, editor);
  assert.ok(out1.id > 0);

  // (3) Список — content уже распарсен, скаляры нормализованы.
  let rows = list(db, { kind: 'doctors' }, editor).rows;
  let row1 = rows.find((r) => r.id === out1.id);
  assert.ok(row1, 'новая строка есть в списке');
  assert.equal(row1.published, 0, 'ничего не публикуется само по себе');
  assert.equal(row1.content.ru.name, 'Каримова Нигора');
  assert.equal(row1.content.uz.name, 'Karimova Nigora');
  assert.equal(row1.content.en.focus, 'Child health');
  assert.equal(row1.experience_years, 12, 'строка "12" приведена к числу');
  assert.equal(row1.langs_spoken, 'ru, uz, en');
  assert.equal(row1.photo_path, '');

  // Загрузка фото до сохранения меняет только photo_path — уже проверено
  // отдельно в storage.test.js; здесь фиксируем, что путь долетает как есть.
  const editorPayload1WithPhoto = { ...editorPayload1, photo_path: 'doctors/' + uid1 + '-171234567.jpg' };
  save(db, { kind: 'doctors', row: editorPayload1WithPhoto }, editor);
  row1 = list(db, { kind: 'doctors' }, editor).rows.find((r) => r.id === out1.id);
  assert.equal(row1.photo_path, 'doctors/' + uid1 + '-171234567.jpg');

  // (4) Публикация — переключатель в списке.
  publish(db, { kind: 'doctors', id: out1.id, published: true }, editor);
  row1 = list(db, { kind: 'doctors' }, editor).rows.find((r) => r.id === out1.id);
  assert.equal(row1.published, 1);

  // Публичный сайт видит опубликованную карточку сразу (RPC сам сбрасывает кэш).
  const onSite = publishedDoctors(db).find((d) => d.id === out1.id);
  assert.ok(onSite, 'опубликованный врач виден читающей модели сайта');
  assert.equal(onSite.content.ru ? onSite.content.ru.name : JSON.parse(onSite.content).ru.name, 'Каримова Нигора');
  assert.ok(doctorBySlug(db, row1.slug), 'карточка доступна по слагу');

  // (5) Вторая карточка — для проверки ручной сортировки.
  const out2 = save(db, { kind: 'doctors', row: {
    user_id: uid2,
    slug: '',
    content: { uz: { name: 'Toshev Baxtiyor' }, ru: { name: 'Тошев Бахтиёр' }, en: { name: 'Tashev Bakhtiyor' } },
    photo_path: '', experience_years: '', langs_spoken: '',
  } }, editor);

  // ↑/↓ в списке пересылают ПОЛНЫЙ новый порядок id.
  reorder(db, { kind: 'doctors', ids: [out2.id, out1.id] }, editor);
  rows = list(db, { kind: 'doctors' }, editor).rows;
  assert.deepEqual(rows.map((r) => r.id), [out2.id, out1.id], 'вторая карточка теперь первая');

  // (6) Удаление — оверлей уходит, ЕРП-пользователь остаётся нетронутым.
  del(db, { kind: 'doctors', id: out2.id }, editor);
  rows = list(db, { kind: 'doctors' }, editor).rows;
  assert.deepEqual(rows.map((r) => r.id), [out1.id]);
  assert.ok(db.prepare('SELECT id FROM users WHERE id = ?').get(uid2), 'пользователь ЕРП не удалён вместе с карточкой сайта');
  assert.equal(publishedDoctors(db).some((d) => d.id === out2.id), false, 'удалённая карточка исчезает с сайта');
});

// ---------------------------------------------------------------------------
// WEBSITE_CONTENT_PICKLIST_V1 — вкладки «Врачи»/«Услуги»/«Отделения» больше не
// показывают только то, что уже опубликовано: список = ВСЕ сущности ЕРП
// (website_pick_lists), LEFT-merged с оверлеем по fk, с переключателем «На
// сайте» на каждой строке. У сущности БЕЗ оверлея переключатель шлёт ДВА RPC
// подряд: website_content_save с посеянным content (иначе публичный сайт
// отрисовал бы карточку без имени), затем website_content_publish — тот же
// приём, что раньше делал picker + отдельное сохранение, но одним кликом.

test('website-content (вкладка «Врачи», WEBSITE_CONTENT_PICKLIST_V1): переключатель «На сайте» без оверлея — save() сеет content.ru из pick-list, слаг считается из посеянного имени, publish() делает карточку видимой на сайте', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const pickLists = getRpc('website_pick_lists');
  const save      = getRpc('website_content_save');
  const list      = getRpc('website_content_list');
  const publish   = getRpc('website_content_publish');

  const uid = seedDoctorUser(db, { full_name: 'Юсупова Демия', specialty: 'Кардиолог' });

  // (1) Вкладка больше не открывает отдельный picker — тот же RPC используется,
  // чтобы построить LEFT-merge список кандидатов.
  const picks = pickLists(db, {}, editor);
  const pick = picks.doctors.find((d) => d.user_id === uid);
  assert.ok(pick, 'кандидат виден в системном списке ДО того, как у него появится оверлей');

  // (2) Ровно форма, которую шлёт переключатель pickListRow() у строки без
  // оверлея: только fk + посеянный content, без скаляров и без slug.
  const saved = save(db, { kind: 'doctors', row: {
    user_id: pick.user_id,
    content: { ru: { name: pick.full_name, specialty: pick.specialty } },
  } }, editor);
  assert.ok(saved.id > 0);

  const row = list(db, { kind: 'doctors' }, editor).rows.find((r) => r.id === saved.id);
  assert.equal(row.content.ru.name, pick.full_name, 'content.ru.name посеян ровно из users.full_name (pick-list)');
  assert.equal(row.content.ru.specialty, pick.specialty);
  assert.equal(row.slug, 'yusupova-demiya', 'слаг посчитан сервером из посеянного content.ru.name (makeSlug)');
  assert.equal(row.published, 0, 'save() сам по себе ничего не публикует');

  // (3) Второй RPC того же переключателя — publish().
  publish(db, { kind: 'doctors', id: saved.id, published: true }, editor);
  const onSite = publishedDoctors(db).find((d) => d.id === saved.id);
  assert.ok(onSite, 'опубликованная карточка видна читающей модели сайта сразу');
  const siteName = onSite.content.ru ? onSite.content.ru.name : JSON.parse(onSite.content).ru.name;
  assert.equal(siteName, pick.full_name, 'посеянное имя доехало до pickContent() на публичном сайте');
});

// ---------------------------------------------------------------------------
// Совместимость с employee-editor.js (WEBSITE_DOCTOR_CARD_V1, «Показывать на
// сайте» в карточке сотрудника, ~public/js/admin/views/employee-editor.js
// строка 1642): та вьюха шлёт website_content_save({kind:'doctors', row:{
// user_id, published, photo_path, experience_years, langs_spoken, content}})
// ОДНИМ RPC, без отдельного website_content_publish. Проверяем, что реально
// происходит с row.published на сервере.
//
// ФИКС (Part 1, тот же слайс) — раньше этот тест пинил ГЭП: row.published
// молча отбрасывался (см. историю файла), карточка сотрудника заполняла
// content/фото/стаж/языки, но не публиковала. Теперь websiteContentSave
// читает row.published ОТДЕЛЬНО от cfg.scalars (см. website-content.js
// websiteContentSave/upsertWithSlug) — явный published в этом же вызове
// действительно публикует карточку, второй RPC (website_content_publish)
// больше не нужен. Это ровно тот контракт, от которого зависит чекбокс
// «Показывать на сайте» в карточке сотрудника (другая сессия).
test('website-content (контракт карточки сотрудника): row.published в website_content_save публикует карточку ОДНИМ RPC', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');

  const uid = seedDoctorUser(db, { full_name: 'Докторов Первый', specialty: 'Тестолог' });

  // Ровно форма из employee-editor.js: булево published внутри row, рядом со
  // скалярами, которые сервер действительно принимает.
  const out = save(db, { kind: 'doctors', row: {
    user_id: uid,
    published: 1,
    photo_path: '',
    experience_years: null,
    langs_spoken: null,
    content: { ru: { name: 'Докторов Первый' } },
  } }, editor);
  assert.ok(out.id > 0);

  const row = list(db, { kind: 'doctors' }, editor).rows.find((r) => r.id === out.id);
  assert.equal(row.published, 1, 'row.published из employee-editor.js публикует карточку этим же RPC — второй вызов publish() не нужен');
});

// ---------------------------------------------------------------------------
// W2 Task 6 — «Отзывы» / «Вопросы и ответы»: тот же генератор content, но
// pickerless — у этих двух видов вообще нет fk на ЕРП (website-content.js:
// KIND_CONFIG.testimonials/faq.fkCol === undefined), поэтому «Добавить»
// в вьюхе открывает редактор сразу с пустым черновиком, минуя picker. Здесь
// пинуем ТУ ЖЕ форму payload, что шлёт вьюха: без fk/slug/photo, только
// content + скаляры (author_name/rating для отзывов, ничего — для FAQ).

test('website-content (вкладка «Отзывы»): pickerless-сохранение → список → публикация → видно на сайте; рейтинг вне 1..5 отклонён', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const save    = getRpc('website_content_save');
  const list    = getRpc('website_content_list');
  const publish = getRpc('website_content_publish');

  const out = save(db, { kind: 'testimonials', row: {
    author_name: 'Иванова Мария',
    rating: 5,
    content: { ru: { text: 'Отличная клиника, спасибо!' }, uz: { text: '' }, en: { text: '' } },
  } }, editor);
  assert.ok(out.id > 0);

  let rows = list(db, { kind: 'testimonials' }, editor).rows;
  let row = rows.find((r) => r.id === out.id);
  assert.ok(row, 'новый отзыв есть в списке');
  assert.equal(row.author_name, 'Иванова Мария');
  assert.equal(row.rating, 5);
  assert.equal(row.content.ru.text, 'Отличная клиника, спасибо!');
  assert.equal(row.published, 0, 'ничего не публикуется само по себе');

  publish(db, { kind: 'testimonials', id: out.id, published: true }, editor);
  const onSite = publishedTestimonials(db).find((t) => t.id === out.id);
  assert.ok(onSite, 'опубликованный отзыв виден читающей модели сайта сразу (кэш сброшен)');
  assert.equal(onSite.author_name, 'Иванова Мария');
  assert.equal(onSite.rating, 5);

  // Селектор оценки в редакторе ограничен 1..5, но сервер обязан отбить и то,
  // что форма не даёт ввести — тот же приём, что и default_lang/langs выше.
  assert.throws(() => save(db, { kind: 'testimonials', row: {
    author_name: 'X', rating: 6, content: { ru: { text: 'x' } },
  } }, editor), /1 до 5/, 'оценка вне 1..5 отклонена');
});

test('website-content (вкладка «Вопросы и ответы»): pickerless-сохранение → публикация → видно на сайте', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const save    = getRpc('website_content_save');
  const publish = getRpc('website_content_publish');

  const out = save(db, { kind: 'faq', row: {
    content: {
      ru: { q: 'Как записаться на приём?', a: 'Через сайт или по телефону.' },
      uz: { q: '', a: '' },
      en: { q: '', a: '' },
    },
  } }, editor);
  assert.ok(out.id > 0);

  publish(db, { kind: 'faq', id: out.id, published: true }, editor);
  const onSite = publishedFaq(db).find((f) => f.id === out.id);
  assert.ok(onSite, 'опубликованный вопрос виден читающей модели сайта');
  // publishedFaq (в отличие от website_content_list) отдаёт content НЕ
  // распарсенным — так же, как publishedTestimonials/publishedDoctors: это
  // сырое поле для рендера сайта (pickContent сам парсит JSON-строку).
  const content = JSON.parse(onSite.content);
  assert.equal(content.ru.q, 'Как записаться на приём?');
  assert.equal(content.ru.a, 'Через сайт или по телефону.');
});

// ---------------------------------------------------------------------------
// W4 Task 1 — вкладка «Новости»: тот же pickerless-генератор, что и у
// «Отзывов»/«FAQ» (без fk на ЕРП), но со своим слагом (cfg.hasSlug на клиенте
// и KIND_CONFIG.posts.hasSlug на сервере) и обложкой (photoField: cover_path).
// Пинуем ТУ ЖЕ форму payload, что шлёт редактор вкладки: content без fk/pick,
// slug шлётся ПУСТЫМ на создании (сервер сам считает его из заголовка) и уже
// заполненным сервером слагом на повторном сохранении (редактор копирует
// row.slug из списка — см. openEditorModal({...row})), плюс cover_path.

test('website-content (вкладка «Новости»): pickerless-сохранение со слагом → список → публикация (published_at once) → видно на сайте; reorder отклонён', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const save    = getRpc('website_content_save');
  const list    = getRpc('website_content_list');
  const publish = getRpc('website_content_publish');
  const reorder = getRpc('website_content_reorder');

  // (1) «Добавить» у новостей, как у отзывов/FAQ, открывает пустой черновик
  // без picker'а — слаг в форме пуст, сервер посчитает его из заголовка.
  const out = save(db, { kind: 'posts', row: {
    slug: '',
    content: {
      ru: { title: 'Клиника открыла новое отделение', excerpt: 'Теперь приём ведёт ещё один специалист', body: 'Подробности приёма.' },
      uz: { title: '', excerpt: '', body: '' },
      en: { title: '', excerpt: '', body: '' },
    },
    cover_path: '',
  } }, editor);
  assert.ok(out.id > 0);

  let rows = list(db, { kind: 'posts' }, editor).rows;
  let row = rows.find((r) => r.id === out.id);
  assert.ok(row, 'новость есть в списке');
  assert.equal(row.slug, 'klinika-otkryla-novoe-otdelenie', 'слаг посчитан сервером из заголовка');
  assert.equal(row.content.ru.excerpt, 'Теперь приём ведёт ещё один специалист');
  assert.equal(row.published, 0, 'ничего не публикуется само по себе');
  assert.equal(row.published_at, null);

  // (2) Повторное сохранение — редактор шлёт УЖЕ заполненный сервером слаг
  // (копия row.slug из списка), обложка добавлена отдельным полем формы.
  const editorPayload2 = { id: out.id, slug: row.slug, content: row.content, cover_path: 'posts/' + out.id + '-cover.jpg' };
  save(db, { kind: 'posts', row: editorPayload2 }, editor);
  row = list(db, { kind: 'posts' }, editor).rows.find((r) => r.id === out.id);
  assert.equal(row.slug, 'klinika-otkryla-novoe-otdelenie', 'слаг не пересчитался заново на неизменном заголовке');
  assert.equal(row.cover_path, 'posts/' + out.id + '-cover.jpg');

  // (3) Публикация — переключатель в списке, published_at ставится сервером.
  publish(db, { kind: 'posts', id: out.id, published: true }, editor);
  row = list(db, { kind: 'posts' }, editor).rows.find((r) => r.id === out.id);
  assert.equal(row.published, 1);
  assert.ok(row.published_at, 'публикация выставила дату выхода');
  const firstPublishedAt = row.published_at;

  const onSite = publishedPosts(db).find((p) => p.id === out.id);
  assert.ok(onSite, 'опубликованная новость видна читающей модели сайта сразу (кэш сброшен)');
  assert.ok(postBySlug(db, row.slug), 'новость доступна по слагу');

  // Повторная публикация (снятие → возврат) не переставляет дату выхода.
  publish(db, { kind: 'posts', id: out.id, published: false }, editor);
  publish(db, { kind: 'posts', id: out.id, published: true }, editor);
  row = list(db, { kind: 'posts' }, editor).rows.find((r) => r.id === out.id);
  assert.equal(row.published_at, firstPublishedAt, 'republish не переставляет исходную дату выхода');

  // (4) У новостей нет ручной сортировки — стрелки ↑/↓ вкладка не рисует,
  // а сервер отклоняет reorder явно (cfg.noReorder в клиентском генераторе —
  // страховка на случай, если кто-то соберёт запрос в обход формы).
  assert.throws(() => reorder(db, { kind: 'posts', ids: [out.id] }, editor), /дате публикации|400/i);
});

// ---------------------------------------------------------------------------
// W2 Task 6 — вкладка «Главная страница»: ещё одна read-modify-write ветка
// того же settings JSON, что и «Основное»/«SEO» (сохранение — ВЕСЬ объект).
// Формы взяты из того, что реально читает сайт (server/site/render/home.js —
// hero/stats/why_us, static-pages.js — about/legal), а не из брифа задачи:
// брифом ожидались legal per-lang {privacy,terms}, но на деле
// settings.legal = {privacy:{uz,ru,en}, terms:{uz,ru,en}} — «поле → язык»,
// как и seo.title/seo.description, и каждое значение простая строка (не
// объект {title,body}, как можно было бы подумать по аналогии с about).
const HOME = {
  hero: {
    uz: { title: 'Salomatligingiz — bizning ustuvor vazifamiz', subtitle: 'Zamonaviy diagnostika', cta: 'Yozilish' },
    ru: { title: 'Ваше здоровье — наш приоритет', subtitle: 'Современная диагностика', cta: 'Записаться' },
    en: { title: 'Your health is our priority', subtitle: 'Modern diagnostics', cta: 'Book now' },
  },
  stats: [
    { value: '15+', label: { uz: 'yillik tajriba', ru: 'лет опыта', en: 'years of experience' } },
    { value: '20000+', label: { uz: 'bemor', ru: 'пациентов', en: 'patients' } },
  ],
  why_us: [
    { title: { uz: 'Zamonaviy uskunalar', ru: 'Современное оборудование', en: 'Modern equipment' },
      text: { uz: 'Tavsif', ru: 'Описание', en: 'Description' } },
  ],
  about: {
    ru: { title: 'О клинике', body: 'Мы работаем с 2010 года.' },
    uz: { title: 'Klinika haqida', body: 'Biz 2010 yildan beri ishlaymiz.' },
    en: { title: 'About the clinic', body: 'We have been operating since 2010.' },
  },
  legal: {
    privacy: { ru: 'Мы не передаём ваши данные третьим лицам.', uz: '', en: '' },
    terms:   { ru: 'Пользуясь сайтом, вы соглашаетесь с условиями.', uz: '', en: '' },
  },
};

test('website-settings: вкладка «Главная страница» — hero/stats/why_us/about/legal сохраняются и переживают чужие вкладки; сайт видит их сразу', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');

  save()(db, { settings: JSON.parse(JSON.stringify(GENERAL)) }, editor);
  const merged = get()(db, {}, editor).settings;
  merged.seo    = JSON.parse(JSON.stringify(SEO));
  merged.hero   = JSON.parse(JSON.stringify(HOME.hero));
  merged.stats  = JSON.parse(JSON.stringify(HOME.stats));
  merged.why_us = JSON.parse(JSON.stringify(HOME.why_us));
  merged.about  = JSON.parse(JSON.stringify(HOME.about));
  merged.legal  = JSON.parse(JSON.stringify(HOME.legal));
  save()(db, { settings: merged }, editor);

  const s = get()(db, {}, editor).settings;
  assert.deepEqual(s.hero, HOME.hero, 'hero — per-lang {title,subtitle,cta}, как читает home.js/heroSection');
  assert.deepEqual(s.stats, HOME.stats);
  assert.deepEqual(s.why_us, HOME.why_us);
  assert.deepEqual(s.about, HOME.about);
  assert.deepEqual(s.legal, HOME.legal);
  assert.equal(s.contact.phone, GENERAL.contact.phone, 'контакты не пострадали');
  assert.equal(s.seo.base_url, SEO.base_url, 'SEO не пострадало');

  // websiteSettingsSave сбрасывает кэш сайта (invalidateContentCache) — модель
  // getSettings() видит сохранённое сразу же, без ожидания TTL в 30с.
  const live = getSettings(db);
  assert.deepEqual(live.hero, HOME.hero);
  assert.deepEqual(live.stats, HOME.stats);
  assert.deepEqual(live.why_us, HOME.why_us);

  // Правовые страницы читают именно эту форму — проверяем через сам рендер,
  // а не через предположение о структуре.
  const privacyHtml = renderLegal(db, 'ru', 'privacy');
  assert.ok(privacyHtml.includes('Мы не передаём ваши данные третьим лицам.'),
    'текст политики конфиденциальности попадает на страницу как есть');
  const termsHtml = renderLegal(db, 'ru', 'terms');
  assert.ok(termsHtml.includes('Пользуясь сайтом, вы соглашаетесь с условиями.'),
    'текст условий использования попадает на страницу как есть');
});

// ---------------------------------------------------------------------------
// HERO_ELEGANT_V1 — герой главной дорос до кикера, цены-«якоря», двух
// дополнительных кнопок и коллажа из двух фото. Все они лежат В ТОЙ ЖЕ ветке
// hero, но РЯДОМ с языковыми подветками, а не внутри них:
//   hero.uz/ru/en — как и было, {title, subtitle, cta};
//   hero.kicker   — {uz,ru,en}, «поле → язык», как seo.title;
//   hero.price    — {from: boolean, amount: number}, языка нет вовсе (слово
//                   «от» и валюту сайт берёт из своего словаря);
//   hero.cta2/3   — {label:{uz,ru,en}, href}, адрес один на все языки;
//   hero.img1/2   — путь в bucket 'website' (папка hero/), отдаётся /media/.
// Сервер в этот JSON не смотрит вовсе — он его только хранит; тест пинует, что
// форма переживает сохранение целиком и не задевает соседние ветки.
const HERO_EXTRA = {
  kicker: { uz: "To'liq tsikl klinikasi", ru: 'Клиника полного цикла', en: 'Full-cycle clinic' },
  price:  { from: true, amount: 19999000 },
  cta2:   { label: { uz: 'Barcha xizmatlar', ru: 'Все услуги', en: 'All services' }, href: '/ru/services' },
  cta3:   { label: { uz: 'Salomatlik dasturlari', ru: 'Программы здоровья', en: 'Health programs' }, href: '/ru/departments' },
  img1:   'hero/1758000000000-ab12cd-front.jpg',
  img2:   'hero/1758000000001-ef34gh-back.jpg',
};

test('website-settings: герой с кикером/ценой/кнопками/фото — вся ветка hero переживает сохранение, seo и контакты целы', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');

  save()(db, { settings: JSON.parse(JSON.stringify(GENERAL)) }, editor);
  const merged = get()(db, {}, editor).settings;
  merged.seo  = JSON.parse(JSON.stringify(SEO));
  // Вкладка «Главная страница» шлёт ОДИН объект hero: языковые подветки и
  // новые поля лежат в нём вперемешку — ровно так их и собирает renderHomeTab.
  merged.hero = { ...JSON.parse(JSON.stringify(HOME.hero)), ...JSON.parse(JSON.stringify(HERO_EXTRA)) };
  save()(db, { settings: merged }, editor);

  const s = get()(db, {}, editor).settings;
  assert.deepEqual(s.hero.ru, HOME.hero.ru, 'языковые подветки героя не пострадали');
  assert.deepEqual(s.hero.kicker, HERO_EXTRA.kicker);
  assert.deepEqual(s.hero.price, HERO_EXTRA.price, 'цена — число и галочка, без языка');
  assert.deepEqual(s.hero.cta2, HERO_EXTRA.cta2);
  assert.deepEqual(s.hero.cta3, HERO_EXTRA.cta3);
  assert.equal(s.hero.img1, HERO_EXTRA.img1);
  assert.equal(s.hero.img2, HERO_EXTRA.img2);
  assert.equal(typeof s.hero.price.amount, 'number', 'сумма остаётся числом, а не строкой');
  assert.equal(s.hero.price.from, true, 'булев флаг не превращается в строку');
  assert.equal(s.seo.base_url, SEO.base_url, 'SEO не пострадало');
  assert.equal(s.contact.phone, GENERAL.contact.phone, 'контакты не пострадали');

  // Сайт видит ту же форму сразу же (websiteSettingsSave сбрасывает кэш).
  assert.deepEqual(getSettings(db).hero, s.hero);
});

// ---------------------------------------------------------------------------
// W2 Task 7 — «Заявки с сайта» (public/js/admin/views/website-requests.js):
// инбокс + карточка заявки. Пинуем ТУ ЖЕ последовательность RPC и ТЕ ЖЕ формы
// аргументов, что шлёт вьюха: список с фильтрами (period/type/status/q),
// сохранение заметки+статуса, назначение ответственного, конвертацию в CRM.
//
// W2-R2 — вьюха выбирает «Ответственного» из списка сотрудников, а таблица
// users не зарегистрирована в schema-registry (RLS-обход через supabase.from
// закрыт нарочно, как и у website_* таблиц). websiteRequestsList поэтому
// теперь отдаёт `assignable: [{id, full_name}]` вместе со строками — списком
// живых сотрудников, id+full_name и ничего больше.

function seedStaff(db, { full_name = 'Иванова Ольга', role = 'registrar', active = 1 } = {}) {
  return db.prepare(`INSERT INTO users (username, password_hash, full_name, role, is_active)
                      VALUES (lower(hex(randomblob(6))), 'x', ?, ?, ?)`)
    .run(full_name, role, active).lastInsertRowid;
}

// Та же посадка, что в website.test.js: одна заявка «на приём» уже
// конвертирована в CRM-лид, вторая «перезвоните мне» ещё не тронута.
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

test('website-requests: list отдаёт assignable — активных сотрудников, id+full_name, без неактивных', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  seedRequests(db);
  const staffId = seedStaff(db, { full_name: 'Иванова Ольга' });
  const inactiveId = seedStaff(db, { full_name: 'Уволенный Сотрудник', active: 0 });

  const list = getRpc('website_requests_list');
  const out = list(db, {}, editor);
  assert.ok(Array.isArray(out.assignable), 'assignable — массив');
  const ivanova = out.assignable.find((u) => u.id === staffId);
  assert.ok(ivanova, 'активный сотрудник в списке');
  assert.deepEqual(Object.keys(ivanova).sort(), ['full_name', 'id'], 'только id+full_name, без лишних колонок');
  assert.equal(ivanova.full_name, 'Иванова Ольга');
  assert.ok(!out.assignable.some((u) => u.id === inactiveId), 'уволенный сотрудник не предлагается для назначения');
});

test('website-requests: вьюха — фильтр (тип+статус) → заметка+статус → назначение → конверсия в CRM', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const { cbId } = seedRequests(db);
  const staffId = seedStaff(db);

  const list   = getRpc('website_requests_list');
  const update = getRpc('website_request_update');
  const toCrm  = getRpc('website_request_to_crm');

  // Фильтр-бар: селект «Обратный звонок» + селект «Новая» — вьюха шлёт оба
  // фильтра разом, ключи ровно те, что читает websiteRequestsList.
  const filtered = list(db, { type: 'callback', status: 'new' }, editor);
  assert.equal(filtered.total, 1);
  assert.equal(filtered.rows[0].id, cbId);
  assert.ok(Array.isArray(filtered.assignable), 'assignable приходит с каждым list-ответом, не только с первым');

  // Карточка заявки: поле заметки + кнопка статуса «В работу» — одним update.
  update(db, { id: cbId, status: 'in_progress', note: 'Перезвонили, обещали перезвонить позже' }, editor);
  let row = list(db, {}, editor).rows.find((r) => r.id === cbId);
  assert.equal(row.status, 'in_progress');
  assert.match(row.staff_notes, /Перезвонили, обещали перезвонить позже/);

  // Селект «Ответственный» — отдельным update с assigned_to.
  update(db, { id: cbId, assigned_to: staffId }, editor);
  row = list(db, {}, editor).rows.find((r) => r.id === cbId);
  assert.equal(row.assigned_to, staffId);
  assert.equal(row.assigned_name, 'Иванова Ольга', 'JOIN на users уже отдаёт имя ответственного, вьюхе не надо искать его в assignable');

  // «Создать лид в CRM» — доступна для callback без crm_request_id; после
  // конверсии список отражает связь через crm_status.
  const out = toCrm(db, { id: cbId }, editor);
  assert.ok(out.crm_request_id > 0);
  row = list(db, {}, editor).rows.find((r) => r.id === cbId);
  assert.equal(row.crm_request_id, out.crm_request_id);
  assert.equal(row.crm_status, 'in_process', 'crm_status приходит JOIN-ом сразу после конверсии — кнопка «Создать лид» скрывается без перезагрузки страницы');
});

// ---------------------------------------------------------------------------
// W3 Task 4 — «Отчёт по сайту» (public/js/admin/views/website-report.js):
// вьюха читает РОВНО один RPC, website_report({from,to}), и раскладывает весь
// ответ по секциям. Пинуем форму целиком — каждый ключ верхнего уровня и
// каждый подключ kpis, которые вьюха деструктурирует, — так, чтобы новая или
// переименованная секция сломала этот тест, а не молча осталась неотрисованной.
//
// Данные посажены по каждому источнику отдельно (см. заголовок
// website-report.js): rollup-строки website_stats_daily для сессий и просмотров
// (kpis, by_day), top_pages/sources/devices; сами строки website_requests для
// kpis.requests/by_day.requests (website-admin-3: свёртку 'requests' отчёт больше
// не читает), appointment_requests/request_types/request_statuses/
// peak_hours/peak_weekdays (спам везде исключён явно); JOIN на crm_requests
// для crm_outcomes. Все счётчики в разрезах подобраны БЕЗ равных сумм, чтобы
// ORDER BY count DESC не зависел от порядка вставки (недетерминированного при
// равенстве) — тест пинует форму, а не гадает про сортировку SQLite при ничьей.
test('website-report: вьюха шлёт website_report({from,to}) — форма ответа закреплена целиком', () => {
  const db = freshDb();
  grant(db, 'marketing', 'viewer');   // отчёт — только чтение, viewer'у должно хватать (W3-R5)

  const DAY = '2026-01-05';
  const stat = (metric, key, value) => db.prepare(
    `INSERT INTO website_stats_daily (day, metric, key, value) VALUES (?, ?, ?, ?)`
  ).run(DAY, metric, key, value);
  stat('sessions', '', 40);
  stat('pageviews', '', 120);
  stat('requests', '', 3);
  stat('pageviews_by_path', '/', 60);
  stat('pageviews_by_path', '/doctors', 40);
  stat('pageviews_by_path', '/services', 20);
  // DOCTOR_VIEWS_V1 — путь КАРТОЧКИ врача: одна и та же строка обязана попасть
  // и в top_pages (как путь), и в top_doctors (как человек, с именем).
  stat('pageviews_by_path', '/uz/doctors/karimova-nigora', 30);
  stat('sessions_by_source', 'direct', 25);
  stat('sessions_by_source', 'google', 15);
  stat('sessions_by_device', 'mobile', 30);
  stat('sessions_by_device', 'desktop', 10);

  // website_requests — напрямую, тем же UTC-днём (см. заголовок website-report.js:
  // диапазон здесь читается ТОЙ ЖЕ мерой, что и rollup-строки выше). Час и день
  // недели берём из самой CREATED_AT в тесте — не угадываем календарь, чтобы
  // тест не зависел от того, на какой день недели попадает DAY.
  const CREATED_AT = `${DAY}T09:15:00Z`;
  const crmId = db.prepare(`INSERT INTO crm_requests (full_name, phone, source, note, status)
                             VALUES (?, ?, 'website', ?, 'scheduled')`)
    .run('Клиент Тестов', '+998 90 000 00 01', 'заявка сайта, дошедшая до лида').lastInsertRowid;

  // Две заявки «на приём» (status='done') — appointment_requests=2, request_types
  // appointment=2 > callback=1 (без равенства), request_statuses done=2 > new=1.
  // Только первая конвертирована в CRM-лид (crm_outcomes — ровно одна строка).
  db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, created_at, updated_at, crm_request_id)
              VALUES ('appointment', 'done', ?, ?, ?, ?, ?)`)
    .run('Клиент Тестов', '+998 90 000 00 01', CREATED_AT, CREATED_AT, crmId);
  db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, created_at, updated_at)
              VALUES ('appointment', 'done', ?, ?, ?, ?)`)
    .run('Второй Клиент', '+998 90 000 00 02', CREATED_AT, CREATED_AT);
  db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, created_at, updated_at)
              VALUES ('callback', 'new', ?, ?, ?, ?)`)
    .run('Третий Клиент', '+998 90 000 00 03', CREATED_AT, CREATED_AT);
  // Спам — исключён из ВСЕХ разрезов ниже (тип 'contact' здесь нигде больше не участвует).
  db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, created_at, updated_at)
              VALUES ('contact', 'spam', ?, ?, ?, ?)`)
    .run('Спамер', '+998 90 000 00 04', CREATED_AT, CREATED_AT);

  const docUserId = seedDoctorUser(db, { full_name: 'Каримова Нигора' });
  db.prepare(`INSERT INTO website_doctors (user_id, published, slug, content)
               VALUES (?, 1, 'karimova-nigora', '{"ru":{"name":"Каримова Нигора"}}')`).run(docUserId);

  const report = getRpc('website_report');
  const out = report(db, { from: DAY, to: DAY }, editor);

  assert.deepEqual(Object.keys(out).sort(), [
    'by_day', 'crm_outcomes', 'devices', 'kpis', 'peak_hours', 'peak_weekdays',
    'request_statuses', 'request_types', 'sources', 'top_doctors', 'top_pages',
  ].sort(), 'вьюха деструктурирует ровно эти секции — новая или переименованная сломает этот тест, а не только сайт');

  assert.deepEqual(Object.keys(out.kpis).sort(), [
    'appointment_requests', 'conversion_pct', 'pageviews', 'requests', 'sessions', 'visitors',
  ].sort());
  assert.equal(out.kpis.visitors, 40, 'visitors ≈ sessions — своего счётчика уникальных посетителей нет');
  assert.equal(out.kpis.sessions, 40);
  assert.equal(out.kpis.pageviews, 120);
  assert.equal(out.kpis.requests, 3, 'kpis.requests — COUNT(website_requests) без спама, как разрезы (website-admin-3)');
  assert.equal(out.kpis.appointment_requests, 2, 'обе заявки «на приём», спам не считается');
  assert.equal(out.kpis.conversion_pct, 7.5, '3/40 * 100 = 7.5%');

  assert.deepEqual(out.by_day, [{ day: DAY, sessions: 40, pageviews: 120, requests: 3 }]);

  assert.deepEqual(out.top_pages, [
    { path: '/', views: 60 }, { path: '/doctors', views: 40 },
    { path: '/uz/doctors/karimova-nigora', views: 30 }, { path: '/services', views: 20 },
  ]);
  assert.deepEqual(out.top_doctors, [{ slug: 'karimova-nigora', name: 'Каримова Нигора', views: 30 }],
    'DOCTOR_VIEWS_V1: путь карточки свёрнут на человека; «/doctors» (список) сюда не попадает');
  assert.deepEqual(out.sources, [{ source: 'direct', sessions: 25 }, { source: 'google', sessions: 15 }]);
  assert.deepEqual(out.devices, [{ device: 'mobile', sessions: 30 }, { device: 'desktop', sessions: 10 }]);

  assert.deepEqual(out.request_types, [
    { type: 'appointment', count: 2 }, { type: 'callback', count: 1 },
  ], 'спам (type contact) исключён из разреза по типам');
  assert.deepEqual(out.request_statuses, [
    { status: 'done', count: 2 }, { status: 'new', count: 1 },
  ], 'спам исключён из разреза по статусам');

  assert.deepEqual(out.crm_outcomes, [{ status: 'scheduled', count: 1 }],
    'судьба лида берётся по дате самой заявки сайта, source=website — только конвертированная заявка сюда попадает');

  const hour = String(new Date(CREATED_AT).getUTCHours()).padStart(2, '0');
  assert.equal(out.peak_hours.length, 24, 'все 24 часа присутствуют, даже нулевые — пустой час тоже факт');
  assert.deepEqual(out.peak_hours.find((r) => r.hour === hour), { hour, requests: 3 },
    'все 3 не-спам заявки в один час');
  assert.equal(out.peak_hours.filter((r) => r.requests > 0).length, 1);

  const weekday = String(new Date(CREATED_AT).getUTCDay());
  assert.equal(out.peak_weekdays.length, 7, 'все 7 дней недели присутствуют, даже нулевые');
  assert.deepEqual(out.peak_weekdays.find((r) => r.weekday === weekday), { weekday, requests: 3 });
  assert.equal(out.peak_weekdays.filter((r) => r.requests > 0).length, 1);
});

// ---------------------------------------------------------------------------
// BULK_VISIBILITY_V1 — «Показать/Скрыть все найденные» на вкладках
// «Врачи»/«Услуги»/«Отделения» (public/js/admin/views/website-settings.js:
// bulkSaveVisibility). Опирается ровно на Part 1 этого же слайса: один RPC
// на строку, website_content_save({kind, row:{fk, published, [content]}}),
// БЕЗ отдельного website_content_publish — раньше это стоило бы двух вызовов
// на КАЖДУЮ строку без оверлея (save + publish), при сотнях строк это разница
// в разы. Пины ниже закрепляют форму этих вызовов и главное: content
// пропускается для строк, у которых оверлей уже есть (см. Part 1 —
// undefined content = не трогать сохранённое).

test('BULK_VISIBILITY_V1: массовое включение без оверлея — save({fk, content: посеянный, published:1}) на строку, без отдельного publish()', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const pickLists = getRpc('website_pick_lists');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');

  const uid1 = seedDoctorUser(db, { full_name: 'Ахмедова Зулола', specialty: 'ЛОР' });
  const uid2 = seedDoctorUser(db, { full_name: 'Ниязов Тимур', specialty: 'Хирург' });

  const picks = pickLists(db, {}, editor).doctors.filter((p) => p.user_id === uid1 || p.user_id === uid2);
  assert.equal(picks.length, 2, 'оба кандидата видны в системном списке — оверлея ни у кого ещё нет');

  // Ровно та форма, которую шлёт bulkSaveVisibility() для строки БЕЗ оверлея:
  // fk + посеянный из pick-list content + published:1, ОДНИМ вызовом.
  for (const pick of picks) {
    const out = save(db, { kind: 'doctors', row: {
      user_id: pick.user_id,
      content: { ru: { name: pick.full_name, specialty: pick.specialty } },
      published: 1,
    } }, editor);
    assert.ok(out.id > 0);
  }

  const rows = list(db, { kind: 'doctors' }, editor).rows.filter((r) => r.user_id === uid1 || r.user_id === uid2);
  assert.equal(rows.length, 2, 'обе строки заведены одним вызовом каждая');
  for (const row of rows) {
    assert.equal(row.published, 1, 'save() с published:1 публикует сразу — второй RPC (publish) не понадобился');
    assert.ok(row.content.ru.name, 'имя посеяно из pick-list, публичная карточка не пустая');
  }
});

test('BULK_VISIBILITY_V1: массовое включение у СУЩЕСТВУЮЩЕГО оверлея — save({fk, published:1}) БЕЗ content не стирает уже сохранённую карточку', () => {
  const db = freshDb();
  grant(db, 'marketing', 'editor');
  const save = getRpc('website_content_save');
  const list = getRpc('website_content_list');

  const uid = seedDoctorUser(db, { full_name: 'Докторова Вторая', specialty: 'Демолог' });
  // Карточку уже кто-то заполнил и даже снял с публикации.
  const { id } = save(db, { kind: 'doctors', row: {
    user_id: uid,
    content: { ru: { name: 'Докторова Вторая', bio: 'Приём по записи, стаж 9 лет.' } },
  } }, editor);

  // Массовая кнопка «Показать все найденные» шлёт fk + published БЕЗ content
  // (bulkSaveVisibility: content добавляется, только когда entry.overlay нет).
  save(db, { kind: 'doctors', row: { user_id: uid, published: 1 } }, editor);

  const row = list(db, { kind: 'doctors' }, editor).rows.find((r) => r.id === id);
  assert.equal(row.published, 1);
  assert.equal(row.content.ru.bio, 'Приём по записи, стаж 9 лет.', 'bulk-включение не стёрло ранее сохранённый текст карточки');
});
