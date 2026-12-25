// Document settings + rich template renderer.
//
// Single source of truth for everything the clinic prints. The Documents
// page reads/writes settings here; every "Print" button in the app calls
// `printableSheet({type, data})` which produces a richly-branded sheet
// with the same visual treatment shown in the preview.
//
// Faithful port of the sample design under Documents/src/view-documents.jsx —
// logo + gradient mark, accent section bars with numbered circles,
// InfoBlock paired-key cards, Vital tiles, lab table with indicator bars,
// imaging tiles, rotating circular stamp, signature scribble, QR pattern,
// branded footer.

import { supabase } from '../../supabase.js';
import { currentClinicId } from '../tenant-tables.js';
// TELEGRAM_BOT_V1 — сам рендерер переехал в ../../shared/doc-render.js,
// чтобы его мог импортировать и сервер (Node) для сборки PDF боту.
// Здесь остаётся то, что без браузера не живёт: загрузка/сохранение настроек
// и открытие окна печати. Реэкспорт ниже сохраняет прежний публичный API.
import { buildSheetHtml, esc } from '../../shared/doc-render.js?v=fin2';

const KEY = 'easymed:doc-settings:v1';
let _cache = null;   // DB/localStorage-hydrated branding (clinic-global)

// COMPANY_REQUISITES_V1 — ИНН и юридическое название для бланков (подвал,
// шапка счёта, чека и квитанции). Их вводят в «Настройки → Компания»
// (doc_settings, миграция 113), но window.CLINIC их не несёт: get_clinic_by_slug
// отвечает и до входа, налоговых реквизитов в нём нет и не должно быть. Поэтому
// они читаются отдельно, после входа (/api/db, как и договор —
// contract-company.js), и живут только в памяти. null — ещё не прочитаны.
let _requisites = null;

/** Запомнить реквизиты из строки doc_settings (после чтения или сохранения «Компании»). */
export function setDocRequisites(row) {
    const r = row || {};
    _requisites = { legal_name: String(r.legal_name || '').trim(), tax_id: String(r.tax_id || '').trim() };
}

/** Прочитать реквизиты после входа. Сбой чтения ничего не стирает: остаётся то, что было известно. */
export async function loadDocRequisitesAsync() {
    try {
        const { data, error } = await supabase.from('doc_settings').select('legal_name,tax_id').eq('id', 1).single();
        if (error) throw error;
        setDocRequisites(data);
    } catch (e) { console.warn('[doc-settings] requisites:', (e && e.message) || e); }
    return _requisites;
}

export const DEFAULT_DOC_SETTINGS = {
    clinicName: 'EasyMed Light Clinic',
    tagline:    '',
    address:    'Tashkent, 12 Amir Temur Ave., 100000',
    phone:      '+998 71 000 00 23',
    email:      'hello@easy-med.uz',
    web:        '',
    taxId:      '',   // DOC_REQUISITES_V1 — blank unless the clinic sets tax_id
    license:    '',   // DOC_REQUISITES_V1 — blank unless the clinic sets license_number

    // Uploaded clinic logo as a data URL (PNG/JPG/SVG). When null we fall
    // back to the built-in gradient heartbeat mark.
    logoDataUrl: null,

    // Clinic identity (name/logo/address/contacts) defaults from the «Компания» record;
    // set false to override with the fields below for printed documents.
    useCompanyIdentity: true,

    accent:      '#355c7d',
    accentSoft:  '#f2f5f9',
    ink:         '#0b1418',
    paperBg:     '#ffffff',

    showWatermark:    true,
    watermarkOpacity: 0.04,     // 0–0.20 — faintness of the logo watermark
    showQR:           true,
    showStamp:        true,
    showSignature:    true,

    language:    'en',
    paperSize:   'A4',          // A4 / A5 / Letter
    density:     'comfortable', // compact / comfortable / airy
    fontPair:    'modern',      // modern / serif / clinical
    cornerStyle: 'rounded',
    footerNote:  'Thank you for choosing our clinic. Please keep this document for your records.',
    legalNote:   'This document is generated electronically and is valid without a manual signature when sealed with a digital signature.',


    // Per-type selected print variant: { conclusion:'classic', lab:'classic', ... }
    variant: {},
};

