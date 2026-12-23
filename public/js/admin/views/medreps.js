// public/js/admin/views/medreps.js
// MEDREPS_V1 — «Реферирование» (бывш. «Медпредставители»; пункт меню сразу под «Фондами»).
//
// Представитель объезжает врачей; врачи направляют пациентов. Экран отвечает
// на два вопроса: за кем какие врачи закреплены и что эти врачи дали клинике
// за период. Цифры считает сервер (server/services/rpc/medreps.js) по тем же
// правилам, что «Рефералы» и KPI менеджеров, — здесь только показ и
// закрепление врача за представителем.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, PageHead } from '../ui.js';
import { canEdit } from '../permissions.js';
// MEDREPS_V1 — «Список источников» и «Категории источников» переехали сюда
// из «Настроек». Тот же редактор (и ?v= тот же, что у admin.js — иначе браузер
// загрузил бы вторую копию модуля).
import { renderLookupSection } from './settings-hub.js?v=mrep2';
// MEDREPS_ACTIVITY_V1 / TELEGRAM_PARTNER_BOT_V1 — две вкладки в своих файлах.
import { renderDoctorActivity, detailBtn, printBtn } from './medrep-activity.js?v=mrep10';
import { renderPartnerBot } from './partner-bot-settings.js?v=mrep4';
import { renderInternalReferrals } from './internal-referrals.js?v=iref6';   // INTERNAL_REFERRALS_V1

const TABS = [
  { id: 'reps',       label: 'Представители' },
  { id: 'doctors',    label: 'Врачи-источники',       lookup: 'referral_sources' },
  { id: 'internal',   label: 'Внутренние врачи',      render: (el) => renderInternalReferrals(el, { from: state.from, to: state.to, onNavigate: nav }) },   // INTERNAL_REFERRALS_V1
  { id: 'categories', label: 'Категории источников', lookup: 'referral_source_categories' },
  { id: 'activity',   label: 'Активность врачей',    render: (el) => renderDoctorActivity(el, nav) },
  { id: 'bot',        label: 'Telegram-бот',          render: (el) => renderPartnerBot(el) },
];

const state = { tab: 'reps', from: '', to: '', search: '', data: null, open: new Set() };
let statEl = null;
let nav = null;   // ctx.onNavigate — «Подробнее» → карточка пациента
let listEl = null;

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args || {});
  if (error) throw new Error(error.message || String(error));
  return data;
}

const money = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU') + ' сум';
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '');

function monthStart() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}
function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function renderMedreps(container, ctx) {
  nav = (ctx && ctx.onNavigate) || null;
  clear(container);
  Object.assign(state, { tab: 'reps', from: monthStart(), to: todayYmd(), search: '', data: null, open: new Set() });

  const body = h('div');
  const tabBar = h('div', { class: 'tabs', style: { marginBottom: '14px' } });
  const paintTabs = () => {
    clear(tabBar);
    for (const t of TABS) {
      tabBar.appendChild(h('button', { type: 'button', class: 'tab' + (state.tab === t.id ? ' on' : ''),
        onclick: () => { if (state.tab !== t.id) { state.tab = t.id; paintTabs(); showTab(); } } }, t.label));
    }
  };
  // Каждая вкладка строится заново при открытии: врач, заведённый во
  // «Врачах-источниках», должен сразу появиться у представителей.
  const showTab = async () => {
    clear(body);
    const t = TABS.find((x) => x.id === state.tab);
    if (t.lookup) await renderLookupSection(body, t.lookup);
    else if (t.render) await t.render(body);
    else await renderReps(body);
  };

  container.appendChild(h('div', { class: 'fade-in' },
    PageHead({ title: 'Реферирование', subtitle: 'Кто направляет пациентов в клинику: внешние врачи через представителей и врачи самой клиники' }),
    tabBar, body));
  paintTabs();
  await showTab();
}

async function renderReps(container) {
  statEl = h('div', { class: 'fstat' });
  listEl = h('div', { class: 'mrep-list' });

  const dateInp = (key) => {
    const inp = h('input', { type: 'date', value: state[key] });
    inp.addEventListener('change', async () => { state[key] = inp.value; await load(); paint(); });
    return inp;
  };

  const search = h('input', { type: 'search', placeholder: 'Представитель или врач' });
  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    // Поиск по уже загруженному — без запроса к серверу.
    timer = setTimeout(() => { state.search = search.value.trim().toLowerCase(); paint(); }, 200);
  });

  state.search = '';   // поле поиска строится пустым — фильтр должен совпадать с видимым
  container.appendChild(h('div', { class: 'fade-in' },
    statEl,
    h('div', { class: 'fbar' },
      h('div', { class: 'fbar__search' },
        h('span', { class: 'fbar__search-ico' }, Icon('Search', { size: 16, stroke: 1.5 })),
        search),
      h('div', { class: 'fbar__range' },
        h('label', null, 'Период'), dateInp('from'),
        h('span', { class: 'fbar__range-dash' }, '—'), dateInp('to'))),
    listEl));
  await load();
  paint();
}

