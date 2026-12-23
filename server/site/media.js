// WEBSITE_V1 — публичная раздача картинок сайта: GET /media/<path> отдаёт
// файлы из data/storage/website/<path> БЕЗ авторизации (в отличие от ERP
// хранилища server/routes/storage.js, которое всегда сидит за requireAuth).
// Проверка пути — зеркало safeResolve оттуда: сегмент '.', '..', содержащий
// '\' или '\0' отклоняется, итоговый абсолютный путь обязан остаться внутри
// mediaDir. Здесь нет понятия "bucket" — корнем сразу служит сам mediaDir.
import fs from 'node:fs';
import path from 'node:path';
import { renderNotFound } from './render/notfound.js';
import { DEFAULT_LANG } from './i18n.js';

// Разрешённые для публичной отдачи расширения — всё остальное (в т.ч. .txt,
// .json, .pdf) получает обычную HTML-404 сайта, как будто файла нет вовсе.
const CONTENT_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

function safeResolve(mediaDir, rest) {
  const raw = Array.isArray(rest) ? rest : String(rest || '').split('/');
  const segments = raw.filter(Boolean);
  if (!segments.length) return null;
  if (segments.some((s) => s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0'))) return null;
  const baseDir = path.resolve(mediaDir);
  const abs = path.resolve(baseDir, ...segments);
  if (abs !== baseDir && !abs.startsWith(baseDir + path.sep)) return null;
  return abs;
}

// Возвращает Express-обработчик GET /media/*rest для смонтированного mediaDir.
export function mediaRoute(mediaDir, db) {
  return (req, res) => {
    const abs = safeResolve(mediaDir, req.params.rest);
    const ext = abs ? path.extname(abs).toLowerCase() : '';
    const contentType = CONTENT_TYPES[ext];
    if (!abs || !contentType || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      return res.status(404).type('html').send(renderNotFound(db, DEFAULT_LANG));
    }
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    // SVG может нести <script>; на всякий случай запрещаем ему вообще что-либо
    // загружать/исполнять собственным CSP, отдельным от общего сайта.
    if (ext === '.svg') res.setHeader('Content-Security-Policy', "default-src 'none'");
    // TOCTOU-защита: файл мог существовать на момент statSync() выше и
    // исчезнуть/оказаться заблокирован (антивирус, EBUSY) к моменту чтения.
    // Без обработчика 'error' необработанное исключение потока валит ВЕСЬ
    // процесс — а на нём же висит боевой ЕРП. headersSent решает, можно ли
    // ещё отдать чистый 404, или остаётся только оборвать соединение.
    const stream = fs.createReadStream(abs);
    stream.on('error', () => {
      if (!res.headersSent) res.status(404).end();
      else res.destroy();
    });
    stream.pipe(res);
  };
}
