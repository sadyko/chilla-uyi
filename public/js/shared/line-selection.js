// LINE_SELECT_ALL_V1 — «выбрать все» в списке строк госпитализации.
//
// Отмечать по одной строке при десятке процедур — работа ради работы, поэтому в
// шапке таблицы стоит общая галочка. Но отмечать она может НЕ ВСЁ, что видно на
// экране, и в этом вся тонкость:
//
//   • выставленная в счёт строка (invoice_item_id) уже ушла кассе — её вообще
//     нельзя выбрать, у неё и своей галочки нет;
//   • строка «в учёте расходов» (billable = 0) в счёт не идёт по решению
//     клиники — общая галочка не должна затаскивать её туда скопом.
//
// Общая галочка, которая молча берёт лишнее, опаснее её отсутствия: выбранное
// уходит в счёт пациенту одной кнопкой.

// Строки, которые вообще можно выбрать. Порядок сохраняется — он же порядок
// на экране.
export function selectableLineIds(lines) {
    return (lines || [])
        .filter((l) => l && l.id != null && !l.invoice_item_id && !!l.billable)
        .map((l) => l.id);
}

// Состояние общей галочки: 'none' | 'some' | 'all'.
//
// 'some' — это промежуточное состояние (indeterminate), а не «снята»: галочка
// обязана показывать, что часть строк уже отмечена, иначе один щелчок по ней
// незаметно снимет чужой выбор.
export function selectionState(lines, selected) {
    const ids = selectableLineIds(lines);
    if (!ids.length) return 'none';
    const has = (id) => !!(selected && typeof selected.has === 'function' && selected.has(id));
    const n = ids.filter(has).length;
    if (n === 0) return 'none';
    return n === ids.length ? 'all' : 'some';
}

// Что должна сделать общая галочка при щелчке: если выбрано не всё — добрать
// остаток, если выбрано всё — снять. Возвращает { add, remove } с id.
export function toggleAll(lines, selected) {
    const ids = selectableLineIds(lines);
    return selectionState(lines, selected) === 'all'
        ? { add: [], remove: ids }
        : { add: ids, remove: [] };
}
