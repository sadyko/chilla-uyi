// PHONE_KEY_V1 — досчёт ключа телефона.
//
// Колонка patients.phone_local заводится миграцией 076 пустой (NULL = «ещё не
// посчитан»), а заполняется здесь. Правило «что считать тем же номером» живёт
// в одном месте — crm-phone-match.js, — и переписывать его на SQL ради
// миграции значило бы завести второе такое правило, которое разойдётся с
// первым при первой же правке. Расхождение здесь стоит дорого: карточка
// перестаёт находиться, и никакой ошибки при этом не видно.
//
// Функция идемпотентна и самовосстанавливающаяся: она берёт ТОЛЬКО строки с
// NULL. Поэтому её можно звать при каждом старте — обычно она не находит
// ничего и стоит один поиск по индексу. Найдёт же она ровно два случая:
// первый старт после миграции (все 70 тысяч) и строку, которую триггер
// пометил как разошедшуюся с номером.

import { phoneKey } from '../../public/js/admin/views/crm-phone-match.js';

export function repairPhoneKeys(db) {
  const pending = db.prepare(
    'SELECT id, phone FROM patients WHERE phone_local IS NULL').all();
  if (!pending.length) return { filled: 0 };

  const upd = db.prepare('UPDATE patients SET phone_local = ? WHERE id = ?');
  db.transaction(() => {
    for (const r of pending) upd.run(phoneKey(r.phone), r.id);
  })();
  return { filled: pending.length };
}

// Сколько строк ещё без ключа — для проверок и для теста «после старта не
// осталось несосчитанных».
export function pendingPhoneKeys(db) {
  return db.prepare('SELECT COUNT(*) c FROM patients WHERE phone_local IS NULL').get().c;
}
