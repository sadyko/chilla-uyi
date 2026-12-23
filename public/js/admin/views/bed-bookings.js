// public/js/admin/views/bed-bookings.js
// BED_BOOKING_V1 — бронь койки на табло стационара (ward-beds.js).
//
// Пациентка договаривается о пребывании заранее: с какого числа, на сколько,
// в какую палату. Здесь — окно брони (палата → койка, даты, пациент, при
// желании палата целиком), строка брони на плитке койки и вкладка «Бронь» со
// списком ближайших броней: заселить, изменить, отменить.
//
// Заселение — обычное окно госпитализации табло с уже выбранным пациентом
// (ward-beds.js, admitModal с opts.booking): после госпитализации бронь
// закрывается номером госпитализации (arrive_bed_booking). Правила пересечений
// и дат — у сервера (rpc/bed-bookings.js), арифметика — shared/bed-bookings.js.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast } from '../ui.js';
import { tr } from '../i18n.js';
import { searchTokens, searchOrTerms } from '../patient-search.js?v=ps3';   // PATIENT_SEARCH_ORDER_V1
import { nights, dueState, shortRange } from '../../shared/bed-bookings.js';
import { todayYmd } from '../../shared/admission-forms.js';
import { daysSinceEpoch, ymdFromDays } from '../../shared/license-code.js';

const SEARCH_LIMIT = 12;
const DEFAULT_NIGHTS = 7;
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const errText = (e) => (e && e.message) || String(e);
const dmy = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? ymd.slice(8, 10) + '.' + ymd.slice(5, 7) + '.' + ymd.slice(0, 4) : '');
const addDays = (ymd, n) => { const d = daysSinceEpoch(ymd); return d == null ? '' : ymdFromDays(d + n); };
// «Алиева Мадина Рустамовна» → «Алиева Мадина»: на плитке койки места мало.
const shortName = (name) => String(name || '').trim().split(/\s+/).slice(0, 2).join(' ');
const INPUT = { width: '100%', boxSizing: 'border-box', padding: '9px 11px', border: '1px solid var(--ink-200)', borderRadius: '9px', font: 'inherit', fontSize: '13px', background: '#fff' };

// Тот же поиск, что в окне госпитализации: слова по отдельности, свежие сверху.
function findPatients(q, limit) {
    let sel = supabase.from('patients').select('id, mrn, full_name, phone, active', { count: 'exact' });
    for (const token of searchTokens(q)) sel = sel.or(searchOrTerms(token).join(','));
    return sel.order('id', { ascending: false }).limit(limit);
}

// Срок брони словами: «Ожидается сегодня», «Ожидалась 2 дн. назад», «через 4 дн.».
export function dueLabel(b, today) {
    const d = dueState(b, today);
    if (d.kind === 'today') return tr('Ожидается сегодня');
    if (d.kind === 'overdue') return fmt('Ожидалась {n} дн. назад', { n: d.days });
    if (d.kind === 'future') return fmt('через {n} дн.', { n: d.days });
    return '';
}
export const isDue = (b, today) => ['today', 'overdue'].includes(dueState(b, today).kind);

