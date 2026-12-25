// server/routes/license.js
// LICENSE_V1 — активация программы по HTTP.
//
//   GET  /api/license                  состояние (любой вошедший: заслон показывают всем)
//   POST /api/license/activate         ввести код активации (администратор)
//
// Только на машине поставщика (есть закрытый ключ, см. license/vendor-files.js):
//   GET  /api/license/vendor           задан ли пароль, открыта ли панель, журнал выданных кодов
//   POST /api/license/vendor/password  задать пароль поставщика (первый раз — без текущего)
//   POST /api/license/vendor/unlock    открыть панель выдачи паролем — на эту сессию, на полчаса
//   POST /api/license/vendor/lock      закрыть панель
//   POST /api/license/vendor/issue     выдать код: установка + дней или дата
//
// Пароль поставщика — не пароль администратора: программу ставят клиникам, и
// администратор клиники не должен уметь выдавать коды. На машине клиента этих
// маршрутов нет вовсе (404), а не «нет прав»: нечего и показывать.
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { hashPassword } from '../services/auth.js';
import { licenseStatus, activate, issueCode, todayYmd, LicenseError, normalizeInstallationId, formatInstallationId } from '../license/license.js';
import { hasPrivateKey, readPrivateKey, readVendor, writeVendor } from '../license/vendor-files.js';
import { isYmd, daysSinceEpoch, ymdFromDays } from '../../public/js/shared/license-code.js';

const UNLOCK_TTL_MS = 30 * 60 * 1000;
const MIN_PASSWORD = 8;
const MAX_DAYS = 3660;            // десять лет — дальше это уже не «срок»
const LAST_UNTIL = ymdFromDays(0xFFFF); // 2179-06-06: срок в коде — uint16 дней от 2000-01-01
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const ATTEMPT_LIMIT = 5;          // неверных паролей подряд с одного адреса
const MAX_NOTE = 200;

export function licenseRoutes(db) {
  const r = Router();
  const unlocked = new Map();     // sessionId → когда панель закроется сама
  const attempts = new Map();     // ip → { count, windowStart }

  const isUnlocked = (req) => {
    const until = unlocked.get(req.sessionId);
    if (!until) return false;
    if (until < Date.now()) { unlocked.delete(req.sessionId); return false; }
    return true;
  };
  function tooManyAttempts(ip) {
    const now = Date.now();
    const e = attempts.get(ip) || { count: 0, windowStart: now };
    if (now - e.windowStart > ATTEMPT_WINDOW_MS) { e.count = 0; e.windowStart = now; }
    attempts.set(ip, e);
    return e.count >= ATTEMPT_LIMIT;
  }
  const noteAttempt = (ip) => { const e = attempts.get(ip); if (e) e.count += 1; };
  const fail = (res, e) => {
    if (e instanceof LicenseError) return res.status(e.status).json({ error: { code: 'license', message: e.message } });
    throw e;
  };

  r.get('/', requireAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(licenseStatus(db));
  });

  r.post('/activate', requireRole('admin'), (req, res) => {
    const code = req.body && req.body.code;
    if (typeof code !== 'string' || !code.trim()) {
      return res.status(400).json({ error: { code: 'bad_request', message: 'Введите код активации.' } });
    }
    try { res.json(activate(db, { code, user_id: req.user.id })); }
    catch (e) { fail(res, e); }
  });

  // ---- панель поставщика ----
  const vendorOnly = (req, res, next) => {
    if (!hasPrivateKey()) return res.status(404).json({ error: { code: 'not_found', message: 'Unknown API endpoint.' } });
    next();
  };
  r.use('/vendor', vendorOnly, requireRole('admin'));

  r.get('/vendor', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const v = readVendor();
    res.json({ password_set: !!v.password_hash, unlocked: isUnlocked(req), issued: isUnlocked(req) ? [...v.issued].reverse() : [] });
  });

  r.post('/vendor/password', (req, res) => {
    const { current, password } = req.body || {};
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
      return res.status(400).json({ error: { code: 'bad_request', message: `Пароль поставщика — не короче ${MIN_PASSWORD} знаков.` } });
    }
    const v = readVendor();
    if (v.password_hash) {
      if (tooManyAttempts(req.ip)) return res.status(429).json({ error: { code: 'locked', message: 'Слишком много попыток. Подождите несколько минут.' } });
      if (!bcrypt.compareSync(String(current ?? ''), v.password_hash)) {
        noteAttempt(req.ip);
        return res.status(401).json({ error: { code: 'wrong_password', message: 'Текущий пароль поставщика неверен.' } });
      }
    }
    writeVendor({ ...v, password_hash: hashPassword(password) });
    unlocked.delete(req.sessionId);
    res.json({ ok: true, password_set: true });
  });

  r.post('/vendor/unlock', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const v = readVendor();
    if (!v.password_hash) return res.status(400).json({ error: { code: 'no_password', message: 'Сначала задайте пароль поставщика.' } });
    if (tooManyAttempts(req.ip)) return res.status(429).json({ error: { code: 'locked', message: 'Слишком много попыток. Подождите несколько минут.' } });
    const ok = bcrypt.compareSync(String((req.body && req.body.password) ?? ''), v.password_hash);
    if (!ok) {
      noteAttempt(req.ip);
      return res.status(401).json({ error: { code: 'wrong_password', message: 'Пароль поставщика неверен.' } });
    }
    unlocked.set(req.sessionId, Date.now() + UNLOCK_TTL_MS);
    res.json({ unlocked: true });
  });

  r.post('/vendor/lock', (req, res) => {
    unlocked.delete(req.sessionId);
    res.json({ unlocked: false });
  });

  r.post('/vendor/issue', (req, res) => {
    if (!isUnlocked(req)) return res.status(403).json({ error: { code: 'vendor_locked', message: 'Откройте панель поставщика паролем.' } });
    const b = req.body || {};
    const inst = normalizeInstallationId(b.installation_id);
    if (!inst) return res.status(400).json({ error: { code: 'bad_request', message: 'Код установки — восемь знаков, как показано у клиента: XXXX-XXXX.' } });
    const today = todayYmd();
    let until;
    if (b.valid_until != null && b.valid_until !== '') {
      if (!isYmd(b.valid_until) || b.valid_until < today) {
        return res.status(400).json({ error: { code: 'bad_request', message: 'Дата окончания — не раньше сегодняшней.' } });
      }
      if (b.valid_until > LAST_UNTIL) {
        return res.status(400).json({ error: { code: 'bad_request', message: `Дата окончания — не позже ${LAST_UNTIL.split('-').reverse().join('.')}.` } });
      }
      until = b.valid_until;
    } else {
      const days = Number(b.days);
      if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
        return res.status(400).json({ error: { code: 'bad_request', message: `Срок — от 1 до ${MAX_DAYS} дней или дата окончания.` } });
      }
      until = ymdFromDays(daysSinceEpoch(today) + days);
    }
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, MAX_NOTE) : '';
    const key = readPrivateKey();
    if (!key) return res.status(404).json({ error: { code: 'not_found', message: 'Unknown API endpoint.' } });
    const code = issueCode({ installation_id: inst, valid_until: until, issued_at: today, privateKey: key });
    const v = readVendor();
    const entry = { issued_at: today, installation_id: formatInstallationId(inst), valid_until: until, note, code, issued_by: req.user.username || null };
    writeVendor({ ...v, issued: [...v.issued, entry] });
    res.json({ code, installation_id: entry.installation_id, valid_until: until, issued_at: today });
  });

  return r;
}
