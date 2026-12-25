// Settings → «Зарплата врачей» (DOCTOR_PAY_BULK_V1). Bulk-set the doctor share (%)
// across several services at once. Doctor pay reads users.service_rates (the
// doctor_prices/doctor_referral_bonuses tables were removed — DOCTOR_PAY_CONSOLIDATE_V1).
//   • Все врачи     → sets the % in the service_rates of every doctor who performs
//                     the service (has it in their card).
//   • Выбранные врачи → writes/adds the % into the selected doctors' service_rates only.
//
// PAYROLL_V1 — the screen saved nothing. It read and wrote services.default_doctor_percent,
// a column that exists neither in the database nor in schema-registry (/api/db answered
// 400 «unknown column», so even the services list came back empty), and wrote the doctors'
// rates through /api/db users, which nobody may write. The pay maths has no per-service
// default either (reports.js ITEM_PCT_SQL: the doctor's rate for the service, else the
// doctor's own default), so «Все врачи» now means what its subtitle promised: every doctor
// who performs the service. Rates are saved through PATCH /api/users/:id (admin, the same
// validation as the employee card), with the canonical `pct` key — the server reads
// `percentage` only when `pct` is absent, so the old key was silently ignored. An own price stays.
//
// After review: a fixed per-unit rate (`fix`) is never changed silently — it is counted
// apart in the summary («фикс: N врачей»), skipped, and the toast says so. Each doctor's
// card is re-read just before that doctor's PATCH, so a card edit made meanwhile is not
// reverted. A row in «Ставки врачей» (doctor_rates) still applies — the pay maths takes
// the larger % (reports.js, MAX(percent)) — so the toast warns about it. A failure
// part-way says how many were done («Применено к {k} из {n}») and the list repaints.
import { h, Icon, PageHead, toast, clear } from '../ui.js';
import { supabase } from '../../supabase.js';
import { tr } from '../i18n.js';

