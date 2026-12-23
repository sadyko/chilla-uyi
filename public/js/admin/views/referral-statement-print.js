// public/js/admin/views/referral-statement-print.js
// INTERNAL_REFERRALS_PRINT_V1 — «Ведомость направлений»: лист врачу на руки,
// один и тот же для внутренних врачей и для внешних врачей-источников.
// Список пациентов с выручкой, ставкой врача и вознаграждением, итоги и
// подписи. Печать — отдельным окном, как требование-накладная (procurement.js).
import { toast } from '../ui.js';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU') + ' сум';
const fmtDate = (iso) => {
  if (!iso) return '';
  const s = String(iso);
  // 'YYYY-MM-DD' без времени — печатаем как есть, без сдвига часового пояса.
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.split('-').reverse().join('.');
  return new Date(s).toLocaleDateString('ru-RU');
};

/**
 * @param doc     { name, meta: [[label, value], …] } — шапка про врача
 * @param from,to период 'YYYY-MM-DD'
 * @param lines   [{ date, patient, mrn, service, amount, rate, reward }] — rate уже текстом
 * @param totals  { patients, revenue, reward }
 * @param counts  необязательные [[label, n], …] — строка сводки над таблицей
 * @param note    необязательная пометка под таблицей
 */
export function printReferralStatement({ doc, from, to, lines, totals, counts = [], note = '', win = null }) {
  const clinicName = (window.CLINIC && window.CLINIC.name) || '';
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const printed = `${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

  const rowsHtml = lines.map((l, i) => `<tr>
      <td class="r">${i + 1}</td>
      <td class="nw">${esc(fmtDate(l.date))}</td>
      <td>${esc(l.patient || '—')}${l.mrn ? `<div class="muted">${esc(l.mrn)}</div>` : ''}</td>
      <td>${esc(l.service || '')}</td>
      <td class="r">${esc(money(l.amount))}</td>
      <td class="r">${esc(l.rate)}</td>
      <td class="r">${esc(money(l.reward))}</td>
    </tr>`).join('');

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Ведомость направлений — ${esc(doc.name)}</title>
<style>
  body { font: 13px/1.5 'Segoe UI', Arial, sans-serif; color: #111; max-width: 920px; margin: 32px auto; padding: 0 16px; }
  h1 { font-size: 18px; margin: 0 0 2px; }
  .muted { color: #666; font-size: 11.5px; }
  .meta { margin-top: 12px; font-size: 12.5px; }
  .meta b { display: inline-block; min-width: 130px; }
  .sum { display: flex; gap: 24px; flex-wrap: wrap; margin-top: 12px; font-size: 12.5px; }
  .totals { display: flex; gap: 14px; margin-top: 14px; }
  .totals > div { flex: 1; border: 1px solid #999; padding: 8px 12px; }
  .totals .n { font-size: 16px; font-weight: 700; }
  .totals .l { font-size: 11px; color: #555; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; }
  th, td { border: 1px solid #999; padding: 6px 8px; font-size: 12px; text-align: left; vertical-align: top; }
  th { background: #f2f2f2; font-weight: 600; }
  .r { text-align: right; white-space: nowrap; }
  .nw { white-space: nowrap; }
  tfoot td { font-weight: 700; background: #fafafa; }
  .sig { display: flex; justify-content: space-between; gap: 40px; margin-top: 44px; }
  .sig > div { flex: 1; }
  .sig .line { border-bottom: 1px solid #333; height: 34px; margin-bottom: 4px; }
  .sig .cap { font-size: 11px; color: #555; }
  @media print { body { margin: 10mm auto; } }
</style></head><body>
  <h1>Ведомость направлений</h1>
  <div class="muted">${esc(clinicName)}${clinicName ? ' · ' : ''}напечатано ${esc(printed)}</div>
  <div class="meta">
    <div><b>Врач:</b> ${esc(doc.name)}</div>
    ${(doc.meta || []).filter(([, v]) => v).map(([k, v]) => `<div><b>${esc(k)}:</b> ${esc(v)}</div>`).join('')}
    <div><b>Период:</b> ${esc(fmtDate(from))} — ${esc(fmtDate(to))}</div>
  </div>
  ${counts.length ? `<div class="sum">${counts.map(([k, n]) => `<div>${esc(k)}: <b>${esc(n)}</b></div>`).join('')}</div>` : ''}
  <div class="totals">
    <div><div class="n">${esc(totals.patients)}</div><div class="l">Пациентов</div></div>
    <div><div class="n">${esc(money(totals.revenue))}</div><div class="l">Общая выручка</div></div>
    <div><div class="n">${esc(money(totals.reward))}</div><div class="l">Вознаграждение врачу</div></div>
  </div>
  ${lines.length ? `<table>
    <thead><tr><th class="r">№</th><th>Дата</th><th>Пациент</th><th>Услуга</th><th class="r">Выручка</th><th class="r">% врача</th><th class="r">Вознаграждение</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
    <tfoot><tr>
      <td colspan="4">Итого</td>
      <td class="r">${esc(money(totals.revenue))}</td><td></td>
      <td class="r">${esc(money(totals.reward))}</td>
    </tr></tfoot>
  </table>` : '<p>За период оплачиваемых направлений нет.</p>'}
  ${note ? `<div class="muted">${esc(note)}</div>` : ''}
  <div class="meta">К выплате: <b>${esc(money(totals.reward))}</b></div>
  <div class="sig">
    <div><div class="line"></div><div class="cap">Выдал (подпись)</div></div>
    <div><div class="line"></div><div class="cap">Получил: ${esc(doc.name)} (подпись)</div></div>
  </div>
  <script>window.addEventListener('load', function(){ setTimeout(function(){ window.print(); }, 150); });</scr` + `ipt>
</body></html>`;

  // `win` — окно, открытое заранее (openPrintWindow) прямо в обработчике
  // щелчка. Открытое ПОСЛЕ await запроса окно браузер считает непрошеным и
  // блокирует: «Печать» с загрузкой данных молча не делала ничего.
  const w = (win && !win.closed) ? win : window.open('', '_blank', 'width=980,height=900');
  if (!w) { toast('Браузер заблокировал окно печати — разрешите всплывающие окна.', 'fail'); return; }
  w.document.open();
  w.document.write(html);
  w.document.close();
}

// Окно печати, открытое синхронно в обработчике щелчка, пока данные грузятся.
export function openPrintWindow() {
  const w = window.open('', '_blank', 'width=980,height=900');
  if (!w) { toast('Браузер заблокировал окно печати — разрешите всплывающие окна.', 'fail'); return null; }
  w.document.write('<!doctype html><meta charset="utf-8"><title>Ведомость…</title>' +
    '<p style="font:14px Segoe UI,Arial,sans-serif;margin:40px;color:#555">Готовим ведомость…</p>');
  return w;
}

// Ставка строкой: «20%», «фикс 70 000», «10% + 5 000».
export function rateText(pct, fixed) {
  const p = Number(pct) || 0;
  const f = Number(fixed) || 0;
  const fx = Math.round(f).toLocaleString('ru-RU');
  if (p && f) return `${p}% + ${fx}`;
  if (f) return `фикс ${fx}`;
  return `${p}%`;
}
