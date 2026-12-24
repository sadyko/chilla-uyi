import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDataDir, CODE_ROOT } from './data-dir.js';   // UPDATER_V1
import { openDb } from './db/connection.js';
import { migrate } from './db/migrate.js';
import { repairPhoneKeys } from './db/phone-key.js';   // PHONE_KEY_V1
import { bootstrapAdmin } from './services/auth.js';
import { autoCloseStaleShifts } from './services/rpc/cashier.js';   // SHIFT_AUTOCLOSE_V1
import { startTelegramBot, stopTelegramBot } from './services/telegram/index.js';   // TELEGRAM_BOT_V1
import { startPartnerBot, stopPartnerBot } from './services/telegram/partner/index.js';   // TELEGRAM_PARTNER_BOT_V1
import { startDailyReportJob } from './services/telegram/daily-report-job.js';
import { startRateJob } from './services/fx/rate-job.js';   // FX_RATE_V1
import { startLisServer, DEFAULT_PORT as LIS_DEFAULT_PORT } from './lis/mllp-server.js';   // LIS_INGEST_V1   // DAILY_REPORT_V1
import { createApp } from './app.js';
import { createSiteApp } from './site/app.js';   // WEBSITE_V1
import { pruneWebsiteAnalytics } from './site/analytics.js';   // WEBSITE_V1 (задача W3-2)
import { PORT_BUSY_EXIT } from './updater/exit-codes.js';      // UPDATER_V1
import {
  serverContext, prepareStart, confirmStart, startUpdaterRuntime, closeServer,
} from './updater/runtime.js';   // UPDATER_V1

// UPDATER_V1 — EASYMED_DATA_DIR in an installed layout, <code root>/data otherwise.
const DATA_DIR = getDataDir();
const DB_PATH = path.join(DATA_DIR, 'easymed.db');

