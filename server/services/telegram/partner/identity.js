// TELEGRAM_PARTNER_BOT_V1 — по номеру телефона понять, кто пишет боту.
//
// Медпредставитель — сотрудник, врач-партнёр — строка referral_sources.
// Множества их телефонов не пересекаются, поэтому одного номера достаточно,
// чтобы выбрать сценарий, и второй бот не нужен.

import { phoneKey } from '../../../../public/js/admin/views/crm-phone-match.js';

// ПОЧЕМУ НЕ MIN_PHONE_DIGITS (=4) ИЗ crm-phone-match.
//
// Там порог сделан для ПОИСКА: оператор набирает часть номера и хочет увидеть
// подходящие карточки. Здесь решается не «показать похожих», а «это тот самый
// человек» — и четыре цифры совпадут со слишком многими. Местный узбекский
// номер девятизначен, поэтому личность подтверждает только полный номер.
export const IDENTITY_MIN_DIGITS = 9;

// Канонический ключ номера или '' — «идентифицировать нечем».
export function identityKey(raw) {
  const k = phoneKey(raw);
  return k.length >= IDENTITY_MIN_DIGITS ? k : '';
}

export function resolveByPhone(db, raw) {
  const key = identityKey(raw);
  // Пустой ключ обязан завершить поиск ЗДЕСЬ. users.phone — NOT NULL DEFAULT '',
  // и запрос с пустым ключом нашёл бы каждого сотрудника без телефона.
  if (!key) return null;

  const users = db.prepare("SELECT * FROM users WHERE role = 'medrep' AND is_active = 1 AND phone <> ''").all();
  const user = users.find((u) => identityKey(u.phone) === key);
  if (user) return { kind: 'medrep', user };

  // Линейный проход — осознанно: 347 источников и несколько десятков
  // сотрудников, и ходим сюда раз на /start, а не на каждое сообщение.
  // Индекс потребовал бы хранимой колонки с каноническим ключом (как
  // patients.phone_local); это стоит сделать, если таблица дорастёт до тысяч.
  const sources = db.prepare("SELECT * FROM referral_sources WHERE active = 1 AND phone IS NOT NULL AND TRIM(phone) <> ''").all();
  const source = sources.find((s) => identityKey(s.phone) === key);
  if (source) return { kind: 'doctor', source };

  return null;
}
