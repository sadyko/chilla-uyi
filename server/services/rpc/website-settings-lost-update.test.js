// WEBSITE_SETTINGS_LOST_UPDATE_V1 — «потерянное обновление» настроек сайта.
//
// Это не гипотетический сценарий: 18.09 заполненный герой и блок преимуществ
// на главной пропали именно так. Настройки сохраняются целым объектом
// (read-modify-write), запись шла вслепую — и вкладка, прочитавшая настройки
// задолго до того, при нажатии «Сохранить» вернула пустые {} поверх заполненных
// значений. В базе это выглядело как обычное сохранение с новым updated_at:
// ни ошибки, ни следа, ни возможности понять, что именно пропало.

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { websiteSettingsGet, websiteSettingsSave } from './website.js';

const ADMIN = { id: 1, role: 'admin' };

function seed() {
  const db = openDb(':memory:');
  migrate(db);
  db.prepare("INSERT INTO users (id,username,password_hash,full_name,role) VALUES (1,'a','x','Админ','admin')").run();
  return db;
}
const save = (db, settings, prev) =>
  websiteSettingsSave(db, prev === undefined ? { settings } : { settings, prev_updated_at: prev }, ADMIN);

test('сохранение со свежим updated_at проходит', () => {
  const db = seed();
  const before = websiteSettingsGet(db, {}, ADMIN);
  save(db, { clinic_name: 'Novo Medics' }, before.updated_at);
  assert.equal(websiteSettingsGet(db, {}, ADMIN).settings.clinic_name, 'Novo Medics');
  db.close();
});

test('устаревшая вкладка НЕ затирает то, что записали после неё', () => {
  // Ровно тот случай, что случился с героем.
  const db = seed();
  const stale = websiteSettingsGet(db, {}, ADMIN).updated_at;   // вкладка прочитала настройки

  save(db, { clinic_name: 'Novo Medics', hero: { ru: { title: 'Забота, которую чувствуешь' } } });   // кто-то другой записал

  assert.throws(() => save(db, { hero: { ru: {} } }, stale), /изменил|обнови/i,
    'вкладка со старым updated_at обязана получить отказ');
  const now = websiteSettingsGet(db, {}, ADMIN).settings;
  assert.equal(now.hero.ru.title, 'Забота, которую чувствуешь', 'чужая работа осталась на месте');
  assert.equal(now.clinic_name, 'Novo Medics');
  db.close();
});

test('после отказа можно перечитать и сохранить заново', () => {
  // Отказ не должен становиться тупиком: перечитал — сохранил.
  const db = seed();
  const stale = websiteSettingsGet(db, {}, ADMIN).updated_at;
  save(db, { clinic_name: 'A' });
  assert.throws(() => save(db, { clinic_name: 'B' }, stale), /изменил|обнови/i);

  const fresh = websiteSettingsGet(db, {}, ADMIN).updated_at;
  save(db, { clinic_name: 'B' }, fresh);
  assert.equal(websiteSettingsGet(db, {}, ADMIN).settings.clinic_name, 'B');
  db.close();
});

test('без prev_updated_at поведение прежнее — старый клиент не ломается', () => {
  // Совместимость намеренная: обновление сервера не должно ломать вкладки,
  // открытые до него.
  const db = seed();
  save(db, { clinic_name: 'A' });
  save(db, { clinic_name: 'B' });   // без версии — проходит, как и раньше
  assert.equal(websiteSettingsGet(db, {}, ADMIN).settings.clinic_name, 'B');
  db.close();
});

test('пустая строка и null трактуются как «версия не передана»', () => {
  const db = seed();
  save(db, { clinic_name: 'A' });
  save(db, { clinic_name: 'B' }, '');
  save(db, { clinic_name: 'C' }, null);
  assert.equal(websiteSettingsGet(db, {}, ADMIN).settings.clinic_name, 'C');
  db.close();
});

test('отказ не меняет ни настройки, ни updated_at', () => {
  const db = seed();
  save(db, { clinic_name: 'A' });
  const state = websiteSettingsGet(db, {}, ADMIN);

  assert.throws(() => save(db, { clinic_name: 'Z' }, '2000-01-01T00:00:00Z'), /изменил|обнови/i);

  const after = websiteSettingsGet(db, {}, ADMIN);
  assert.equal(after.settings.clinic_name, 'A');
  assert.equal(after.updated_at, state.updated_at, 'отказ — это не запись');
  db.close();
});
