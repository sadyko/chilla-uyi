// public/js/admin/views/medrep-activity.js
// MEDREPS_ACTIVITY_V1 — «Медпредставители → Активность врачей».
//
// Кто из врачей-источников направляет пациентов, кто затих, а кто не прислал
// ни одного. Последние N дней сравниваются с N днями перед ними; статус
// считает сервер (medrep_doctor_activity), здесь — фильтры и таблица.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';
import { openDoctorDetail } from './medrep-doctor-detail.js?v=mrep4';   // MEDREPS_DOCTOR_DETAIL_V1
import { printReferralStatement, rateText, openPrintWindow } from './referral-statement-print.js?v=rsp2';   // INTERNAL_REFERRALS_PRINT_V1

const STATUS = {
  active:  { label: 'Активный',          kind: 'ok',   order: 3 },
  falling: { label: 'Затихает',          kind: 'warn', order: 0 },
  passive: { label: 'Пассивный',         kind: 'crit', order: 1 },
  never:   { label: 'Ни разу не направлял', kind: '',  order: 2 },
};

const st = { window: 30, status: '', rep: '', search: '', data: null };
let tilesEl = null;
let tableEl = null;
let repSel = null;
let onNav = null;

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args || {});
  if (error) throw new Error(error.message || String(error));
  return data;
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '');

export async function renderDoctorActivity(container, onNavigate) {
  onNav = onNavigate || null;
  Object.assign(st, { status: '', rep: '', search: '', data: null });
  tilesEl = h('div', { class: 'fstat__row', style: { marginBottom: '12px' } });
  tableEl = h('div', { class: 'card', style: { overflowX: 'auto' } });

  const winSel = h('select', null, ...[7, 14, 30, 60, 90].map((n) =>
    h('option', { value: String(n), selected: n === st.window ? '' : null }, `Последние ${n} дн.`)));
  winSel.addEventListener('change', async () => { st.window = Number(winSel.value); await load(); paint(); });

  repSel = h('select');
  repSel.addEventListener('change', () => { st.rep = repSel.value; paint(); });

  const search = h('input', { type: 'search', placeholder: 'Врач, код, специальность' });
  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { st.search = search.value.trim().toLowerCase(); paint(); }, 200);
  });

  container.appendChild(h('div', { class: 'fade-in' },
    tilesEl,
    h('div', { class: 'fbar' },
      winSel, repSel,
      h('div', { class: 'fbar__search' },
        h('span', { class: 'fbar__search-ico' }, Icon('Search', { size: 16, stroke: 1.5 })),
        search)),
    tableEl));
  await load();
  paint();
}

async function load() {
  try { st.data = await rpc('medrep_doctor_activity', { window: st.window }); }
  catch (e) { st.data = null; toast('Не удалось загрузить: ' + e.message, 'fail'); }
}

// Плитки сводки — они же фильтр по статусу: щелчок оставляет в таблице
// только этих врачей, повторный — снимает фильтр.
function tile(key, label, value, kind) {
  const on = st.status === key;
  return h('button', { type: 'button', class: 'fstat__tile mact-tile' + (kind ? ' is-' + kind : '') + (on ? ' is-on' : ''),
    onclick: () => { st.status = on ? '' : key; paint(); } },
    h('div', { class: 'fstat__n' }, String(value)),
    h('div', { class: 'fstat__l' }, label));
}

function paintRepOptions(d) {
  const reps = new Map();
  for (const r of d.rows) if (r.medrep_user_id) reps.set(r.medrep_user_id, r.medrep_name);
  clear(repSel);
  repSel.appendChild(h('option', { value: '' }, 'Все представители'));
  repSel.appendChild(h('option', { value: 'none', selected: st.rep === 'none' ? '' : null }, 'Без представителя'));
  for (const [id, name] of [...reps].sort((a, b) => a[1].localeCompare(b[1], 'ru'))) {
    repSel.appendChild(h('option', { value: String(id), selected: st.rep === String(id) ? '' : null }, name));
  }
}

function trend(cur, prev) {
  if (!prev && !cur) return h('span', { class: 'muted' }, '—');
  if (!prev) return h('span', { class: 'mact-up' }, Icon('ArrowUp', { size: 12 }), ' новый');
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (pct === 0) return h('span', { class: 'muted' }, '0%');
  return h('span', { class: pct > 0 ? 'mact-up' : 'mact-down' },
    Icon(pct > 0 ? 'ArrowUp' : 'ArrowDown', { size: 12 }), ` ${Math.abs(pct)}%`);
}

function lastCell(r) {
  if (!r.last_at) return h('span', { class: 'muted' }, 'никогда');
  const ago = r.days_since === 0 ? 'сегодня' : r.days_since === 1 ? 'вчера' : `${r.days_since} дн. назад`;
  return h('div', null, h('div', null, fmtDate(r.last_at)), h('div', { class: 'muted', style: { fontSize: '12px' } }, ago));
}

