import { Router, raw } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { canRead, canWrite } from '../db/schema-registry.js';
import { effectiveRoles, canEditSection } from '../services/roles.js';

// Local file storage — the offline stand-in for Supabase Storage. Objects live
// on disk under <storageDir>/<bucket>/<path>. Buckets are an allow-list; every
// object path is sanitised so a request can never escape its bucket directory.
// Serving is done by this same-origin authenticated endpoint (the route is
// mounted behind requireAuth), so the client's "signed URL" is simply the
// object's path here — the session cookie authorises the GET.
// TELEGRAM_BROADCAST_IMG_V1 — `telegram-media` держим ОТДЕЛЬНО от clinic-docs:
// туда уходит то, что видит пациент в боте (баннер рассылки), а не внутренние
// документы клиники. Разные корзины — разная судьба при чистке и разный ответ
// на вопрос «что здесь вообще лежит».
// 'website' — картинки публичного сайта; отдача наружу идёт через GET /media
// сайта, а не через этот авторизованный маршрут
const BUCKETS = new Set(['clinic-docs', 'telegram-media', 'website']);

const CONTENT_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
};
function contentType(abs) {
  return CONTENT_TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream';
}

// The object path as its non-empty segments (Express 5 `*rest` gives an array).
function segmentsOf(rest) {
  return (Array.isArray(rest) ? rest : String(rest || '').split('/')).filter(Boolean);
}

// Resolve <storageDir>/<bucket>/<segments...> and PROVE the result stays inside
// the bucket dir. Returns the absolute path, or null for a bad bucket /
// traversal / empty path. Express 5's `*rest` wildcard hands us the remaining
// path as an array of already-decoded segments; each is checked individually so
// no '.', '..', or nested separator survives.
function safeResolve(storageDir, bucket, rest) {
  if (!BUCKETS.has(bucket)) return null;
  const segments = segmentsOf(rest);
  if (!segments.length) return null;
  if (segments.some((s) => s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0'))) return null;
  const baseDir = path.resolve(storageDir, bucket);
  const abs = path.resolve(baseDir, ...segments);
  if (abs !== baseDir && !abs.startsWith(baseDir + path.sep)) return null;
  return abs;
}
const relPath = (rest) => (Array.isArray(rest) ? rest : [rest]).filter(Boolean).join('/');

const badPath = (res) => res.status(400).json({ error: { code: 'bad_request', message: 'Invalid storage path.' } });

// STORAGE_ROLES_V1 — кто может записать ('write'), стереть ('delete') и открыть
// ('read') файл. Права те же, что на запись, которая файл описывает: вход в
// программу ещё не право подменить скан из карты пациента или стереть картинку сайта.
//   clinic-docs/patients/…   — строки visit_documents (patient-card.js): загрузить —
//                              кто их вносит, стереть — кто удаляет, открыть — кто читает;
//   clinic-docs/fund-cases/… — RPC фондов (fund-cases.js ROLES: admin, менеджер фондов);
//   прочее в clinic-docs     — только admin (живых путей нет; так и любая другая
//                              запись имени, «Patients» на Windows, закрыта);
//   telegram-media/chat/…    — ответ в «Чате с пациентами» (как telegram.js
//                              requireChatReply); прочее (рассылки, push, ссылки) — admin;
//   website                  — admin и роль с «Веб-сайт» на «Редактировании» (website.js).
// Картинки сайта и Telegram открывает любой вошедший, как раньше.
const FUND_ROLES = ['admin', 'fund_manager'];
const DOC_OP = { write: 'insert', delete: 'delete' };

function storageAllowed(db, user, bucket, segments, op) {
  const roles = effectiveRoles(user);
  const admin = roles.includes('admin');
  const top = segments[0];
  if (bucket === 'clinic-docs') {
    if (top === 'patients') return op === 'read' ? canRead('visit_documents', roles) : canWrite('visit_documents', DOC_OP[op], roles);
    if (top === 'fund-cases') return roles.some((r) => FUND_ROLES.includes(r));
    return admin;
  }
  if (op === 'read') return true;
  if (bucket === 'telegram-media') return top === 'chat' ? !!db && canEditSection(db, user, 'telegram-chat') : admin;
  if (bucket === 'website') return admin || (!!db && canEditSection(db, user, 'website'));
  return false;
}

function forbidden(db, req, res, op) {
  if (storageAllowed(db, req.user, req.params.bucket, segmentsOf(req.params.rest), op)) return false;
  res.status(403).json({ error: { code: 'forbidden', message: 'Вашей роли этот файл недоступен.' } });
  return true;
}

export function storageRoutes(storageDir, db = null) {
  const r = Router();

  // Upload: raw body (any content type) written verbatim to disk.
  r.post('/:bucket/*rest', raw({ type: () => true, limit: '20mb' }), (req, res) => {
    const abs = safeResolve(storageDir, req.params.bucket, req.params.rest);
    if (!abs) return badPath(res);
    if (forbidden(db, req, res, 'write')) return;
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return res.status(400).json({ error: { code: 'bad_request', message: 'Empty upload.' } });
    }
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, body);
    } catch (e) {
      console.error('[storage write]', e.message);
      return res.status(500).json({ error: { code: 'internal', message: 'Could not store file.' } });
    }
    return res.json({ data: { path: relPath(req.params.rest), size: body.length } });
  });

  // Serve an object (same-origin, session-authenticated — works for <img src>).
  r.get('/:bucket/*rest', (req, res) => {
    const abs = safeResolve(storageDir, req.params.bucket, req.params.rest);
    if (!abs) return badPath(res);
    if (forbidden(db, req, res, 'read')) return;
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      return res.status(404).json({ error: { code: 'not_found', message: 'File not found.' } });
    }
    res.setHeader('Content-Type', contentType(abs));
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Загруженный SVG/HTML не должен исполнять скрипты в сессии открывшего.
    // Только SVG: единственный отдаваемый тип, способный исполнять скрипт; на PDF
    // CSP ломает встроенный просмотрщик Chromium.
    if (path.extname(abs).toLowerCase() === '.svg') {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }
    fs.createReadStream(abs).pipe(res);
  });

  // Best-effort delete.
  r.delete('/:bucket/*rest', (req, res) => {
    const abs = safeResolve(storageDir, req.params.bucket, req.params.rest);
    if (!abs) return badPath(res);
    if (forbidden(db, req, res, 'delete')) return;
    try { fs.unlinkSync(abs); } catch { /* already gone */ }
    return res.json({ data: {} });
  });

  return r;
}