/** Строка брони для плитки койки. */
export function bookingLine(b, today) {
    const due = isDue(b, today);
    return h('div', { style: { marginTop: 'auto', paddingTop: '4px', fontSize: '10.5px', lineHeight: 1.3,
        color: due ? 'var(--warn-800, #8a6116)' : 'var(--ink-600)' } },
        h('div', { style: { fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' } },
            Icon('Calendar', { size: 11 }), tr('Бронь') + ' ' + shortRange(b.check_in, b.check_out) + (Number(b.whole_ward) === 1 ? ' · ' + tr('палата целиком') : '')),
        h('div', { style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, shortName(b.patient_name)),
        // Срок — отдельной строкой: он важнее имени, и обрезать его многоточием нельзя.
        h('div', { style: { fontWeight: due ? 700 : 500 } }, dueLabel(b, today)));
}

// ---------------------------------------------------------------------------
// Окно брони
// ---------------------------------------------------------------------------
function modalShell(title, icon, bodyEls, submitLabel, onSubmit) {
    const overlay = h('div', { class: 'modal' });
    const close = () => overlay.remove();
    overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));
    const submitBtn = h('button', { class: 'btn btn-primary', type: 'button' }, submitLabel);
    submitBtn.addEventListener('click', async () => {
        submitBtn.disabled = true;
        let ok = false;
        try { ok = await onSubmit(); } catch (e) { toast(errText(e), 'fail'); }
        if (ok) { close(); return; }
        submitBtn.disabled = false;
    });
    overlay.appendChild(h('div', { class: 'modal-card modal-compact', style: { width: '560px', maxWidth: 'calc(100vw - 32px)' } },
        h('header', { class: 'modal-head' }, h('h2', null, Icon(icon, { size: 16 }), ' ', title), h('button', { class: 'modal-close', type: 'button', onclick: close }, '×')),
        h('div', { class: 'modal-body', style: { alignContent: 'start' } }, ...bodyEls.filter(Boolean)),
        h('footer', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'), h('span', { class: 'grow' }), submitBtn)));
    document.body.appendChild(overlay);
    return { close };
}

const labelled = (label, control) => h('label', { style: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: 'var(--ink-500)', minWidth: 0 } }, h('span', null, label), control);

/**
 * Окно брони.
 * @param wards, beds   справочники табло (активные)
 * @param preset        { ward, bed } — с плитки койки; { booking } — правка
 * @param onSaved       бронь сохранена — перерисовать табло
 */
export function bookingModal({ wards = [], beds = [], preset = {}, onSaved = null } = {}) {
    const editing = preset.booking || null;
    const today = todayYmd();
    const f = {
        patient: editing ? { id: editing.patient_id, full_name: editing.patient_name, mrn: editing.patient_mrn } : null,
        ward_id: editing ? editing.ward_id : (preset.ward ? preset.ward.id : (wards[0] ? wards[0].id : null)),
        bed_id: editing ? editing.bed_id : (preset.bed ? preset.bed.id : null),
        whole_ward: editing ? Number(editing.whole_ward) === 1 : false,
        check_in: editing ? editing.check_in : today,
        check_out: editing ? editing.check_out : addDays(today, DEFAULT_NIGHTS),
        note: editing ? editing.note || '' : '',
    };

    // ---- палата → койка ----
    const wardSel = h('select', { dataset: { field: 'ward_id' }, style: INPUT }, ...wards.map((w) => h('option', { value: String(w.id) }, w.name)));
    const bedSel = h('select', { dataset: { field: 'bed_id' }, style: INPUT });
    function fillBeds() {
        clear(bedSel);
        const wardId = Number(wardSel.value);
        const list = beds.filter((b) => b.ward_id === wardId);
        for (const b of list) bedSel.appendChild(h('option', { value: String(b.id) }, tr('Койка') + ' ' + b.code));
        if (!list.some((b) => b.id === f.bed_id)) f.bed_id = list[0] ? list[0].id : null;
        bedSel.value = f.bed_id == null ? '' : String(f.bed_id);
    }
    wardSel.value = f.ward_id == null ? '' : String(f.ward_id);
    fillBeds();
    wardSel.addEventListener('change', () => { f.ward_id = Number(wardSel.value); f.bed_id = null; fillBeds(); });
    bedSel.addEventListener('change', () => { f.bed_id = Number(bedSel.value); });
    const wholeBox = h('input', { type: 'checkbox', dataset: { field: 'whole_ward' } });
    wholeBox.checked = f.whole_ward;
    wholeBox.addEventListener('change', () => { f.whole_ward = !!wholeBox.checked; });

    // ---- даты ----
    const nightsEl = h('span', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--primary-700)', alignSelf: 'end', paddingBottom: '9px' } });
    const paintNights = () => { const n = nights(f.check_in, f.check_out); nightsEl.textContent = n != null && n > 0 ? fmt('{n} ноч.', { n }) : '—'; };
    const dateInp = (key) => {
        const inp = h('input', { type: 'date', dataset: { field: key }, style: INPUT });
        inp.value = f[key];
        const sync = () => { f[key] = inp.value; paintNights(); };
        inp.addEventListener('input', sync);
        inp.addEventListener('change', sync);
        return inp;
    };
    const inInp = dateInp('check_in'), outInp = dateInp('check_out');
    paintNights();

    // ---- пациент ----
    let patientBlock;
    if (editing) {
        patientBlock = h('div', { style: { ...INPUT, background: 'var(--ink-50)', fontWeight: 600 } },
            h('span', null, (f.patient.full_name || '') + (f.patient.mrn ? ' · ' + f.patient.mrn : '')));
    } else {
        const searchInp = h('input', { type: 'text', placeholder: 'Поиск пациента по имени, MRN, телефону…', autocomplete: 'off', dataset: { field: 'patient_q' }, style: INPUT });
        const results = h('div', { style: { border: '1px solid var(--ink-100)', borderRadius: '8px', marginTop: '4px', maxHeight: '160px', overflow: 'auto', display: 'none' } });
        const chosen = h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } });
        let timer = null;
        searchInp.addEventListener('input', () => {
            f.patient = null; chosen.textContent = '';
            clearTimeout(timer);
            const q = searchInp.value.trim();
            if (q.length < 2) { results.style.display = 'none'; return; }
            timer = setTimeout(async () => {
                const { data, error } = await findPatients(q, SEARCH_LIMIT);
                clear(results);
                if (error) { results.appendChild(h('div', { class: 'muted', style: { padding: '8px 10px', fontSize: '12.5px' } }, tr('Поиск не сработал') + ': ' + errText(error))); results.style.display = ''; return; }
                if (!data || !data.length) { results.appendChild(h('div', { class: 'muted', style: { padding: '8px 10px', fontSize: '12.5px' } }, tr('Не найдено') + ' «' + q + '»')); results.style.display = ''; return; }
                for (const p of data) {
                    results.appendChild(h('div', { dataset: { patientId: String(p.id) }, style: { padding: '7px 10px', cursor: 'pointer', fontSize: '13px' },
                        onclick: () => { f.patient = p; searchInp.value = p.full_name; chosen.textContent = tr('Выбран:') + ' ' + p.full_name + (p.mrn ? ' · ' + p.mrn : ''); results.style.display = 'none'; } },
                        p.full_name + (p.mrn ? '  ·  ' + p.mrn : ''), Number(p.active) === 0 ? h('span', { class: 'muted', style: { marginLeft: '8px', fontSize: '11px' } }, 'в архиве') : null));
                }
                results.style.display = '';
            }, 220);
        });
        patientBlock = h('div', null, searchInp, results, chosen);
    }
    const noteInp = h('input', { type: 'text', placeholder: 'Например: ожидаемая дата родов', dataset: { field: 'note' }, style: INPUT });
    noteInp.value = f.note;
    noteInp.addEventListener('input', () => { f.note = noteInp.value; });

    modalShell(editing ? 'Изменить бронь' : 'Новая бронь', 'Calendar', [
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' } }, labelled('Палата', wardSel), labelled('Койка', bedSel)),
        h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px' } }, wholeBox, h('span', null, 'Палата целиком')),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '10px' } }, labelled('Заезд', inInp), labelled('Выезд', outInp), nightsEl),
        labelled('Пациент', patientBlock),
        labelled('Примечание', noteInp),
    ], editing ? 'Сохранить' : 'Забронировать', async () => {
        if (!f.patient) { toast(tr('Выберите пациента.'), 'fail'); return false; }
        if (!f.bed_id) { toast(tr('Выберите койку.'), 'fail'); return false; }
        const body = { bed_id: f.bed_id, whole_ward: f.whole_ward, check_in: f.check_in, check_out: f.check_out, note: f.note };
        const res = editing
            ? await supabase.rpc('update_bed_booking', { id: editing.id, ...body })
            : await supabase.rpc('create_bed_booking', { patient_id: f.patient.id, ...body });
        if (res.error) { toast(errText(res.error), 'fail'); return false; }
        toast(tr('Бронь сохранена.'), 'ok');
        if (onSaved) await onSaved();
        return true;
    });
}

