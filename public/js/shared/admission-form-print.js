// ADMISSION_FORMS_V1 — печатный бланк документа госпитализации.
//
// Собирает готовую страницу (строку HTML). Содержание и порядок — как на
// бумажном бланке клиники: шапка, заголовок, разделы, варианты ответа клетками
// с галочкой. Раскладка строится по тому же описанию (shared/admission-forms.js),
// что и окно заполнения, поэтому новый пункт бланка появляется в печати сам.
//
// PRINT_MODERN_V1 — вид бланка:
//   · шапка как у фирменного бланка: логотип (или знак с инициалами), рядом
//     название и контакты клиники, справа — номер и дата документа. Всё это
//     берётся из «Настройки → Компания», вместе с фирменным цветом;
//   · шрифт без засечек, разделы — цветной полосой, сведения — в две колонки;
//   · клетки вариантов нарисованы рамкой, а не взяты из шрифта. Галочка — тоже
//     рамка, а не фон: фон браузер при печати может не напечатать, и отмеченная
//     клетка вышла бы на бумаге пустой. Символ ☑/☐ остаётся в тексте (невидимо):
//     его видит поиск и копирование.
// Цветные плашки — украшение: без них (чёрно-белый принтер, печать без фона)
// бланк читается так же.
//
// Незаполненное поле печатается пустой линией: бланк нередко дописывают от
// руки уже у кровати.
//
// Здесь нет ни DOM, ни сети — модуль проверяется в Node, а страница ничего не
// грузит извне. Язык задаёт вызывающий через tr; карточка печатает по-узбекски,
// как бумажный бланк.
import { FORMS, displayValue, yesNoLabels, formatYmd } from './admission-forms.js';

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

const BOX_ON = '☑', BOX_OFF = '☐';
const BLANK = '<span class="blank"></span>';
const same = (s) => s;

// ---------------------------------------------------------------------------
// Цвет
// ---------------------------------------------------------------------------
const DEFAULT_ACCENT = '#355c7d';   // тот же, что по умолчанию в «Компании»