const cid = () => { try { return window.easymed?.state?.user?.company_id || null; } catch (e) { return null; } };
const fmt = (key, vars) => tr(key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
const asArr = (v) => (Array.isArray(v) ? v : []);
// The entry for a service with this %: canonical key, no fixed rate; price and branches stay.
const withPct = (r, pct) => {
    const out = { ...r, service_id: Number(r.service_id), pct, branches: asArr(r.branches) };
    delete out.percentage; delete out.fix;
    return out;
};
const pctOf = (r) => Number(r.pct !== undefined ? r.pct : r.percentage) || 0;
// Fixed sum per unit: when set, the % does not apply to the service (reports.js ITEM_FEE_SQL).
const isFix = (r) => r.fix !== undefined && r.fix !== null && r.fix !== '' && Number.isFinite(Number(r.fix));

// What applying `pct` to `svcIds` does to one doctor's rates: the new list, whether it
// changed, and whether a fixed rate was left alone. `add` — append missing services.
function planRates(current, svcIds, pct, add) {
    const rates = asArr(current).map(r => ({ ...r }));
    let changed = false, fixKept = false;
    for (let i = 0; i < rates.length; i++) {
        if (!svcIds.includes(Number(rates[i].service_id))) continue;
        if (isFix(rates[i])) { fixKept = true; continue; }
        rates[i] = withPct(rates[i], pct); changed = true;
    }
    if (add) {
        for (const sid of svcIds) {
            if (rates.some(r => Number(r.service_id) === sid)) continue;
            // DOCTOR_OWN_PRICE_V1 — no `price` key: this screen sets the
            // doctor's SHARE, not their price. Seeding price:0 here would
            // read as a real own price of zero and bill the service free.
            rates.push({ service_id: sid, pct, branches: [] });
            changed = true;
        }
    }
    return { rates, changed, fixKept };
}

// The doctor's card as it is now — read right before writing it.
async function freshRates(doc) {
    const { data, error } = await supabase.from('users').select('id, service_rates').eq('id', doc.id).maybeSingle();
    if (error) throw new Error(error.message || String(error));
    return asArr(data && data.service_rates);
}

// PATCH /api/users/:id — the admin-only route that validates rates (parseRates).
async function saveRates(doc, rates) {
    const res = await fetch('/api/users/' + doc.id, {
        method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service_rates: rates }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((json.error && json.error.message) || ('Request failed (' + res.status + ')'));
    doc.service_rates = asArr(json.user && json.user.service_rates);
}

export async function renderDoctorPay(container) {
    clear(container);
    const root = h('div', { class: 'fade-in' });
    container.appendChild(root);
    root.appendChild(PageHead({
        title: 'Зарплата врачей — доля от услуг',
        subtitle: 'Массово задайте долю врача (%) сразу по нескольким услугам. «Все врачи» — всем врачам, которые выполняют услугу; «Выбранные врачи» — только им (услуга добавится в их карточку).',
    }));

    const c = cid();
    const loading = h('div', { class: 'muted', style: { padding: '16px' } }, 'Загрузка…');
    root.appendChild(loading);

    let services = [], doctors = [];
    try {
        let qs = supabase.from('services').select('id, name, active').eq('active', true).order('name');
        if (c) qs = qs.eq('company_id', c);
        const { data } = await qs; services = data || [];
    } catch (e) { /* fail-soft */ }
    try {
        let qd = supabase.from('users').select('id, full_name, specialty, service_rates').eq('is_doctor', true).eq('active', true).order('full_name');
        if (c) qd = qd.eq('company_id', c);
        const { data } = await qd; doctors = data || [];
    } catch (e) { /* fail-soft */ }
    loading.remove();

    const selSvc = new Set();
    const selDoc = new Set();
    let mode = 'all';

    // ---- 1. services ----
    const svcSearch = h('input', { placeholder: 'Поиск услуги…', style: { width: '100%', marginBottom: '8px' } });
    const svcList = h('div', { style: { maxHeight: '300px', overflowY: 'auto', border: '1px solid var(--ink-200)', borderRadius: '10px', padding: '6px' } });
    // Who performs the service now and at what share — what «Все врачи» will change.
    function performers(sid) {
        const pcts = [];
        let fixN = 0;
        for (const d of doctors) {
            for (const r of asArr(d.service_rates)) {
                if (Number(r.service_id) !== Number(sid)) continue;
                if (isFix(r)) fixN++; else pcts.push(pctOf(r));
            }
        }
        const parts = [];
        if (pcts.length) {
            const lo = Math.min(...pcts), hi = Math.max(...pcts);
            parts.push(fmt('врачей: {n}', { n: pcts.length }) + ' · ' + (lo === hi ? lo + '%' : lo + '–' + hi + '%'));
        }
        if (fixN) parts.push(fmt('фикс: {n} врачей', { n: fixN }));
        return parts.length ? parts.join(' · ') : tr('врачей нет');
    }
    function paintSvc() {
        clear(svcList);
        const t = (svcSearch.value || '').trim().toLowerCase();
        const shown = services.filter(s => !t || (s.name || '').toLowerCase().includes(t));
        if (!shown.length) { svcList.appendChild(h('div', { class: 'muted', style: { padding: '10px' } }, 'Нет услуг.')); return; }
        for (const s of shown) {
            const cb = h('input', { type: 'checkbox' });
            cb.checked = selSvc.has(s.id);
            cb.addEventListener('change', () => { if (cb.checked) selSvc.add(s.id); else selSvc.delete(s.id); updateCount(); });
            svcList.appendChild(h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px', borderRadius: '8px', cursor: 'pointer', fontSize: '13px' } },
                cb, h('span', { style: { flex: 1, minWidth: '0' } }, s.name || '—'),
                h('span', { class: 'muted', style: { fontSize: '11.5px', flex: '0 0 auto' } }, performers(s.id))));
        }
    }
    const selectAllShown = h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => {
        const t = (svcSearch.value || '').trim().toLowerCase();
        for (const s of services) if (!t || (s.name || '').toLowerCase().includes(t)) selSvc.add(s.id);
        paintSvc(); updateCount();
    } }, 'Выбрать все показанные');
    const clearSvc = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { selSvc.clear(); paintSvc(); updateCount(); } }, 'Очистить');
    svcSearch.addEventListener('input', paintSvc);
    paintSvc();

    // ---- 2. percent ----
    const pctInput = h('input', { type: 'number', step: '0.01', min: '0', placeholder: 'напр. 30', style: { width: '160px' } });

    // ---- 3. who ----
    const docList = h('div', { style: { maxHeight: '220px', overflowY: 'auto', border: '1px solid var(--ink-200)', borderRadius: '10px', padding: '6px' } });
    for (const d of doctors) {
        const cb = h('input', { type: 'checkbox' });
        cb.addEventListener('change', () => { if (cb.checked) selDoc.add(d.id); else selDoc.delete(d.id); updateCount(); });
        docList.appendChild(h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px', cursor: 'pointer', fontSize: '13px' } },
            cb, (d.full_name || '—') + (d.specialty ? ' · ' + d.specialty : '')));
    }
    if (!doctors.length) docList.appendChild(h('div', { class: 'muted', style: { padding: '10px' } }, 'В клинике нет врачей.'));
    const docWrap = h('div', { style: { display: 'none', marginTop: '10px' } },
        h('div', { style: { fontSize: '12.5px', fontWeight: '600', margin: '0 0 6px' } }, 'Выберите врачей:'), docList);

    function modeRadio(val, label) {
        const r = h('input', { type: 'radio', name: 'dp-mode', value: val });
        if (val === mode) r.checked = true;
        r.addEventListener('change', () => { if (r.checked) { mode = val; docWrap.style.display = val === 'selected' ? '' : 'none'; updateCount(); } });
        return h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13.5px', marginRight: '18px' } }, r, label);
    }

    const countEl = h('span', { class: 'muted', style: { fontSize: '12.5px' } });
    // DOCTOR_PAY_I18N_V1 — строка с полями, а не склейка кусков: её можно перевести.
    function updateCount() {
        countEl.textContent = mode === 'selected'
            ? fmt('Услуг: {s} · Врачей: {d}', { s: selSvc.size, d: selDoc.size })
            : fmt('Услуг: {s} · Все врачи', { s: selSvc.size });
    }
    updateCount();

    async function apply(ev) {
        const raw = String(pctInput.value == null ? '' : pctInput.value).trim();
        const pct = Number(raw);
        if (!selSvc.size) { toast(tr('Выберите хотя бы одну услугу.'), 'warn'); return; }
        if (raw === '' || !Number.isFinite(pct) || pct < 0) { toast(tr('Укажите долю врача (%).'), 'warn'); pctInput.focus(); return; }
        if (pct > 100) { toast(tr('Доля врача — от 0 до 100%.'), 'warn'); pctInput.focus(); return; }
        if (mode === 'selected' && !selDoc.size) { toast(tr('Выберите хотя бы одного врача.'), 'warn'); return; }
        const svcIds = [...selSvc].map(Number);
        const add = mode === 'selected';
        const targets = mode === 'all' ? doctors : doctors.filter(d => selDoc.has(d.id));
        const planned = targets.filter(d => planRates(d.service_rates, svcIds, pct, add).changed);
        const fixKept = new Set(targets.filter(d => planRates(d.service_rates, svcIds, pct, add).fixKept).map(d => d.id));
        const fixNote = () => (fixKept.size ? ' ' + fmt('Фиксированные ставки за услугу не тронуты — врачей: {n}.', { n: fixKept.size }) : '');
        if (!planned.length) {
            toast(fixKept.size ? fixNote().trim() : tr('Ни у одного врача эти услуги не указаны в карточке.'), 'warn');
            return;
        }
        const btn = ev.currentTarget; btn.disabled = true;
        let done = 0;
        try {
            // «Ставки врачей» — старая таблица: её % по услуге действует наравне с карточкой.
            const { data: legacy } = await supabase.from('doctor_rates').select('doctor_id, service_id, percent, active').eq('active', true);
            const legacyDocs = new Set(asArr(legacy).filter(r => svcIds.includes(Number(r.service_id))).map(r => Number(r.doctor_id)));
            const warned = planned.filter(d => legacyDocs.has(Number(d.id))).length;
            for (const doc of planned) {
                const p = planRates(await freshRates(doc), svcIds, pct, add);
                if (p.fixKept) fixKept.add(doc.id);
                if (p.changed) await saveRates(doc, p.rates);
                done++;
            }
            paintSvc();
            let msg = fmt('Доля {pct}% задана: услуг — {s}, врачей — {d}.', { pct, s: svcIds.length, d: done }) + fixNote();
            if (warned) msg += ' ' + fmt('У {n} врачей есть ставка в «Ставки врачей» — она действует, пока её не изменить там.', { n: warned });
            toast(msg, warned ? 'warn' : 'ok');
        } catch (e) {
            paintSvc();
            toast(fmt('Применено к {k} из {n}', { k: done, n: planned.length }) + ' — ' + tr(String((e && e.message) || e)), 'fail');
        } finally { if (btn && btn.isConnected) btn.disabled = false; }
    }
    const applyBtn = h('button', { class: 'btn btn-primary', onclick: apply }, Icon('Check', { size: 14 }), ' Применить долю');

    root.appendChild(h('div', { class: 'card', style: { padding: '18px', maxWidth: '720px' } },
        h('div', { class: 'field' }, h('label', null, '1. Услуги'), svcSearch),
        h('div', { style: { display: 'flex', gap: '8px', margin: '0 0 8px' } }, selectAllShown, clearSvc),
        svcList,
        h('div', { class: 'field', style: { marginTop: '16px' } }, h('label', null, '2. Доля врача, %'), pctInput),
        h('div', { class: 'field', style: { marginTop: '12px' } }, h('label', null, '3. Применить к'),
            h('div', null, modeRadio('all', 'Все врачи'), modeRadio('selected', 'Выбранные врачи'))),
        docWrap,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', marginTop: '16px', borderTop: '1px solid var(--ink-100)', paddingTop: '14px' } }, applyBtn, countEl),
    ));
}