// ---------------------------------------------------------------------------
// Вкладка «Бронь»
// ---------------------------------------------------------------------------
/**
 * @param onAdmit    (booking) → открыть госпитализацию с этим пациентом
 * @param onChanged  бронь изменилась — перерисовать табло (список перечитает себя сам)
 * @param wards, beds  для окна правки
 */
export function bookingsTab({ onAdmit = null, onChanged = null, wards = [], beds = [] } = {}) {
    const st = { all: false, list: null, today: todayYmd(), error: '' };
    const wrap = h('div', { class: 'card' });

    async function load() {
        const { data, error } = await supabase.rpc('bed_bookings', { scope: st.all ? 'all' : 'upcoming' });
        if (error) { st.error = errText(error); st.list = null; }
        else { st.error = ''; st.list = (data && data.bookings) || []; st.today = (data && data.today) || st.today; }
        paint();
    }
    const changed = async () => { await load(); if (onChanged) await onChanged(); };

    async function cancel(b) {
        if (!confirm(tr('Отменить бронь?'))) return;
        const { error } = await supabase.rpc('cancel_bed_booking', { id: b.id });
        if (error) { toast(errText(error), 'fail'); return; }
        toast(tr('Бронь отменена.'), 'ok');
        await changed();
    }
    async function markArrived(b) {
        const { error } = await supabase.rpc('arrive_bed_booking', { id: b.id, admission_id: b.patient_active_admission_id });
        if (error) { toast(errText(error), 'fail'); return; }
        toast(tr('Бронь закрыта госпитализацией.'), 'ok');
        await changed();
    }

    const th = (t) => h('th', { style: { textAlign: 'left', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.05em', color: 'var(--ink-500)', padding: '8px 10px', borderBottom: '1px solid var(--ink-100)' } }, t);
    const td = (t, extra = {}) => h('td', { style: { padding: '9px 10px', borderBottom: '1px solid var(--ink-50)', fontSize: '12.5px', verticalAlign: 'top', ...extra } }, t);
    const STATUS = { booked: null, arrived: 'Заселена', cancelled: 'Отменена' };

    function rowEl(b) {
        const due = b.status === 'booked' ? dueLabel(b, st.today) : '';
        const stLabel = STATUS[b.status];
        let actions;
        if (b.status !== 'booked') {
            actions = h('span', { class: 'muted', style: { fontSize: '12px' } }, stLabel + (b.admission_no ? ' · ' + b.admission_no : ''));
        } else if (b.patient_active_admission_id) {
            actions = h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap' } },
                h('span', { class: 'muted', style: { fontSize: '12px' } }, 'Уже в стационаре'),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => markArrived(b) }, 'Отметить заселённой'));
        } else {
            actions = h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end', flexWrap: 'wrap' } },
                h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => onAdmit && onAdmit(b) }, Icon('Bed', { size: 13 }), ' ', 'Заселить'),
                h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => bookingModal({ wards, beds, preset: { booking: b }, onSaved: changed }) }, Icon('Edit', { size: 13 }), ' ', 'Изменить'),
                h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => cancel(b) }, 'Отменить'));
        }
        return h('tr', null,
            td(h('div', null, h('b', null, dmy(b.check_in)), due ? h('div', { class: 'muted', style: { fontSize: '11.5px', color: isDue(b, st.today) ? 'var(--warn-700)' : null } }, due) : null)),
            td(h('div', null, dmy(b.check_out), h('div', { class: 'muted', style: { fontSize: '11.5px' } }, fmt('{n} ноч.', { n: b.nights })))),
            td(h('div', null, h('b', null, b.patient_name), h('div', { class: 'muted', style: { fontSize: '11.5px' } }, [b.patient_mrn, b.patient_phone].filter(Boolean).join(' · ')))),
            td(h('div', null, b.ward_name + ' / ' + b.bed_code, Number(b.whole_ward) === 1 ? h('div', { class: 'muted', style: { fontSize: '11.5px' } }, 'палата целиком') : null)),
            td(b.note || '', { color: 'var(--ink-600)' }),
            td(h('span', { class: 'muted', style: { fontSize: '11.5px' } }, b.created_by_name || '')),
            td(actions, { textAlign: 'right' }));
    }

    function paint() {
        clear(wrap);
        wrap.appendChild(h('div', { class: 'card-header' },
            h('h3', null, Icon('Calendar', { size: 15 }), ' ', st.all ? 'Все брони' : 'Ближайшие брони'),
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { st.all = !st.all; load(); } }, st.all ? 'Скрыть прошлые' : 'Показать прошлые')));
        if (st.error) {
            wrap.appendChild(h('div', { class: 'row', style: { gap: '10px', padding: '14px 20px', alignItems: 'center' } },
                h('span', { class: 'muted' }, tr('Не удалось загрузить') + ': ' + st.error),
                h('button', { class: 'btn btn-sm', type: 'button', onclick: () => load() }, 'Повторить')));
            return;
        }
        if (!st.list) { wrap.appendChild(h('div', { class: 'muted', style: { padding: '14px 20px' } }, 'Загрузка…')); return; }
        if (!st.list.length) { wrap.appendChild(h('div', { class: 'empty', style: { padding: '22px 20px' } }, 'Броней нет.')); return; }
        wrap.appendChild(h('table', { style: { width: '100%', borderCollapse: 'collapse' } },
            h('thead', null, h('tr', null, th('Заезд'), th('Выезд'), th('Пациент'), th('Палата / койка'), th('Примечание'), th('Оформил'), th(''))),
            h('tbody', null, ...st.list.map(rowEl))));
    }

    paint();
    load();
    return wrap;
}
