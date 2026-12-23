// BABY_HOURLY_V1 — печатный почасовой лист наблюдения ребёнка.
//
// Собирает готовую страницу (строку HTML) в раскладке бумажного листа клиники:
// одна таблица на сутки листа, столбцы — часы 8 … 24, 1 … 7, строки — те же, что
// на экране (описание — shared/baby-hourly.js), внизу — кто записал час.
// Лист альбомный: двадцать четыре столбца в книжный не помещаются.
//
// Пустые клетки так и печатаются пустыми: лист нередко дописывают от руки.
//
// Здесь нет ни DOM, ни сети — модуль проверяется в Node. Язык задаёт вызывающий
// через tr.
import { ROWS, SHEET_START_HOUR, slotsOfSheetDay, slotKey, hourLabel, cellText } from './baby-hourly.js';
import { addDays, initialsOf } from './baby-sheet.js';
import { formatYmd } from './admission-forms.js';
import { esc } from './admission-form-print.js';

const same = (s) => s;

/**
 * @param sheetDay    сутки листа — дата столбца «8», 'YYYY-MM-DD'
 * @param cells       записи листа: [{ obs_date, hour, data, recorded_by_name }] (можно всей госпитализации)
 * @param context     { patient_name, birth_date, mother_name, ward, bed }
 * @param logoUrl     логотип клиники или null
 * @param clinicName  название клиники (печатается, когда логотипа нет)
 * @param tr          перевод подписей
 */
export function buildHourlyPrintHtml({ sheetDay, cells = [], context = {}, logoUrl = null, clinicName = '', tr = same }) {
  const slots = slotsOfSheetDay(sheetDay);
  const byKey = new Map(cells.map((c) => [slotKey(c.obs_date, c.hour), c]));
  const cellOf = (s) => byKey.get(slotKey(s.obs_date, s.hour)) || null;
  const nextDay = addDays(sheetDay, 1);
  const firstDayHours = 24 - SHEET_START_HOUR;   // 8 … 23 — шестнадцать часов первого дня

  const head = logoUrl
    ? `<img class="logo" src="${esc(logoUrl)}" alt="${esc(clinicName)}">`
    : `<div class="clinic">${esc(clinicName)}</div>`;

  const info = (label, value) => `<span class="info"><span class="lbl">${esc(tr(label))}:</span> ${
    value ? `<span class="val">${esc(value)}</span>` : '<span class="blank"></span>'}</span>`;
  const place = [context.ward, context.bed].filter(Boolean).join(' · ');

  const td = (v) => `<td>${esc(v)}</td>`;
  const bodyRows = ROWS.map((row) => `<tr data-row="${row.key}"><th class="k">${esc(tr(row.label))}</th>${
    slots.map((s) => { const c = cellOf(s); return td(c ? cellText(row, c.data) : ''); }).join('')}</tr>`).join('\n');
  const nurseRow = `<tr data-row="nurse"><th class="k">${esc(tr('Медсестра'))}</th>${
    slots.map((s) => { const c = cellOf(s); return `<td class="n">${esc(c ? initialsOf(c.recorded_by_name) : '')}</td>`; }).join('')}</tr>`;

  const title = tr('Почасовое наблюдение ребёнка');
  const period = formatYmd(sheetDay) + ' — ' + formatYmd(nextDay);
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(title)} · ${esc(formatYmd(sheetDay))}</title>
<style>
  @page { size: A4 landscape; margin: 12mm 12mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 10.5pt; color: #111; margin: 0; }
  .sheet { margin: 0 auto; }
  .logo { max-height: 20mm; max-width: 55mm; display: block; }
  .clinic { font-size: 15pt; font-weight: 700; color: #2b5797; }
  h1 { font-size: 13pt; text-align: center; text-transform: uppercase; color: #2b5797; margin: 3mm 0 3mm; letter-spacing: .02em; }
  .infos { display: flex; flex-wrap: wrap; gap: 1.5mm 8mm; margin-bottom: 3mm; }
  .lbl { font-weight: 700; }
  .val { border-bottom: 1px solid #555; padding: 0 2mm; }
  .blank { display: inline-block; min-width: 40mm; border-bottom: 1px solid #555; height: 1em; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #333; padding: 1.2mm .5mm; text-align: center; height: 8.5mm; font-size: 9.5pt; overflow: hidden; }
  th.k { width: 46mm; text-align: left; padding-left: 2mm; font-weight: 700; font-style: italic; }
  th.hh { font-weight: 700; }
  th.dd { font-weight: 400; font-size: 8.5pt; height: auto; }
  td.n { font-size: 7.5pt; }
  @media screen { body { background: #eef1f4; } .sheet { background: #fff; padding: 12mm; margin: 8mm auto; max-width: 297mm; box-shadow: 0 1px 6px rgba(0,0,0,.15); } }
</style></head><body>
<div class="sheet">
  ${head}
  <h1>${esc(title)}</h1>
  <div class="infos">
    ${info('Ф.И.О. ребёнка', context.patient_name)}
    ${info('Дата рождения', formatYmd(context.birth_date))}
    ${info('Ф.И.О. матери', context.mother_name)}
    ${info('Палата', place)}
    ${info('Дата', period)}
  </div>
  <table>
    <thead>
      <tr><th class="k" rowspan="2">${esc(tr('Время'))}</th><th class="dd" colspan="${firstDayHours}">${esc(formatYmd(sheetDay))}</th>
        <th class="dd" colspan="${24 - firstDayHours}">${esc(formatYmd(nextDay))}</th></tr>
      <tr data-row="hours">${slots.map((s) => `<th class="hh">${hourLabel(s.hour)}</th>`).join('')}</tr>
    </thead>
    <tbody>
${bodyRows}
${nurseRow}
    </tbody>
  </table>
</div>
<script>window.onload = function () { setTimeout(function () { window.print(); }, 250); };</script>
</body></html>`;
}
