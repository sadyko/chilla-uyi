import test from 'node:test';
import assert from 'node:assert/strict';
import { startSite } from './app.test.js';
import { seedSite } from './content.test.js';
import { invalidateContentCache } from './content.js';
import { esc } from './render/layout.js';
import { t } from './i18n.js';
import { _setSender } from './notify.js'; // WEBSITE_V1 (задача W3-5)
import { encryptToken, loadOrCreateKey } from '../services/telegram/crypto.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// WEBSITE_V1 (задача W3-5) — уведомление в Telegram шлётся вне транзакции,
// через setImmediate: небольшая пауза даёт этому колбэку отработать до того,
// как тест проверит, сколько раз позвал стаб-отправитель.
const tick = () => new Promise((r) => setTimeout(r, 30));

// Per-file temp key: never touch data/.telegram-key (fresh clone / CI would race to create it).
process.env.EASYMED_TELEGRAM_KEY_PATH =
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'em-tg-site-')), '.telegram-key');
const TG_TOKEN = encryptToken('5125777202:TESTONLYBBBB_fake_not_a_real_toBBB4', loadOrCreateKey());
function enableNotify(db, chatId = '-1001234567890') {
  db.prepare('UPDATE telegram_settings SET enabled = 1, bot_token_enc = ? WHERE id = 1').run(TG_TOKEN);
  const row = db.prepare('SELECT settings FROM website_settings WHERE id = 1').get();
  let s = {};
  try { s = JSON.parse(row?.settings || '{}'); } catch {}
  s.notify = { telegram_chat_id: chatId };
  db.prepare('UPDATE website_settings SET settings = ? WHERE id = 1').run(JSON.stringify(s));
}

const NOW = Date.now();
// Always 10 days ahead: requests.js drops dates outside [today, today + 6 months].
const FUTURE_DAY = new Date(NOW + 10 * 86400000).toISOString().slice(0, 10);
function goodBody(over = {}) {
  return { type: 'appointment', full_name: 'Test Bemor', phone: '+998 90 000 00 40',
           service: 'ekg', doctor: 'aliev-sherzod', preferred_date: FUTURE_DAY,
           preferred_time: 'morning', message: 'Salom', lang: 'uz',
           website: '', ts: NOW - 10_000, ...over };
}

test('заявка на приём: website_requests + crm_requests + строка услуг, всё связано', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/api/requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody()) });
    assert.equal(res.status, 200);
    const wr = db.prepare('SELECT * FROM website_requests').get();
    assert.equal(wr.type, 'appointment');
    assert.equal(wr.status, 'new');
    assert.ok(wr.crm_request_id, 'мост в CRM создан');
    const crm = db.prepare('SELECT * FROM crm_requests WHERE id = ?').get(wr.crm_request_id);
    assert.equal(crm.source, 'website');
    assert.equal(crm.status, 'in_process');
    assert.equal(crm.scheduled_date, FUTURE_DAY);
    const line = db.prepare('SELECT * FROM crm_request_services WHERE request_id = ?').get(crm.id);
    assert.equal(line.status, 'pending');
    assert.ok(line.service_id, 'услуга проставлена');
    assert.ok(line.doctor_id, 'врач проставлен');
    assert.equal(wr.ip_hash.length > 0 && wr.ip_hash.includes('.') === false, true, 'ip хэширован, не хранится сырым');
  } finally { server.close(); }
});

test('contact/callback: только website_requests, без CRM', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/api/requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ type: 'callback', service: '', doctor: '' })) });
    assert.equal(res.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM crm_requests').get().c, 0);
  } finally { server.close(); }
});

test('валидация: имя и телефон обязательны, телефон нормализуется', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    let res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ full_name: '  ' })) });
    assert.equal(res.status, 400);
    res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ phone: '12' })) });
    assert.equal(res.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM website_requests').get().c, 0);
  } finally { server.close(); }
});

