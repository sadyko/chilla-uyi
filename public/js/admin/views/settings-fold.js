// SETTINGS_FOLD_V1 — какие группы главной «Настроек» свёрнуты.
//
// Запоминается в localStorage этого браузера: это удобство конкретного
// сотрудника, а не настройка клиники. Хранилище может быть недоступно
// (приватное окно, запрет сайта) — тогда всё просто раскрыто.

const KEY = 'easymed:settings-folded';

export function readFolded(storage) {
  try {
    const raw = storage && storage.getItem(KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch (_) {
    return new Set();
  }
}

export function writeFolded(storage, folded) {
  try { if (storage) storage.setItem(KEY, JSON.stringify([...folded])); } catch (_) { /* удобство, не данные */ }
}

export function toggleFolded(folded, key) {
  const next = new Set(folded);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}

// Во время поиска группа с совпадением всегда раскрыта: найденный пункт,
// спрятанный под свёрнутым заголовком, выглядел бы как «ничего не нашлось».
export function isFolded(folded, key, query) {
  if (String(query || '').trim()) return false;
  return folded.has(key);
}
