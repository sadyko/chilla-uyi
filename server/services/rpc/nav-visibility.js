// NAV_VISIBILITY_V1 — какие пункты бокового меню клиника показывает.
//
// Это НЕ права доступа. Права отвечают «кому можно» и остаются главными:
// настройка видимости не делает запрещённое доступным и не возвращает скрытое
// тому, кому оно не положено. Здесь другой вопрос — какие из разрешённых
// разделов клинике нужны: у одной нет стационара, у другой лаборатории, и
// пустые экраны каждый день отнимают внимание сотрудников.
//
// Храним СПИСОК СКРЫТЫХ, а не видимых: раздел, появившийся в новой версии,
// должен быть виден сам. Список видимых означал бы, что каждая новая
// возможность рождается невидимой.
import { hasAnyRole } from '../roles.js';

export class RpcError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// NAV_VISIBILITY_V1 — «Настройки» скрыть НЕЛЬЗЯ, и проверка стоит ЗДЕСЬ.
//
// Галочку в форме можно обойти: другой клиент, прямой вызов RPC, старая
// вкладка с кэшированным скриптом. А администратор, выключивший сам себе
// «Настройки», теряет единственную дверь обратно — чинится это только правкой
// базы руками, то есть вызовом того, кто умеет открывать SQLite.
//
// Поэтому ключ вычищается из любого входящего списка молча, а не отклоняется
// ошибкой: отказ заставил бы разбираться, что не так, ради заведомо
// бессмысленного действия.
export const ALWAYS_VISIBLE = ['settings'];

function readHidden(db) {
  const row = db.prepare('SELECT hidden, updated_at FROM nav_visibility WHERE id = 1').get();
  let hidden = [];
  try { hidden = JSON.parse((row && row.hidden) || '[]'); } catch { hidden = []; }
  if (!Array.isArray(hidden)) hidden = [];
  return { hidden: hidden.filter((x) => typeof x === 'string' && x), updated_at: row ? row.updated_at : null };
}

// Читать может ЛЮБОЙ вошедший: сайдбар рисуется у всех, и без этого списка он
// показал бы разделы, которые клиника выключила.
export function navVisibilityGet(db, _args, _user) {
  const { hidden, updated_at } = readHidden(db);
  return { hidden, always_visible: ALWAYS_VISIBLE, updated_at };
}

// Менять — только администратор: это решение про всю клинику, а не про себя.
export function navVisibilitySave(db, args, user) {
  if (!hasAnyRole(user, ['admin'])) {
    throw new RpcError('Менять видимость разделов может только администратор.', 403);
  }
  const raw = args && args.hidden;
  if (!Array.isArray(raw)) throw new RpcError('hidden должен быть массивом.', 400);
  // Ограничение сверху — защита от присланного мусора, а не бизнес-правило:
  // пунктов меню два десятка, список на тысячу строк означает ошибку клиента.
  if (raw.length > 200) throw new RpcError('Слишком длинный список.', 400);

  const seen = new Set();
  for (const id of raw) {
    if (typeof id !== 'string') throw new RpcError('Идентификаторы разделов должны быть строками.', 400);
    const key = id.trim();
    if (!key || ALWAYS_VISIBLE.includes(key)) continue;   // «Настройки» вычищаем молча
    seen.add(key);
  }
  const hidden = [...seen].sort();

  db.prepare(`UPDATE nav_visibility
                 SET hidden = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), updated_by = ?
               WHERE id = 1`).run(JSON.stringify(hidden), (user && user.id) || null);
  return { hidden, always_visible: ALWAYS_VISIBLE };
}
