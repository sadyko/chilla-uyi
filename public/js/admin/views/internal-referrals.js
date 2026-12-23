// public/js/admin/views/internal-referrals.js
// INTERNAL_REFERRALS_V1 — «Реферирование → Внутренние врачи».
//
// Врачи клиники, направляющие пациентов на другие услуги (рекомендации из
// приёма). Цифры и вознаграждение считает сервер (medrep_internal_referrals),
// здесь — период, поиск, таблица врачей и окно «Подробнее» со списком
// направлений — как у внешних врачей в «Активности врачей».
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';
import { openModal } from '../modal-shell.js';
import { printReferralStatement, rateText } from './referral-statement-print.js?v=rsp2';   // INTERNAL_REFERRALS_PRINT_V1

const STATE_LABEL = {
  done:      { label: 'Выполнено', kind: 'ok' },
  pending:   { label: 'Ожидает',   kind: 'warn' },
  cancelled: { label: 'Отменено',  kind: '' },
};

const st = { from: '', to: '', search: '', data: null };
let statEl = null;
let tableEl = null;
let navigate = null;   // ctx.onNavigate — пациент в окне «Подробнее» открывает свою карточку

const money = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU') + ' сум';
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '');
const pct = (part, all) => (all ? Math.round((part / all) * 100) : 0);

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args || {});
  if (error) throw new Error(error.message || String(error));
  return data;
}

export async function renderInternalReferrals(container, range) {
  Object.assign(st, { from: range.from, to: range.to, search: '', data: null });
  navigate = range.onNavigate || null;
  statEl = h('div', { class: 'fstat' });
  tableEl = h('div', { class: 'card', style: { overflowX: 'auto' } });

  const dateInp = (key) => {
    const inp = h('input', { type: 'date', value: st[key] });
    inp.addEventListener('change', async () => { st[key] = inp.value; await load(); paint(); });
    return inp;
  };
  const search = h('input', { type: 'search', placeholder: 'Врач или специальность' });
  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { st.search = search.value.trim().toLowerCase(); paint(); }, 200);
  });

  container.appendChild(h('div', { class: 'fade-in' },
    statEl,
    h('div', { class: 'fbar' },
      h('div', { class: 'fbar__search' },
        h('span', { class: 'fbar__search-ico' }, Icon('Search', { size: 16, stroke: 1.5 })),
        search),
      h('div', { class: 'fbar__range' },
        h('label', null, 'Период'), dateInp('from'),
        h('span', { class: 'fbar__range-dash' }, '—'), dateInp('to'))),
    tableEl));
  await load();
  paint();
}

async function load() {
  try { st.data = await rpc('medrep_internal_referrals', { from: st.from || undefined, to: st.to || undefined }); }
  catch (e) { st.data = null; toast('Не удалось загрузить: ' + e.message, 'fail'); }
}

function statTile(label, value, kind, sub) {
  return h('div', { class: 'fstat__tile' + (kind ? ' is-' + kind : '') },
    h('div', { class: 'fstat__n' }, String(value)),
    h('div', { class: 'fstat__l' }, label),
    sub ? h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '2px' } }, sub) : null);
}

function paint() {
  if (!tableEl) return;
  clear(statEl); clear(tableEl);
  const d = st.data;
  if (!d) return;
  const s = d.summary;
  statEl.appendChild(h('div', { class: 'fstat__row' },
    statTile('Врачей направляли', s.doctors),
    statTile('Направлений', s.total),
    statTile('Выполнено', s.done, 'ok'),
    statTile('Ожидают', s.pending, s.pending ? 'warn' : null),
    statTile('Сумма выполненных', money(s.done_sum)),
    statTile('Вознаграждение', money(s.reward), 'ok')));

  const rows = d.rows.filter((r) => !st.search || [r.full_name, r.specialty].join(' ').toLowerCase().includes(st.search));
  if (!rows.length) {
    tableEl.appendChild(h('div', { class: 'empty', style: { padding: '24px' } },
      st.search ? 'Под поиск не попал ни один врач.' : 'Внутренних направлений нет'));
    return;
  }
  const right = { textAlign: 'right' };
  const nowrap = { textAlign: 'right', whiteSpace: 'nowrap' };
  tableEl.appendChild(h('table', { class: 'tbl' },
    h('thead', null, h('tr', null,
      h('th', null, 'Врач'),
      h('th', { style: right }, 'Направлений'),
      h('th', { style: right }, 'Выполнено'),
      h('th', { style: right }, 'Ожидают'),
      h('th', { style: right }, 'Отменено'),
      h('th', { style: right }, 'Пациентов'),
      h('th', { style: right, title: 'Стоимость выполненных услуг' }, 'Сумма'),
      h('th', { style: right, title: 'За выполненные направления' }, 'Вознаграждение'),
      h('th', null, ''))),
    h('tbody', null, ...rows.map((r) => h('tr', null,
      h('td', null,
        h('div', { class: 'cell-strong' }, r.full_name,
          r.is_active ? null : h('span', { class: 'mrep-tag is-mute' }, 'деактивирован')),
        r.specialty ? h('div', { class: 'muted', style: { fontSize: '12px' } }, r.specialty) : null),
      h('td', { style: right }, h('b', null, String(r.total))),
      h('td', { style: nowrap }, String(r.done),
        r.total ? h('span', { class: 'muted', style: { fontSize: '12px' } }, ` (${pct(r.done, r.total)}%)`) : null),
      h('td', { style: right }, String(r.pending)),
      h('td', { style: right }, String(r.cancelled)),
      h('td', { style: right }, String(r.patients)),
      h('td', { style: nowrap }, money(r.done_sum)),
      h('td', { style: nowrap }, h('b', null, money(r.reward))),
      h('td', { style: { ...right, whiteSpace: 'nowrap' } },
        h('button', { class: 'btn btn-warning btn-sm', type: 'button', style: { whiteSpace: 'nowrap' },
          onclick: () => openDetail(r) }, 'Подробнее'),
        ' ',
        h('button', { class: 'btn btn-outline btn-sm', type: 'button', title: 'Распечатать ведомость направлений для врача',
          style: { whiteSpace: 'nowrap' }, onclick: () => printStatement(r) },
          Icon('Print', { size: 14 }), ' Печать')))))));
}

