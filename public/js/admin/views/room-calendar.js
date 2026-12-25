// Resource calendar — «Календарь записи» (registrar panel).
// Aurora «Экран C» structure + functions in EasyMed skin/data: left rail picks
// doctors OR rooms (Врачи | Кабинеты, направление + search), main grid = selected
// resources × days with per-slot booking, off-hours shading, status-colored blocks,
// hover tooltip, drag-to-move/resize (snap to step, commits to visits), and an
// appointment modal with live status pills (Подтверждён / Пришёл / Не пришёл / Отменён).
// Booking reuses the 3-step wizard (calculator → BOOK_WIZARD_V1). RESCAL_V2 / RESCAL_V3.
import { supabase } from '../../supabase.js';
import { h, Icon, clear, toast, initials, avColor, Avatar } from '../ui.js';
import { tr } from '../i18n.js';
import { loadPatientById } from '../data.js?v=fin2';
import { loadClinicHours, clampToClinic } from '../clinic-hours.js?v=ch1';   // WORKING_HOURS_CLINIC_BOUND_V1
import { openServicePickerModal } from './service-picker-modal.js?v=fin2';   // RESCAL_WIRE_V1 — same URL as other importers (one instance)
import { registrarHeader } from './registrar-header.js?v=fin2';               // RESCAL_V3 — same URL as patients.js (one instance)

const DAY_START = 8 * 60;     // 08:00
const DAY_END   = 20 * 60;    // 20:00
const WD_KEY    = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const RU_MO = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const RU_WD_L = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
const RU_WD_S = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

const STATUS_META = {
    requested: { label: 'Заявка',       color: 'var(--purple-700)' },   // SYMPTEX_REQUESTED — Symptex booking awaiting confirm
    planned:   { label: 'Запланирован', color: 'var(--primary-600)' },
    confirmed: { label: 'Подтверждён',  color: 'var(--info-700)' },
    arrived:   { label: 'Пришёл',       color: 'var(--ok-700)' },
    done:      { label: 'Завершён',     color: 'var(--ink-400)' },
    noshow:    { label: 'Не пришёл',    color: 'var(--warn-700)' },
    cancelled: { label: 'Отменён',      color: 'var(--ink-300)' },
};
// Display buckets the registrar may SET from the calendar, and the raw
// visits.status each writes. Clinical statuses (done) are set by doctor flows.
const SETTABLE = ['planned', 'confirmed', 'arrived', 'noshow', 'cancelled'];
const BUCKET_RAW = { planned: 'scheduled', confirmed: 'confirmed', arrived: 'arrived', noshow: 'no_show', cancelled: 'cancelled' };

function mapStatus(s) {
    s = (s || '').toLowerCase();
    if (s === 'requested') return 'requested';   // SYMPTEX_REQUESTED
    if (['scheduled', 'registered', 'draft'].includes(s)) return 'planned';
    // RESCAL_V3 — raw 'confirmed' was missing here, so confirmed visits painted as planned.
    if (['confirmed', 'awaiting_payment', 'paid', 'in_queue'].includes(s)) return 'confirmed';
    if (['arrived', 'in_progress', 'in_consultation'].includes(s)) return 'arrived';
    if (['completed', 'concluded', 'closed', 'done'].includes(s)) return 'done';
    if (s === 'no_show') return 'noshow';
    if (s === 'cancelled') return 'cancelled';
    return 'planned';
}

function isoToLocalDay(iso) { const [y, m, d] = String(iso).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); }
function dateToIso(dt) { return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`; }
function todayIso() { return dateToIso(new Date()); }
function minutesOfLocal(dt) { return dt.getHours() * 60 + dt.getMinutes(); }
function fmtHM(min) { return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`; }
function ruDay(iso) { const d = isoToLocalDay(iso); return `${RU_WD_L[d.getDay()]}, ${d.getDate()} ${RU_MO[d.getMonth()]} ${d.getFullYear()}`; }
// users.working_hours приходит JSON-строкой (в реестре она не json) — как в visit-wizard.js.
function parseHours(v) {
    if (v && typeof v === 'string') { try { return JSON.parse(v); } catch (e) { return null; } }
    return v && typeof v === 'object' ? v : null;
}
// Working window for a resource on a weekday (minutes). null => off all day.
function workRange(hours, dayIso, branchId) {
    let base;
    if (!hours || typeof hours !== 'object') base = { from: DAY_START, to: DAY_END };
    else {
        const slot = hours[WD_KEY[isoToLocalDay(dayIso).getDay()]];
        if (!slot || slot.enabled === false) return null;
        const p = (s) => { const [hh, mm] = String(s || '').split(':').map(Number); return (hh || 0) * 60 + (mm || 0); };
        const from = slot.from ? p(slot.from) : DAY_START, to = slot.to ? p(slot.to) : DAY_END;
        base = to > from ? { from, to } : null;
    }
    return clampToClinic(base, branchId, dayIso);   // WORKING_HOURS_CLINIC_BOUND_V1 — bound by clinic hours
}
const pxPerMin = (step) => (step <= 10 ? 16 : step <= 15 ? 22 : 34) / step;