// Available print variants per document type (designs are code; variant 1 = current design,
// the rest are stubs until the clinic supplies its designs).
export const DOC_VARIANTS = {
    conclusion: [{ key: 'classic', label: 'Классический (цвет)' }, { key: 'compact', label: 'Компактный · эконом' }],
    lab:        [{ key: 'classic', label: 'Классический (цвет)' }, { key: 'compact', label: 'Компактный · эконом' }],
    diag:       [{ key: 'classic', label: 'Классический (цвет)' }, { key: 'compact', label: 'Компактный · эконом' }],
    invoice:    [{ key: 'classic', label: 'Классический' }, { key: 'compact', label: 'Компактный · эконом' }, { key: 'thermal', label: 'Термочек 58мм' }],
    check:      [{ key: 'classic', label: 'Классический' }],
    // FISCAL_80MM_V1 — две ширины термоленты: 58 и 80 мм.
    fiscal:     [{ key: 'classic', label: 'Термо-чек 58мм' }, { key: 'classic80', label: 'Термо-чек 80мм' }],
};

export function loadDocSettings() {
    let s;
    if (_cache) { s = { ...DEFAULT_DOC_SETTINGS, ..._cache }; }
    else {
        try {
            const raw = localStorage.getItem(KEY);
            s = raw ? { ...DEFAULT_DOC_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_DOC_SETTINGS };
        } catch { s = { ...DEFAULT_DOC_SETTINGS }; }
    }
    if (!s.variant || typeof s.variant !== 'object') s.variant = {};
    const _out = applyCompanyBranding(s);
    if (_out && _out.tagline === 'Care, clarity, precision') _out.tagline = '';   // legacy default — treat as unset
    return _out;
}

// Clinic-global: hydrate the in-memory cache (+ localStorage) from doc_branding so the SYNC
// loadDocSettings() — used by every Print button — reflects the clinic's saved branding.
export async function loadDocBrandingAsync() {
    try {
        const cid = currentClinicId();
        if (!cid) return loadDocSettings();
        // Skip the DB fetch until an auth session exists — avoids a 401 pre-fetch at
        // boot (the documents view re-loads this post-login; localStorage caches it).
        try { const { data: { session } } = await supabase.auth.getSession(); if (!session) return loadDocSettings(); } catch { return loadDocSettings(); }
        await loadDocRequisitesAsync();   // COMPANY_REQUISITES_V1 — only after login
        const { data } = await supabase.from('doc_branding').select('settings').eq('company_id', cid).maybeSingle();
        if (data && data.settings && typeof data.settings === 'object') {
            _cache = data.settings;
            try { localStorage.setItem(KEY, JSON.stringify(data.settings)); } catch (e) {}
        }
    } catch (e) { console.warn('[doc-settings] load DB', e && e.message); }
    return loadDocSettings();
}

// COMPANY_BRANDING_UNIFY: the Company record (window.CLINIC) is the source of truth for identity
// fields + logo; local doc settings own the styling (accent/watermark/font/tagline) and fill gaps.
export function applyCompanyBranding(s) {
    const c = (typeof window !== 'undefined' && window.CLINIC) || null;
    // OVERRIDE mode (#documents): saved doc-settings identity wins — don't overlay «Компания»,
    // and clear the company logo so logoMark() falls back to the uploaded logoDataUrl.
    if (s.useCompanyIdentity === false) { s.logoUrl = null; return s; }
    // COMPANY_REQUISITES_V1 — once read, the «Компания» values are THE values,
    // empty included: in this mode the designer's own ИНН field is read-only, so
    // an older copy saved in doc_branding must not outlive a cleared field.
    const r = _requisites;
    if (r) { s.taxId = r.tax_id; s.legalName = r.legal_name; }
    if (!c) return s;
    if (c.name_ru || c.name) s.clinicName = c.name_ru || c.name;
    if (c.address)           s.address    = c.address;
    if (c.phone)             s.phone      = c.phone;
    if (c.email)             s.email      = c.email;
    if (c.website)           s.web        = c.website;
    if (!r && c.tax_id)      s.taxId      = c.tax_id;
    if (c.license_number)    s.license    = c.license_number;
    if (!r && c.legal_name)  s.legalName  = c.legal_name;
    // COMPANY_SECTION_V1 — фирменный цвет тоже принадлежит клинике, а не
    // отдельному шаблону: выбранный в «Компании» он применяется во всех
    // печатных формах сразу. Тумблер «Данные клиники из раздела «Компания»»
    // (выше) по-прежнему позволяет задать свой цвет только для печати.
    if (c.accent_color)      s.accent     = c.accent_color;
    s.logoUrl = c.logo_url || null;
    return s;
}
// EASYMED_REVIEW clinical-documents-funds-6 — сохранение ждёт базу и сообщает исход.
//
// Запись в doc_branding уходила «выстрелил и забыл», а экран сразу говорил «сохранено».
// Отказ базы (413 на крупном логотипе, 403 не-администратору) приходил вторым тостом,
// локальная копия уже стояла — и при следующей загрузке loadDocBrandingAsync затирал её
// прежней строкой из базы: правки пропадали, другие ПК их не видели вовсе. Теперь
// возвращается обещание { ok, error }, сообщает исход вызывающий экран, а кэш и
// localStorage меняются только после записи в базу (без клиники — только локально, как было).
// logoUrl не сохраняем: это логотип «Компании» (до 90 000 знаков), applyCompanyBranding
// подставляет его при каждой загрузке, а его копия выводила тело запроса за предел /api/db.
export async function saveDocSettings(settings) {
    const persist = { ...(settings || {}) };
    delete persist.logoUrl;
    const keep = () => {
        _cache = { ...persist };
        try { localStorage.setItem(KEY, JSON.stringify(persist)); }
        catch (e) { console.warn('[doc-settings] save LS:', e); }
    };
    const cid = currentClinicId();
    if (!cid) { keep(); return { ok: true }; }
    try {
        const { error } = await supabase.from('doc_branding')
            .upsert({ company_id: cid, settings: persist, updated_at: new Date().toISOString() }, { onConflict: 'company_id' });
        if (error) throw error;
    } catch (e) {
        const message = (e && e.message) || String(e);
        console.warn('[doc-settings] save DB:', message);
        return { ok: false, error: message };
    }
    keep();
    return { ok: true };
}

