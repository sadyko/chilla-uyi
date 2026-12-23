// public/js/admin/views/baby-vitals.js
// BABY_VITALS_V1 — «Витальные показатели ребёнка» в карточке койки младенца.
//
// Младенец лежит в стационаре как отдельный пациент (MOTHER_LINK_V1), и сестра
// ведёт по нему бумажный лист «Bemorning 7 kunlik kuzatuvi». Карточка повторяет
// его: строки — показатели, столбцы — дни, каждый день разбит на дневную и
// ночную смену. Данные приходят в ответе admission_health (поле baby_sheet);
// своего запроса на загрузку у карточки нет.
//
// Карточка показывается только пациентам младше года — по той же границе, что
// и блок «Мать» (shared/mother-link.js), чтобы оба появлялись вместе.
//
// Форма — по месту, внутри карточки: у окна койки свой Escape, и второе
// модальное окно поверх закрывалось бы вместе с ним (см. admission-health.js).
//
// BABY_CHART_V1 — кнопка «График» рядом с «Записать показатели» показывает те же
// записи графиками (baby-vitals-chart.js). Таблица листает недели; график
// показывает всё пребывание сразу — на нём смотрят, как показатель менялся, и
// резать линию по неделям незачем.
// BABY_CHART_POPUP_V1 — графики открываются ОКНОМ, крупно, а таблица остаётся в
// карточке. В самой карточке они были мелкими, и изменение читалось плохо. Окно
// поверх окна койки возможно: оно ловит Escape первым и дальше его не пускает
// (так же сделано окно документов госпитализации, admission-forms.js).
import { supabase } from '../../supabase.js';
import { h, Icon, toast, fmtDateTime } from '../ui.js';
import { tr } from '../i18n.js';
import { isBaby } from '../../shared/mother-link.js';   // MOTHER_LINK_V1 — граница «младше года»
import { LIMITS, SHIFTS, ymdLocal, dayNumber, dateOfDay, defaultCell, pageOfDay, daysOfPage,
         cellKey, initialsOf, isOutOfRange, ADULT_RANGES } from '../../shared/baby-sheet.js?v=bv1';
import { openBabyChartWindow } from './baby-vitals-chart.js?v=bc2';   // BABY_CHART_V1, BABY_CHART_POPUP_V1

// ADULT_VITALS_V1 (2026-11-18) — по решению клиники лист ведут ВЗРОСЛЫМ, а у
// младенца его нет: заголовок без «ребёнка», нормы взрослого, вес в килограммах
// (в базе он и так weight_kg; запрос save_baby_vitals по-прежнему в граммах).
const TITLE = 'Витальные показатели';
const SHIFT_LABEL = { day: 'Днём', night: 'Ночью' };
const kg = (c) => (c.weight_kg != null ? Math.round(c.weight_kg * 10) / 10 : null);

// Строки листа — в порядке бумажной формы. raw — число для подсветки (null —
// строка не подсвечивается), text — то, что стоит в клетке.
const ROWS = [
  { key: 'temp_c',     label: 'Температура тела, °C', raw: (c) => c.temp_c,     text: (c) => (c.temp_c != null ? Number(c.temp_c).toFixed(1) : '') },
  { key: 'bp',         label: 'АД, мм рт.ст.',        raw: () => null,          text: (c) => (c.bp_sys != null || c.bp_dia != null ? `${c.bp_sys ?? '—'}/${c.bp_dia ?? '—'}` : '') },
  { key: 'pulse_bpm',  label: 'Пульс, уд/мин',        raw: (c) => c.pulse_bpm,  text: (c) => c.pulse_bpm ?? '' },
  { key: 'resp_rate',  label: 'ЧДД, /мин',            raw: (c) => c.resp_rate,  text: (c) => c.resp_rate ?? '' },
  { key: 'spo2',       label: 'SpO₂, %',              raw: (c) => c.spo2,       text: (c) => c.spo2 ?? '' },
  { key: 'weight_g',   label: 'Вес, кг',              raw: () => null,          text: (c) => kg(c) ?? '' },
  { key: 'pain_score', label: 'Боль 0–10',            raw: (c) => c.pain_score, text: (c) => c.pain_score ?? '' },
];

