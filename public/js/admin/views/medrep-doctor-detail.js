// public/js/admin/views/medrep-doctor-detail.js
// MEDREPS_DOCTOR_DETAIL_V1 — окно «Подробнее» по одному врачу-источнику:
// итоги, помесячная динамика за 12 месяцев, частые услуги и список
// направленных визитов. Данные — medrep_doctor_detail (те же правила
// подсчёта, что у доски и «Активности врачей»).
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';
import { openModal } from '../modal-shell.js';

const money = (n) => Math.round(Number(n) || 0).toLocaleString('ru-RU') + ' сум';
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '—');
const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

let navigate = null;

// onNavigate — из ctx страницы: ссылка на пациента открывает его карточку.
export async function openDoctorDetail(id, name, onNavigate) {
  navigate = onNavigate || null;
  const m = openModal({ title: name || 'Врач-источник', icon: 'User', width: '920px' });
  m.body.appendChild(h('div', { class: 'empty' }, 'Загрузка…'));
  let d;
  try {
    const res = await supabase.rpc('medrep_doctor_detail', { id });
    if (res.error) throw new Error(res.error.message || String(res.error));
    d = res.data;
  } catch (e) {
    m.close();
    toast('Не удалось загрузить: ' + e.message, 'fail');
    return;
  }
  m.clearBody();
  m.body.appendChild(render(d));
}

function stat(label, value, sub) {
  return h('div', { class: 'fstat__tile' },
    h('div', { class: 'fstat__n' }, String(value)),
    h('div', { class: 'fstat__l' }, label),
    sub ? h('div', { class: 'muted', style: { fontSize: '11px', marginTop: '2px' } }, sub) : null);
}

function render(d) {
  const doc = d.doctor;
  const tt = d.totals;
  const daysSince = tt.last_at ? Math.max(0, Math.round((Date.now() - new Date(tt.last_at).getTime()) / 86400000)) : null;

  const info = h('div', { class: 'mdd__info' },
    ...[
      ['Код', doc.code ? '№ ' + doc.code : ''],
      ['Специальность', doc.specialty],
      ['Место работы', [doc.workplace, doc.district].filter(Boolean).join(', ')],
      ['Телефон', doc.phone],
      ['Категория', doc.category],
      ['Представитель', doc.medrep_name || 'без представителя'],
      ['Telegram', d.telegram
        ? (d.telegram.blocked_at ? 'заблокировал бота' : 'подключён ' + fmtDate(d.telegram.linked_at))
        : 'не подключён'],
    ].filter(([, v]) => v).map(([k, v]) => h('div', null, h('span', { class: 'muted' }, k + ': '), v)),
    doc.active ? null : h('span', { class: 'tag tag-warn' }, 'неактивен'));

  const tiles = h('div', { class: 'fstat__row', style: { margin: '14px 0' } },
    stat('Пациентов', tt.patients, tt.returning ? `${tt.returning} пришли повторно` : null),
    stat('Визитов', tt.visits),
    stat('Получено', money(tt.paid)),
    stat('Первый пациент', fmtDate(tt.first_at)),
    stat('Последний пациент', fmtDate(tt.last_at), daysSince == null ? null : daysSince === 0 ? 'сегодня' : `${daysSince} дн. назад`));

  return h('div', { class: 'mdd' },
    info, tiles,
    h('div', { class: 'mdd__grid' },
      h('div', { class: 'mdd__box' }, h('h4', null, 'По месяцам (пациенты)'), monthChart(d.months)),
      h('div', { class: 'mdd__box' }, h('h4', null, 'Частые услуги'), topServices(d.top_services))),
    h('div', { class: 'mdd__box' },
      h('h4', null, 'Направленные визиты',
        d.visits_total > d.visits.length ? h('span', { class: 'muted' }, ` — последние ${d.visits.length} из ${d.visits_total}`) : null),
      visitsTable(d.visits)));
}

// Столбики по месяцам: пустые месяцы видны как провал, а не пропадают.
function monthChart(months) {
  const max = Math.max(1, ...months.map((m) => m.patients));
  return h('div', { class: 'mdd__bars' }, ...months.map((m) => {
    const [y, mm] = m.month.split('-');
    const title = `${MONTHS[Number(mm) - 1]} ${y}: пациентов ${m.patients}, визитов ${m.visits}, получено ${money(m.paid)}`;
    return h('div', { class: 'mdd__bar', title },
      h('div', { class: 'mdd__bar-n' }, m.patients ? String(m.patients) : ''),
      h('div', { class: 'mdd__bar-col' },
        h('div', { class: 'mdd__bar-fill', style: { height: Math.round((m.patients / max) * 100) + '%' } })),
      h('div', { class: 'mdd__bar-l' }, MONTHS[Number(mm) - 1]));
  }));
}

function topServices(rows) {
  if (!rows.length) return h('div', { class: 'muted' }, 'Пока нет услуг.');
  return h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, h('th', null, 'Услуга'),
      h('th', { style: { textAlign: 'right' } }, 'Раз'), h('th', { style: { textAlign: 'right' } }, 'Пациентов'))),
    h('tbody', null, ...rows.map((s) => h('tr', null,
      h('td', null, s.name),
      h('td', { style: { textAlign: 'right' } }, String(s.qty)),
      h('td', { style: { textAlign: 'right' } }, String(s.patients))))));
}

function visitsTable(rows) {
  if (!rows.length) return h('div', { class: 'muted' }, 'От этого врача ещё не приходил ни один пациент.');
  return h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, h('th', null, 'Дата'), h('th', null, 'Пациент'), h('th', null, 'Услуги'),
      h('th', { style: { textAlign: 'right' } }, 'Получено'))),
    h('tbody', null, ...rows.map((v) => h('tr', null,
      h('td', { style: { whiteSpace: 'nowrap' } }, fmtDateTime(v.visit_date)),
      h('td', null,
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); openPatient(v); } }, v.full_name),
        v.mrn ? h('div', { class: 'muted', style: { fontSize: '12px' } }, v.mrn) : null),
      h('td', { style: { whiteSpace: 'normal' } },
        v.services.length ? v.services.map((s) => s.name + (s.qty > 1 ? ' × ' + s.qty : '')).join(', ') : h('span', { class: 'muted' }, '—')),
      h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, v.paid ? money(v.paid) : h('span', { class: 'muted' }, '—')))))));
}

function openPatient(v) {
  if (!navigate) return;
  document.querySelectorAll('.modal').forEach((el) => el.remove());
  navigate('patient-card', { id: v.patient_id, full_name: v.full_name });
}