export async function renderRoomCalendar(container, { onNavigate, embedded = false } = {}) {
    const state = {
        resType: 'doctor', napr: '', q: '', step: 15, period: 1,
        dayIso: todayIso(), showCancelled: false,
        doctors: [], rooms: [], appts: [], selected: new Set(), loaded: false,
    };

    clear(container);
    const wrap = h('div', { class: 'fade-in' });
    container.appendChild(wrap);
    // RESCAL_V3 — the Aurora greeting band + view tabs sit above the calendar
    // (mirrors patients.js; skipped when embedded in a parent that draws its own).
    if (!embedded) wrap.appendChild(registrarHeader({ active: 'appointments', onNavigate }));
    const root = h('div', { class: 'rcal' });
    wrap.appendChild(root);

    // ---- data ----
    // EASYMED_REVIEW clinical-visits-queue-6 — календарь читает то, что есть в
    // базе. Прежде он брал branches.name_ru, floors.branch_id, rooms.code/
    // room_type/working_hours/department_id, users.branch_id, visits.service_id/
    // room_id — таких колонок нет, каждый запрос отвечал 400 «unknown column», и
    // календарь был пуст: ни врачей, ни кабинетов, ни записей.
    // Модель базы: визит — ДЕНЬ пациента (DAY_VISIT_V1), запись — строки услуг
    // визита (visit_services) с врачом и временем scheduled_at. Своего кабинета у
    // записи нет — кабинет у врача (users.room_id), поэтому «Кабинеты» показывают
    // записи врачей, что в нём принимают.
    async function loadResources() {
        let doctors = [], rooms = [];
        await loadClinicHours();   // WORKING_HOURS_CLINIC_BOUND_V1
        const cid = (window.CLINIC && window.CLINIC.id) || null;   // M1 — scope to this clinic (super-admin JWT passes RLS everywhere)
        try {
            const [rms, docs] = await Promise.all([
                supabase.from('rooms').select('id, name, floor_id').eq('company_id', cid).eq('active', true).order('name', { ascending: true }),
                supabase.from('users').select('id, full_name, specialty, role, working_hours, is_doctor, room_id').eq('company_id', cid).eq('active', true).order('full_name', { ascending: true }),
            ]);
            for (const r of [rms, docs]) if (r && r.error) console.warn('[rcal] resources', r.error.message);
            doctors = ((docs && docs.data) || []).filter(u => Number(u.is_doctor) === 1 || (u.role || '').toLowerCase() === 'doctor' || (u.specialty || '').trim())   // ADMIN_DOCTOR_LIST_V1
                .map(u => ({ id: u.id, name: u.full_name || '—', spec: u.specialty || 'врач', napr: u.specialty || '—', branch: '', branchId: null, hours: parseHours(u.working_hours), roomId: u.room_id || null }));
            rooms = ((rms && rms.data) || []).map(r => {
                const sitting = doctors.filter(d => d.roomId === r.id).map(d => d.name);
                return { id: r.id, name: r.name || '—', spec: sitting.length ? sitting.join(', ') : 'кабинет', napr: '', branch: '', branchId: null, hours: null };
            });
        } catch (e) { console.warn('[rcal] resources', e.message); }
        state.doctors = doctors; state.rooms = rooms;
    }
    async function loadAppts() {
        const start = isoToLocalDay(state.dayIso);
        const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + state.period);
        const endIso = dateToIso(end);
        // Строка услуги приходит со своим визитом, а время у неё своё — окно
        // визитов шире на сутки с каждой стороны, лишнее отсекается по дню записи.
        const qFrom = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 1);
        const qTo = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
        let visits = [], lines = [];
        try {
            const cid = (window.CLINIC && window.CLINIC.id) || null;   // M1
            const { data, error } = await supabase.from('visits')
                .select('id, patient_id, doctor_id, visit_date, duration_minutes, status')
                .eq('company_id', cid)
                .gte('visit_date', qFrom.toISOString()).lt('visit_date', qTo.toISOString())
                .order('visit_date', { ascending: true });
            if (error) throw error;
            visits = data || [];
            if (visits.length) {
                const r = await supabase.from('visit_services')
                    .select('id, visit_id, doctor_id, quantity, status, scheduled_at, clinic_item_id, services(name, duration_minutes), consultation_types(name)')
                    .in('visit_id', visits.map(v => v.id));
                if (r.error) throw r.error;
                lines = r.data || [];
            }
        } catch (e) { console.warn('[rcal] visits', e.message); }
        const pids = [...new Set(visits.map(v => v.patient_id).filter(Boolean))];
        const pn = pids.length ? await supabase.from('patients').select('id, full_name, first_name, last_name, phone').in('id', pids) : { data: [] };
        const pm = {}, ph = {};
        for (const r of ((pn && pn.data) || [])) { pm[r.id] = r.full_name || [r.last_name, r.first_name].filter(Boolean).join(' ') || '—'; ph[r.id] = r.phone || ''; }
        const linesOf = {};
        for (const l of lines) {
            if (l.clinic_item_id) continue;   // выданный товар — не запись в расписании
            (linesOf[l.visit_id] || (linesOf[l.visit_id] = [])).push(l);
        }
        const roomOf = (docId) => { const d = state.doctors.find(x => x.id === docId); return d ? d.roomId : null; };
        // Блок календаря — строки визита у одного врача на одно время (мастер с
        // выбранным врачом пишет все услуги на один слот). Визит без услуг
        // (запись из «Визитов») — сам по себе блок.
        const appts = [];
        for (const v of visits) {
            const ls = linesOf[v.id] || [];
            const groups = new Map();
            if (!ls.length) groups.set('', { when: v.visit_date, doctorId: v.doctor_id ?? null, lineIds: [], names: [], dur: 0 });
            for (const l of ls) {
                const when = l.scheduled_at || v.visit_date;
                const doctorId = l.doctor_id ?? null;
                const k = doctorId + '|' + when;
                const g = groups.get(k) || { when, doctorId, lineIds: [], names: [], dur: 0 };
                g.lineIds.push(l.id);
                const nm = (l.services && l.services.name) || (l.consultation_types && l.consultation_types.name) || '';
                if (nm) g.names.push(nm);
                g.dur += (Number(l.services && l.services.duration_minutes) || 30) * (Number(l.quantity) || 1);
                groups.set(k, g);
            }
            const whole = groups.size === 1;   // блок — весь визит: двигается и визит, длительность — визита
            let i = 0;
            for (const g of groups.values()) {
                const dt = new Date(g.when);
                appts.push({ id: v.id + ':' + (i++), visitId: v.id, lineIds: g.lineIds, whole,
                    patientId: v.patient_id, doctorId: g.doctorId, roomId: roomOf(g.doctorId),
                    date: dateToIso(dt), start: minutesOfLocal(dt),
                    dur: whole ? (Number(v.duration_minutes) || g.dur || 30) : (g.dur || 30),
                    patient: pm[v.patient_id] || '—', phone: ph[v.patient_id] || '', service: g.names.join(', '), status: mapStatus(v.status) });
            }
        }
        state.appts = appts.filter(a => a.date >= state.dayIso && a.date < endIso);
    }

    // RCAL_UNASSIGNED_V1 — confirmed Symptex requests carry no room (and no-doctor
    // accepts carry no doctor), so a strictly doctor/room-laned grid would hide them.
    // A synthetic «Не назначено» lane catches visits with no matching resource so the
    // registrator always sees them and can drag one onto a doctor/room to assign it.
    const UNASSIGNED_ID = '__unassigned__';
    const UNASSIGNED = { id: UNASSIGNED_ID, name: 'Не назначено', spec: 'ждут назначения', napr: '', branch: '', hours: null };
    const resources = () => [UNASSIGNED, ...(state.resType === 'doctor' ? state.doctors : state.rooms)];
    const filteredRail = () => {
        const ql = state.q.trim().toLowerCase();
        return resources().filter(r => (!state.napr || r.napr === state.napr) && (!ql || (r.name + ' ' + r.spec).toLowerCase().includes(ql)));
    };
    function defaultSelect() {
        state.selected = new Set(filteredRail().slice(0, 6).map(r => r.id));
    }
    const doctorName = (id) => (state.doctors.find(d => d.id === id) || {}).name || '';
    const roomName   = (id) => (state.rooms.find(r => r.id === id) || {}).name || '';
    // Полоса блока — строкой, как dataset.res у полосы (сравнение 5 !== '5' считало
    // любой перенос сменой врача). Без врача / кабинета — «Не назначено».
    const resKeyOf = (a) => { const v = state.resType === 'doctor' ? a.doctorId : a.roomId; return v == null ? UNASSIGNED_ID : String(v); };

    // EASYMED_REVIEW clinical-visits-queue-6 — перенос (время, день, врач) — на
    // сервере, move_booking: время строки услуги браузер не пишет, а визит едет
    // вместе со строками, только если блок — весь визит.
    async function moveAppt(a, { dayIso, startMin, doctorId }) {
        const d = isoToLocalDay(dayIso); d.setHours(Math.floor(startMin / 60), startMin % 60, 0, 0);
        const args = { visit_id: a.visitId, visit_service_ids: a.lineIds, start: d.toISOString() };
        if (doctorId !== undefined) args.doctor_id = doctorId;
        const { error } = await supabase.rpc('move_booking', args);
        if (error) throw new Error(tr(error.message || String(error)));
    }
    async function setApptDuration(a, dur) {
        const { error } = await supabase.from('visits').update({ duration_minutes: dur }).eq('id', a.visitId);
        if (error) throw error;
    }

    // ---- booking + open ----
    function bookAt(res, dayIso, min) {
        if (res.id === UNASSIGNED_ID) { toast('Перетащите запись на врача или кабинет, чтобы её назначить.', 'info'); return; }   // RCAL_UNASSIGNED_V1
        const d = isoToLocalDay(dayIso); d.setHours(Math.floor(min / 60), min % 60, 0, 0);
        openServicePickerModal({
            calculator: true,
            roomId: state.resType === 'room' ? res.id : null,
            lockedDoctor: state.resType === 'doctor' ? { id: res.id, name: res.name, spec: res.spec } : null,   // CATALOG_WIZARD_V1
            scheduledISO: d.toISOString(),
            onCreatePatient: () => { if (onNavigate) onNavigate('registration'); },
            onBooked: () => { reloadAndRepaint(); },   // BOOK_WIZARD_V1 — show the new booking immediately
        });
    }
    async function openCard(a) {
        if (!a.patientId) { toast('У записи нет пациента.', 'info'); return; }
        try { const p = await loadPatientById(a.patientId); if (p && onNavigate) onNavigate('patient-card', p); else toast('Не удалось открыть карту.', 'fail'); }
        catch (e) { toast('Не удалось открыть карту.', 'fail'); }
    }

    // ---- appointment modal: details + live status pills (Aurora ApptModal) ----
    async function setApptStatus(a, bucket) {
        const raw = BUCKET_RAW[bucket];
        if (!raw) return false;
        const { error } = await supabase.from('visits').update({ status: raw }).eq('id', a.visitId);
        if (error) {
            if (/check|constraint/i.test(error.message || '')) {
                toast(`Статус «${STATUS_META[bucket].label}» не разрешён БД — примените миграцию 008_visit_statuses.sql.`, 'fail');
            } else toast('Не удалось изменить статус: ' + error.message, 'fail');
            return false;
        }
        a.status = bucket;
        return true;
    }
    function openApptModal(a) {
        const overlay = h('div', { class: 'modal', style: { zIndex: '140' } });
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc); reloadAndRepaint(); };
        const onEsc = (e) => { if (e.key === 'Escape') close(); };
        overlay.appendChild(h('div', { class: 'modal-backdrop', onclick: close }));

        const pillsBox = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } });
        function paintPills() {
            clear(pillsBox);
            for (const k of SETTABLE) {
                const m = STATUS_META[k];
                pillsBox.appendChild(h('button', { class: 'rcal-stbtn' + (a.status === k ? ' on' : ''), type: 'button',
                    onclick: async (ev) => { ev.currentTarget.disabled = true; const ok = await setApptStatus(a, k); if (ok) { toast('Статус: ' + m.label); paintPills(); } else ev.currentTarget.disabled = false; } },
                    h('span', { class: 'rcal-dot', style: { background: m.color } }), m.label));
            }
        }
        paintPills();

        // SYMPTEX_REQUESTED — a Symptex booking lands as «Заявка»; the registrar confirms
        // (requested->scheduled) or rejects (->cancelled) it here. Reuses setApptStatus.
        const requestedBanner = (a.status === 'requested') ? h('div', { style: { background: 'var(--purple-50, #f5f3ff)', border: '1px solid var(--purple-200, #ddd6fe)', borderRadius: '10px', padding: '11px 12px', margin: '0 0 14px' } },
            h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '8px' } },
                h('span', { class: 'rcal-dot', style: { background: 'var(--purple-700)' } }),
                h('div', { style: { fontWeight: 700, fontSize: '13px', color: 'var(--purple-700)' } }, 'Заявка из Symptex')),
            h('div', { class: 'muted', style: { fontSize: '12px', marginBottom: '10px' } }, 'Пациент записался через Symptex. Подтвердите запись, чтобы зафиксировать слот, или отклоните её.'),
            h('div', { class: 'row', style: { gap: '8px' } },
                h('button', { class: 'btn btn-primary', onclick: async (ev) => {
                    const btn = ev.currentTarget;   // после await у события currentTarget уже null
                    btn.disabled = true;
                    try {
                        // #14 — confirm must ASSIGN, not just flip status (mirror requests-inbox REQ_CONFIRM_ASSIGN_V1).
                        // A doctor-less, room-less 'scheduled' visit is unroutable in the cabinet / nurse queue.
                        if (!docSel.value && !a.roomId) { toast('Назначьте врача (или кабинет), чтобы подтвердить запись.', 'fail'); btn.disabled = false; return; }
                        if (!(dateInp.value || a.date) || !(timeInp.value || fmtHM(a.start))) { toast('Укажите дату и время приёма.', 'fail'); btn.disabled = false; return; }
                        await saveEdits();
                        if (!(await setApptStatus(a, 'planned'))) { btn.disabled = false; return; }
                        toast('Запись подтверждена'); close();
                    } catch (e) { toast('Не удалось подтвердить: ' + (e.message || e), 'fail'); btn.disabled = false; }
                } }, 'Подтвердить'),
                h('button', { class: 'btn', style: { color: 'var(--crit-700)' }, onclick: async (ev) => { ev.currentTarget.disabled = true; const ok = await setApptStatus(a, 'cancelled'); if (ok) { toast('Заявка отклонена'); close(); } else ev.currentTarget.disabled = false; } }, 'Отклонить'))) : null;

        const row = (label, value) => h('div', { class: 'row', style: { gap: '10px', padding: '7px 0', borderBottom: '1px solid var(--ink-50)', fontSize: '13px', alignItems: 'baseline' } },
            h('span', { class: 'muted', style: { flex: '0 0 110px', fontSize: '12px' } }, label),
            h('span', { style: { fontWeight: 500 } }, value || '—'));
        // RCAL_EDIT_V1 — editable doctor / date / time (status stays the pills below).
        // EASYMED_REVIEW clinical-visits-queue-6 — услугу здесь не меняют: это строка
        // счёта (visits.service_id в базе нет). Длительность — у визита целиком;
        // у части визита её задают услуги.
        const _ecss = { fontSize: '13px', padding: '7px 9px', border: '1px solid var(--ink-200, #e2e8f0)', borderRadius: '8px', background: '#fff', color: 'var(--ink-800, #1e293b)', width: '100%', boxSizing: 'border-box' };
        const docSel = h('select', { class: 'rcal-edit', style: _ecss },
            h('option', { value: '' }, '— без врача —'),
            ...(state.doctors || []).map(d => h('option', Object.assign({ value: d.id }, String(d.id) === String(a.doctorId) ? { selected: true } : {}), (d.name || '—') + (d.spec ? ' · ' + d.spec : ''))));
        const dateInp = h('input', { type: 'date', class: 'rcal-edit', style: _ecss, value: a.date });
        const timeInp = h('input', { type: 'time', class: 'rcal-edit', style: Object.assign({}, _ecss, { width: '120px' }), value: fmtHM(a.start) });
        const durInp = h('input', { type: 'number', min: '5', step: '5', class: 'rcal-edit', style: Object.assign({}, _ecss, { width: '90px' }), value: String(a.dur),
            disabled: a.whole ? null : true, title: a.whole ? null : 'Длительность этой записи задают её услуги.' });
        async function saveEdits() {
            const dv = dateInp.value || a.date, tv = timeInp.value || fmtHM(a.start);
            const [hh, mi] = tv.split(':').map(Number);
            const startMin = (hh || 0) * 60 + (mi || 0);
            const newDoc = docSel.value ? Number(docSel.value) : null;
            const docChanged = String(newDoc ?? '') !== String(a.doctorId ?? '');
            if (dv !== a.date || startMin !== a.start || docChanged) {
                await moveAppt(a, { dayIso: dv, startMin, doctorId: docChanged ? newDoc : undefined });
            }
            const dur = Math.max(5, parseInt(durInp.value, 10) || a.dur);
            if (a.whole && dur !== a.dur) await setApptDuration(a, dur);
        }
        const editRow = (label, control) => h('div', { style: { padding: '8px 0', borderBottom: '1px solid var(--ink-50)' } },
            h('div', { class: 'muted', style: { fontSize: '11px', marginBottom: '4px' } }, label), control);

        overlay.appendChild(h('div', { class: 'modal-card', style: { width: '480px', maxWidth: 'calc(100vw - 32px)' } },
            h('header', { class: 'modal-head' },
                h('h2', null, Icon('Calendar', { size: 16 }), ' Запись'),
                h('button', { class: 'modal-close', onclick: close }, '×')),
            h('div', { class: 'modal-body' },
                requestedBanner,
                h('div', { class: 'row', style: { gap: '11px', alignItems: 'center', marginBottom: '12px' } },
                    Avatar({ initials: initials(a.patient), color: avColor(a.patientId || a.patient) }),
                    h('div', { style: { minWidth: 0 } },
                        h('div', { style: { fontWeight: 700, fontSize: '14px' } }, a.patient),
                        a.phone ? h('div', { class: 'muted', style: { fontSize: '12px' } }, a.phone) : null)),
                row('Услуга', a.service),
                editRow('Врач', docSel),
                a.roomId ? row('Кабинет', roomName(a.roomId)) : null,
                editRow('Дата', dateInp),
                editRow('Время и длительность', h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, timeInp, durInp, h('span', { class: 'muted', style: { fontSize: '12px' } }, 'мин'))),
                h('div', { style: { fontWeight: 700, fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ink-500)', margin: '14px 0 8px' } }, 'Статус приёма'),
                pillsBox,
                h('div', { class: 'muted', style: { fontSize: '11.5px', marginTop: '12px' } },
                    'Перетащите запись в сетке, чтобы перенести время, день или ресурс.')),
            h('footer', { class: 'modal-foot' },
                h('button', { class: 'btn', style: { color: 'var(--crit-700)' }, onclick: async (ev) => {
                    ev.currentTarget.disabled = true;
                    const ok = await setApptStatus(a, 'cancelled');
                    if (ok) { toast('Запись отменена'); close(); } else ev.currentTarget.disabled = false;
                } }, 'Отменить запись'),
                h('span', { class: 'grow' }),
                h('button', { class: 'btn btn-outline', onclick: () => { overlay.remove(); document.removeEventListener('keydown', onEsc); openCard(a); } },
                    Icon('ID', { size: 13 }), ' Карта пациента'),
                h('button', { class: 'btn btn-primary', onclick: async (ev) => {
                    const btn = ev.currentTarget;
                    btn.disabled = true;
                    try {
                        await saveEdits();
                        toast('Запись сохранена'); close();
                    } catch (e2) { toast('Не удалось сохранить: ' + (e2.message || e2), 'fail'); btn.disabled = false; }
                } }, 'Готово'))));
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onEsc);
    }

    // ---- hover tooltip (Aurora .cal-tip) ----
    let _tipEl = null;
    function hideTip() { if (_tipEl) { _tipEl.remove(); _tipEl = null; } }
    function showTip(a, rect) {
        hideTip();
        if (_drag) return;
        const m = STATUS_META[a.status] || STATUS_META.planned;
        const line = (icon, text) => h('div', { class: 'row', style: { gap: '7px', fontSize: '12px', alignItems: 'baseline' } },
            h('span', { style: { color: 'var(--ink-400)', flex: '0 0 14px' } }, Icon(icon, { size: 12 })), h('span', null, text));
        _tipEl = h('div', { class: 'rcal-tip' },
            h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', marginBottom: '6px' } },
                h('span', { style: { fontWeight: 700, fontSize: '12.5px', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, a.patient),
                h('span', { class: 'rcal-tip-st' }, h('span', { class: 'rcal-dot', style: { background: m.color } }), m.label)),
            line('Clock', `${fmtHM(a.start)}–${fmtHM(a.start + a.dur)} · ${a.dur} мин`),
            a.service ? line('Doc', a.service) : null,
            a.phone ? line('Phone', a.phone) : null,
            a.doctorId ? line('Stethoscope', doctorName(a.doctorId)) : null,
            state.period > 1 ? line('Calendar', ruDay(a.date)) : null,
            h('div', { class: 'muted', style: { fontSize: '10.5px', marginTop: '6px' } }, 'Клик — детали · тяни — перенести'));
        document.body.appendChild(_tipEl);
        const tw = 270;
        let left = rect.right + 8;
        if (left + tw > window.innerWidth - 8) left = rect.left - tw - 8;
        _tipEl.style.left = Math.max(8, left) + 'px';
        _tipEl.style.top = Math.max(8, Math.min(rect.top, window.innerHeight - 220)) + 'px';
    }

    // ---- drag to move / resize (Aurora; snaps to step, commits to visits) ----
    let _drag = null;
    function startDrag(e, a, el, mode) {
        e.preventDefault(); e.stopPropagation();
        hideTip();
        const ppm = pxPerMin(state.step);
        const lanes = [...gridWrapEl.querySelectorAll('.rcal-lane')].map(L => ({ el: L, rect: L.getBoundingClientRect(), res: L.dataset.res, day: L.dataset.day }));
        _drag = { a, el, mode, ppm, lanes, startY: e.clientY, startX: e.clientX,
            origStart: a.start, origDur: a.dur, curStart: a.start, curDur: a.dur,
            curRes: resKeyOf(a), curDay: a.date, moved: false };
        document.addEventListener('mousemove', onDragMove);
        document.addEventListener('mouseup', onDragUp);
    }
    function onDragMove(e) {
        const d = _drag; if (!d) return;
        if (!d.moved && Math.abs(e.clientY - d.startY) + Math.abs(e.clientX - d.startX) < 4) return;
        d.moved = true;
        d.el.classList.add('dragging');
        const dMin = Math.round((e.clientY - d.startY) / d.ppm / state.step) * state.step;
        if (d.mode === 'resize') {
            d.curDur = Math.max(state.step, Math.min(d.origDur + dMin, DAY_END - d.curStart));
            d.el.style.height = (d.curDur * d.ppm - 2) + 'px';
            return;
        }
        d.curStart = Math.max(DAY_START, Math.min(d.origStart + dMin, DAY_END - d.origDur));
        d.el.style.top = ((d.curStart - DAY_START) * d.ppm) + 'px';
        const lane = d.lanes.find(L => e.clientX >= L.rect.left && e.clientX < L.rect.right);
        if (lane && (lane.res !== d.curRes || lane.day !== d.curDay)) {
            d.curRes = lane.res; d.curDay = lane.day;
            lane.el.appendChild(d.el);   // carry the block into the target lane
        }
    }
    async function onDragUp() {
        const d = _drag; _drag = null;
        document.removeEventListener('mousemove', onDragMove);
        document.removeEventListener('mouseup', onDragUp);
        if (!d) return;
        d.el.classList.remove('dragging');
        if (!d.moved) { openApptModal(d.a); return; }
        try {
            if (d.mode === 'resize') {
                // Длительность хранится у визита; у части визита её задают услуги.
                if (!d.a.whole) { toast(tr('Длительность этой записи задают её услуги.'), 'info'); reloadAndRepaint(); return; }
                await setApptDuration(d.a, d.curDur);
                toast(`Длительность: ${d.curDur} мин`);
            } else {
                let doctorId;   // undefined — врач прежний
                if (d.curRes !== resKeyOf(d.a)) {
                    // Своего кабинета у записи нет — это кабинет её врача.
                    if (state.resType === 'room') { toast(tr('Кабинет записи — кабинет её врача. Чтобы сменить кабинет, перенесите запись на другого врача.'), 'info'); reloadAndRepaint(); return; }
                    doctorId = d.curRes === UNASSIGNED_ID ? null : Number(d.curRes);   // RCAL_UNASSIGNED_V1 — drop on «Не назначено» clears it
                }
                await moveAppt(d.a, { dayIso: d.curDay, startMin: d.curStart, doctorId });
                toast(`Перенесено: ${ruDay(d.curDay)}, ${fmtHM(d.curStart)}`);
            }
        } catch (e2) {
            toast('Не удалось перенести: ' + (e2.message || e2), 'fail');
        }
        reloadAndRepaint();
    }

    // ---- render: stable shell + repaint of rail-list and grid ----
    let railListEl, gridWrapEl, countEl, naprSelEl, dayLabelEl, dateInputEl, statsEl;

    function repaintRailList() {
        clear(railListEl);
        const list = filteredRail();
        if (countEl) countEl.textContent = String(state.selected.size);
        if (!list.length) { railListEl.appendChild(h('div', { class: 'muted', style: { padding: '16px', fontSize: '12.5px' } }, 'Ничего не найдено')); return; }
        for (const r of list) {
            const on = state.selected.has(r.id);
            railListEl.appendChild(h('label', { class: 'rcal-pick' + (on ? ' on' : '') },
                h('input', { type: 'checkbox', checked: on ? true : null, onchange: () => { if (state.selected.has(r.id)) state.selected.delete(r.id); else state.selected.add(r.id); repaintRailList(); repaintGrid(); } }),
                h('span', { class: 'rcal-av', style: { background: avColor(r.id || r.name) } }, initials(r.name)),
                h('span', { class: 'rcal-pick-tx' },
                    h('span', { class: 'rcal-pick-nm' }, r.name),
                    h('span', { class: 'rcal-pick-sp' }, [r.spec, r.branch].filter(Boolean).join(' · '))),
            ));
        }
    }

    function refreshNaprOptions() {
        if (!naprSelEl) return;
        const naprs = [...new Set(resources().map(r => r.napr).filter(Boolean))];
        clear(naprSelEl);
        naprSelEl.appendChild(h('option', { value: '' }, 'Все направления'));
        for (const n of naprs) naprSelEl.appendChild(h('option', { value: n, selected: n === state.napr ? true : null }, n));
    }

    function mainLabel() {
        const s = isoToLocalDay(state.dayIso);
        if (state.period === 1) return `${RU_WD_L[s.getDay()]}, ${s.getDate()} ${RU_MO[s.getMonth()]} ${s.getFullYear()}`;
        const e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + state.period - 1);
        return `${s.getDate()} ${RU_MO[s.getMonth()]} – ${e.getDate()} ${RU_MO[e.getMonth()]} ${e.getFullYear()}`;
    }
    function shiftDay(n) {
        const d = isoToLocalDay(state.dayIso); d.setDate(d.getDate() + n); state.dayIso = dateToIso(d);
        if (dateInputEl) dateInputEl.value = state.dayIso; if (dayLabelEl) dayLabelEl.textContent = mainLabel();
        reloadAndRepaint();
    }

    function colDays() {
        const s = isoToLocalDay(state.dayIso);
        return Array.from({ length: state.period }, (_, i) => dateToIso(new Date(s.getFullYear(), s.getMonth(), s.getDate() + i)));
    }

    function laneBody(res, dayIso, firstOfDay) {
        const ppm = pxPerMin(state.step);
        const laneH = (DAY_END - DAY_START) * ppm;
        const body = h('div', { class: 'rcal-lane' + (firstOfDay ? ' rcal-dayfirst' : ''), style: { height: laneH + 'px' } });
        body.dataset.res = res.id;
        body.dataset.day = dayIso;
        // RESCAL_V3 — per-slot rows (Aurora): hover affordance + precise click booking.
        const wr = workRange(res.hours, dayIso, res.branchId);
        for (let m = DAY_START; m < DAY_END; m += state.step) {
            const off = !wr || m < wr.from || m >= wr.to;
            body.appendChild(h('div', {
                class: 'rcal-slot' + (off ? ' off' : '') + (m % 60 === 0 ? ' hr' : ''),
                style: { height: (state.step * ppm) + 'px' },
                onclick: () => { if (off) { toast('Вне рабочих часов.', 'info'); return; } bookAt(res, dayIso, m); },
            }));
        }
        // now-line
        if (dayIso === todayIso()) { const nm = minutesOfLocal(new Date()); if (nm >= DAY_START && nm <= DAY_END) body.appendChild(h('div', { class: 'rcal-now', style: { top: ((nm - DAY_START) * ppm) + 'px' } })); }
        // appts
        const _matchRes = (a) => resKeyOf(a) === String(res.id);   // RCAL_UNASSIGNED_V1
        const items = state.appts.filter(a => _matchRes(a) && a.date === dayIso && (state.showCancelled || a.status !== 'cancelled'));
        for (const a of items) {
            const vs = Math.max(a.start, DAY_START), ve = Math.min(a.start + a.dur, DAY_END); if (ve <= vs) continue;
            const meta = STATUS_META[a.status] || STATUS_META.planned;
            const block = h('div', { class: 'rcal-appt' + (a.status === 'cancelled' ? ' rcal-appt-x' : ''),
                style: { top: ((vs - DAY_START) * ppm) + 'px', height: (Math.max((ve - vs) * ppm, 22) - 2) + 'px', borderLeft: `3px solid ${meta.color}` } },
                h('div', { class: 'rcal-appt-t' }, `${fmtHM(a.start)}–${fmtHM(a.start + a.dur)}`),
                h('div', { class: 'rcal-appt-p' }, a.patient),
                a.service ? h('div', { class: 'rcal-appt-s' }, a.service) : null,
                h('div', { class: 'rcal-appt-rs', onmousedown: (e) => startDrag(e, a, block, 'resize') }),
            );
            block.addEventListener('mousedown', (e) => { if (e.target.classList.contains('rcal-appt-rs')) return; startDrag(e, a, block, 'move'); });
            block.addEventListener('mouseenter', () => showTip(a, block.getBoundingClientRect()));
            block.addEventListener('mouseleave', hideTip);
            body.appendChild(block);
        }
        return body;
    }

    function repaintStats() {
        if (!statsEl) return;
        const a = state.appts || [];
        const by = (st) => a.filter(x => x.status === st).length;
        const cards = [
            ['Всего', a.filter(x => x.status !== 'cancelled').length, 'var(--ink-700, #334155)'],
            ['Заявки', by('requested'), STATUS_META.requested.color],
            ['Запланировано', by('planned') + by('confirmed'), STATUS_META.confirmed.color],
            ['Пришли', by('arrived'), STATUS_META.arrived.color],
            ['Завершено', by('done'), STATUS_META.done.color],
            ['Не пришли', by('noshow'), STATUS_META.noshow.color],
            ['Отменено', by('cancelled'), STATUS_META.cancelled.color],
        ];
        clear(statsEl);
        for (const [label, n, color] of cards) {
            statsEl.appendChild(h('div', { style: { padding: '9px 14px', border: '1px solid var(--ink-100, #e2e8f0)', borderRadius: '12px', background: 'var(--surface, #fff)', minWidth: '76px', textAlign: 'center' } },
                h('div', { style: { fontSize: '20px', fontWeight: 700, color: color } }, String(n)),
                h('div', { style: { fontSize: '11px', color: 'var(--ink-400, #64748b)', marginTop: '1px' } }, label)));
        }
    }

    function repaintGrid() {
        if (statsEl) repaintStats();
        hideTip();
        clear(gridWrapEl);
        const sel = resources().filter(r => state.selected.has(r.id));
        if (!sel.length) { gridWrapEl.appendChild(h('div', { class: 'empty', style: { padding: '60px 20px' } }, `Выберите ${state.resType === 'doctor' ? 'врачей' : 'кабинеты'} слева, чтобы увидеть расписание.`)); return; }
        const days = colDays();
        const ppm = pxPerMin(state.step), laneH = (DAY_END - DAY_START) * ppm;
        const cols = [];
        for (const dayIso of days) sel.forEach((res, ri) => cols.push({ res, dayIso, firstOfDay: ri === 0 && state.period > 1 }));
        const grid = h('div', { class: 'rcal-grid', style: { gridTemplateColumns: `52px repeat(${cols.length}, minmax(150px, 1fr))` } });
        // header row
        const head = h('div', { class: 'rcal-headrow', style: { gridTemplateColumns: `52px repeat(${cols.length}, minmax(150px, 1fr))` } });
        head.appendChild(h('div', { class: 'rcal-corner' }));
        for (const c of cols) {
            const n = state.appts.filter(a => resKeyOf(a) === String(c.res.id) && a.date === c.dayIso && (state.showCancelled || a.status !== 'cancelled')).length;
            head.appendChild(h('div', { class: 'rcal-colhead' + (c.firstOfDay ? ' rcal-dayfirst' : '') },
                state.period > 1 ? h('div', { class: 'rcal-colday' }, `${RU_WD_S[isoToLocalDay(c.dayIso).getDay()]} ${c.dayIso.slice(8)}.${c.dayIso.slice(5, 7)}`) : null,
                h('div', { class: 'rcal-colhead-in' },
                    h('span', { class: 'rcal-av', style: { background: avColor(c.res.id || c.res.name) } }, initials(c.res.name)),
                    h('div', { class: 'rcal-colhead-tx' },
                        h('div', { class: 'rcal-colnm' }, c.res.name),
                        h('div', { class: 'rcal-colsp' }, [c.res.spec, c.res.branch].filter(Boolean).join(' · '))),
                    h('span', { class: 'rcal-colcnt', title: 'Записей' }, String(n))),
            ));
        }
        // body row: time + lanes
        const bodyRow = h('div', { class: 'rcal-bodyrow', style: { gridTemplateColumns: `52px repeat(${cols.length}, minmax(150px, 1fr))` } });
        const timeCol = h('div', { class: 'rcal-timecol', style: { height: laneH + 'px' } });
        for (let m = DAY_START; m <= DAY_END; m += 60) timeCol.appendChild(h('div', { class: 'rcal-tlabel', style: { top: ((m - DAY_START) * ppm) + 'px' } }, fmtHM(m)));
        bodyRow.appendChild(timeCol);
        for (const c of cols) bodyRow.appendChild(laneBody(c.res, c.dayIso, c.firstOfDay));
        grid.appendChild(head); grid.appendChild(bodyRow);
        gridWrapEl.appendChild(grid);
    }

    async function reloadAndRepaint() { await loadAppts(); repaintGrid(); }

    function buildShell() {
        clear(root);
        // ---- left rail ----
        const setResType = (tp) => {
            if (state.resType === tp) return;
            state.resType = tp; state.napr = ''; state.q = '';
            segDocBtn.className = (tp === 'doctor' ? 'on' : '');
            segRoomBtn.className = (tp === 'room' ? 'on' : '');
            if (searchEl) { searchEl.value = ''; searchEl.placeholder = tp === 'doctor' ? 'Поиск врача…' : 'Поиск кабинета…'; }
            defaultSelect(); refreshNaprOptions(); repaintRailList(); repaintGrid();
        };
        const segDocBtn = h('button', { class: state.resType === 'doctor' ? 'on' : '', onclick: () => setResType('doctor') }, Icon('Stethoscope', { size: 14 }), ' Врачи');
        const segRoomBtn = h('button', { class: state.resType === 'room' ? 'on' : '', onclick: () => setResType('room') }, Icon('Grid', { size: 14 }), ' Кабинеты');
        const seg = h('div', { class: 'segmented rcal-railseg' }, segDocBtn, segRoomBtn);
        naprSelEl = h('select', { class: 'rcal-sel', onchange: (e) => { state.napr = e.target.value; repaintRailList(); } });
        const searchEl = h('input', { class: 'rcal-search', type: 'search', placeholder: state.resType === 'doctor' ? 'Поиск врача…' : 'Поиск кабинета…', oninput: (e) => { state.q = e.target.value; repaintRailList(); } });
        countEl = h('span', { class: 'rcal-cnt' }, '0');
        const acts = h('div', { class: 'rcal-acts' },
            h('button', { class: 'rcal-link', type: 'button', onclick: () => { for (const r of filteredRail()) state.selected.add(r.id); repaintRailList(); repaintGrid(); } }, 'Выбрать все'),
            h('button', { class: 'rcal-link', type: 'button', onclick: () => { state.selected.clear(); repaintRailList(); repaintGrid(); } }, 'Очистить'),
            countEl);
        railListEl = h('div', { class: 'rcal-list' });
        const rail = h('div', { class: 'rcal-rail' }, seg, naprSelEl, h('div', { class: 'rcal-search-w' }, Icon('Search', { size: 14 }), searchEl), acts, railListEl);

        // ---- main ----
        dateInputEl = h('input', { type: 'date', class: 'rcal-date', value: state.dayIso, onchange: (e) => { if (e.target.value) { state.dayIso = e.target.value; dayLabelEl.textContent = mainLabel(); reloadAndRepaint(); } } });
        dayLabelEl = h('span', { class: 'rcal-daylabel' }, mainLabel());
        const periodSeg = h('div', { class: 'segmented rcal-period' }, ...[[1, 'День'], [2, '2 дня'], [3, '3 дня'], [7, 'Неделя']].map(([n, l]) =>
            h('button', { class: state.period === n ? 'on' : '', onclick: (e) => { state.period = n; dayLabelEl.textContent = mainLabel(); for (const b of e.currentTarget.parentElement.children) b.classList.remove('on'); e.currentTarget.classList.add('on'); reloadAndRepaint(); } }, l)));
        const stepSel = h('select', { class: 'rcal-sel', onchange: (e) => { state.step = Number(e.target.value); repaintGrid(); } },
            ...[[10, 'Шаг 10 мин'], [15, 'Шаг 15 мин'], [30, 'Шаг 30 мин']].map(([v, l]) => h('option', { value: v, selected: v === state.step ? true : null }, l)));
        const cancelChk = h('label', { class: 'rcal-chk' }, h('input', { type: 'checkbox', onchange: (e) => { state.showCancelled = e.target.checked; repaintGrid(); } }), ' Отменённые');
        const toolbar = h('div', { class: 'rcal-toolbar' },
            h('div', { class: 'rcal-nav' },
                h('button', { class: 'btn btn-outline btn-sm', title: 'Назад', onclick: () => shiftDay(-state.period) }, Icon('ChevronLeft', { size: 15 })),
                h('button', { class: 'btn btn-outline btn-sm', onclick: () => { state.dayIso = todayIso(); dateInputEl.value = state.dayIso; dayLabelEl.textContent = mainLabel(); reloadAndRepaint(); } }, 'Сегодня'),
                h('button', { class: 'btn btn-outline btn-sm', title: 'Вперёд', onclick: () => shiftDay(state.period) }, Icon('ChevronRight', { size: 15 })),
                dateInputEl, dayLabelEl),
            h('div', { class: 'rcal-tools' }, periodSeg, stepSel, cancelChk));
        const legend = h('div', { class: 'rcal-legend' },
            ...Object.keys(STATUS_META).map(k => h('span', { class: 'rcal-leg' }, h('span', { class: 'rcal-dot', style: { background: STATUS_META[k].color } }), STATUS_META[k].label)),
            h('span', { class: 'rcal-leg' }, h('span', { class: 'rcal-leg-off' }), 'вне приёма'));
        gridWrapEl = h('div', { class: 'rcal-gridwrap' });
        statsEl = h('div', { class: 'rcal-stats', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', margin: '0 0 12px' } });
        const main = h('div', { class: 'rcal-main' }, toolbar, statsEl, legend, gridWrapEl);

        root.appendChild(h('div', { class: 'rcal-page' }, rail, main));
        refreshNaprOptions();
        repaintRailList();
        repaintGrid();
    }

    // initial
    root.appendChild(h('div', { class: 'empty', style: { padding: '50px' } }, 'Загрузка…'));
    await loadResources();
    defaultSelect();
    await loadAppts();
    state.loaded = true;
    buildShell();
}
