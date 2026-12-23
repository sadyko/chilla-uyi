// TABLET_NAV_V1 — боковое меню на узком экране (планшет, телефон).
//
// Жалоба клиники: «на планшете и телефоне открываются „Визиты", и
// переключиться никуда нельзя». В admin.css на экране ≤1024px стояло
// `.sidebar { display: none; }` — меню убиралось, а другой навигации в
// программе нет: полоса вкладок показывает только уже открытые вкладки, а при
// входе открыта одна, стартовая (LANDING_VISITS_V1).
//
// Теперь на узком экране меню — выдвижная панель слева. Открывает её кнопка
// #nav-open в полосе вкладок (она ВНЕ меню: кнопка внутри спрятанного меню
// открыть его не может). Закрывают — переход по пункту, тап по затемнению,
// Esc, повторный тап по кнопке и поворот экрана шире 1024px.
//
// Граница та же, что у правила в admin.css; разойдутся — на каком-то экране
// кнопки не будет, а меню уже спрячется.
export const NARROW_QUERY = '(max-width: 1024px)';
const COLLAPSE_KEY = 'easymed_sidebar_collapsed';   // SIDEBAR_COLLAPSE_V1

export function isNarrowViewport(win = globalThis.window) {
    try { return !!(win && win.matchMedia && win.matchMedia(NARROW_QUERY).matches); } catch (_) { return false; }
}

// Свёрнутая в рейку колонка (SIDEBAR_COLLAPSE_V1) — выбор для ШИРОКОГО экрана.
// На узком панель всегда с подписями: иначе свернувший колонку на компьютере
// (или на планшете в ландшафте) получает выдвижную панель из одних значков.
// Сохранённый выбор не трогаем — он вернётся, как только экран станет шире.
export function applyStoredCollapse(app, { win = globalThis.window, storage } = {}) {
    if (!app) return;
    let stored = false;
    try { stored = (storage || win.localStorage).getItem(COLLAPSE_KEY) === '1'; } catch (_) { stored = false; }
    app.classList.toggle('sidebar-collapsed', stored && !isNarrowViewport(win));
}

// Окно приложения (modal-shell.js и views кладут их в <body> с классом
// .modal). Пока оно открыто, Esc принадлежит ему, а не панели под ним.
const MODAL_SELECTOR = '.modal, [aria-modal="true"]';

function focusEl(el) {
    try { if (el && el.focus) el.focus({ preventScroll: true }); } catch (_) { /* устаревший браузер */ }
}

// inertTargets — то, что лежит ПОД открытой панелью (в admin.js — <main>,
// вместе с полосой вкладок). Пока панель открыта, они inert: Tab не уходит
// из панели в невидимый под затемнением экран, а экранный диктор его не
// читает. Окна (.modal) монтируются в <body>, вне <main>, и не задеваются.
export function wireNavDrawer({ app, sidebar, opener, scrim, inertTargets = [], doc = globalThis.document, win = globalThis.window, onModeChange } = {}) {
    if (!app || !sidebar || !opener) return null;
    if (app._navDrawer) return app._navDrawer;

    const isOpen = () => app.classList.contains('nav-open');
    // returnFocus — вернуть фокус на кнопку меню. Да — когда панель закрыли
    // «назад» (Esc, затемнение, кнопка, стрелка «‹»): человек остаётся там,
    // откуда её открыл. Нет — когда закрыл переход по пункту: фокусом тогда
    // распоряжается сам переход, и тянуть его в шапку значит мешать ему.
    const setOpen = (on, { returnFocus = false } = {}) => {
        app.classList.toggle('nav-open', !!on);
        opener.setAttribute('aria-expanded', on ? 'true' : 'false');
        if (scrim) scrim.hidden = !on;
        for (const el of inertTargets) {
            if (!el) continue;
            if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert');
        }
        if (on) {
            // Фокус — внутрь панели: на открытый раздел, иначе на первый
            // пункт, иначе на «‹». admin.css показывает панель сразу (без
            // задержки visibility), поэтому её элементы уже фокусируемы.
            focusEl(sidebar.querySelector('.nav-item.active')
                || sidebar.querySelector('.nav-item')
                || sidebar.querySelector('#sidebar-toggle'));
        } else if (returnFocus) {
            focusEl(opener);   // inert уже снят строкой выше — кнопка снова фокусируема
        }
    };

    opener.addEventListener('click', () => setOpen(!isOpen(), { returnFocus: true }));
    if (scrim) scrim.addEventListener('click', () => setOpen(false, { returnFocus: true }));
    // Пункт меню (и «+ Новый пациент») — это переход: панель уходит, чтобы не
    // закрывать открывшийся экран. Заголовки секций сворачивают список
    // (SIDEBAR_FOLD_V1) — это не переход, панель остаётся.
    // Слушаем на самой панели, а не на пунктах: renderSidebar пересоздаёт их
    // на каждом переходе и каждом опросе счётчиков.
    sidebar.addEventListener('click', (e) => {
        if (!isOpen()) return;
        const t = e && e.target;
        if (t && t.closest && t.closest('.nav-item, .sidebar-cta')) setOpen(false);
    });
    if (doc && doc.addEventListener) {
        doc.addEventListener('keydown', (e) => {
            if (!e || e.key !== 'Escape' || !isOpen()) return;
            // Открытое поверх панели окно закрывается своим Esc; панель под
            // ним должна остаться, как была.
            if (doc.querySelector && doc.querySelector(MODAL_SELECTOR)) return;
            setOpen(false, { returnFocus: true });
        });
    }

    // Перешли через 1024px (поворот планшета, окно браузера шире) — на
    // широком экране меню снова колонка, затемнению висеть незачем.
    const onChange = () => {
        if (!isNarrowViewport(win) && isOpen()) setOpen(false);
        if (typeof onModeChange === 'function') onModeChange();
    };
    let mq = null;
    try { mq = win && win.matchMedia ? win.matchMedia(NARROW_QUERY) : null; } catch (_) { mq = null; }
    if (mq && mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq && mq.addListener) mq.addListener(onChange);   // Safari < 14
    else if (win && win.addEventListener) win.addEventListener('resize', onChange);

    setOpen(false);
    app._navDrawer = {
        open: () => setOpen(true),
        // По умолчанию — как кнопкой «‹»: фокус обратно на кнопку меню.
        close: ({ returnFocus = true } = {}) => setOpen(false, { returnFocus }),
        isOpen,
    };
    return app._navDrawer;
}