test('мусорные слаги услуг/врача не валят заявку, а отбрасываются', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ service: 'DROP TABLE', doctor: 'nobody' })) });
    assert.equal(res.status, 200, 'пациент не должен страдать из-за битой ссылки');
    const wr = db.prepare('SELECT service_id, doctor_id FROM website_requests').get();
    assert.equal(wr.service_id, null);
    assert.equal(wr.doctor_id, null);
  } finally { server.close(); }
});

test('honeypot и слишком быстрая отправка тихо съедаются (200, но spam)', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ website: 'http://spam' })) });
    await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ ts: Date.now() - 500 })) });
    const rows = db.prepare('SELECT status FROM website_requests').all();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.status === 'spam'), 'бот получает 200, заявка помечена spam');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM crm_requests').get().c, 0, 'spam не попадает в CRM');
  } finally { server.close(); }
});

test('rate limit: шестая заявка за минуту с одного IP — 429', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    let last;
    for (let i = 0; i < 6; i++) {
      last = await fetch(base + '/api/requests', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(goodBody()) });
    }
    assert.equal(last.status, 429);
  } finally { server.close(); }
});

// W3-2 — связь заявки с сессией аналитики (кука wsid) + свёртка 'requests'.
test('заявка с курой wsid сохраняет session_id, невалидная кука даёт NULL', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const goodWsid = 'a'.repeat(24); // 24 hex-символа — формат wsid из analytics.js
    let res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `wsid=${goodWsid}` },
      body: JSON.stringify(goodBody({ type: 'callback', service: '', doctor: '' })) });
    assert.equal(res.status, 200);
    let wr = db.prepare('SELECT session_id FROM website_requests ORDER BY id DESC LIMIT 1').get();
    assert.equal(wr.session_id, goodWsid);

    res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'wsid=not-a-valid-hex-id' },
      body: JSON.stringify(goodBody({ type: 'callback', service: '', doctor: '' })) });
    assert.equal(res.status, 200);
    wr = db.prepare('SELECT session_id FROM website_requests ORDER BY id DESC LIMIT 1').get();
    assert.equal(wr.session_id, null, 'невалидная кука — NULL, а не мусор в базе');

    res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ type: 'callback', service: '', doctor: '' })) });
    assert.equal(res.status, 200);
    wr = db.prepare('SELECT session_id FROM website_requests ORDER BY id DESC LIMIT 1').get();
    assert.equal(wr.session_id, null, 'куки вообще нет — NULL');
  } finally { server.close(); }
});

test('свёртка requests: увеличивается на не-спам, не увеличивается на спам', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const day = new Date().toISOString().slice(0, 10);
    const stat = () => (db.prepare('SELECT value FROM website_stats_daily WHERE day=? AND metric=? AND key=?')
      .get(day, 'requests', '') || {}).value || 0;

    await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ website: 'http://spam' })) }); // honeypot -> spam
    assert.equal(stat(), 0, 'спам не должен попадать в свёртку заявок');

    await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ type: 'callback', service: '', doctor: '' })) });
    assert.equal(stat(), 1, 'обычная заявка увеличивает свёртку на 1');
  } finally { server.close(); }
});

test('страница записи: селекты только из опубликованного', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const html = await (await fetch(base + '/ru/appointment')).text();
    assert.match(html, /ЭКГ/);
    assert.ok(!html.includes('Секретная услуга'));
    assert.ok(!html.includes('Скрытый Врач'));
    assert.match(html, /name="website"/, 'honeypot на месте');
  } finally { server.close(); }
});

