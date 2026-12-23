// SVC_DEPARTMENT_COL_V1 — фильтр услуг по отделению.
//
// Правило вынесено из вида отдельно ради одного случая: «Без отделения».
// Именно он и нужен на практике — разносят по отделениям как раз те услуги, у
// которых отделения ещё нет, и найти их иначе нечем. Спутать «все» с «без
// отделения» легко, а заметить это на списке в полтысячи строк — нет.
//
// `want`: '' — не фильтруем, 'none' — только без отделения, иначе id отделения
// (строкой, как его отдаёт <select>).
export function departmentMatches(service, want) {
    if (!want) return true;
    const dep = (service && service.department_id != null) ? String(service.department_id) : '';
    return want === 'none' ? dep === '' : dep === String(want);
}