function paint() {
  clear(tilesEl); clear(tableEl);
  const d = st.data;
  if (!d) return;
  paintRepOptions(d);
  const s = d.summary;
  tilesEl.append(
    tile('active', 'Активные', s.active, 'ok'),
    tile('falling', 'Затихают', s.falling, 'warn'),
    tile('passive', 'Пассивные', s.passive, 'warn'),
    tile('never', 'Ни разу не направляли', s.never, 'mute'));

  const rows = d.rows.filter((r) => {
    if (st.status && r.status !== st.status) return false;
    if (st.rep === 'none' && r.medrep_user_id) return false;
    if (st.rep && st.rep !== 'none' && String(r.medrep_user_id) !== st.rep) return false;
    if (st.search && ![r.name, r.code, r.specialty, r.workplace, r.phone].join(' ').toLowerCase().includes(st.search)) return false;
    return true;
  });
  // Сначала то, по чему нужно действовать: затихающие, потом пассивные —
  // внутри по давности последнего пациента.
  rows.sort((a, b) => (STATUS[a.status].order - STATUS[b.status].order)
    || ((b.days_since ?? -1) - (a.days_since ?? -1))
    || (b.cur - a.cur) || String(a.name).localeCompare(String(b.name), 'ru'));

  if (!rows.length) {
    tableEl.appendChild(h('div', { class: 'empty', style: { padding: '24px' } }, 'Под фильтры не попал ни один врач.'));
    return;
  }
  const right = { textAlign: 'right' };
  tableEl.appendChild(h('table', { class: 'tbl' },
    h('thead', null, h('tr', null,
      h('th', null, 'Врач'), h('th', null, 'Представитель'), h('th', null, 'Последний пациент'),
      h('th', { style: right, title: `${fmtDate(d.from)} — ${fmtDate(d.to)}` }, `За ${d.window} дн.`),
      h('th', { style: right, title: 'Столько же дней перед этим' }, 'Прошлый период'),
      h('th', { style: right }, 'Динамика'),
      h('th', { style: right }, 'Всего'),
      h('th', null, 'Telegram'), h('th', null, 'Статус'), h('th', null, ''))),
    h('tbody', null, ...rows.slice(0, 500).map((r) => h('tr', null,
      h('td', null,
        h('div', { class: 'cell-strong' }, r.name),
        h('div', { class: 'muted', style: { fontSize: '12px' } }, [r.code ? '№ ' + r.code : '', r.specialty, r.workplace].filter(Boolean).join(' · '))),
      h('td', null, r.medrep_name || h('span', { class: 'muted' }, '—')),
      h('td', null, lastCell(r)),
      h('td', { style: right }, h('b', null, String(r.cur))),
      h('td', { style: right }, String(r.prev)),
      h('td', { style: right }, trend(r.cur, r.prev)),
      h('td', { style: right }, String(r.total)),
      h('td', null, r.tg_linked
        ? h('span', { class: 'mrep-tag is-ok' }, Icon('Bot', { size: 12 }), ' подключён')
        : h('span', { class: 'muted' }, '—')),
      h('td', null, h('span', { class: 'tag' + (STATUS[r.status].kind ? ' tag-' + STATUS[r.status].kind : '') }, STATUS[r.status].label)),
      h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, detailBtn(r), ' ', printBtn(r, d.from, d.to)))))));
  if (rows.length > 500) {
    tableEl.appendChild(h('div', { class: 'muted', style: { padding: '10px 14px', fontSize: '12px' } },
      `Показаны первые 500 из ${rows.length}. Сузьте фильтр.`));
  }
}

// INTERNAL_REFERRALS_PRINT_V1 — «Печать»: ведомость врачу-источнику за период
// (пациенты, выручка, % врача, вознаграждение — как в отчёте «Рефералы»).
export function printBtn(r, from, to) {
  return h('button', { class: 'btn btn-outline btn-sm', type: 'button', style: { whiteSpace: 'nowrap' },
    title: 'Распечатать ведомость направлений для врача',
    onclick: (e) => { e.stopPropagation(); printDoctorStatement(r.id, from, to); } },
    Icon('Print', { size: 14 }), ' Печать');
}

async function printDoctorStatement(id, from, to) {
  // Окно — ДО запроса, пока щелчок ещё «свежий»: открытое после await браузер
  // блокирует как всплывающее, и печать не открывалась вовсе.
  const win = openPrintWindow();
  if (!win) return;
  let d;
  try { d = await rpc('medrep_doctor_statement', { id, from: from || undefined, to: to || undefined }); }
  catch (e) { win.close(); toast('Не удалось загрузить: ' + e.message, 'fail'); return; }
  // Ставка из отчёта: число — процент, «фикс N» — сумма за единицу.
  const rate = (v) => (typeof v === 'string' && v.startsWith('фикс') ? rateText(0, Number(v.slice(4))) : rateText(v, 0));
  const doc = d.doctor;
  printReferralStatement({
    doc: { name: doc.name, meta: [
      ['Код', doc.code ? '№ ' + doc.code : ''], ['Специальность', doc.specialty],
      ['Место работы', [doc.workplace, doc.district].filter(Boolean).join(', ')], ['Телефон', doc.phone]] },
    from: d.from, to: d.to,
    lines: d.lines.map((l) => ({ ...l, rate: rate(l.rate) })),
    totals: { patients: d.patients, revenue: d.revenue, reward: d.reward },
    note: 'Выручка — сумма оплаченных услуг после скидки по дате счёта, как в отчёте «Рефералы».',
    win,
  });
}

// MEDREPS_DOCTOR_DETAIL_V1 — «Подробнее»: окно с полной статистикой врача.
export function detailBtn(r, onNavigate = onNav) {
  return h('button', { class: 'btn btn-warning btn-sm', type: 'button', style: { whiteSpace: 'nowrap' },
    onclick: (e) => { e.stopPropagation(); openDoctorDetail(r.id, r.name, onNavigate); } }, 'Подробнее');
}