// Поля формы: key — имя аргумента save_baby_vitals и ключ границ в LIMITS.
// scale — во сколько раз число в поле меньше числа в запросе (вес: кг → г).
const FIELDS = [
  { key: 'temp_c',     label: 'Температура тела, °C', step: '0.1', ph: '36.6', from: (c) => c.temp_c },
  { key: 'bp_sys',     label: 'АД сист., мм рт.ст.',  step: '1',   ph: '120',  from: (c) => c.bp_sys },
  { key: 'bp_dia',     label: 'АД диаст., мм рт.ст.', step: '1',   ph: '80',   from: (c) => c.bp_dia },
  { key: 'pulse_bpm',  label: 'Пульс, уд/мин',        step: '1',   ph: '75',   from: (c) => c.pulse_bpm },
  { key: 'resp_rate',  label: 'ЧДД, /мин',            step: '1',   ph: '16',   from: (c) => c.resp_rate },
  { key: 'spo2',       label: 'SpO₂, %',              step: '1',   ph: '98',   from: (c) => c.spo2 },
  { key: 'weight_g',   label: 'Вес, кг',              step: '0.1', ph: '70',   from: kg, scale: 1000 },
  { key: 'pain_score', label: 'Боль 0–10',            step: '1',   ph: '0',    from: (c) => c.pain_score },
];

// Перевод с подстановкой: fmt('{n}-й день', { n: 3 }) → «3-й день» / «Day 3» / «3-kun».
function fmt(key, vars) {
  return tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
}
const shortDate = (ymd) => ymd.slice(8, 10) + '.' + ymd.slice(5, 7);

function fld(label, input) {
  return h('label', { class: 'ahx__field' }, h('span', { class: 'muted' }, label), input);
}

/**
 * Карточка листа наблюдения для блока «Здоровье пациента».
 * Возвращает null, если пациент не младенец и листа у него нет.
 * @param d    ответ admission_health (d.patient, d.admission, d.baby_sheet)
 * @param ctx  { admissionId, state, repaint, reload }
 *             state = { page, form } живёт у вызывающего и переживает
 *             перерисовку; repaint() — перерисовать блок; reload() — перечитать
 *             с сервера и перерисовать.
 */
