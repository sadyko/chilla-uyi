// EASYMED_REVIEW public-site-7 — «сегодня» сайта — день клиники, а не UTC.
//
// Форма записи брала «сегодня» из toISOString() (UTC): между 00:00 и 04:59 по
// Ташкенту min у поля даты и проверка прошлой даты на сервере (requests.js)
// пропускали ВЧЕРА, и заявка уходила в CRM со scheduled_date в прошлом. Дата на
// карточке новости тоже была UTC-днём публикации.
//
// Часы останавливаем в одной точке для обеих сторон: Date в JS (mock.timers) и
// 'now' в SQL (обёртка над db подставляет ту же метку вместо 'now'). Смещение
// берём у самой SQLite, как domain/day.test.js; на машине в UTC граница дня не
// возникает — такие проверки пропускаются. Имена выдуманные.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db/connection.js';
import { migrate } from '../db/migrate.js';
import { invalidateContentCache } from './content.js';
import { renderAppointment } from './render/appointment.js';
import { renderNews, renderPost } from './render/news.js';
import { handleRequest } from './requests.js';

function freshDb() { const db = openDb(':memory:'); migrate(db); invalidateContentCache(); return db; }

// Местное минус UTC, в секундах (+18000 для Ташкента).
const offsetSeconds = (db) => db.prepare(
  "SELECT CAST(strftime('%s','now','localtime') AS INTEGER) - CAST(strftime('%s','now') AS INTEGER) AS s").get().s;

// UTC-метка для местного времени `day hh:mm`, в формате базы.
const storedUtc = (db, day, hhmm) => db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', datetime(?, ?)) x")
  .get(`${day}T${hhmm}:00`, `${-offsetSeconds(db)} seconds`).x;

// db, у которой SQL видит 'now' = at (та же точка, что у остановленного Date).
function dbAt(db, at) {
  const lit = `'${at}'`;
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') return (sql) => target.prepare(String(sql).replaceAll("'now'", lit));
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

const LOCAL_DAY = '2026-12-25';
const LOCAL_YESTERDAY = '2026-12-24';

// Сразу после местной полуночи (к востоку от UTC) или перед ней (к западу):
// UTC-день в этот момент — не местный.
function nightClock(t, db) {
  const off = offsetSeconds(db);
  if (off === 0) return null;
  const at = storedUtc(db, LOCAL_DAY, off > 0 ? '01:30' : '23:30');
  assert.notEqual(at.slice(0, 10), LOCAL_DAY, 'UTC-день метки — другой: ' + at);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(at) });
  return { at, clocked: dbAt(db, at) };
}

test('форма записи: min у даты — сегодняшний день клиники', (t) => {
  const db = freshDb();
  const clock = nightClock(t, db);
  if (!clock) { t.skip('машина в UTC: граница дня не возникает'); db.close(); return; }
  const html = renderAppointment(clock.clocked, 'ru', {});
  const m = /<input id="appt-date"[^>]*\bmin="([^"]*)"/.exec(html);
  assert.ok(m, 'поле даты с min на странице');
  assert.equal(m[1], LOCAL_DAY, `в ${clock.at} у клиники уже ${LOCAL_DAY}`);
  db.close();
});

test('заявка: вчерашний день клиники не попадает в CRM, сегодняшний и +6 месяцев — попадают', (t) => {
  const db = freshDb();
  const clock = nightClock(t, db);
  if (!clock) { t.skip('машина в UTC: граница дня не возникает'); db.close(); return; }
  const send = (preferred_date) => {
    const { id } = handleRequest(clock.clocked, {
      type: 'appointment', full_name: 'Test Bemor', phone: '+998 90 000 00 70',
      preferred_date, lang: 'ru', website: '', ts: Date.now() - 10_000,
    }, { ip: '127.0.0.1', ua: 'test' });
    const wr = db.prepare('SELECT preferred_date, crm_request_id FROM website_requests WHERE id = ?').get(id);
    const crm = db.prepare('SELECT scheduled_date FROM crm_requests WHERE id = ?').get(wr.crm_request_id);
    return [wr.preferred_date, crm.scheduled_date];
  };
  assert.deepEqual(send(LOCAL_YESTERDAY), [null, null], 'вчера по часам клиники — прошлое, дата отброшена');
  assert.deepEqual(send(LOCAL_DAY), [LOCAL_DAY, LOCAL_DAY], 'сегодня по часам клиники — принято');
  assert.deepEqual(send('2027-06-25'), ['2027-06-25', '2027-06-25'], 'ровно +6 месяцев от дня клиники — принято');
  assert.deepEqual(send('2027-06-26'), [null, null], 'дальше +6 месяцев — отброшено');
  db.close();
});

test('новости: дата на карточке и в статье — день публикации по часам клиники', (t) => {
  const db = freshDb();
  const off = offsetSeconds(db);
  if (off === 0) { t.skip('машина в UTC: граница дня не возникает'); db.close(); return; }
  const at = storedUtc(db, LOCAL_DAY, off > 0 ? '02:30' : '23:30');
  db.prepare(`INSERT INTO website_posts (published, slug, content, published_at)
              VALUES (1, 'nochnaya-novost', '{"ru":{"title":"Ночная новость"}}', ?)`).run(at);
  invalidateContentCache();
  const card = /<span class="news-card__date">([^<]*)<\/span>/.exec(renderNews(db, 'ru'));
  assert.equal(card && card[1], '25.12.2026', `${at} — 25.12.2026 в ленте`);
  const post = /<div class="news-post__date">([^<]*)<\/div>/.exec(renderPost(db, 'ru', 'nochnaya-novost'));
  assert.equal(post && post[1], '25.12.2026', 'и в статье');
  db.close();
});