// Fix round 1 (security review): парсеры тела навешаны прямо на маршрут,
// ПОСЛЕ rateLimit(), а не на весь '/api' уровнем выше — оба случая ниже
// обязаны по-прежнему падать в терминальный обработчик ошибок app.js и
// уходить клиенту как JSON-конверт {error:{code,message}}, а не голым
// текстом/HTML и не 500.
test('битый JSON и слишком большое тело — 4xx JSON-конверт, не голая ошибка', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const bad = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{not valid json' });
    assert.ok(bad.status >= 400 && bad.status < 500, 'битый JSON — это 4xx, не 500');
    assert.match(bad.headers.get('content-type') || '', /application\/json/);
    const badJson = await bad.json();
    assert.ok(badJson.error && badJson.error.code && badJson.error.message);

    const oversized = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(goodBody({ message: 'x'.repeat(40_000) })) });
    assert.ok(oversized.status >= 400 && oversized.status < 500, 'тело больше 32kb — это 4xx, не 500');
    assert.match(oversized.headers.get('content-type') || '', /application\/json/);
    const oversizedJson = await oversized.json();
    assert.ok(oversizedJson.error && oversizedJson.error.code && oversizedJson.error.message);
  } finally { server.close(); }
});

// EASYMED_REVIEW public-site-1 — форма без JS (обычный POST, ответ ждёт HTML),
// не прошедшая проверку, получала голый английский JSON без шапки сайта, и выход
// оставался один — кнопка «Назад». Теперь это страница сайта на языке формы:
// причина словами из словаря (form.phone_invalid / form.required) и ссылка
// обратно на страницу формы. JSON-клиент (site.js) по-прежнему получает JSON.
function noJsPost(base, fields) {
  return fetch(base + '/api/requests', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html,application/xhtml+xml' },
    body: new URLSearchParams({ type: 'callback', website: '', ts: String(NOW - 10_000), ...fields }).toString(),
  });
}

test('форма без JS: ошибка заявки — страница сайта на языке формы со ссылкой назад, а не JSON', async () => {
  const { server, base, db } = await startSite(seedSite);
  invalidateContentCache();
  try {
    let res = await noJsPost(base, { name: 'Test Bemor', phone: '90 12 34', lang: 'uz', page: '/uz/contact' });
    assert.equal(res.status, 400);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    let html = await res.text();
    assert.match(html, /<html lang="uz">/);
    assert.ok(html.includes(esc(t('uz', 'form.phone_invalid'))), 'причина по-узбекски');
    assert.ok(!html.includes('Phone is invalid'), 'без английского текста сервера');
    assert.match(html, /<a class="btn btn-primary btn-lg" href="\/uz\/contact">/, 'ссылка обратно на форму');

    res = await noJsPost(base, { name: '   ', phone: '+998 90 000 00 41', lang: 'ru', page: '/ru/contact' });
    assert.equal(res.status, 400);
    html = await res.text();
    assert.match(html, /<html lang="ru">/);
    assert.ok(html.includes(esc(t('ru', 'form.required'))), 'имя из одних пробелов — «обязательно для заполнения»');
    assert.ok(html.includes(esc(t('ru', 'form.name'))), 'и названо, какое поле');

    // Поле page приходит от посетителя: чужой адрес не становится ссылкой.
    res = await noJsPost(base, { name: '', phone: '1', lang: 'en', page: '//evil.example/x' });
    assert.equal(res.status, 400);
    html = await res.text();
    assert.ok(!html.includes('evil.example'), 'внешний адрес не попадает на страницу');
    assert.match(html, /<a class="btn btn-primary btn-lg" href="\/en\/">/, 'ссылка назад — на главную своего языка');

    assert.equal(db.prepare('SELECT COUNT(*) c FROM website_requests').get().c, 0, 'ни одна заявка не сохранена');

    const json = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(goodBody({ phone: '12' })) });
    assert.equal(json.status, 400);
    assert.match(json.headers.get('content-type') || '', /application\/json/, 'JSON-клиент получает JSON, как и раньше');
  } finally { server.close(); }
});