// Ведомость врачу на руки: выполненные направления — пациент, выручка,
// ставка и вознаграждение. Ожидающие и отменённые не оплачиваются, они только
// в строке сводки.
function printStatement(r) {
  const done = r.items.filter((it) => it.state === 'done');
  printReferralStatement({
    doc: { name: r.full_name, meta: [['Специальность', r.specialty]] },
    from: st.data.from, to: st.data.to,
    lines: done.map((it) => ({ date: it.created_at, patient: it.patient, mrn: it.mrn, service: it.service,
      amount: it.price, rate: rateText(it.rate_pct, it.rate_fixed), reward: it.reward })),
    totals: { patients: new Set(done.map((it) => it.patient_id)).size, revenue: r.done_sum, reward: r.reward },
    counts: [['Направлений', r.total], ['Выполнено', r.done], ['Ожидают', r.pending], ['Отменено', r.cancelled]],
    note: r.total > r.items.length ? `В таблице выполненные из последних ${r.items.length} направлений; итоги — по всем ${r.total}.` : '',
  });
}

// «Подробнее» — итоги врача за период и список его направлений. Данные уже
// пришли вместе с таблицей, отдельного запроса не нужно.
function openDetail(r) {
  const m = openModal({ title: r.full_name, icon: 'User', width: '920px' });
  m.body.appendChild(h('div', { class: 'mdd' },
    h('div', { class: 'mdd__info' },
      r.specialty ? h('div', null, h('span', { class: 'muted' }, 'Специальность: '), r.specialty) : null,
      h('div', null, h('span', { class: 'muted' }, 'Период: '), `${fmtDate(st.data.from)} — ${fmtDate(st.data.to)}`),
      r.is_active ? null : h('span', { class: 'tag tag-warn' }, 'деактивирован')),
    h('div', { class: 'fstat__row', style: { margin: '14px 0' } },
      statTile('Направлений', r.total),
      statTile('Выполнено', r.done, null, r.total ? `${pct(r.done, r.total)}% направлений` : null),
      statTile('Ожидают', r.pending),
      statTile('Пациентов', r.patients),
      statTile('Сумма выполненных', money(r.done_sum)),
      statTile('Вознаграждение', money(r.reward))),
    h('div', { class: 'mdd__box' },
      h('h4', null, 'Направления',
        r.total > r.items.length ? h('span', { class: 'muted' }, ` — последние ${r.items.length} из ${r.total}`) : null),
      itemsTable(r))));
}

function itemsTable(r) {
  if (!r.items.length) return h('div', { class: 'muted' }, 'За период врач никого не направлял.');
  const right = { textAlign: 'right', whiteSpace: 'nowrap' };
  return h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null,
      h('th', null, 'Дата'), h('th', null, 'Пациент'), h('th', null, 'Услуга'),
      h('th', { style: right }, 'Цена'), h('th', null, 'Статус'), h('th', { style: right }, 'Вознаграждение'))),
    h('tbody', null, ...r.items.map((it) => h('tr', null,
      h('td', { style: { whiteSpace: 'nowrap' } }, fmtDate(it.created_at)),
      h('td', null,
        it.patient_id && navigate
          ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); openPatient(it); } }, it.patient || '—')
          : (it.patient || '—'),
        it.mrn ? h('div', { class: 'muted', style: { fontSize: '12px' } }, it.mrn) : null),
      h('td', { style: { whiteSpace: 'normal' } }, it.service),
      h('td', { style: right }, money(it.price)),
      h('td', null, h('span', { class: 'tag' + (STATE_LABEL[it.state].kind ? ' tag-' + STATE_LABEL[it.state].kind : '') },
        STATE_LABEL[it.state].label)),
      h('td', { style: right }, it.state === 'done' ? money(it.reward) : h('span', { class: 'muted' }, '—')))))));
}

function openPatient(it) {
  document.querySelectorAll('.modal').forEach((el) => el.remove());
  navigate('patient-card', { id: it.patient_id, full_name: it.patient });
}
