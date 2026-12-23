// REFERRAL_SOURCE_SPECIALTY_V1 — чистая логика для полей типа 'suggest'.
//
// Подсказки приходят из нескольких мест (свои врачи, уже заведённые источники),
// а свободный текст люди пишут как придётся. Обе функции держат словарь чистым:
// одна не даёт «Кардиолог»/«кардиолог» раздвоить список, вторая — сохранить
// «  Врач   УЗИ » с мусорными пробелами.

// Сливает списки значений в один: без пустых, без дубликатов (сравнение без
// учёта регистра, остаётся ПЕРВОЕ встреченное написание), сортировка по-русски.
export function mergeSuggestions(lists) {
  const seen = new Map();   // lower(value) -> первое написание
  for (const list of lists || []) {
    for (const raw of list || []) {
      const v = String(raw == null ? '' : raw).trim();
      if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'ru'));
}

// trim + одинарные внутренние пробелы; пустота — null, чтобы в базе не копились
// пустые строки, неотличимые в фильтрах от «не указано».
export function normalizeFreeText(v) {
  const s = String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  return s || null;
}