export function babyVitalsCard(d, ctx) {
  const st = ctx.state;
  const sheet = d.baby_sheet || [];
  const dob = String((d.patient && d.patient.date_of_birth) || '').slice(0, 10);
  // ADULT_VITALS_V1 — у младенца (младше года) листа нет; у остальных — всегда.
  if (isBaby(dob)) return null;

  // День 1 — «лист-день» момента поступления: до 08:00 это ещё ночь предыдущего дня.
  const admitYmd = defaultCell(new Date(d.admission.admitted_at)).obs_date;
  const todayYmd = ymdLocal(new Date());
  const todayNo = dayNumber(admitYmd, todayYmd);
  if (st.page == null) st.page = pageOfDay(todayNo);
  const days = daysOfPage(st.page);
  const cells = new Map(sheet.map((c) => [cellKey(c.obs_date, c.shift), c]));
  const cellOf = (n, shift) => cells.get(cellKey(dateOfDay(admitYmd, n), shift));
  const isOpen = (n, shift) => !!st.form && st.form.obs_date === dateOfDay(admitYmd, n) && st.form.shift === shift;
  const cellTitle = (c) => [c.recorded_by_name, fmtDateTime(c.recorded_at), c.notes].filter(Boolean).join(' · ');

  function openCell(n, shift) {
    st.form = { obs_date: dateOfDay(admitYmd, n), shift };
    ctx.repaint();
  }

  function valueCell(row, n, shift) {
    const c = cellOf(n, shift);
    const future = dateOfDay(admitYmd, n) > todayYmd;
    const bad = !!c && isOutOfRange(row.key, row.raw(c), ADULT_RANGES);
    return h('td', {
      class: 'ahx__sheet-c' + (bad ? ' is-bad' : '') + (future ? ' is-future' : '') + (isOpen(n, shift) ? ' is-open' : ''),
      title: c ? cellTitle(c) : null,
      onclick: future ? null : () => openCell(n, shift),
    }, c ? row.text(c) : '');
  }

  function nurseCell(n, shift) {
    const c = cellOf(n, shift);
    return h('td', { class: 'ahx__sheet-c ahx__sheet-n', title: c ? cellTitle(c) : null },
      c ? initialsOf(c.recorded_by_name) : '');
  }

  function formEl() {
    const f = st.form;   // { obs_date, shift, draft? }
    const cur = cells.get(cellKey(f.obs_date, f.shift)) || null;
    // Значения ставим свойством, а не атрибутом: свойство — то, что потом читает
    // submit(), и оно одинаково ведёт себя у <input> и у <select>.
    const dateInp = h('input', { type: 'date', class: 'ahx__inp', min: admitYmd, max: todayYmd });
    dateInp.value = f.obs_date;
    const shiftSel = h('select', { class: 'ahx__inp' },
      ...SHIFTS.map((s) => h('option', { value: s }, SHIFT_LABEL[s])));
    shiftSel.value = f.shift;
    const inputs = {};
    for (const fd of FIELDS) {
      const lim = LIMITS[fd.key];
      const sc = fd.scale || 1;
      const inp = h('input', { type: 'number', class: 'ahx__inp', step: fd.step,
        min: String(lim.min / sc), max: String(lim.max / sc), placeholder: fd.ph });
      const v = f.draft ? f.draft[fd.key] : (cur ? fd.from(cur) : null);
      if (v != null && v !== '') inp.value = String(v);
      inputs[fd.key] = inp;
    }
    const notes = h('input', { type: 'text', class: 'ahx__inp', maxlength: '2000', placeholder: 'Заметка' });
    notes.value = f.draft ? f.draft.notes : ((cur && cur.notes) || '');

    // Другой день или смена — другая клетка. Если в ней уже есть запись,
    // показываем её: перенести набранное поверх значило бы молча стереть чужую
    // запись. В пустую клетку набранное переносим.
    const retarget = () => {
      if (!dateInp.value) return;
      const next = { obs_date: dateInp.value, shift: shiftSel.value };
      if (!cells.has(cellKey(next.obs_date, next.shift))) {
        next.draft = { notes: notes.value };
        for (const fd of FIELDS) next.draft[fd.key] = inputs[fd.key].value;
      }
      st.form = next;
      const n = dayNumber(admitYmd, next.obs_date);
      if (n >= 1) st.page = pageOfDay(n);
      ctx.repaint();
    };
    dateInp.addEventListener('change', retarget);
    shiftSel.addEventListener('change', retarget);

    async function submit() {
      const args = { admission_id: ctx.admissionId, obs_date: dateInp.value, shift: shiftSel.value,
        notes: notes.value.trim() || null };
      if (!args.obs_date || args.obs_date < admitYmd || args.obs_date > todayYmd) {
        toast(tr('Проверьте день наблюдения.'), 'fail');
        return false;
      }
      let any = false;
      for (const fd of FIELDS) {
        const raw = inputs[fd.key].value.trim();
        if (raw === '') { args[fd.key] = null; continue; }
        const sc = fd.scale || 1;
        let val = Number(raw);
        if (sc !== 1 && Number.isFinite(val)) val = Math.round(val * sc);   // кг → г
        const lim = LIMITS[fd.key];
        if (!Number.isFinite(val) || val < lim.min || val > lim.max || (lim.integer && !Number.isInteger(val))) {
          toast(fmt('Проверьте значение: {field} ({min}–{max}).', { field: tr(fd.label), min: lim.min / sc, max: lim.max / sc }), 'fail');
          inputs[fd.key].focus();
          return false;
        }
        args[fd.key] = val;
        any = true;
      }
      // Пустая форма поверх существующей клетки — это её удаление; поверх пустой — ошибка.
      if (!any && !cells.has(cellKey(args.obs_date, args.shift))) {
        toast(tr('Заполните хотя бы один показатель.'), 'fail');
        return false;
      }
      const { data, error } = await supabase.rpc('save_baby_vitals', args);
      if (error) { toast(tr(error.message || String(error)), 'fail'); return false; }
      toast(tr(data && data.deleted ? 'Запись удалена.' : 'Показатели записаны.'), 'ok');
      st.form = null;
      st.page = pageOfDay(dayNumber(admitYmd, args.obs_date));
      await ctx.reload();
      return true;
    }

    const saveBtn = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, Icon('Check', { size: 13 }), ' Сохранить');
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      const ok = await submit();
      if (!ok) saveBtn.disabled = false;
    });

    return h('div', { class: 'ahx__form' },
      h('div', { class: 'ahx__form-grid ahx__form-grid--sheet' },
        fld('День наблюдения', dateInp), fld('Смена', shiftSel),
        ...FIELDS.map((fd) => fld(fd.label, inputs[fd.key]))),
      notes,
      h('div', { class: 'row', style: { gap: '8px', marginTop: '8px', justifyContent: 'flex-end' } },
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { st.form = null; ctx.repaint(); } }, 'Отмена'),
        saveBtn));
  }

  // -- шапка: листание недель, запись --
  // ADULT_VITALS_V1 — возраст в днях/месяцах был для младенца; взрослому не нужен.
  const pager = h('span', { class: 'ahx__pager' },
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Предыдущая неделя', disabled: st.page === 0,
      onclick: () => { st.page -= 1; ctx.repaint(); } }, Icon('ChevronLeft', { size: 13 })),
    h('span', { class: 'muted' }, fmt('дни {a}–{b}', { a: days[0], b: days[days.length - 1] })),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Следующая неделя',
      onclick: () => { st.page += 1; ctx.repaint(); } }, Icon('ChevronRight', { size: 13 })));
  // BABY_CHART_V1 — запись — главное действие карточки, поэтому кнопка жёлтая.
  const add = h('button', { class: 'btn btn-yellow btn-sm', type: 'button',
    onclick: () => {
      st.form = st.form ? null : defaultCell(new Date());
      if (st.form) st.page = pageOfDay(dayNumber(admitYmd, st.form.obs_date));
      ctx.repaint();
    } }, Icon('Plus', { size: 13 }), ' Записать показатели');
  // BABY_CHART_POPUP_V1 — «График» открывает окно с крупными графиками; таблица
  // остаётся в карточке под ним.
  const chartBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button', title: 'Показать график изменений',
    onclick: () => openBabyChartWindow({ sheet, admitYmd, todayYmd,
      patientName: (d.patient && d.patient.full_name) || '' }) },
    Icon('Chart', { size: 13 }), ' График');

  // -- лист --
  function sheetTable() {
    const head = h('thead', null,
      h('tr', null,
        h('th', { class: 'ahx__sheet-k', rowspan: '2' }, 'Что измеряем'),
        ...days.map((n) => h('th', { class: 'ahx__sheet-d' + (n === todayNo ? ' is-today' : ''), colspan: '2' },
          fmt('{n}-й день', { n }),
          h('div', { class: 'muted ahx__sheet-date' }, shortDate(dateOfDay(admitYmd, n)))))),
      h('tr', null, ...days.flatMap(() => SHIFTS.map((s) => h('th', { class: 'ahx__sheet-s' }, SHIFT_LABEL[s])))));
    const body = h('tbody', null,
      ...ROWS.map((row) => h('tr', null,
        h('th', { class: 'ahx__sheet-k', scope: 'row' }, row.label),
        ...days.flatMap((n) => SHIFTS.map((s) => valueCell(row, n, s))))),
      h('tr', null,
        h('th', { class: 'ahx__sheet-k', scope: 'row' }, 'Медсестра'),
        ...days.flatMap((n) => SHIFTS.map((s) => nurseCell(n, s)))));
    return h('div', { class: 'ahx__sheet-wrap' }, h('table', { class: 'ahx__sheet' }, head, body));
  }

  return h('div', { class: 'card ahx__card' },
    h('div', { class: 'ahx__head' },
      h('span', { class: 'ahx__h' }, Icon('Heart', { size: 14 }), ' ', TITLE),
      h('span', { class: 'grow' }),
      h('span', { class: 'ahx__sheet-tools' }, pager, add, chartBtn)),
    st.form ? formEl() : null,
    sheetTable());
}
