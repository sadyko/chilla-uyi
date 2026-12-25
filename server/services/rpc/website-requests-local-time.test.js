// EASYMED_REVIEW website-admin-4, -5 — «Заявки с сайта» живут по часам клиники.
//
// -4. Фильтр периода инбокса шлёт календарные даты по местному времени
//     (website-requests.js periodRange → ymdLocal), а сервер сравнивал date(created_at)
//     по UTC. Заявка 24.12 в 02:30 по Ташкенту (2026-12-23T21:30Z) не находилась в
//     «Сегодня» и всплывала во «вчера»; окна «7/30 дней» съезжали на пять часов.
//     «Отчёт по сайту» (время в UTC, см. website-report.js) зовёт тот же список с
//     UTC-датами и флагом utc_days: его «Все заявки» считаются той же мерой, что KPI.
// -5. Метка заметки сотрудника писалась через toISOString() — по UTC: заметка в 18:54
//     по Ташкенту выходила «[… 13:54 …]».
//
// Смещение берём у самой SQLite (как domain/day.test.js), а не из process.env.TZ: на
// Windows TZ=Asia/Tashkent двигает Date в JS, но не 'localtime' в SQLite. На машине в
// UTC граница дня не существует — такие проверки пропускаются. Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../../db/connection.js';
import { migrate } from '../../db/migrate.js';
import { getRpc } from './index.js';

const ADMIN = { id: 1, role: 'admin', extra_roles: [], full_name: 'Тестов Админ' };
function freshDb() { const db = openDb(':memory:'); migrate(db); return db; }

// Местное минус UTC, в секундах (+18000 для Ташкента).
const offsetSeconds = (db) => db.prepare(
  "SELECT CAST(strftime('%s','now','localtime') AS INTEGER) - CAST(strftime('%s','now') AS INTEGER) AS s").get().s;

// Хранимая UTC-метка для местного времени `day hh:mm`, в формате базы.
const storedUtc = (db, day, hhmm) => db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', datetime(?, ?)) x")
  .get(`${day}T${hhmm}:00`, `${-offsetSeconds(db)} seconds`).x;

const DAY = '2026-12-24';

test('-4: заявка после местной полуночи — в своём местном дне, а не во вчерашнем по UTC', (t) => {
  const db = freshDb();
  const off = offsetSeconds(db);
  if (off === 0) { t.skip('машина в UTC: граница дня не возникает'); db.close(); return; }
  // К востоку от UTC — сразу после местной полуночи, к западу — перед ней.
  const at = storedUtc(db, DAY, off > 0 ? '02:30' : '23:30');
  const utcDay = at.slice(0, 10);
  assert.notEqual(utcDay, DAY, 'метка по UTC лежит в другом дне: ' + at);
  db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, created_at)
              VALUES ('callback', 'new', 'Ночной Посетитель', '+998900000501', ?)`).run(at);

  const list = getRpc('website_requests_list');
  assert.equal(list(db, { from: DAY, to: DAY }, ADMIN).total, 1, '«Сегодня» в местный день находит заявку');
  assert.equal(list(db, { from: utcDay, to: utcDay }, ADMIN).total, 0, 'и не показывает её в соседнем дне');
  assert.equal(list(db, { from: DAY }, ADMIN).total, 1, 'from без to — тоже местный день');
  assert.equal(list(db, { to: utcDay }, ADMIN).total, 0, 'to без from — тоже местный день');

  // «Отчёт по сайту» считает в UTC (KPI, «по дням») — его список тем же днём.
  assert.equal(list(db, { from: utcDay, to: utcDay, utc_days: true }, ADMIN).total, 1, 'отчёт: UTC-день заявки');
  assert.equal(list(db, { from: DAY, to: DAY, utc_days: true }, ADMIN).total, 0, 'отчёт: не в соседнем UTC-дне');
  db.close();
});

test('-4: «Все заявки» отчёта и его KPI считают один и тот же день', (t) => {
  const db = freshDb();
  const off = offsetSeconds(db);
  if (off === 0) { t.skip('машина в UTC: граница дня не возникает'); db.close(); return; }
  const at = storedUtc(db, DAY, off > 0 ? '02:30' : '23:30');
  db.prepare(`INSERT INTO website_requests (type, status, full_name, phone, created_at)
              VALUES ('callback', 'new', 'Ночной Посетитель', '+998900000502', ?)`).run(at);
  const list = getRpc('website_requests_list');
  const report = getRpc('website_report');
  for (const day of [DAY, at.slice(0, 10)]) {
    const kpi = report(db, { from: day, to: day }, ADMIN).kpis.requests;
    const rows = list(db, { from: day, to: day, utc_days: true }, ADMIN).total;
    assert.equal(rows, kpi, `день ${day}: «Все заявки» (${rows}) и KPI «Заявки» (${kpi})`);
  }
  db.close();
});

test('-5: метка заметки — по часам клиники, а не по UTC', (t) => {
  const db = freshDb();
  if (offsetSeconds(db) === 0) { t.skip('машина в UTC: местное и UTC время совпадают'); db.close(); return; }
  const id = db.prepare(`INSERT INTO website_requests (type, status, full_name, phone)
                         VALUES ('callback', 'new', 'Тестов Посетитель', '+998900000503')`).run().lastInsertRowid;
  const local = () => db.prepare("SELECT strftime('%Y-%m-%d %H:%M','now','localtime') s").get().s;
  const before = local();
  getRpc('website_request_update')(db, { id, note: 'перезвонить' }, ADMIN);
  const after = local();
  const notes = db.prepare('SELECT staff_notes FROM website_requests WHERE id = ?').get(id).staff_notes;
  const m = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) Тестов Админ\] перезвонить\n$/.exec(notes);
  assert.ok(m, 'формат строки заметки: ' + JSON.stringify(notes));
  assert.ok([before, after].includes(m[1]), `метка ${m[1]} — местное время клиники (${before})`);
  db.close();
});