// Цвет приходит из настроек и попадает в <style>, поэтому принимаем только
// #rgb / #rrggbb; всё остальное — цвет по умолчанию.
function accentOf(c) {
  const s = String(c || '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s.slice(1).split('').map((ch) => ch + ch).join('');
  return DEFAULT_ACCENT;
}
// Доля share цвета hex, остальное — other. Оттенки считаем сами, а не через
// color-mix(): он есть не во всех браузерах, которые ещё стоят в клиниках.
function mix(hex, other, share) {
  const ch = (h, i) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  return '#' + [0, 1, 2].map((i) => Math.round(ch(hex, i) * share + ch(other, i) * (1 - share))
    .toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// Части бланка
// ---------------------------------------------------------------------------
const box = (on) => `<span class="box${on ? ' on' : ''}">${on ? BOX_ON : BOX_OFF}</span>`;
// Один вариант: клетка и подпись. tail — пояснение после подписи («Bor: …»).
const option = (label, on, tail = '') => `<span class="opt${on ? ' on' : ''}${tail ? ' long' : ''}">${box(on)} ${esc(label)}${tail}</span>`;
// Клетки вариантов: «☑ Ona suti ☐ Sutli aralashma ☐ Aralash ovqatlantirish».
function boxes(options, isOn) {
  return `<span class="opts">${options.map((o) => option(o.label, isOn(o.value))).join(' ')}</span>`;
}

// Значение поля в строке бланка.
function valueHtml(f, data, tr) {
  const d = data || {};
  if (f.type === 'choice') {
    return boxes(f.options.map((o) => ({ value: o.value, label: tr(o.label) })), (v) => d[f.key] === v);
  }
  if (f.type === 'multi') {
    const picked = Array.isArray(d[f.key]) ? d[f.key] : [];
    return boxes(f.options.map((o) => ({ value: o.value, label: tr(o.label) })), (v) => picked.includes(v));
  }
  if (f.type === 'yesno') {
    const l = yesNoLabels(f);
    const note = d[f.key] === 'yes' && d[f.key + '_note'] ? ': ' + esc(d[f.key + '_note']) : '';
    return `<span class="opts">${option(tr(l.no), d[f.key] === 'no')} ${option(tr(l.yes), d[f.key] === 'yes', note)}</span>`;
  }
  const v = displayValue(f, d, tr);
  return v === '' ? BLANK : `<span class="val">${esc(v)}</span>`;
}

const unitHtml = (f, tr) => (f.unit && f.type !== 'bp' ? ` <span class="unit">${esc(tr(f.unit))}</span>` : '');
const line = (labelHtml, valueHtmlStr) => `<div class="line"><span class="lbl">${labelHtml}:</span> <span class="v">${valueHtmlStr}</span></div>`;
const autoValue = (v) => (v == null || v === '' ? BLANK : `<span class="val">${esc(v)}</span>`);

function fieldLine(f, data, tr) {
  const no = f.no != null ? `<span class="no">${esc(f.no)}.</span> ` : '';
  return line(no + esc(tr(f.label)), valueHtml(f, data, tr) + unitHtml(f, tr));
}

function tableSection(s, data, tr) {
  const rows = s.fields.map((f) => `<tr><td>${esc(tr(f.label))}</td><td><span class="v">${valueHtml(f, data, tr)}${unitHtml(f, tr)}</span></td></tr>`).join('');
  return `<table class="tbl"><thead><tr><th>${esc(tr('Показатель'))}</th><th>${esc(tr('Результат'))}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

// Инициалы клиники для знака на месте логотипа: «Chilla Uyi» → «CU».
function initialsOf(name) {
  return String(name || '').split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean)
    .slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('');
}

/**
 * @param kind           вид документа (ключ FORMS)
 * @param docNo          номер документа
 * @param docDate        дата документа, 'YYYY-MM-DD'
 * @param data           сохранённые поля
 * @param auto           то, что бланк берёт из системы, уже строками: { patient_name, birth_date, … }
 * @param gender         'male' | 'female' | null — для клеток «Пол»
 * @param logoUrl        логотип клиники или null (тогда на его месте знак с инициалами)
 * @param clinicName     название клиники
 * @param clinicAddress  адрес клиники — строкой под названием (необязательно)
 * @param clinicPhone    телефон клиники — там же (необязательно)
 * @param accent         фирменный цвет клиники, '#rrggbb' (необязательно)
 * @param tr             перевод подписей
 */
export function buildFormPrintHtml({
  kind, docNo, docDate, data = {}, auto = {}, gender = null,
  logoUrl = null, clinicName = '', clinicAddress = '', clinicPhone = '', accent = null, tr = same,
}) {
  const form = FORMS[kind];
  if (!form) throw new Error('buildFormPrintHtml: unknown form kind ' + kind);

  const color = accentOf(accent);
  const colorInk = mix(color, '#000000', 0.82);    // текст и галочки: темнее, чтобы читалось и в ч/б
  const colorSoft = mix(color, '#ffffff', 0.07);   // плашки
  const colorLine = mix(color, '#ffffff', 0.28);   // рамки плашек

  // ---- шапка ----
  const name = String(clinicName || '').trim();
  const sign = initialsOf(name);
  const mark = logoUrl
    ? `<img class="logo" src="${esc(logoUrl)}" alt="${esc(name)}">`
    : (sign ? `<div class="mark">${esc(sign)}</div>` : '');
  const contacts = [clinicAddress, clinicPhone].map((x) => String(x || '').trim()).filter(Boolean);
  const brandText = name || contacts.length
    ? `<div class="brand-text">${name ? `<div class="clinic">${esc(name)}</div>` : ''}${
      contacts.length ? `<div class="contacts">${contacts.map(esc).join(' · ')}</div>` : ''}</div>`
    : '';

  const autoLines = form.intro.auto.map((a) => {
    if (a.from === 'sex') {
      return line(esc(tr(a.label)), boxes([{ value: 'male', label: tr('Мальчик') }, { value: 'female', label: tr('Девочка') }], (v) => gender === v));
    }
    return line(esc(tr(a.label)), autoValue(auto[a.from]));
  }).join('\n    ');
  const introFields = (form.intro.fields || []).map((f) => fieldLine(f, data, tr)).join('\n    ');

  const sections = form.sections.map((s) => `
  <h2>${esc(tr(s.title))}</h2>
  ${s.table ? tableSection(s, data, tr) : `<div class="rows">${s.fields.map((f) => fieldLine(f, data, tr)).join('\n    ')}</div>`}`).join('');

  const title = tr(form.title);
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(title)} № ${esc(docNo)}</title>
<style>
  @page { size: A4; margin: 14mm 16mm; }
  :root { --accent: ${color}; --accent-ink: ${colorInk}; --accent-soft: ${colorSoft}; --accent-line: ${colorLine};
    --ink: #1b2733; --muted: #55616e; --line: #dde3e9; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin: 0; font-family: "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;
    font-size: 10.5pt; line-height: 1.45; color: var(--ink); }
  .sheet { max-width: 178mm; margin: 0 auto; }

  .head { display: flex; align-items: center; justify-content: space-between; gap: 8mm;
    padding-bottom: 4.5mm; border-bottom: .7mm solid var(--accent); }
  .brand { display: flex; align-items: center; gap: 4mm; min-width: 0; }
  .logo { display: block; flex: none; max-height: 20mm; max-width: 48mm; object-fit: contain; }
  .mark { flex: none; width: 13mm; height: 13mm; border: .5mm solid var(--accent); border-radius: 3.2mm;
    background: var(--accent-soft); color: var(--accent-ink); font-size: 13pt; font-weight: 700; letter-spacing: .03em;
    display: flex; align-items: center; justify-content: center; }
  .clinic { font-size: 14.5pt; font-weight: 700; line-height: 1.2; color: var(--accent-ink); }
  .contacts { margin-top: 1mm; font-size: 8.5pt; color: var(--muted); }
  .meta { flex: none; padding: 2.2mm 4mm; border: .3mm solid var(--accent-line); border-radius: 2.8mm;
    background: var(--accent-soft); font-size: 9.5pt; }
  .meta .line { padding: .4mm 0; border: 0; justify-content: space-between; gap: 5mm; flex-wrap: nowrap; }
  .meta .v { flex: none; }
  .meta .val { font-weight: 700; }
  .meta .blank { flex: none; width: 18mm; min-width: 0; }

  h1 { margin: 7mm 0 0; font-size: 14pt; font-weight: 700; line-height: 1.25; text-align: center;
    text-transform: uppercase; letter-spacing: .05em; color: var(--accent-ink); }
  h1::after { content: ''; display: block; width: 18mm; margin: 2.6mm auto 1mm; border-top: .7mm solid var(--accent); }
  h2 { margin: 6mm 0 1.2mm; padding: 1.3mm 3mm; border-left: 1.1mm solid var(--accent); border-radius: 0 1.6mm 1.6mm 0;
    background: var(--accent-soft); font-size: 9pt; font-weight: 700; text-transform: uppercase; letter-spacing: .08em;
    color: var(--accent-ink); break-after: avoid; }

  .grid { display: grid; grid-template-columns: 1fr 1fr; column-gap: 9mm; margin-top: 3mm; }
  h2 + .grid { margin-top: 0; }
  .line { display: flex; align-items: flex-start; flex-wrap: wrap; gap: .4mm 2.5mm; padding: 1.9mm 0;
    border-bottom: .25mm solid var(--line); break-inside: avoid; }
  .lbl { color: var(--muted); }
  .no { color: var(--accent-ink); font-weight: 700; }
  /* Значение стоит рядом с подписью, пока помещается целиком; не помещается —
     уходит на свою строку, а не рвётся посередине («06.11.2026» / «14:38»). */
  .v { flex: 1 1 auto; min-width: 0; display: flex; align-items: flex-start; flex-wrap: wrap; gap: .4mm 1.6mm; }
  .val { font-weight: 600; overflow-wrap: anywhere; }
  .unit { color: var(--muted); }
  .blank { flex: 1 1 22mm; min-width: 22mm; height: 1.15em; border-bottom: .3mm solid #7c8794; }

  .opts { display: flex; flex-wrap: wrap; gap: .4mm 5.5mm; }
  .opt { display: inline-flex; align-items: flex-start; gap: 1.6mm; white-space: nowrap; }
  .opt.long { white-space: normal; overflow-wrap: anywhere; }
  .opt.on { font-weight: 600; }
  .box { position: relative; flex: none; width: 3.8mm; height: 3.8mm; margin-top: .8mm; overflow: hidden;
    border: .35mm solid var(--muted); border-radius: .9mm; font-size: 0; }
  .box.on { border-color: var(--accent-ink); background: var(--accent-soft); }
  .box.on::after { content: ''; position: absolute; left: 1.05mm; top: .2mm; width: 1.05mm; height: 2.05mm;
    border: solid var(--accent-ink); border-width: 0 .5mm .5mm 0; transform: rotate(45deg); }

  .tbl { width: 100%; margin: 2mm 0 0; border: .3mm solid var(--line); border-radius: 2.5mm;
    border-collapse: separate; border-spacing: 0; overflow: hidden; }
  .tbl th { padding: 1.7mm 4mm; text-align: left; font-size: 8.5pt; font-weight: 700; text-transform: uppercase;
    letter-spacing: .06em; color: var(--accent-ink); background: var(--accent-soft); border-bottom: .3mm solid var(--accent-line); }
  .tbl td { padding: 1.8mm 4mm; border-bottom: .25mm solid var(--line); vertical-align: top; }
  .tbl tr:last-child td { border-bottom: 0; }
  .tbl th:first-child, .tbl td:first-child { width: 56%; }
  .tbl td:first-child { color: var(--muted); }
  .tbl tr { break-inside: avoid; }
  .tbl .blank { flex: 0 0 22mm; }

  @media screen {
    body { background: #e9edf2; }
    .sheet { max-width: 210mm; min-height: 297mm; margin: 10mm auto; padding: 14mm 16mm; background: #fff;
      border-radius: 1.5mm; box-shadow: 0 2px 4px rgba(15, 30, 45, .06), 0 12px 32px rgba(15, 30, 45, .12); }
  }
</style></head><body>
<div class="sheet">
  <header class="head">
    <div class="brand">${mark}${brandText}</div>
    <div class="meta">
    ${line(esc(tr(form.numberLabel).replace(/\s*№\s*$/, '') + ' №'), autoValue(docNo))}
    ${line(esc(tr('Дата документа')), autoValue(formatYmd(docDate)))}
    </div>
  </header>
  <h1>${esc(title)}</h1>
  ${form.intro.title ? `<h2>${esc(tr(form.intro.title))}</h2>` : ''}
  <div class="grid">
    ${autoLines}
    ${introFields}
  </div>${sections}
</div>
<script>window.onload = function () { setTimeout(function () { window.print(); }, 250); };</script>
</body></html>`;
}
