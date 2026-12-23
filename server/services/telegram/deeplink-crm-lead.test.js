// TELEGRAM_LEAD_TO_CRM_V1 — заявка из бота попадает в CRM сама.
//
// Рекламная ссылка в бота существует ровно ради лида: человек нажал «оставить
// заявку» и отдал номер. До этой правки такая заявка ложилась ТОЛЬКО в «Заявки
// с сайта» и ждала, пока её кто-нибудь вручную переложит в CRM кнопкой. Заявка
// с сайта «Запись на приём» при этом заводила лид сама — то есть одно и то же
// намерение из двух каналов вело себя по-разному, и телеграм-лиды оседали в
// инбоксе незамеченными (на боевой базе такой лид провисел полдня).
//
// Теперь ОБА пути одинаковы: заявка и лид создаются вместе и связаны
// crm_request_id. Источник лида — 'telegram', чтобы на доске было видно, откуда
// человек пришёл, а в заметке — название рекламной ссылки: без него менеджер не
// знает, на какое объявление откликнулись.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { createLead } from './deeplinks.js';

function seed() {
  const db = openDb(':memory:'); migrate(db);
  db.prepare(`INSERT INTO telegram_deeplinks (key, title, request_type)
              VALUES ('Endokrin', 'Эндокринолог · акция', 'callback')`).run();
  return db;
}
const lead = (db, over = {}) => createLead(db, {
  key: 'Endokrin', fullName: 'Пациент Телеграм', phone: '998900000021', type: 'callback', ...over });

test('заявка из бота заводит лид CRM и связывается с ним', () => {
  const db = seed();
  const id = lead(db);
  const wr = db.prepare('SELECT * FROM website_requests WHERE id = ?').get(id);
  assert.equal(wr.page, 'telegram');
  assert.ok(wr.crm_request_id, 'заявка обязана быть связана с лидом, иначе её придётся перекладывать руками');

  const crm = db.prepare('SELECT * FROM crm_requests WHERE id = ?').get(wr.crm_request_id);
  assert.equal(crm.full_name, 'Пациент Телеграм');
  assert.equal(crm.phone, '998900000021');
  assert.equal(crm.source, 'telegram', 'на доске должно быть видно, что человек пришёл из бота');
  assert.equal(crm.status, 'in_process', 'тот же статус, что у лида с сайта: он в работе у оператора');
  db.close();
});

test('в заметке лида — название рекламной ссылки', () => {
  const db = seed();
  const wr = db.prepare('SELECT * FROM website_requests WHERE id = ?').get(lead(db));
  const crm = db.prepare('SELECT note FROM crm_requests WHERE id = ?').get(wr.crm_request_id);
  assert.match(crm.note, /Эндокринолог · акция/,
    'без названия объявления менеджер не знает, на что откликнулись');
  db.close();
});

test('ссылка без названия не оставляет лид без подписи', () => {
  const db = openDb(':memory:'); migrate(db);
  db.prepare("INSERT INTO telegram_deeplinks (key, title, request_type) VALUES ('raw','', 'callback')").run();
  const id = createLead(db, { key: 'raw', fullName: 'Без названия', phone: '998900000000', type: 'callback' });
  const wr = db.prepare('SELECT * FROM website_requests WHERE id = ?').get(id);
  const crm = db.prepare('SELECT note FROM crm_requests WHERE id = ?').get(wr.crm_request_id);
  assert.match(crm.note, /raw/, 'подписываем ключом, когда названия нет');
  db.close();
});

// Счётчик рекламной ссылки — то, по чему маркетолог считает отдачу. Он должен
// двигаться ровно один раз на заявку, а не дважды из-за добавленного лида.
test('счётчик заявок ссылки растёт на одну заявку, а не на две', () => {
  const db = seed();
  lead(db); lead(db);
  assert.equal(db.prepare("SELECT requests FROM telegram_deeplinks WHERE key='Endokrin'").get().requests, 2);
  db.close();
});