async function load() {
  try {
    state.data = await rpc('medrep_board', { from: state.from || undefined, to: state.to || undefined });
  } catch (e) {
    state.data = null;
    toast('Не удалось загрузить: ' + e.message, 'fail');
  }
}

function statTile(label, value, kind) {
  return h('div', { class: 'fstat__tile' + (kind ? ' is-' + kind : '') },
    h('div', { class: 'fstat__n' }, String(value)),
    h('div', { class: 'fstat__l' }, label));
}

function paintStats(d) {
  clear(statEl);
  const active = d.reps.filter((r) => r.is_active);
  const assigned = d.doctors.filter((x) => x.medrep_user_id).length;
  const sum = (k) => d.reps.reduce((s, r) => s + (r[k] || 0), 0);
  statEl.appendChild(h('div', { class: 'fstat__row' },
    statTile('Представителей', active.length),
    statTile('Врачей закреплено', assigned),
    // Единственная плитка «к действию»: незакреплённый врач ничей, и его
    // пациентов никто не ведёт.
    statTile('Без представителя', d.unassigned.doctors, d.unassigned.doctors ? 'warn' : null),
    statTile('Пациентов за период', sum('patients')),
    statTile('Получено за период', money(sum('money')), 'ok')));
}

function matches(text) {
  return !state.search || String(text || '').toLowerCase().includes(state.search);
}
const doctorText = (x) => [x.name, x.code, x.specialty, x.workplace, x.district, x.phone].join(' ');

function paint() {
  if (!listEl) return;
  clear(listEl);
  const d = state.data;
  if (!d) { clear(statEl); return; }
  paintStats(d);

  if (!d.reps.length) {
    listEl.appendChild(h('div', { class: 'fund-blank' },
      h('div', { class: 'fund-blank__title' }, 'Медпредставителей пока нет'),
      h('div', { class: 'fund-blank__sub' },
        'Заведите сотрудника с ролью «Медпредставитель» в «Настройки → Сотрудники». После этого за ним можно закреплять врачей.')));
  }

  const byRep = new Map();
  for (const x of d.doctors) {
    const k = x.medrep_user_id || 0;
    if (!byRep.has(k)) byRep.set(k, []);
    byRep.get(k).push(x);
  }

  for (const r of d.reps) {
    const docs = byRep.get(r.id) || [];
    const repHit = matches([r.full_name, r.phone].join(' '));
    const shownDocs = repHit ? docs : docs.filter((x) => matches(doctorText(x)));
    if (!repHit && !shownDocs.length) continue;
    listEl.appendChild(repBlock(r.id, r.full_name, repMeta(r), r, shownDocs, !!state.search && !repHit));
  }

  const loose = (byRep.get(0) || []).filter((x) => matches(doctorText(x)));
  if (loose.length || (!state.search && d.unassigned.doctors)) {
    listEl.appendChild(repBlock(0, 'Без представителя', [h('span', { class: 'muted' }, 'врачи, ни за кем не закреплённые')],
      d.unassigned, loose, !!state.search));
  }
}

function repMeta(r) {
  return [
    r.phone ? h('span', null, Icon('Phone', { size: 12 }), ' ', r.phone) : null,
    r.tg_linked
      ? h('span', { class: 'mrep-tag is-ok', title: r.tg_last_seen ? 'Был в боте ' + fmtDate(r.tg_last_seen) : '' }, Icon('Bot', { size: 12 }), ' бот подключён')
      : h('span', { class: 'mrep-tag', title: 'Представитель ещё не вошёл в Telegram-бот партнёров' }, Icon('Bot', { size: 12 }), ' бот не подключён'),
    r.is_active ? null : h('span', { class: 'mrep-tag is-mute' }, 'деактивирован'),
  ];
}

