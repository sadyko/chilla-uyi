// public/js/admin/views/admission-health.js
// ADMISSION_HEALTH_V1 — «Здоровье пациента» в карточке койки (ward-beds.js).
//
// Под услугами и товарами — медицинская часть: предупреждения (аллергии,
// хронические болезни, группа крови), анализы и история обращений; у младенца
// ещё лист наблюдения. Данные одним запросом (admission_health); правки — по
// месту, в самой карточке: у окна койки свой Escape, и второе модальное окно
// поверх закрывалось бы вместе с ним.
//
// HEALTH_TRIM_V1 — ряд из четырёх карточек («Пациент», «Госпитализация»,
// «Витальные показатели», «Назначения и препараты») убран по решению клиники
// (2026-11-06): на карточке койки они не нужны. Сервер по-прежнему отдаёт для
// них данные (vitals, prescriptions, administrations) — блок их не читает.
import { supabase } from '../../supabase.js';
import { h, Icon, Tag, toast, clear } from '../ui.js';
import { babyVitalsCard } from './baby-vitals.js?v=bv1';   // BABY_VITALS_V1 (ADULT_VITALS_V1 — теперь у взрослых)

const BLOOD = ['unknown', 'O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-'];
const PATHWAY = { surgical: 'Хирургическое', therapy: 'Терапевтическое' };
const FLAG = { high: { t: '↑', kind: 'warn' }, low: { t: '↓', kind: 'warn' }, abnormal: { t: '!', kind: 'warn' }, critical: { t: '!!', kind: 'crit' } };

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('ru-RU') : '—');

/**
 * Рисует блок в container и возвращает { reload }.
 * @param admissionId  admissions.id
 * @param opts         { babySheetEl } — BABY_VITALS_V1: отдельное место для
 *                     листа наблюдения ребёнка. Экран койки ставит его наверх
 *                     карточки, над услугами и товарами. Без него лист идёт
 *                     первой карточкой самого блока.
 */