export { buildSheetHtml, esc };

// ---------------------------------------------------------------------------
// printableSheet — opens the branded sheet in a new window and auto-prints.
// External callers (invoice receipt button etc.) call this with `type` +
// `data`. Falls back to an inline iframe preview if pop-ups are blocked.
// ---------------------------------------------------------------------------
// PRINT_OPTS_PASSTHROUGH_V1 — параметры уходят в рендерер ЦЕЛИКОМ.
//
// Здесь стоял поимённый список полей, и `dataList` в него не попал. А касса и
// перепечатка чека печатают именно им (RECEIPT_PER_SERVICE_V1 — по чеку на
// каждую услугу). Поле молча терялось, рендерер получал пустые данные и по
// своему запасному пути печатал ОБРАЗЕЦ из настроек: «ПРИМЕРОВ П. П.», чек
// №0094217, Кассирова К. К., 459 000 сум — один и тот же на всех пациентов.
//
// Поэтому теперь не перечисляем поля, а прокидываем всё, что дали: следующее
// новое поле не потеряется тем же способом. Своё имя только у настроек —
// вызывающий зовёт их `settings`, рендерер `s`.
export function printableSheet(opts = {}) {
    const { settings = null, ...rest } = opts;
    const s = settings || loadDocSettings();
    const html = buildSheetHtml({ type: 'invoice', ...rest, s });
    const w = window.open('', '_blank', 'width=900,height=1100');
    if (w) { w.document.open(); w.document.write(html); w.document.close(); return; }
    openInlinePrintPreview(html);
}

function openInlinePrintPreview(html) {
    const overlay = document.createElement('div');
    overlay.className = 'modal';
    overlay.style.zIndex = '160';
    overlay.innerHTML = `
        <div class="modal-backdrop"></div>
        <div class="modal-card" style="width:900px;max-width:calc(100vw - 32px);height:85vh;display:flex;flex-direction:column;">
            <header class="modal-head"><h2>Print preview</h2><button class="modal-close">×</button></header>
            <div class="modal-body" style="flex:1;overflow:hidden;padding:8px;"><iframe style="width:100%;height:100%;border:1px solid var(--ink-100);border-radius:8px;background:white;"></iframe></div>
            <footer class="modal-foot">
                <button class="btn">Close</button>
                <span class="grow"></span>
                <button class="btn btn-primary">Print</button>
            </footer>
        </div>`;
    const close = () => overlay.remove();
    overlay.querySelector('.modal-backdrop').onclick = close;
    overlay.querySelector('.modal-close').onclick = close;
    overlay.querySelector('.btn').onclick = close;
    const iframe = overlay.querySelector('iframe');
    overlay.querySelector('.btn-primary').onclick = () => { try { iframe.contentWindow.focus(); iframe.contentWindow.print(); } catch (e) {} };
    document.body.appendChild(overlay);
    const stripped = html.replace(/<script>[\s\S]*?<\/script>/g, '');
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (doc) { doc.open(); doc.write(stripped); doc.close(); }
}

// Same renderer the preview pane uses — exposed so the editor doesn't need
// to know the internal type-dispatch.
export function renderPreviewHtml(type, settings) {
    return buildSheetHtml({ type, s: settings });
}