// UPDATER_V1 — installed mode: EasyMed.cmd started us (it alone sets EASYMED_ROOT). Before
// anything opens the database (server/updater/runtime.js, prepareStart): ONE update context
// and lock for this server's whole life (another EasyMed holds it: exit 4), SQLite loaded
// (a failure now counts as "never started"), the database checked (missing, empty or damaged
// while this install has a history: exit 6 - never a new empty database with a first-run
// admin), then markStarted. `npm start` in a dev folder skips all of it, as before.
const updater = process.env.EASYMED_ROOT ? serverContext({ root: process.env.EASYMED_ROOT }) : null;
const RUNNING = updater ? ownVersion() : null;
if (updater) {
  const r = await prepareStart(updater, { running: RUNNING, dbFile: DB_PATH });
  if (!r.ok) process.exit(r.exit);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const dbExisted = fs.existsSync(DB_PATH);   // UPDATER_V1 — before openDb creates it
const db = openDb(DB_PATH);
migrate(db);
// PHONE_KEY_V1 — досчитываем ключи телефонов, которых ещё нет. Обычно не
// находит ничего и стоит один поиск по индексу; работу делает единожды, при
// первом старте после миграции.
{
  const t0 = Date.now();
  const { filled } = repairPhoneKeys(db);
  if (filled) console.log(`[phone-key] посчитано ключей: ${filled} за ${Date.now() - t0} мс`);
}
const firstRunPassword = bootstrapAdmin(db);

// UPDATER_V1 — printed before listen, not in the listen callback: if the port is
// busy the callback never prints, and this is the only run that knows the
// database was new and what the first admin password is. (Before the confirm too:
// a start that exits there has already created the admin.)
console.log('');
console.log(`Data folder: ${DATA_DIR}`);
if (!dbExisted) {
  console.log(`WARNING: no database in ${DATA_DIR} - a NEW EMPTY database was created.`);
  console.log('If this clinic already has data, stop now and check EASYMED_DATA_DIR.');
}
if (firstRunPassword) {
  console.log('');
  console.log('FIRST RUN - admin account created:');
  console.log('  username: admin');
  console.log(`  password: ${firstRunPassword}`);
  console.log('  Log in and change this password.');
}

// UPDATER_V1 — a pending switch is confirmed (or refused: exit 5, the launcher rolls it
// back) HERE: after the migrations, before anything is served or sent. Every timer and job
// below (shift auto-close, sessions, the daily report, LIS, the bots, HTTP) starts only after
// this, so a version that is rolled back has written nothing but its migrations.
let confirmed = null;
if (updater) {
  const c = await confirmStart(updater, { running: RUNNING });
  if (!c.ok) {
    try { db.close(); } catch { /* exiting anyway */ }
    process.exit(c.exit);
  }
  confirmed = c.confirmed;
}

const timers = [];   // UPDATER_V1 — stopAll() clears them before the morning-window restart

// Expired sessions: prune at startup, then hourly. unref() so the timer
// never blocks shutdown.
const pruneSessions = () =>
  db.prepare("DELETE FROM sessions WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ','now')").run();
// WEBSITE_V1 (задача W3-2) — та же самая часовая метка, свой try/catch:
// сбой чистки аналитики сайта не должен мешать чистке ЕРП-сессий выше (и
// наоборот — обе строки независимы друг от друга).
const pruneWebsite = () => { try { pruneWebsiteAnalytics(db); } catch (e) { console.warn('[website-analytics-prune]', e.message); } };

const LIS_PORT = Number(process.env.LIS_PORT) || LIS_DEFAULT_PORT;
let lis = null;   // LIS_INGEST_V1 — started in the listen callback below

const PORT = Number(process.env.PORT || 9000);
// LICENSE_V1 — заслон активации отключён (activation lock disabled).
// UPDATER_V1 — Express 5 calls back with the error too; the 'error' handler deals with it
const server = createApp(db, { license: false }).listen(PORT, '0.0.0.0', (err) => {
  if (err) return;
  // UPDATER_V1 — the timers, jobs, LIS and the bots start only once THIS server listens: a
  // second one whose port is taken (exit 3) never polls Telegram or opens LIS beside the first.

  // SHIFT_AUTOCLOSE_V1 — кассовые смены живут до конца дня (00:00): закрываем
  // просроченные при старте и раз в час (перекрывает полночь, пока сервер жив;
  // если сервер был выключен — закрытие догонит при старте или первом RPC).
  timers.push(setTimeout(() => { try { autoCloseStaleShifts(db); } catch (e) { console.warn('[shift-autoclose]', e.message); } }, 3000));
  timers.push(setInterval(() => { try { autoCloseStaleShifts(db); } catch (e) { console.warn('[shift-autoclose]', e.message); } }, 60 * 60 * 1000));

  pruneSessions();
  pruneWebsite();
  timers.push(setInterval(() => { pruneSessions(); pruneWebsite(); }, 3600 * 1000).unref());

  // DAILY_REPORT_V1 — итог дня в Telegram-группу. Задача сама решает, пора ли:
  // проверка частая, отметка «за какой день слали» лежит в базе, поэтому
  // перезапуск сервера не дублирует отчёт и не теряет день.
  timers.push(startDailyReportJob(db));

  // FX_RATE_V1 — курс доллара OFB раз в час днём, пока нет сегодняшнего.
  // FX_FETCH=0 выключает (тестовые серверы, клиника без интернета);
  // владелец выключает и в «Финансы → Курс доллара» (FX_DESK_V1).
  if (process.env.FX_FETCH !== '0') timers.push(...startRateJob(db));

  // LIS_INGEST_V1 — приём результатов с лабораторных анализаторов (HL7/MLLP).
  //
  // Отдельный TCP-порт рядом с HTTP, в том же процессе: своя служба означала бы
  // ещё одну установку, автозапуск и присмотр на сервере клиники. LIS_ENABLED=0
  // выключает приём там, где анализаторов нет.
  lis = process.env.LIS_ENABLED !== '0' ? startLisServer(db, { port: LIS_PORT }) : null;

  // TELEGRAM_BOT_V1 — опросник Telegram живёт внутри этого же процесса, чтобы у
  // клиники был один `npm start`. Он сам проверяет, включён ли бот в настройках,
  // и молчит, пока администратор его не включил. Все ошибки цикл ловит внутри:
  // недоступный Telegram не должен мешать регистратуре работать.
  startTelegramBot(db);
  // TELEGRAM_PARTNER_BOT_V1 — второй бот (врачи-источники): свой токен, свой
  // цикл; молчит, пока его не включили в «Реферирование → Telegram-бот».
  startPartnerBot(db);

  console.log('');
  console.log('EasyMed Light is running.');
  console.log(`  On this PC:      http://localhost:${PORT}`);
  for (const ip of lanAddresses()) console.log(`  On the network:  http://${ip}:${PORT}`);
  // UPDATER_V1 — self-updates from GitHub Releases (docs/RELEASING.md), only once THIS
  // server listens (after the `if (err) return;` above: never against whatever else holds
  // the port), and only when EasyMed.cmd started us (`npm start` here never updates).
  if (updater) {
    startUpdaterRuntime({
      ctx: updater, port: PORT, running: RUNNING, confirmed, stopAll,
      lis: lis && { port: LIS_PORT, listening: () => lis.listening },
    });
  }
});

// Without this, a busy port dies silently (or, before the listen callback ignored
// errors, after a success banner — Express 5 calls back with the error too) and an
// operator double-clicking the start script twice would never know. Fail loudly
// with a plain-language message instead.
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
    console.error('');
    if (err.code === 'EACCES') {
      console.error(`EasyMed Light could not start: port ${PORT} is not allowed (reserved by Windows, e.g. Hyper-V/WSL).`);
      console.error('Pick another port (PORT) or free the reserved range.');
    } else {
      console.error(`EasyMed Light could not start: port ${PORT} is already in use.`);
      console.error('EasyMed Light is probably already running on this PC - check for');
      console.error('an open EasyMed Light window before starting it again.');
    }
    process.exit(PORT_BUSY_EXIT);   // UPDATER_V1 — the launcher must not blame a new version for this
  }
  throw err;
});