// WEBSITE_V1 (задача W3-5) — уведомление в Telegram о новой заявке.
test('W3-5: не-спам заявка шлёт ровно одно уведомление в настроенный чат', async () => {
  const { server, base, db } = await startSite(seedSite);
  enableNotify(db);
  invalidateContentCache();
  const calls = [];
  _setSender(async (token, chatId, text) => { calls.push({ chatId, text }); });
  try {
    const res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(goodBody()) });
    assert.equal(res.status, 200);
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].chatId, '-1001234567890');
    assert.match(calls[0].text, /Test Bemor/);
    assert.match(calls[0].text, /Запись на приём/);
  } finally { _setSender(null); server.close(); }
});

test('W3-5: спам-заявка не шлёт уведомление', async () => {
  const { server, base, db } = await startSite(seedSite);
  enableNotify(db);
  invalidateContentCache();
  const calls = [];
  _setSender(async () => { calls.push(1); });
  try {
    const res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(goodBody({ website: 'http://spam' })) });
    assert.equal(res.status, 200);
    await tick();
    assert.equal(calls.length, 0, 'бот получает 200, но уведомления быть не должно — заявка ушла в spam');
  } finally { _setSender(null); server.close(); }
});

test('W3-5: chat_id не настроен — уведомления нет', async () => {
  const { server, base, db } = await startSite(seedSite);
  // Бот включён и с токеном, но администратор ещё не указал чат.
  db.prepare('UPDATE telegram_settings SET enabled = 1, bot_token_enc = ? WHERE id = 1').run(TG_TOKEN);
  invalidateContentCache();
  const calls = [];
  _setSender(async () => { calls.push(1); });
  try {
    const res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(goodBody()) });
    assert.equal(res.status, 200);
    await tick();
    assert.equal(calls.length, 0);
  } finally { _setSender(null); server.close(); }
});

test('W3-5: бот выключен — уведомления нет, даже если чат указан', async () => {
  const { server, base, db } = await startSite(seedSite);
  const row = db.prepare('SELECT settings FROM website_settings WHERE id = 1').get();
  const s = JSON.parse(row?.settings || '{}');
  s.notify = { telegram_chat_id: '-1001234567890' };
  db.prepare('UPDATE website_settings SET settings = ? WHERE id = 1').run(JSON.stringify(s));
  // telegram_settings.enabled остаётся 0 по умолчанию — бот не включён.
  invalidateContentCache();
  const calls = [];
  _setSender(async () => { calls.push(1); });
  try {
    const res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(goodBody()) });
    assert.equal(res.status, 200);
    await tick();
    assert.equal(calls.length, 0);
  } finally { _setSender(null); server.close(); }
});

test('W3-5: недоступный Telegram не портит заявку — 200/{id} и никаких необработанных отказов', async () => {
  const { server, base, db } = await startSite(seedSite);
  enableNotify(db);
  invalidateContentCache();
  _setSender(async () => { throw new Error('Telegram не ответил за 10 секунд.'); });
  let unhandled = null;
  const onUnhandled = (e) => { unhandled = e; };
  process.on('unhandledRejection', onUnhandled);
  try {
    const res = await fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(goodBody()) });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.data && json.data.id, 'заявка сохранена и вернула id, несмотря на падение Telegram');
    await tick();
    assert.equal(unhandled, null, 'падение отправителя не должно всплывать необработанным отказом');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    _setSender(null);
    server.close();
  }
});

// EASYMED_REVIEW public-site-6 — у двух отказов проверки свой код: по нему
// site.js выбирает текст формы на языке страницы (form.phone_invalid,
// form.required), а не общий «попробуйте позже». Статус прежний — 400.
test('отказ проверки: свой код у телефона и у имени, статус 400', async () => {
  const { server, base } = await startSite(seedSite);
  invalidateContentCache();
  try {
    const post = (over) => fetch(base + '/api/requests', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(goodBody(over)) });
    let res = await post({ phone: '90 12 34' });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'phone_invalid');
    res = await post({ full_name: '   ' });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'name_required');
    res = await post({ type: 'nonsense' });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'bad_request', 'прочие отказы — прежний код');
  } finally { server.close(); }
});