// Один представитель (id 0 — «Без представителя»): строка с итогами и
// раскрывающийся список его врачей. При поиске по врачу блок раскрыт сразу —
// иначе найденный врач спрятан под свёрнутой строкой.
function repBlock(id, name, meta, n, docs, forceOpen) {
  const open = forceOpen || state.open.has(id);
  const block = h('div', { class: 'mrep' + (open ? ' is-open' : '') + (id ? '' : ' is-loose') });
  const head = h('button', { class: 'mrep__head', type: 'button', onclick: () => {
    if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
    paint();
  } },
    h('span', { class: 'mrep__chev' }, Icon(open ? 'ChevronDown' : 'ChevronRight', { size: 16 })),
    h('span', { class: 'mrep__who' },
      h('span', { class: 'mrep__name' }, name),
      h('span', { class: 'mrep__meta' }, ...meta)),
    h('span', { class: 'mrep__nums' },
      num('Врачей', n.active_doctors === n.doctors ? n.doctors : `${n.active_doctors} / ${n.doctors}`,
        n.active_doctors === n.doctors ? '' : 'активных / всего'),
      num('Направляли', n.working_doctors, 'врачей, от которых были пациенты'),
      num('Визитов', n.visits),
      num('Пациентов', n.patients),
      num('Получено', money(n.money))));
  block.appendChild(head);
  if (open) block.appendChild(doctorTable(docs, id));
  return block;
}

function num(label, value, title) {
  return h('span', { class: 'mrep__num', title: title || null },
    h('b', null, String(value)), h('small', null, label));
}

function doctorTable(docs, repId) {
  if (!docs.length) {
    return h('div', { class: 'mrep__empty' }, repId
      ? 'За представителем пока нет врачей. Закрепите врача из блока «Без представителя».'
      : 'Все врачи закреплены.');
  }
  const editable = canEdit('medreps');
  const reps = state.data.reps.filter((r) => r.is_active);
  const sorted = [...docs].sort((a, b) => (b.money - a.money) || (b.visits - a.visits) || String(a.name).localeCompare(String(b.name), 'ru'));
  return h('div', { class: 'mrep__body' },
    h('table', { class: 'tbl' },
      h('thead', null, h('tr', null,
        h('th', null, 'Врач'), h('th', null, 'Место работы'),
        h('th', { style: { textAlign: 'right' } }, 'Визитов'),
        h('th', { style: { textAlign: 'right' } }, 'Пациентов'),
        h('th', { style: { textAlign: 'right' } }, 'Получено'),
        h('th', null, 'Представитель'), h('th', null, ''))),
      h('tbody', null, ...sorted.map((x) => h('tr', { class: x.active ? null : 'is-inactive' },
        h('td', null,
          h('div', { class: 'cell-strong' }, x.name, x.active ? null : h('span', { class: 'mrep-tag is-mute' }, 'неактивен')),
          h('div', { class: 'muted', style: { fontSize: '12px' } }, [x.code ? '№ ' + x.code : '', x.specialty, x.phone].filter(Boolean).join(' · '))),
        h('td', null, [x.workplace, x.district].filter(Boolean).join(', ') || h('span', { class: 'muted' }, '—')),
        h('td', { style: { textAlign: 'right' } }, String(x.visits)),
        h('td', { style: { textAlign: 'right' } }, String(x.patients)),
        h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, money(x.money)),
        h('td', null, editable ? repPicker(x, reps) : repName(x.medrep_user_id)),
        h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, detailBtn(x, nav), ' ', printBtn(x, state.from, state.to)))))));
}

function repName(id) {
  const r = id && state.data.reps.find((x) => x.id === id);
  return r ? r.full_name : h('span', { class: 'muted' }, '—');
}

function repPicker(doc, reps) {
  const sel = h('select', { class: 'mrep__pick' },
    h('option', { value: '' }, '— без представителя —'),
    ...reps.map((r) => h('option', { value: String(r.id), selected: r.id === doc.medrep_user_id ? '' : null }, r.full_name)));
  sel.addEventListener('click', (e) => e.stopPropagation());
  sel.addEventListener('change', async () => {
    const uid = sel.value ? Number(sel.value) : null;
    sel.disabled = true;
    try {
      await rpc('medrep_assign_doctor', { referral_source_id: doc.id, user_id: uid });
      toast(uid ? 'Врач закреплён' : 'Закрепление снято', 'ok');
      // Блок, куда ушёл врач, раскрываем — чтобы было видно, где он теперь.
      state.open.add(uid || 0);
      await load(); paint();
    } catch (e) {
      toast(e.message, 'fail');
      if (sel.isConnected) { sel.disabled = false; sel.value = doc.medrep_user_id ? String(doc.medrep_user_id) : ''; }
    }
  });
  return sel;
}