// WEBSITE_V1 — публичный сайт: второй слушатель в том же процессе.
// SITE_PORT=0 выключает сайт полностью; наружу открывается только этот порт.
const SITE_PORT = Number(process.env.SITE_PORT ?? 8001);
let site = null;
if (SITE_PORT > 0) {
  // UPDATER_V1 — Express 5 calls back with the error too; the 'error' handler deals with it
  site = createSiteApp(db).listen(SITE_PORT, '0.0.0.0', (err) => {
    if (err) return;
    console.log(`  Public website:  http://localhost:${SITE_PORT}`);
  });
  site.on('error', (err) => {
    // сайт — необязательная часть; ЕРП продолжает работать при любой ошибке
    console.error(`Public website not started: port ${SITE_PORT}: ${err.code || err.message}.`);
  });
}

/**
 * UPDATER_V1 — the morning window (runtime.js -> flows.js maybeSwitchInWindow): stop taking
 * work (HTTP, the website, LIS), the bots and the timers, then close the database; the
 * process then exits 75 and EasyMed.cmd's boot switches with no server running. A request
 * already running gets 5 s to finish (closeServer). The window gives this STOP_ALL_TIMEOUT_MS
 * at most, then exits anyway.
 */
async function stopAll() {
  await Promise.all([closeServer(server), closeServer(site), closeServer(lis, { maxMs: 2000 })]);
  try { await stopTelegramBot(); } catch { /* stopping anyway */ }
  try { stopPartnerBot(); } catch { /* stopping anyway */ }
  for (const t of timers) clearTimeout(t);
  try { db.close(); } catch { /* already closed */ }
}

/** UPDATER_V1 — the version this code is (its own package.json): what markStarted / confirmPending need. */
function ownVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(CODE_ROOT, 'package.json'), 'utf8')).version; } catch { return null; }
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) out.push(iface.address);
    }
  }
  return out;
}
