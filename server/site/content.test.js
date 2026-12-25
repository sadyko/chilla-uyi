import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import * as content from './content.js';

export function seedSite(db) {
  db.prepare("INSERT INTO users (username, password_hash, full_name, role, specialty, phone) VALUES ('doc1','x','Алиев Шерзод','doctor','Кардиолог','+998 90 000 00 21')").run();
  db.prepare("INSERT INTO users (username, password_hash, full_name, role) VALUES ('doc2','x','Скрытый Врач','doctor')").run();
  db.prepare("INSERT INTO departments (name, kind) VALUES ('Кардиология','clinical')").run();
  db.prepare("INSERT INTO services (name, price, duration_minutes, department_id) VALUES ('ЭКГ', 50000, 15, 1)").run();
  db.prepare("INSERT INTO services (name, price) VALUES ('Секретная услуга', 1)").run();
  const d1 = db.prepare("SELECT id FROM users WHERE username='doc1'").get().id;
  db.prepare(`INSERT INTO website_doctors (user_id, published, slug, experience_years, content)
              VALUES (?, 1, 'aliev-sherzod', 12, '{"uz":{"name":"Aliyev Sherzod","specialty":"Kardiolog"},"ru":{"name":"Алиев Шерзод","specialty":"Кардиолог","bio":"Опытный кардиолог."}}')`).run(d1);
  db.prepare(`INSERT INTO website_services (service_id, published, featured, slug, content)
              VALUES (1, 1, 1, 'ekg', '{"ru":{"name":"ЭКГ","short_desc":"Электрокардиограмма"}}')`).run();
  db.prepare(`INSERT INTO website_departments (department_id, published, slug, content)
              VALUES (1, 1, 'kardiologiya', '{"ru":{"name":"Кардиология"}}')`).run();
  db.prepare(`INSERT INTO website_faq (published, sort_order, content) VALUES (1, 1, '{"ru":{"q":"Как записаться?","a":"Через сайт."}}')`).run();
  db.prepare(`INSERT INTO website_testimonials (published, author_name, rating, content) VALUES (1, 'Малика', 5, '{"ru":{"text":"Отличная клиника."}}')`).run();
  db.prepare(`UPDATE website_settings SET settings = '{"hero":{"uz":{"title":"Salomatlik"},"ru":{"title":"Здоровье"}},"contact":{"phone":"+998 71 200 00 00"}}'`).run();
  return { d1 };
}

function freshDb() { const db = openDb(':memory:'); migrate(db); content.invalidateContentCache(); return db; }

test('published-модели видят только опубликованное', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  const docs = content.publishedDoctors(db);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].slug, 'aliev-sherzod');
  assert.equal(content.publishedServices(db).length, 1, 'неопубликованная услуга невидима');
  db.close();
});

test('строки моделей не содержат ничего, кроме белого списка полей', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  const doc = content.publishedDoctors(db)[0];
  const allowed = ['id', 'slug', 'photo_path', 'experience_years', 'langs_spoken', 'sort_order', 'content'];
  for (const k of Object.keys(doc)) assert.ok(allowed.includes(k), `лишнее поле у врача: ${k}`);
  const svc = content.publishedServices(db)[0];
  assert.equal(svc.price, 50000);
  assert.equal(svc.duration_minutes, 15);
  assert.ok(!('code' in svc) && !('ref_low' in svc), 'внутренние поля услуги не выходят наружу');
  db.close();
});

test('serviceBySlug/doctorBySlug: только опубликованные, иначе undefined', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  assert.ok(content.serviceBySlug(db, 'ekg'));
  assert.equal(content.serviceBySlug(db, 'missing'), undefined);
  db.prepare('UPDATE website_services SET published = 0').run();
  content.invalidateContentCache();
  assert.equal(content.serviceBySlug(db, 'ekg'), undefined);
  db.close();
});

test('деактивированный врач (users.is_active=0) пропадает из публичных выборок', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  assert.equal(content.publishedDoctors(db).length, 1);
  assert.ok(content.doctorBySlug(db, 'aliev-sherzod'));
  db.prepare("UPDATE users SET is_active = 0 WHERE username = 'doc1'").run();
  content.invalidateContentCache();
  assert.equal(content.publishedDoctors(db).length, 0, 'деактивированный врач всё ещё виден в списке');
  assert.equal(content.doctorBySlug(db, 'aliev-sherzod'), undefined, 'деактивированный врач всё ещё виден по слагу');
  db.close();
});

test('деактивированная услуга (services.active=0) пропадает из публичных выборок', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  assert.equal(content.publishedServices(db).length, 1);
  assert.ok(content.serviceBySlug(db, 'ekg'));
  db.prepare("UPDATE services SET active = 0 WHERE id = 1").run();
  content.invalidateContentCache();
  assert.equal(content.publishedServices(db).length, 0, 'деактивированная услуга всё ещё видна в списке');
  assert.equal(content.serviceBySlug(db, 'ekg'), undefined, 'деактивированная услуга всё ещё видна по слагу');
  db.close();
});

// EASYMED_REVIEW website-admin-2 — закрытое в ЕРП отделение уходило с сайта только
// вместе с карточкой: publishedDepartments/departmentBySlug не смотрели на
// departments.active (врачи и услуги смотрят), и список, страница и ссылки со
// страниц услуг на него оставались.
test('деактивированное отделение (departments.active=0) пропадает из публичных выборок', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  assert.equal(content.publishedDepartments(db).length, 1);
  assert.ok(content.departmentBySlug(db, 'kardiologiya'));
  db.prepare('UPDATE departments SET active = 0 WHERE id = 1').run();
  content.invalidateContentCache();
  assert.equal(content.publishedDepartments(db).length, 0, 'закрытое отделение всё ещё в списке');
  assert.equal(content.departmentBySlug(db, 'kardiologiya'), undefined, 'закрытое отделение всё ещё открывается по слагу');
  db.close();
});

test('строка отделения — только поля оверлея, без колонок departments', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  const allowed = ['id', 'slug', 'image_path', 'sort_order', 'content', 'department_id'];
  const dep = content.publishedDepartments(db)[0];
  assert.deepEqual(Object.keys(dep).sort(), [...allowed].sort());
  assert.equal(dep.slug, 'kardiologiya');
  assert.deepEqual(Object.keys(content.departmentBySlug(db, 'kardiologiya')).sort(), [...allowed].sort());
  db.close();
});

test('getSettings: дефолты + фолбэк контактов из doc_settings', () => {
  const db = freshDb();
  db.prepare("UPDATE doc_settings SET clinic_name='Клиника', phone='+998 71 123 45 67', address='Ташкент' WHERE id=1").run();
  content.invalidateContentCache();
  const s = content.getSettings(db);
  assert.equal(s.default_lang, 'uz');
  assert.equal(s.contact.phone, '+998 71 123 45 67');
  assert.equal(s.clinic_name, 'Клиника');
  db.close();
});

test('кэш: повторное чтение не ходит в БД, invalidate сбрасывает', () => {
  const db = freshDb(); seedSite(db);
  content.invalidateContentCache();
  assert.equal(content.publishedDoctors(db).length, 1);
  db.prepare('UPDATE website_doctors SET published = 0').run();
  assert.equal(content.publishedDoctors(db).length, 1, 'TTL-кэш ещё держит старое');
  content.invalidateContentCache();
  assert.equal(content.publishedDoctors(db).length, 0);
  db.close();
});