export function renderAdmissionHealth(container, admissionId, opts = {}) {
  const st = { data: null, edit: null, openLab: new Set(), allVisits: false,
    // BABY_VITALS_V1 — страница листа наблюдения и открытая форма: paint()
    // пересобирает карточки целиком, поэтому их состояние держим здесь.
    baby: { page: null, form: null } };
  const root = h('div', { class: 'ahx' });
  container.appendChild(root);

  // BABY_VITALS_V1 — положить лист ребёнка в отведённое место (если оно дано).
  // Пустое место прячем: в колонке с отступами между блоками от него остался
  // бы лишний зазор.
  const babySlot = opts.babySheetEl || null;
  function placeBabySheet(node) {
    if (!babySlot) return false;
    clear(babySlot);
    if (node) babySlot.appendChild(node);
    babySlot.style.display = node ? '' : 'none';
    return true;
  }
  placeBabySheet(null);

  async function reload() {
    try {
      const { data, error } = await supabase.rpc('admission_health', { admission_id: admissionId });
      if (error) throw new Error(error.message || String(error));
      st.data = data;
    } catch (e) {
      st.data = null;
      placeBabySheet(null);
      clear(root);
      root.appendChild(card('Здоровье пациента', 'Heart', null,
        h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Не удалось загрузить: ' + e.message)));
      return;
    }
    paint();
  }

  async function save(patch) {
    const { error } = await supabase.rpc('update_admission_health', { admission_id: admissionId, ...patch });
    if (error) { toast(error.message || String(error), 'fail'); return false; }
    toast('Сохранено.', 'ok');
    st.edit = null;
    await reload();
    return true;
  }

  function paint() {
    clear(root);
    const d = st.data;
    if (!d) return;
    // BABY_VITALS_V1 — лист наблюдения ребёнка (только у пациента-младенца, у
    // остальных babyVitalsCard вернёт null) стоит НАВЕРХУ: это рабочий лист
    // сестры, и листать до него через услуги и карточки при каждой записи —
    // лишнее. Экран койки даёт ему место над услугами (opts.babySheetEl); без
    // такого места лист идёт первой карточкой блока. Во всю ширину: в нём
    // четырнадцать столбцов (семь дней × две смены).
    const babySheet = babyVitalsCard(d, { admissionId, state: st.baby, repaint: paint, reload });
    const placedOnTop = placeBabySheet(babySheet);
    root.appendChild(h('div', { class: 'ahx__title' }, Icon('Heart', { size: 15 }), ' Здоровье пациента'));
    if (babySheet && !placedOnTop) root.appendChild(babySheet);
    root.appendChild(alertsCard(d));
    root.appendChild(labsCard(d));
    root.appendChild(historyCard(d));
  }

  // ---------------- предупреждения ----------------
  function alertsCard(d) {
    const p = d.patient;
    if (st.edit === 'alerts') {
      const allergies = h('textarea', { rows: 2, placeholder: 'Например: пенициллин — крапивница; йод', class: 'ahx__inp' });
      allergies.value = p.allergies || '';
      const chronic = h('textarea', { rows: 2, placeholder: 'Например: сахарный диабет 2 типа, гипертония', class: 'ahx__inp' });
      chronic.value = p.chronic_conditions || '';
      const blood = h('select', { class: 'ahx__inp' }, ...BLOOD.map((b) =>
        h('option', { value: b, selected: (p.blood_type || 'unknown') === b ? '' : null }, b === 'unknown' ? 'Неизвестна' : b)));
      return card('Предупреждения', 'Warning', null,
        field('Аллергии', allergies), field('Хронические заболевания', chronic), field('Группа крови', blood),
        editBar(() => save({ allergies: allergies.value, chronic_conditions: chronic.value, blood_type: blood.value })));
    }
    const allergy = (p.allergies || '').trim();
    const chronic = (p.chronic_conditions || '').trim();
    const blood = p.blood_type && p.blood_type !== 'unknown' ? p.blood_type : null;
    return h('div', { class: 'card ahx__card ahx__alerts' + (allergy ? ' is-crit' : '') },
      h('div', { class: 'ahx__alert-row' },
        h('div', { class: 'ahx__alert' + (allergy ? ' is-crit' : '') },
          h('div', { class: 'ahx__alert-l' }, Icon('Warning', { size: 13 }), ' Аллергии'),
          h('div', { class: 'ahx__alert-v' }, allergy || h('span', { class: 'muted' }, 'не указаны'))),
        h('div', { class: 'ahx__alert' },
          h('div', { class: 'ahx__alert-l' }, Icon('Activity', { size: 13 }), ' Хронические заболевания'),
          h('div', { class: 'ahx__alert-v' },
            chronic || d.conditions.length ? h('span', null,
              chronic || null,
              ...d.conditions.map((c) => h('span', { class: 'ahx__chip', title: c.note || '' },
                (c.code ? c.code + ' · ' : '') + (c.label || ''))))
              : h('span', { class: 'muted' }, 'не указаны'))),
        h('div', { class: 'ahx__alert ahx__alert--sm' },
          h('div', { class: 'ahx__alert-l' }, Icon('Droplet', { size: 13 }), ' Группа крови'),
          h('div', { class: 'ahx__alert-v ahx__big' }, blood || h('span', { class: 'muted' }, '—'))),
        editBtn('alerts')));
  }

  // ---------------- анализы ----------------
  function labsCard(d) {
    if (!d.labs.length) return card('Анализы и исследования', 'Flask', null, empty('Результатов анализов нет.'));
    return card('Анализы и исследования', 'Flask', h('span', { class: 'muted', style: { fontSize: '11.5px' } }, 'последние ' + d.labs.length),
      h('div', { class: 'ahx__labs' }, ...d.labs.map((t) => {
        const open = st.openLab.has(t.id);
        const bad = t.results.filter((r) => r.flag !== 'normal');
        const shown = open ? t.results : bad;
        return h('div', { class: 'ahx__lab' + (t.abnormal ? ' has-bad' : '') },
          h('button', { class: 'ahx__lab-head', type: 'button', onclick: () => { open ? st.openLab.delete(t.id) : st.openLab.add(t.id); paint(); } },
            h('span', { class: 'ahx__lab-name' }, t.name),
            h('span', { class: 'muted' }, fmtDate(t.date)),
            h('span', { class: 'grow' }),
            t.abnormal ? Tag(`${t.abnormal} из ${t.n} вне нормы`, { kind: 'warn' }) : Tag('в норме', { kind: 'ok' }),
            h('span', { class: 'muted ahx__lab-more' }, open ? 'свернуть' : 'все ' + t.n)),
          shown.length ? h('table', { class: 'tbl ahx__tbl' },
            h('tbody', null, ...shown.map((r) => {
              const f = FLAG[r.flag];
              const ref = r.reference_range || (r.ref_low != null || r.ref_high != null ? `${r.ref_low ?? ''}–${r.ref_high ?? ''}` : '');
              return h('tr', { class: f ? 'is-bad' : null },
                h('td', null, r.parameter || '—'),
                h('td', { class: 'num', style: { fontWeight: 700, whiteSpace: 'nowrap' } }, (r.value ?? '—') + (r.unit ? ' ' + r.unit : ''),
                  f ? h('span', { class: 'ahx__flag is-' + f.kind }, ' ' + f.t) : null),
                h('td', { class: 'muted', style: { fontSize: '11.5px' } }, ref ? 'норма ' + ref : ''));
            }))) : null);
      })));
  }

  // ---------------- история ----------------
  function historyCard(d) {
    const visits = st.allVisits ? d.visits : d.visits.slice(0, 6);
    const body = [];
    if (d.admissions.length) {
      body.push(h('div', { class: 'ahx__sub' }, 'Прошлые госпитализации'));
      body.push(h('div', { class: 'ahx__list' }, ...d.admissions.map((a) => h('div', { class: 'ahx__li' },
        h('div', { class: 'ahx__li-main' }, Icon('Bed', { size: 13 }), ' ', h('b', null, fmtDate(a.admitted_at) + ' — ' + (a.discharged_at ? fmtDate(a.discharged_at) : 'сейчас')),
          ' ', h('span', { class: 'muted' }, [a.admission_no, PATHWAY[a.pathway], a.ward_name].filter(Boolean).join(' · '))),
        a.admission_diagnosis || a.doctor_name
          ? h('div', { class: 'muted ahx__li-sub' }, [a.admission_diagnosis, a.doctor_name].filter(Boolean).join(' · ')) : null))));
    }
    body.push(h('div', { class: 'ahx__sub' }, `Амбулаторные визиты (${d.visits_total})`));
    if (!d.visits.length) body.push(empty('Визитов в клинику не было.'));
    else {
      body.push(h('table', { class: 'tbl ahx__tbl' },
        h('thead', null, h('tr', null, h('th', null, 'Дата'), h('th', null, 'Услуги'), h('th', null, 'Врач'), h('th', null, 'Заключение'))),
        h('tbody', null, ...visits.map((v) => h('tr', null,
          h('td', { style: { whiteSpace: 'nowrap' } }, fmtDate(v.visit_date)),
          h('td', { style: { whiteSpace: 'normal' } }, v.services.join(', ') || '—'),
          h('td', null, v.doctor_name ? h('span', null, v.doctor_name, v.specialty ? h('div', { class: 'muted', style: { fontSize: '11px' } }, v.specialty) : null) : h('span', { class: 'muted' }, '—')),
          h('td', { style: { whiteSpace: 'normal' } }, v.conclusion || v.notes || h('span', { class: 'muted' }, '—')))))));
      if (d.visits.length > 6) {
        body.push(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', style: { marginTop: '6px' },
          onclick: () => { st.allVisits = !st.allVisits; paint(); } },
          st.allVisits ? 'Свернуть' : `Показать ещё ${d.visits.length - 6}`));
      }
    }
    return card('История обращений', 'Clock', null, ...body);
  }

  // ---------------- мелочи ----------------
  function card(title, icon, right, ...children) {
    return h('div', { class: 'card ahx__card' },
      h('div', { class: 'ahx__head' },
        h('span', { class: 'ahx__h' }, Icon(icon, { size: 14 }), ' ', title),
        h('span', { class: 'grow' }), right || null),
      ...children);
  }
  function field(label, input) {
    return h('label', { class: 'ahx__field' }, h('span', { class: 'muted' }, label), input);
  }
  function editBtn(key) {
    return h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Изменить',
      onclick: () => { st.edit = key; paint(); } }, Icon('Edit', { size: 13 }), ' Изменить');
  }
  function editBar(onSave) {
    const btn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, Icon('Check', { size: 13 }), ' Сохранить');
    btn.addEventListener('click', async () => { btn.disabled = true; const ok = await onSave(); if (!ok) btn.disabled = false; });
    return h('div', { class: 'row', style: { gap: '8px', marginTop: '10px', justifyContent: 'flex-end' } },
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { st.edit = null; paint(); } }, 'Отмена'), btn);
  }
  function empty(text) {
    return h('div', { class: 'muted ahx__empty' }, text);
  }

  reload();
  return { reload };
}
