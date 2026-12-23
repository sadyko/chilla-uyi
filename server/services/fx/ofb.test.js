// FX_RATE_V1 — страница курсов Orient Finans Bank: дата, строка USD, покупка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOfbPage, checkRate, fetchOfbPage, OFB_URL } from './ofb.js';

const row = (cur, buy, sell) => `<tr> <td data-label="Currency"><img alt="${cur} flag" src="/images/flag-${cur.toLowerCase()}.png" /><p>$1 ${cur}</p></td>
  <td data-label="Buy" class="x"> <div class="flex"> <p class="text-base-100">${buy}</p> </div> </td>
  <td data-label="Sell" class="x"> <div class="flex"> <p class="text-base-100">${sell}</p> </div> </td> </tr>`;
const page = (date, rows) => `<html><body><h3 class="text-h5"> Exchange rate <span class="text-primary-100">${date}</span> </h3>
  <table><tbody>${rows}</tbody></table><footer>Updated: 23.12.2026 20:34</footer></body></html>`;

test('parseOfbPage: дата со страницы и курс USD', () => {
  const html = page('23.12.2026', row('EUR', 12400, 13500) + row('USD', 12000, 12110));
  assert.deepEqual(parseOfbPage(html), { day: '2026-12-23', buy: 12000, sell: 12110 });
});

test('parseOfbPage: пробелы в числах', () => {
  assert.deepEqual(parseOfbPage(page('05.01.2027', row('USD', '12 065,50', '12 170'))),
    { day: '2027-01-05', buy: 12065.5, sell: 12170 });
});

test('parseOfbPage: нет даты, нет USD, мусор — причина, а не число', () => {
  assert.match(parseOfbPage(page('', row('USD', 12000, 12110))).error, /дат/);
  assert.match(parseOfbPage(page('23.12.2026', row('EUR', 12400, 13500))).error, /USD/);
  assert.match(parseOfbPage(page('23.12.2026', row('USD', 'нет', 12110))).error, /покупк/);
  assert.match(parseOfbPage('').error, /дат/);
});

test('checkRate: границы, дата, скачок', () => {
  const ok = { day: '2026-12-23', buy: 12000, sell: 12110 };
  assert.equal(checkRate(ok, { today: '2026-12-23', previousBuy: 11980 }), null);
  assert.equal(checkRate({ ...ok, sell: null }, { today: '2026-12-23', previousBuy: null }), null);
  assert.match(checkRate({ ...ok, buy: 500 }, { today: '2026-12-23' }), /1 000/);
  assert.match(checkRate({ ...ok, sell: 11000 }, { today: '2026-12-23' }), /продаж/);
  assert.match(checkRate({ ...ok, day: '2026-12-24' }, { today: '2026-12-23' }), /будущ/);
  assert.match(checkRate({ ...ok, day: '2026-12-01' }, { today: '2026-12-23' }), /старая/);
  assert.match(checkRate(ok, { today: '2026-12-23', previousBuy: 10000 }), /15/);
});

test('fetchOfbPage: только GET страницы банка, без данных клиники', async () => {
  let seen;
  const html = await fetchOfbPage({ fetchImpl: async (url, opts) => { seen = { url, opts }; return new Response('<p>ok</p>'); } });
  assert.equal(html, '<p>ok</p>');
  assert.equal(seen.url, OFB_URL);
  assert.equal(seen.opts.method, 'GET');
  assert.equal(seen.opts.body, undefined);
  assert.deepEqual(Object.keys(seen.opts.headers).sort(), ['Accept', 'User-Agent']);
});

test('fetchOfbPage: ошибка сайта, тишина, слишком большая страница', async () => {
  await assert.rejects(fetchOfbPage({ fetchImpl: async () => new Response('x', { status: 500 }) }), /500/);
  await assert.rejects(fetchOfbPage({ fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } }), /не ответил/);
  await assert.rejects(fetchOfbPage({ maxBytes: 10, fetchImpl: async () => new Response('x'.repeat(50)) }), /больше/);
});

test('parseOfbPage: ячейка Покупка без <p> — ошибка, а не курс продажи', () => {
  const html = page('23.12.2026', `<tr><td><img alt="USD flag"></td>
    <td data-label="Buy"><div><span>12000</span></div></td>
    <td data-label="Sell"><p>12110</p></td></tr>`);
  assert.match(parseOfbPage(html).error, /покупк/);
});

test('parseOfbPage: ячейка Продажа без <p> — продажа null, курс годится', () => {
  const html = page('23.12.2026', `<tr><td><img alt="USD flag"></td>
    <td data-label="Buy"><p>12000</p></td>
    <td data-label="Sell"><div><span>12110</span></div></td></tr>`);
  assert.deepEqual(parseOfbPage(html), { day: '2026-12-23', buy: 12000, sell: null });
});

test('parseOfbPage: неразрывные пробелы в числах (&nbsp;, &#160;, &#8239;)', () => {
  assert.equal(parseOfbPage(page('23.12.2026', row('USD', '12&nbsp;000', '12&#160;110'))).buy, 12000);
  assert.equal(parseOfbPage(page('23.12.2026', row('USD', '12&nbsp;000', '12&#160;110'))).sell, 12110);
  assert.equal(parseOfbPage(page('23.12.2026', row('USD', '12&#8239;000', '12\u202f110'))).buy, 12000);
});

test('checkRate: ровно 10 дней — можно, 11 — старая', () => {
  const r = (day) => ({ day, buy: 12000, sell: null });
  assert.equal(checkRate(r('2026-12-13'), { today: '2026-12-23' }), null);
  assert.match(checkRate(r('2026-12-12'), { today: '2026-12-23' }), /старая/);
});

test('fetchOfbPage: пустое тело — пустая строка', async () => {
  assert.equal(await fetchOfbPage({ fetchImpl: async () => ({ ok: true, status: 200, body: null }) }), '');
});

test('fetchOfbPage: таймаут посреди чтения — та же русская причина', async () => {
  const body = new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('<p>')); },
    pull() { const e = new Error('t'); e.name = 'TimeoutError'; throw e; },
  });
  await assert.rejects(fetchOfbPage({ fetchImpl: async () => new Response(body) }), /сайт банка не ответил за 15 с/);
});
