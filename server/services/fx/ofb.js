// FX_RATE_V1 — курс доллара Orient Finans Bank (ofb.uz).
//
// Сетевой вызов, согласованный с владельцем 2026-12-23: ОДИН GET публичной
// страницы курсов. Ничего о клинике не уходит — ни данных, ни куки, ни адреса
// клиники: только «дайте страницу». Владелец сверяет кассу с курсом покупки OFB
// (его таблица «Курс OFB»), поэтому берём именно покупку.

export const OFB_URL = 'https://ofb.uz/en/foreign-exchange-operations';
export const MAX_PAGE_BYTES = 3 * 1024 * 1024;   // страница весит ~650 КБ
const TIMEOUT_MS = 15000;
const MAX_AGE_DAYS = 10;
const MAX_JUMP = 0.15;

const toNum = (s) => {
  const t = String(s).replace(/&nbsp;|&#160;|&#8239;|&#x0*a0;|&#x0*202f;/gi, '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
};

/** html → { day:'YYYY-MM-DD', buy, sell } или { error } — причина по-русски. */
export function parseOfbPage(html) {
  const text = String(html || '');
  const d = text.match(/Exchange rate\s*(?:<[^>]*>\s*)*(\d{2})\.(\d{2})\.(\d{4})/);
  if (!d) return { error: 'на странице банка нет даты курса («Exchange rate ДД.ММ.ГГГГ»)' };
  const day = `${d[3]}-${d[2]}-${d[1]}`;
  const rows = text.match(/<tr[\s>][\s\S]*?<\/tr>/g) || [];
  const usd = rows.find((r) => /alt="USD flag"/.test(r));
  if (!usd) return { error: 'на странице банка нет строки USD' };
  const cell = (label) => {
    // сначала сама ячейка, и только внутри неё <p>: иначе поиск уйдёт в соседнюю
    const td = usd.match(new RegExp(`data-label="${label}"[^>]*>([\\s\\S]*?)</td>`));
    const m = td && td[1].match(/<p[^>]*>\s*([^<]*?)\s*<\/p>/);
    return m ? toNum(m[1]) : null;
  };
  const buy = cell('Buy');
  if (buy === null) return { error: 'в строке USD нет курса покупки' };
  return { day, buy, sell: cell('Sell') };
}

const dayMs = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10));

/** null — курс годится; иначе причина. previousBuy — последний известный курс ДО этого дня. */
export function checkRate({ day, buy, sell }, { today, previousBuy = null }) {
  if (!(buy >= 1000 && buy <= 100000)) return `курс покупки ${buy} вне 1 000–100 000`;
  if (sell != null && sell < buy) return `курс продажи ${sell} меньше покупки ${buy}`;
  if (day > today) return `дата курса ${day} в будущем`;
  if ((dayMs(today) - dayMs(day)) / 86400000 > MAX_AGE_DAYS) return `дата курса ${day} слишком старая`;
  if (previousBuy && Math.abs(buy - previousBuy) / previousBuy > MAX_JUMP) {
    return `курс ${buy} отличается от прежнего ${previousBuy} больше чем на 15 %`;
  }
  return null;
}

/** Страница целиком строкой. Ошибки — Error с короткой причиной по-русски. */
export async function fetchOfbPage({ fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, maxBytes = MAX_PAGE_BYTES } = {}) {
  let res;
  try {
    res = await fetchImpl(OFB_URL, {
      method: 'GET',
      headers: { 'User-Agent': 'EasyMed', Accept: 'text/html' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error('сайт банка не ответил' + (e && e.name === 'TimeoutError' ? ` за ${timeoutMs / 1000} с` : ''));
  }
  if (!res.ok) throw new Error('сайт банка ответил ' + res.status);
  if (!res.body) return '';
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new Error(`страница банка больше ${Math.round(maxBytes / 1024)} КБ`);
      chunks.push(Buffer.from(chunk));
    }
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error(`сайт банка не ответил за ${timeoutMs / 1000} с`);
    throw e;
  }
  return Buffer.concat(chunks).toString('utf8');
}
