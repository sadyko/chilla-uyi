// NAV_VISIBILITY_V1 — какие пункты бокового меню клиника выключила у себя.
//
// Это НЕ права доступа. Права отвечают «кому можно» и проверяются отдельно,
// раньше этой проверки. Здесь другой вопрос: нужен ли клинике раздел вообще.
// У одной нет стационара, у другой лаборатории, и пустой экран каждый день
// отнимает внимание сотрудников.
//
// Читается ОДИН раз при входе и живёт в памяти: сайдбар перерисовывается на
// каждом переходе и при каждом опросе счётчиков, и ходить за этим списком
// по сети столько же раз незачем.
//
// Пока список не загружен, скрытым не считается НИЧЕГО. Это важнее, чем
// кажется: ошибка сети или устаревший сервер не должны прятать разделы —
// пустое меню выглядит как сломанная программа, а лишний пункт не вредит.
import { supabase } from '../supabase.js';

let hidden = new Set();
let alwaysVisible = new Set(['settings']);
let loaded = false;

export async function loadNavVisibility() {
    try {
        const { data, error } = await supabase.rpc('nav_visibility_get');
        if (error) throw new Error(error.message || String(error));
        hidden = new Set(Array.isArray(data && data.hidden) ? data.hidden : []);
        if (Array.isArray(data && data.always_visible) && data.always_visible.length) {
            alwaysVisible = new Set(data.always_visible);
        }
        loaded = true;
    } catch (e) {
        // Fail-soft: показываем всё. См. комментарий выше.
        console.warn('[nav-visibility]', e && e.message);
        hidden = new Set();
        loaded = false;
    }
    return hidden;
}

export function isNavHidden(id) {
    if (!loaded) return false;
    if (alwaysVisible.has(id)) return false;   // вторая линия обороны к серверной
    return hidden.has(id);
}

export function hiddenNavIds() { return [...hidden]; }
export function alwaysVisibleNavIds() { return [...alwaysVisible]; }

// Применить изменение, не дожидаясь перезагрузки страницы: экран настроек
// сохраняет список и тут же перерисовывает меню.
export function setNavHidden(ids) {
    hidden = new Set((ids || []).filter((x) => !alwaysVisible.has(x)));
    loaded = true;
}

// NAV_VISIBILITY_V1 — каталог пунктов меню для экрана настроек.
//
// Сам NAV живёт в admin.js, и экран настроек не может его импортировать:
// admin.js импортирует экраны, получился бы круг. Поэтому admin.js КЛАДЁТ сюда
// свой список при запуске, а экран его ЧИТАЕТ. Источник остаётся один — новый
// раздел появится в настройках сам, без правки второго списка.
let catalog = [];

export function setNavCatalog(nav) { catalog = Array.isArray(nav) ? nav : []; }

// [{ section, items: [{ id, label, icon }] }] — в том же порядке, что в меню.
export function navCatalog() {
    const out = [];
    let cur = null;
    for (const item of catalog) {
        if (item.section) { cur = { section: item.section, items: [] }; out.push(cur); continue; }
        if (!cur) { cur = { section: null, items: [] }; out.push(cur); }
        cur.items.push({ id: item.id, label: item.label, icon: item.icon });
    }
    return out.filter((g) => g.items.length);
}
